-- ==============================================================================
-- MIGRACIÓN 102: TESORERÍA — DEVOLUCIONES DEL POS POR TRANSFERENCIA
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- Cuando una venta del POS pagada por transferencia se devuelve (101), el reembolso queda
-- PENDIENTE en pos_return_refunds y el valor sigue como saldo a favor del cliente. Tesorería
-- hace la transferencia al cliente y la registra aquí:
--   - fn_list_pos_return_refunds(...): devoluciones por pagar (o pagadas) con cliente, venta,
--     devolución y quién la hizo. treasury.read / treasury.create o administrador.
--   - fn_pay_pos_return_refund(...): registra el pago desde una cuenta bancaria, igual que un
--     egreso de Tesorería (fn_execute_treasury_payment): baja el saldo, crea el movimiento
--     bancario (DEBIT) y el asiento Débito saldo a favor del cliente / Crédito banco.
--     treasury.create o administrador.
-- Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

ALTER TABLE public.pos_return_refunds
    ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS paid_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS paid_bank_account_id UUID REFERENCES public.bank_accounts(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS paid_reference TEXT,
    ADD COLUMN IF NOT EXISTS bank_movement_id UUID REFERENCES public.bank_movements(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS accounting_entry_number TEXT;

-- ------------------------------------------------------------------------------
-- 1. Listado para Tesorería
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_list_pos_return_refunds(
    p_status TEXT DEFAULT 'PENDING',
    p_limit INTEGER DEFAULT 25,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    created_at TIMESTAMPTZ,
    amount NUMERIC,
    status TEXT,
    method TEXT,
    return_code TEXT,
    return_reason TEXT,
    sale_number TEXT,
    sale_date TIMESTAMPTZ,
    customer_name TEXT,
    customer_document TEXT,
    customer_phone TEXT,
    customer_email TEXT,
    location_name TEXT,
    original_bank_label TEXT,
    created_by_name TEXT,
    paid_at TIMESTAMPTZ,
    paid_by_name TEXT,
    paid_bank_label TEXT,
    paid_reference TEXT,
    total_count BIGINT,
    pending_total NUMERIC
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_company_id UUID := public.get_auth_company_id();
    v_status TEXT := upper(coalesce(NULLIF(btrim(p_status), ''), 'PENDING'));
BEGIN
    IF auth.uid() IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado.' USING ERRCODE = '42501';
    END IF;
    IF NOT (public.is_admin() OR public.has_permission('treasury.read') OR public.has_permission('treasury.create')) THEN
        RAISE EXCEPTION 'No tienes permiso para ver las devoluciones por pagar.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        r.id, r.created_at, r.amount, r.status, r.method,
        rt.code::TEXT, rt.reason::TEXT,
        s.sale_number::TEXT, s.created_at,
        COALESCE(c.company_name, TRIM(CONCAT(c.first_name, ' ', c.last_name)), 'Consumidor Final')::TEXT,
        c.document_number::TEXT, c.phone::TEXT, c.email::TEXT,
        l.name::TEXT,
        CASE WHEN ob.id IS NULL THEN NULL ELSE ob.bank_name || ' *' || RIGHT(ob.account_number, 4) END::TEXT,
        COALESCE(NULLIF(btrim(uc.full_name), ''), uc.email)::TEXT,
        r.paid_at,
        COALESCE(NULLIF(btrim(up.full_name), ''), up.email)::TEXT,
        CASE WHEN pb.id IS NULL THEN NULL ELSE pb.bank_name || ' *' || RIGHT(pb.account_number, 4) END::TEXT,
        r.paid_reference,
        count(*) OVER (),
        (SELECT COALESCE(SUM(x.amount), 0) FROM public.pos_return_refunds x
          WHERE x.company_id = v_company_id AND x.status = 'PENDING')
    FROM public.pos_return_refunds r
    JOIN public.returns rt ON rt.id = r.return_id
    JOIN public.sales s ON s.id = r.sale_id
    LEFT JOIN public.customers c ON c.id = s.customer_id
    LEFT JOIN public.locations l ON l.id = s.location_id
    LEFT JOIN public.bank_accounts ob ON ob.id = r.bank_account_id
    LEFT JOIN public.bank_accounts pb ON pb.id = r.paid_bank_account_id
    LEFT JOIN public.users uc ON uc.id = r.created_by
    LEFT JOIN public.users up ON up.id = r.paid_by
    WHERE r.company_id = v_company_id
      AND r.method = 'BANK_TRANSFER'
      AND (v_status = 'ALL' OR r.status = v_status)
    ORDER BY CASE WHEN r.status = 'PENDING' THEN r.created_at END ASC NULLS LAST,
             r.paid_at DESC NULLS LAST, r.id
    LIMIT greatest(coalesce(p_limit, 25), 0) OFFSET greatest(coalesce(p_offset, 0), 0);
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. Registrar el pago de una devolución por transferencia
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pay_pos_return_refund(
    p_refund_id UUID,
    p_bank_account_id UUID,
    p_reference TEXT,
    p_payment_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_company_id UUID := public.get_auth_company_id();
    v_user_name TEXT;
    v_refund RECORD;
    v_ret RECORD;
    v_sale RECORD;
    v_bank RECORD;
    v_new_balance NUMERIC(15,2);
    v_mov_id UUID;
    v_mov_number TEXT;
    v_date DATE := COALESCE(p_payment_date, (NOW() AT TIME ZONE 'America/Bogota')::DATE);
    v_ref TEXT := NULLIF(btrim(coalesce(p_reference, '')), '');
    v_customer_doc TEXT;
    v_customer_name TEXT;
    v_entry JSONB;
BEGIN
    IF v_user_id IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: se requiere un usuario autenticado con empresa asignada.' USING ERRCODE = '42501';
    END IF;
    IF NOT (public.is_admin() OR public.has_permission('treasury.create')) THEN
        RAISE EXCEPTION 'No tienes permiso para registrar pagos de tesorería.' USING ERRCODE = '42501';
    END IF;
    IF v_ref IS NULL OR length(v_ref) < 3 THEN
        RAISE EXCEPTION 'Escribe la referencia o comprobante de la transferencia.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_refund FROM public.pos_return_refunds WHERE id = p_refund_id FOR UPDATE;
    IF v_refund.id IS NULL OR v_refund.company_id <> v_company_id THEN
        RAISE EXCEPTION 'La devolución por pagar no existe.' USING ERRCODE = 'P0002';
    END IF;
    IF v_refund.method <> 'BANK_TRANSFER' THEN
        RAISE EXCEPTION 'Solo las devoluciones por transferencia se pagan desde Tesorería.' USING ERRCODE = '22023';
    END IF;
    IF v_refund.status <> 'PENDING' THEN
        RAISE EXCEPTION 'Esta devolución ya fue pagada.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_ret FROM public.returns WHERE id = v_refund.return_id;
    SELECT * INTO v_sale FROM public.sales WHERE id = v_refund.sale_id;

    -- Cuenta bancaria de salida (mismas reglas que un egreso de Tesorería)
    PERFORM pg_advisory_xact_lock(hashtext('bank_account_' || p_bank_account_id::text));
    SELECT * INTO v_bank FROM public.bank_accounts WHERE id = p_bank_account_id FOR UPDATE;
    IF NOT FOUND OR v_bank.company_id <> v_company_id THEN
        RAISE EXCEPTION 'La cuenta bancaria seleccionada no existe.' USING ERRCODE = '23503';
    END IF;
    IF v_bank.is_active <> true THEN
        RAISE EXCEPTION 'La cuenta bancaria "%" está inactiva.', v_bank.bank_name USING ERRCODE = '42200';
    END IF;
    IF UPPER(coalesce(v_bank.account_type, '')) = 'CAJA_EFECTIVO' THEN
        RAISE EXCEPTION 'Una transferencia no puede salir de una cuenta de caja en efectivo.' USING ERRCODE = '22023';
    END IF;
    IF v_bank.accounting_account_id IS NULL THEN
        RAISE EXCEPTION 'La cuenta bancaria % *% no tiene subcuenta PUC asignada. Configúrela en Tesorería.',
            v_bank.bank_name, RIGHT(v_bank.account_number, 4) USING ERRCODE = '23502';
    END IF;
    IF v_bank.current_balance < v_refund.amount THEN
        RAISE EXCEPTION 'Fondos insuficientes en "% (%)". Saldo disponible: %, a pagar: %.',
            v_bank.bank_name, v_bank.account_number, v_bank.current_balance, v_refund.amount USING ERRCODE = '42200';
    END IF;

    SELECT full_name INTO v_user_name FROM public.users WHERE id = v_user_id;
    v_new_balance := v_bank.current_balance - v_refund.amount;

    -- 1. Saldo y movimiento bancario (DEBIT = salida, convención de 047)
    UPDATE public.bank_accounts SET current_balance = v_new_balance, updated_at = NOW() WHERE id = v_bank.id;
    v_mov_number := public.fn_next_treasury_consecutive(v_company_id, 'BANK_MOV');
    v_mov_id := gen_random_uuid();
    INSERT INTO public.bank_movements (
        id, company_id, location_id, bank_account_id, movement_number, movement_date, movement_type,
        amount, balance_after, concept, reference, is_reconciled,
        created_by_user_id, created_at, updated_at
    ) VALUES (
        v_mov_id, v_company_id, v_bank.location_id, v_bank.id, v_mov_number, v_date, 'DEBIT',
        v_refund.amount, v_new_balance,
        'Devolución ' || v_ret.code || ' venta ' || v_sale.sale_number,
        v_ref, false, v_user_id, NOW(), NOW()
    );

    -- 2. Asiento: sale del saldo a favor que dejó la nota crédito
    SELECT document_number, COALESCE(company_name, TRIM(CONCAT(first_name, ' ', last_name)))
    INTO v_customer_doc, v_customer_name
    FROM public.customers WHERE id = v_sale.customer_id;

    v_entry := public.fn_create_accounting_entry(
        p_date := v_date,
        p_concept := 'Pago devolución ' || v_ret.code || ' venta ' || v_sale.sale_number || ' - ' || COALESCE(v_customer_name, 'Cliente'),
        p_document_type := 'SALE_RETURN',
        p_document_reference := v_ret.code,
        p_lines := jsonb_build_array(
            jsonb_build_object(
                'account_id', public.fn_get_default_account(v_company_id, 'CUSTOMER_CREDIT'),
                'debit_amount', v_refund.amount, 'credit_amount', 0,
                'third_party_doc', v_customer_doc, 'third_party_name', v_customer_name,
                'description', 'Pago saldo a favor devolución ' || v_ret.code),
            jsonb_build_object(
                'account_id', v_bank.accounting_account_id,
                'debit_amount', 0, 'credit_amount', v_refund.amount,
                'third_party_doc', v_customer_doc, 'third_party_name', v_customer_name,
                'description', 'Transferencia ' || v_ref || ' devolución ' || v_ret.code)
        ),
        p_location_id := v_sale.location_id,
        p_auto_post := true,
        p_company_id := v_company_id
    );

    -- 3. Devolución pagada
    UPDATE public.pos_return_refunds
    SET status = 'PAID',
        paid_at = NOW(),
        paid_by = v_user_id,
        paid_bank_account_id = v_bank.id,
        paid_reference = v_ref,
        bank_movement_id = v_mov_id,
        accounting_entry_number = v_entry->>'entry_number'
    WHERE id = v_refund.id;

    INSERT INTO public.audit_logs (company_id, user_id, user_name, action, module, entity_name, entity_id, location_id, new_value, created_at)
    VALUES (v_company_id, v_user_id, coalesce(v_user_name, 'Tesorería'), 'POS_RETURN_REFUND_PAID', 'TREASURY',
            'pos_return_refunds', v_refund.id, v_sale.location_id,
            jsonb_build_object('return_code', v_ret.code, 'sale_number', v_sale.sale_number, 'amount', v_refund.amount,
                               'bank_account_id', v_bank.id, 'reference', v_ref, 'bank_movement_id', v_mov_id),
            NOW());

    RETURN jsonb_build_object(
        'success', true,
        'refund_id', v_refund.id,
        'amount', v_refund.amount,
        'bank_movement_number', v_mov_number,
        'bank_balance', v_new_balance,
        'accounting_entry_number', v_entry->>'entry_number'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_list_pos_return_refunds(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_pay_pos_return_refund(UUID, UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_list_pos_return_refunds(TEXT, INTEGER, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_pay_pos_return_refund(UUID, UUID, TEXT, DATE) TO authenticated, service_role;

COMMIT;
