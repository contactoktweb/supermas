-- ==============================================================================
-- MIGRACIÓN 103: TERMINAL REDEBAN POR CAJA
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- Cada caja tiene su propio datáfono Redeban. Se guarda su número de terminal (TER del voucher,
-- p. ej. AEGZZ088) en la caja; el POS lo muestra al cobrar con tarjeta según la caja abierta.
--   - cash_registers.redeban_terminal_id
--   - fn_set_cash_register_terminal(p_register_id, p_terminal_id): administrador o encargado de
--     cajas (pos.opening_key). Una terminal no puede quedar en dos cajas de la empresa.
--     Terminal vacía = quitarla.
-- Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

ALTER TABLE public.cash_registers
    ADD COLUMN IF NOT EXISTS redeban_terminal_id VARCHAR(20);

COMMENT ON COLUMN public.cash_registers.redeban_terminal_id IS
    'Terminal del datáfono Redeban de esta caja (TER del voucher).';

CREATE OR REPLACE FUNCTION public.fn_set_cash_register_terminal(
    p_register_id UUID,
    p_terminal_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_company_id UUID := public.get_auth_company_id();
    v_register RECORD;
    v_terminal TEXT := NULLIF(upper(btrim(coalesce(p_terminal_id, ''))), '');
    v_other TEXT;
BEGIN
    IF v_user_id IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: se requiere un usuario autenticado con empresa asignada.' USING ERRCODE = '42501';
    END IF;
    IF NOT (public.is_admin() OR public.has_permission('pos.opening_key')) THEN
        RAISE EXCEPTION 'Solo el administrador o el encargado de cajas puede asignar el datáfono.' USING ERRCODE = '42501';
    END IF;
    IF v_terminal IS NOT NULL AND v_terminal !~ '^[0-9A-Z]{4,20}$' THEN
        RAISE EXCEPTION 'La terminal debe tener entre 4 y 20 letras o números (como sale en el voucher: TER).' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_register FROM public.cash_registers WHERE id = p_register_id FOR UPDATE;
    IF v_register.id IS NULL OR v_register.company_id <> v_company_id THEN
        RAISE EXCEPTION 'La caja no existe.' USING ERRCODE = 'P0002';
    END IF;

    IF v_terminal IS NOT NULL THEN
        SELECT name INTO v_other FROM public.cash_registers
        WHERE company_id = v_company_id AND id <> p_register_id AND upper(redeban_terminal_id) = v_terminal
        LIMIT 1;
        IF v_other IS NOT NULL THEN
            RAISE EXCEPTION 'La terminal % ya está asignada a la caja "%".', v_terminal, v_other USING ERRCODE = '23505';
        END IF;
    END IF;

    UPDATE public.cash_registers SET redeban_terminal_id = v_terminal WHERE id = p_register_id;

    INSERT INTO public.audit_logs (company_id, user_id, user_name, action, module, entity_name, entity_id, location_id, previous_value, new_value, created_at)
    SELECT v_company_id, v_user_id, coalesce(u.full_name, 'Administrador'), 'CASH_REGISTER_TERMINAL_SET', 'CASH',
           'cash_registers', p_register_id, v_register.location_id,
           jsonb_build_object('redeban_terminal_id', v_register.redeban_terminal_id),
           jsonb_build_object('redeban_terminal_id', v_terminal), NOW()
    FROM public.users u WHERE u.id = v_user_id;

    RETURN jsonb_build_object('success', true, 'register_id', p_register_id, 'redeban_terminal_id', v_terminal);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_set_cash_register_terminal(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_set_cash_register_terminal(UUID, TEXT) TO authenticated, service_role;

COMMIT;
