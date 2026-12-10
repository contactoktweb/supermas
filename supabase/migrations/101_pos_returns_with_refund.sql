-- ==============================================================================
-- MIGRACIÓN 101: DEVOLUCIONES DESDE EL POS CON CÓDIGO DEL ENCARGADO Y REEMBOLSO
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- Flujo (lo orquesta POST /api/pos/sales/:saleId/return):
--   1. El cajero pide el código de un solo uso al administrador o encargado de caja (099) y lo
--      usa con la acción nueva RETURN; queda el registro de quién autorizó.
--   2. Se registra la devolución con fn_process_customer_return (inventario/kardex, 068).
--   3. Se emite la nota crédito electrónica (fn_create_electronic_note, 068), que deja el valor
--      (con IVA) como saldo a favor del cliente (CUSTOMER_CREDIT).
--   4. fn_pos_refund_customer_return devuelve el dinero por el mismo medio del pago:
--        - Efectivo: sale de la caja abierta del cajero (CASH_OUT, cuadra en el cierre) y se
--          contabiliza Débito saldo a favor / Crédito caja.
--        - Tarjeta (datáfono Redeban): el cajero reversa en el datáfono y escribe el número de la
--          anulación; se contabiliza Débito saldo a favor / Crédito cuenta bancaria del pago.
--        - Transferencia: queda PENDIENTE para tesorería; el valor sigue como saldo a favor.
--      Pagos mixtos: el reembolso se reparte en la misma proporción de cada medio.
--      Las ventas a crédito no se devuelven por el POS (se ajustan en Ventas / Cartera).
--
-- Cambios:
--   - pos_authorization_codes: acción RETURN y columna return_id (devolución autorizada).
--   - fn_pos_use_authorization_code: acepta RETURN (copia de 099 con ese único cambio).
--   - pos_return_refunds: un renglón por medio reembolsado; una devolución se reembolsa una vez.
--   - fn_pos_refund_customer_return(...): solo servidor de confianza (service_role).
--   - fn_pos_returned_quantities(p_sale_id): unidades ya devueltas por producto (para la pantalla).
-- Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Acción RETURN en los códigos de autorización
-- ------------------------------------------------------------------------------
ALTER TABLE public.pos_authorization_codes DROP CONSTRAINT IF EXISTS pos_authorization_codes_action_check;
ALTER TABLE public.pos_authorization_codes ADD CONSTRAINT pos_authorization_codes_action_check
    CHECK (action IN ('REMOVE_ITEM', 'REDUCE_QUANTITY', 'CLEAR_CART', 'DISCOUNT', 'RETURN'));
ALTER TABLE public.pos_authorization_codes
    ADD COLUMN IF NOT EXISTS return_id UUID REFERENCES public.returns(id) ON DELETE SET NULL;

-- fn_pos_use_authorization_code: copia de 099 que además acepta RETURN.
CREATE OR REPLACE FUNCTION public.fn_pos_use_authorization_code(
    p_code TEXT,
    p_action TEXT,
    p_cash_session_id UUID,
    p_product_id UUID DEFAULT NULL,
    p_details JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    c_max_failed CONSTANT INTEGER := 5;
    c_window CONSTANT INTERVAL := INTERVAL '15 minutes';
    v_user_id UUID := auth.uid();
    v_company_id UUID := public.get_auth_company_id();
    v_session RECORD;
    v_failed INTEGER;
    v_auth RECORD;
    v_discount NUMERIC(5,2);
    v_approver TEXT;
BEGIN
    IF v_user_id IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: se requiere un usuario autenticado con empresa asignada.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT (public.has_permission('pos.access') OR public.is_admin()) THEN
        RAISE EXCEPTION 'No tienes acceso al POS.' USING ERRCODE = '42501';
    END IF;

    IF p_action IS NULL OR p_action NOT IN ('REMOVE_ITEM', 'REDUCE_QUANTITY', 'CLEAR_CART', 'DISCOUNT', 'RETURN') THEN  -- 101: RETURN
        RAISE EXCEPTION 'Acción no válida para autorización: %', p_action USING ERRCODE = '22023';
    END IF;

    IF p_action IN ('REMOVE_ITEM', 'REDUCE_QUANTITY', 'DISCOUNT') AND p_product_id IS NULL THEN
        RAISE EXCEPTION 'Falta el producto de la autorización.' USING ERRCODE = '22023';
    END IF;

    IF p_action = 'DISCOUNT' THEN
        v_discount := NULLIF(p_details->>'discount_percent', '')::NUMERIC(5,2);
        IF v_discount IS NULL OR v_discount <= 0 OR v_discount > 100 THEN
            RAISE EXCEPTION 'El porcentaje de descuento no es válido.' USING ERRCODE = '22023';
        END IF;
    END IF;

    -- El turno de caja debe estar abierto, ser de la empresa y del cajero (salvo administrador).
    SELECT cs.id, cs.user_id, cs.status, cr.location_id, l.company_id
    INTO v_session
    FROM public.cash_sessions cs
    JOIN public.cash_registers cr ON cr.id = cs.cash_register_id
    JOIN public.locations l ON l.id = cr.location_id
    WHERE cs.id = p_cash_session_id;

    IF v_session.id IS NULL OR v_session.company_id <> v_company_id OR v_session.status <> 'OPEN' THEN
        RAISE EXCEPTION 'No hay un turno de caja abierto para registrar la autorización.' USING ERRCODE = '22023';
    END IF;
    IF v_session.user_id <> v_user_id AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'El turno de caja no pertenece a este usuario.' USING ERRCODE = '42501';
    END IF;

    -- Bloqueo por intentos fallidos recientes
    PERFORM pg_advisory_xact_lock(hashtext('pos_authorization_' || v_user_id::text));
    SELECT COUNT(*) INTO v_failed
    FROM public.pos_authorization_attempts
    WHERE user_id = v_user_id AND success = false AND attempted_at > NOW() - c_window;

    IF v_failed >= c_max_failed THEN
        RETURN jsonb_build_object(
            'success', false,
            'locked', true,
            'message', 'Demasiados códigos errados. Espera 15 minutos o pide ayuda al administrador.'
        );
    END IF;

    SELECT * INTO v_auth
    FROM public.pos_authorization_codes
    WHERE company_id = v_company_id
      AND code = btrim(coalesce(p_code, ''))
      AND status = 'ACTIVE'
      AND expires_at >= NOW()
    FOR UPDATE;

    IF v_auth.id IS NULL THEN
        INSERT INTO public.pos_authorization_attempts (user_id, success) VALUES (v_user_id, false);
        RETURN jsonb_build_object(
            'success', false,
            'locked', false,
            'remaining_attempts', c_max_failed - v_failed - 1,
            'message', 'Código incorrecto, vencido o ya usado.'
        );
    END IF;

    UPDATE public.pos_authorization_codes
    SET status = 'USED',
        used_by = v_user_id,
        used_at = NOW(),
        cash_session_id = p_cash_session_id,
        location_id = v_session.location_id,
        action = p_action,
        product_id = p_product_id,
        discount_percent = v_discount,
        details = coalesce(p_details, '{}'::jsonb)
    WHERE id = v_auth.id;

    INSERT INTO public.pos_authorization_attempts (user_id, success) VALUES (v_user_id, true);

    SELECT coalesce(NULLIF(btrim(full_name), ''), email) INTO v_approver
    FROM public.users WHERE id = v_auth.created_by;

    RETURN jsonb_build_object(
        'success', true,
        'authorization_id', v_auth.id,
        'authorized_by', coalesce(v_approver, 'Administrador')
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. Reembolsos de devoluciones del POS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_return_refunds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    return_id UUID NOT NULL REFERENCES public.returns(id) ON DELETE RESTRICT,
    sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
    credit_note_id UUID REFERENCES public.electronic_invoices(id) ON DELETE SET NULL,
    method TEXT NOT NULL CHECK (method IN ('CASH', 'CARD', 'BANK_TRANSFER')),
    amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL CHECK (status IN ('PAID', 'PENDING')),
    bank_account_id UUID REFERENCES public.bank_accounts(id) ON DELETE SET NULL,
    reference TEXT,
    cash_session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
    cash_movement_id UUID REFERENCES public.cash_movements(id) ON DELETE SET NULL,
    authorization_id UUID REFERENCES public.pos_authorization_codes(id) ON DELETE SET NULL,
    created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (return_id, method)
);
CREATE INDEX IF NOT EXISTS idx_pos_return_refunds_sale ON public.pos_return_refunds (sale_id);
CREATE INDEX IF NOT EXISTS idx_pos_return_refunds_pending ON public.pos_return_refunds (company_id) WHERE status = 'PENDING';

COMMENT ON TABLE public.pos_return_refunds IS
    'Reembolsos de devoluciones hechas en el POS (efectivo de caja, reverso Redeban o transferencia pendiente).';

ALTER TABLE public.pos_return_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pos_return_refunds FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 3. Reembolso (solo servidor de confianza: la ruta del POS valida usuario, venta y código)
-- ------------------------------------------------------------------------------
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
    IF v_sale.id IS NULL OR v_sale.cash_session_id IS NULL THEN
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
            IF v_session.id IS NULL OR v_session.status <> 'OPEN' OR v_session.user_id IS DISTINCT FROM p_user_id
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

-- ------------------------------------------------------------------------------
-- 4. Lo ya devuelto de una venta (para la pantalla de devolución del POS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pos_returned_quantities(p_sale_id UUID)
RETURNS TABLE (product_id UUID, returned_quantity NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT ri.product_id, SUM(ri.quantity)
    FROM public.return_items ri
    JOIN public.returns r ON r.id = ri.return_id
    JOIN public.sales s ON s.id = r.source_document_id
    WHERE r.source_document_id = p_sale_id
      AND r.return_type = 'CUSTOMER_RETURN'
      AND r.status <> 'CANCELLED'
      AND s.company_id = public.get_auth_company_id()
    GROUP BY ri.product_id;
$$;

REVOKE ALL ON FUNCTION public.fn_pos_use_authorization_code(TEXT, TEXT, UUID, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_pos_use_authorization_code(TEXT, TEXT, UUID, UUID, JSONB) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_pos_refund_customer_return(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_pos_refund_customer_return(UUID, UUID, UUID, UUID, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.fn_pos_returned_quantities(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_pos_returned_quantities(UUID) TO authenticated, service_role;

COMMIT;
