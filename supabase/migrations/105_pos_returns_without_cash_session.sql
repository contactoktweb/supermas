-- ==============================================================================
-- MIGRACIÓN 105: DEVOLUCIONES DE VENTAS DEL POS SIN TURNO DE CAJA
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- El POS cobra con transferencia o tarjeta aunque la caja esté cerrada; esas ventas quedan sin
-- turno (cash_session_id vacío). El reembolso de devoluciones (101/104) las rechazaba con
-- "La devolución no corresponde a una venta del POS".
--
-- Qué hace: redefine fn_pos_refund_customer_return como copia de la 104 con un único cambio: una
-- venta sin turno se acepta si tiene el registro de auditoría SALE_CREATED del módulo POS, que deja
-- toda venta del POS (fn_execute_pos_sale). Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_pos_refund_customer_return(
    p_return_id UUID,
    p_user_id UUID,
    p_authorization_id UUID,
    p_cash_session_id UUID DEFAULT NULL,
    p_card_reference TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_ret RECORD;
    v_sale RECORD;
    v_note RECORD;
    v_auth RECORD;
    v_session RECORD;
    v_total NUMERIC(15,2);
    v_paid_total NUMERIC(15,2);
    v_pay RECORD;
    v_share NUMERIC(15,2);
    v_allocated NUMERIC(15,2) := 0;
    v_count INTEGER;
    v_methods INTEGER;
    v_i INTEGER := 0;
    v_cash_balance NUMERIC(15,2);
    v_movement_id UUID;
    v_lines JSONB := '[]'::jsonb;
    v_paid_amount NUMERIC(15,2) := 0;
    v_customer_doc TEXT;
    v_customer_name TEXT;
    v_entry JSONB;
    v_result JSONB := '[]'::jsonb;
    v_ref TEXT := NULLIF(btrim(coalesce(p_card_reference, '')), '');
BEGIN
    IF NOT public.fn_is_trusted_server_context() THEN
        RAISE EXCEPTION 'Acceso denegado: el reembolso del POS solo se registra desde el servidor.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_ret FROM public.returns WHERE id = p_return_id FOR UPDATE;
    IF v_ret.id IS NULL OR v_ret.return_type <> 'CUSTOMER_RETURN' OR v_ret.status <> 'COMPLETED' THEN
        RAISE EXCEPTION 'La devolución no existe o no está completada.' USING ERRCODE = '22023';
    END IF;

    -- Idempotente: si ya se reembolsó, se devuelve lo registrado.
    IF EXISTS (SELECT 1 FROM public.pos_return_refunds WHERE return_id = p_return_id) THEN
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'method', method, 'amount', amount, 'status', status, 'reference', reference)), '[]'::jsonb)
        INTO v_result FROM public.pos_return_refunds WHERE return_id = p_return_id;
        RETURN jsonb_build_object('success', true, 'already_refunded', true, 'refunds', v_result);
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = v_ret.source_document_id;
    -- 105: también las ventas del POS sin turno de caja (transferencia o tarjeta con la caja cerrada),
    -- reconocidas por su registro de auditoría SALE_CREATED del módulo POS.
    IF v_sale.id IS NULL OR (v_sale.cash_session_id IS NULL AND NOT EXISTS (
         SELECT 1 FROM public.audit_logs al
         WHERE al.entity_name = 'sales' AND al.entity_id = v_sale.id::TEXT
           AND al.module = 'POS' AND al.action = 'SALE_CREATED')) THEN
        RAISE EXCEPTION 'La devolución no corresponde a una venta del POS.' USING ERRCODE = '22023';
    END IF;

    -- Autorización del encargado: código RETURN usado por este cajero para esta venta.
    SELECT * INTO v_auth FROM public.pos_authorization_codes WHERE id = p_authorization_id FOR UPDATE;
    IF v_auth.id IS NULL OR v_auth.status <> 'USED' OR v_auth.action <> 'RETURN'
       OR v_auth.used_by IS DISTINCT FROM p_user_id
       OR v_auth.company_id <> v_sale.company_id
       OR (v_auth.details->>'sale_id') IS DISTINCT FROM v_sale.id::TEXT
       OR (v_auth.return_id IS NOT NULL AND v_auth.return_id <> p_return_id) THEN
        RAISE EXCEPTION 'La devolución no tiene una autorización válida del encargado.' USING ERRCODE = '42501';
    END IF;
    UPDATE public.pos_authorization_codes SET return_id = p_return_id, sale_id = v_sale.id WHERE id = v_auth.id;

    -- Valor a reembolsar: el total (con IVA) de la nota crédito de esta devolución.
    SELECT * INTO v_note FROM public.electronic_invoices
    WHERE return_id = p_return_id AND document_type = 'CREDIT_NOTE'
    ORDER BY created_at DESC LIMIT 1;
    IF v_note.id IS NULL THEN
        RAISE EXCEPTION 'La devolución aún no tiene nota crédito; no se puede reembolsar.' USING ERRCODE = '22023';
    END IF;
    v_total := v_note.total_amount;
    IF v_total IS NULL OR v_total <= 0 THEN
        RAISE EXCEPTION 'La nota crédito no tiene valor para reembolsar.' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (SELECT 1 FROM public.sale_payments WHERE sale_id = v_sale.id AND payment_method = 'CREDIT') THEN
        RAISE EXCEPTION 'Las ventas a crédito se devuelven desde Ventas / Cartera, no desde el POS.' USING ERRCODE = '22023';
    END IF;

    SELECT coalesce(SUM(amount), 0), COUNT(*) INTO v_paid_total, v_count
    FROM public.sale_payments WHERE sale_id = v_sale.id;
    IF v_paid_total <= 0 THEN
        RAISE EXCEPTION 'La venta no tiene pagos registrados para reembolsar.' USING ERRCODE = '22023';
    END IF;

    SELECT document_number, COALESCE(company_name, TRIM(CONCAT(first_name, ' ', last_name)))
    INTO v_customer_doc, v_customer_name
    FROM public.customers WHERE id = v_sale.customer_id;

    -- Reparto por medio de pago, en la proporción de lo pagado (el último medio lleva el ajuste).
    SELECT COUNT(DISTINCT CASE WHEN payment_method::TEXT = 'CASH' THEN 'CASH'
                               WHEN payment_method::TEXT IN ('CREDIT_CARD', 'DEBIT_CARD') THEN 'CARD'
                               ELSE 'BANK_TRANSFER' END)
    INTO v_methods FROM public.sale_payments WHERE sale_id = v_sale.id;
    FOR v_pay IN
        SELECT CASE WHEN payment_method::TEXT = 'CASH' THEN 'CASH'
                    WHEN payment_method::TEXT IN ('CREDIT_CARD', 'DEBIT_CARD') THEN 'CARD'
                    ELSE 'BANK_TRANSFER' END AS method,
               (array_agg(bank_account_id ORDER BY amount DESC))[1] AS bank_account_id,
               SUM(amount) AS paid
        FROM public.sale_payments
        WHERE sale_id = v_sale.id
        GROUP BY 1
        ORDER BY 1
    LOOP
        v_i := v_i + 1;
        IF v_i = v_methods THEN
            v_share := v_total - v_allocated;
        ELSE
            v_share := round(v_total * v_pay.paid / v_paid_total, 0);
        END IF;
        v_allocated := v_allocated + v_share;
        CONTINUE WHEN v_share <= 0;

        IF v_pay.method = 'CASH' THEN
            SELECT * INTO v_session FROM public.cash_sessions WHERE id = p_cash_session_id FOR UPDATE;
            -- 104: un administrador puede devolver efectivo desde la caja abierta de un cajero.
            IF v_session.id IS NULL OR v_session.status <> 'OPEN'
               OR (v_session.user_id IS DISTINCT FROM p_user_id AND NOT EXISTS (
                     SELECT 1 FROM public.users u JOIN public.roles r ON r.id = u.role_id
                     WHERE u.id = p_user_id AND u.is_active AND r.code IN ('ADMIN', 'SUPERADMIN')))
               OR v_session.company_id IS DISTINCT FROM v_sale.company_id THEN
                RAISE EXCEPTION 'Para devolver efectivo debe tener su caja abierta.' USING ERRCODE = '22023';
            END IF;
            SELECT coalesce(v_session.opening_float, 0)
                 + coalesce(SUM(amount) FILTER (WHERE type IN ('CASH_IN', 'SALE_CASH')), 0)
                 - coalesce(SUM(amount) FILTER (WHERE type = 'CASH_OUT'), 0)
            INTO v_cash_balance
            FROM public.cash_movements WHERE session_id = v_session.id;
            IF v_cash_balance < v_share THEN
                RAISE EXCEPTION 'No hay suficiente efectivo en la caja para devolver %. Disponible: %.', v_share, v_cash_balance
                    USING ERRCODE = '22023';
            END IF;
            v_movement_id := gen_random_uuid();
            INSERT INTO public.cash_movements (id, company_id, session_id, type, amount, reason, authorized_by_user_id, created_at)
            VALUES (v_movement_id, v_sale.company_id, v_session.id, 'CASH_OUT', v_share,
                    'Devolución ' || v_ret.code || ' de la venta ' || v_sale.sale_number, p_user_id, NOW());

            INSERT INTO public.pos_return_refunds (company_id, return_id, sale_id, credit_note_id, method, amount, status,
                cash_session_id, cash_movement_id, authorization_id, created_by)
            VALUES (v_sale.company_id, p_return_id, v_sale.id, v_note.id, 'CASH', v_share, 'PAID',
                v_session.id, v_movement_id, v_auth.id, p_user_id);

            v_lines := v_lines || jsonb_build_object(
                'account_id', public.fn_get_default_account(v_sale.company_id, 'CASH'),
                'debit_amount', 0, 'credit_amount', v_share,
                'third_party_doc', v_customer_doc, 'third_party_name', v_customer_name,
                'description', 'Reembolso en efectivo devolución ' || v_ret.code);
            v_paid_amount := v_paid_amount + v_share;
            v_result := v_result || jsonb_build_object('method', 'CASH', 'amount', v_share, 'status', 'PAID');

        ELSIF v_pay.method = 'CARD' THEN
            IF v_ref IS NULL THEN
                RAISE EXCEPTION 'Escriba el número de la anulación o reverso hecho en el datáfono Redeban.' USING ERRCODE = '22023';
            END IF;
            INSERT INTO public.pos_return_refunds (company_id, return_id, sale_id, credit_note_id, method, amount, status,
                bank_account_id, reference, authorization_id, created_by)
            VALUES (v_sale.company_id, p_return_id, v_sale.id, v_note.id, 'CARD', v_share, 'PAID',
                v_pay.bank_account_id, 'Redeban reverso ' || v_ref, v_auth.id, p_user_id);

            v_lines := v_lines || jsonb_build_object(
                'account_id', (SELECT accounting_account_id FROM public.bank_accounts WHERE id = v_pay.bank_account_id),
                'debit_amount', 0, 'credit_amount', v_share,
                'third_party_doc', v_customer_doc, 'third_party_name', v_customer_name,
                'description', 'Reverso tarjeta Redeban ' || v_ref || ' devolución ' || v_ret.code);
            v_paid_amount := v_paid_amount + v_share;
            v_result := v_result || jsonb_build_object('method', 'CARD', 'amount', v_share, 'status', 'PAID',
                                                       'reference', 'Redeban reverso ' || v_ref);
        ELSE
            -- Transferencia: tesorería la devuelve; mientras tanto sigue como saldo a favor del cliente.
            INSERT INTO public.pos_return_refunds (company_id, return_id, sale_id, credit_note_id, method, amount, status,
                bank_account_id, authorization_id, created_by)
            VALUES (v_sale.company_id, p_return_id, v_sale.id, v_note.id, 'BANK_TRANSFER', v_share, 'PENDING',
                v_pay.bank_account_id, v_auth.id, p_user_id);
            v_result := v_result || jsonb_build_object('method', 'BANK_TRANSFER', 'amount', v_share, 'status', 'PENDING');
        END IF;
    END LOOP;

    -- Asiento: lo pagado sale del saldo a favor que dejó la nota crédito.
    IF v_paid_amount > 0 THEN
        v_lines := jsonb_build_array(jsonb_build_object(
            'account_id', public.fn_get_default_account(v_sale.company_id, 'CUSTOMER_CREDIT'),
            'debit_amount', v_paid_amount, 'credit_amount', 0,
            'third_party_doc', v_customer_doc, 'third_party_name', v_customer_name,
            'description', 'Reembolso saldo a favor devolución ' || v_ret.code)) || v_lines;
        v_entry := public.fn_create_accounting_entry(
            p_date := (NOW() AT TIME ZONE 'America/Bogota')::DATE,
            p_concept := 'Reembolso devolución POS ' || v_ret.code || ' - venta ' || v_sale.sale_number,
            p_document_type := 'SALE_RETURN',
            p_document_reference := v_ret.code,
            p_lines := v_lines,
            p_location_id := v_sale.location_id,
            p_auto_post := true,
            p_company_id := v_sale.company_id
        );
    END IF;

    INSERT INTO public.audit_logs (company_id, user_id, user_name, action, module, entity_name, entity_id, location_id, new_value, created_at)
    SELECT v_sale.company_id, p_user_id, coalesce(u.full_name, 'Cajero'), 'POS_RETURN_REFUNDED', 'POS', 'returns', p_return_id,
           v_sale.location_id,
           jsonb_build_object('return_code', v_ret.code, 'sale_number', v_sale.sale_number, 'credit_note_id', v_note.id,
                              'total', v_total, 'refunds', v_result, 'authorization_id', v_auth.id),
           NOW()
    FROM public.users u WHERE u.id = p_user_id;

    RETURN jsonb_build_object('success', true, 'already_refunded', false, 'total', v_total,
                              'refunds', v_result, 'accounting', v_entry);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_pos_refund_customer_return(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_pos_refund_customer_return(UUID, UUID, UUID, UUID, TEXT) TO service_role;

COMMIT;
