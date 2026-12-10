-- ==============================================================================
-- MIGRACIÓN 099: CÓDIGOS DE AUTORIZACIÓN DE UN SOLO USO EN EL POS
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- Regla nueva: en la factura POS, quitar un producto, bajar su cantidad, vaciar el carrito o
-- aplicar un descuento exige un código de autorización que entrega el administrador o el
-- encargado de abrir cajas (permiso pos.opening_key, el mismo de la clave diaria de apertura).
--
--   - pos_authorization_codes: cada código es de 6 dígitos, sirve UNA sola vez y vence a los
--     10 minutos. Al usarse queda el registro: quién lo generó, quién lo usó, en qué caja,
--     la acción (QUITAR / REDUCIR / VACIAR / DESCUENTO), el producto y el detalle
--     (cantidades, valores, porcentaje y motivo).
--   - pos_authorization_attempts: cada intento de uso; 5 códigos errados en 15 minutos
--     bloquean al usuario 15 minutos (evita adivinar el código).
--   - fn_pos_generate_authorization_code(): genera un código (pos.opening_key o administrador).
--   - fn_pos_use_authorization_code(...): valida y consume el código, y guarda el registro.
--     Un código errado NO lanza excepción (devuelve success=false) para que el intento quede.
--   - fn_pos_list_authorizations(...): registro para administradores y encargados.
--   - Trigger en sale_items: una venta POS (con turno de caja) con descuento en una línea
--     exige un código de DESCUENTO usado en esa misma caja, para ese producto y con un
--     porcentaje igual o mayor. Así el descuento no se puede saltar llamando la API directo.
--     Las ventas del módulo Ventas (sin turno de caja) no cambian.
--
-- Las tablas no son accesibles por los clientes: solo por estas funciones SECURITY DEFINER.
-- Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Tablas
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_authorization_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code ~ '^[0-9]{6}$'),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'USED')),
    created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    -- Uso (registro de la autorización)
    used_by UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    used_at TIMESTAMPTZ,
    cash_session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
    location_id UUID REFERENCES public.locations(id) ON DELETE SET NULL,
    action TEXT CHECK (action IN ('REMOVE_ITEM', 'REDUCE_QUANTITY', 'CLEAR_CART', 'DISCOUNT')),
    product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
    discount_percent NUMERIC(5,2),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- Venta en la que se aplicó el descuento autorizado (lo llena el trigger de sale_items)
    sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL
);

-- Un código vigente no se repite dentro de la empresa.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_authorization_codes_active
    ON public.pos_authorization_codes (company_id, code)
    WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_pos_authorization_codes_company_used
    ON public.pos_authorization_codes (company_id, used_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_authorization_codes_discount
    ON public.pos_authorization_codes (cash_session_id, product_id)
    WHERE action = 'DISCOUNT' AND sale_id IS NULL;

COMMENT ON TABLE public.pos_authorization_codes IS
    'Códigos de autorización POS de un solo uso (10 min) y registro de su uso: quitar/reducir/vaciar/descuento. Solo vía funciones SECURITY DEFINER.';

CREATE TABLE IF NOT EXISTS public.pos_authorization_attempts (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    success BOOLEAN NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pos_authorization_attempts_user
    ON public.pos_authorization_attempts (user_id, attempted_at DESC);

COMMENT ON TABLE public.pos_authorization_attempts IS
    'Intentos de uso de códigos de autorización POS; 5 fallos en 15 minutos bloquean 15 minutos.';

ALTER TABLE public.pos_authorization_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_authorization_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pos_authorization_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.pos_authorization_attempts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.pos_authorization_attempts_id_seq FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 2. Generar un código (administrador o encargado de abrir cajas)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pos_generate_authorization_code()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    c_valid_minutes CONSTANT INTEGER := 10;
    v_user_id UUID := auth.uid();
    v_company_id UUID := public.get_auth_company_id();
    v_code TEXT;
    v_expires TIMESTAMPTZ := NOW() + make_interval(mins => c_valid_minutes);
    v_try INTEGER := 0;
BEGIN
    IF v_user_id IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: se requiere un usuario autenticado con empresa asignada.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT (public.has_permission('pos.opening_key') OR public.is_admin()) THEN
        RAISE EXCEPTION 'Solo el administrador o el encargado de abrir cajas puede generar códigos de autorización.'
            USING ERRCODE = '42501';
    END IF;

    -- Los vencidos sin usar ya no sirven; se borran para no ocupar el número.
    DELETE FROM public.pos_authorization_codes
    WHERE company_id = v_company_id AND status = 'ACTIVE' AND expires_at < NOW();

    LOOP
        v_try := v_try + 1;
        v_code := lpad(
            ((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text,
            6, '0'
        );
        BEGIN
            INSERT INTO public.pos_authorization_codes (company_id, code, created_by, expires_at)
            VALUES (v_company_id, v_code, v_user_id, v_expires);
            EXIT;
        EXCEPTION WHEN unique_violation THEN
            IF v_try >= 20 THEN
                RAISE EXCEPTION 'No fue posible generar un código. Intenta de nuevo.';
            END IF;
        END;
    END LOOP;

    RETURN jsonb_build_object('code', v_code, 'expires_at', v_expires, 'valid_minutes', c_valid_minutes);
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. Usar un código (cajero en el POS) y dejar el registro
-- ------------------------------------------------------------------------------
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

    IF p_action IS NULL OR p_action NOT IN ('REMOVE_ITEM', 'REDUCE_QUANTITY', 'CLEAR_CART', 'DISCOUNT') THEN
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
-- 4. Registro de autorizaciones (administrador o encargado)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pos_list_authorizations(
    p_from TIMESTAMPTZ DEFAULT NULL,
    p_to TIMESTAMPTZ DEFAULT NULL,
    p_limit INTEGER DEFAULT 50,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    id UUID,
    used_at TIMESTAMPTZ,
    action TEXT,
    product_id UUID,
    product_name TEXT,
    product_sku TEXT,
    discount_percent NUMERIC,
    details JSONB,
    cashier_name TEXT,
    approver_name TEXT,
    location_name TEXT,
    cash_session_id UUID,
    sale_id UUID,
    sale_number TEXT,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_company_id UUID := public.get_auth_company_id();
BEGIN
    IF auth.uid() IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado.' USING ERRCODE = '42501';
    END IF;
    IF NOT (public.has_permission('pos.opening_key') OR public.is_admin()) THEN
        RAISE EXCEPTION 'No tienes permiso para ver el registro de autorizaciones del POS.' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT a.id, a.used_at, a.action, a.product_id,
           p.name::TEXT, p.sku::TEXT, a.discount_percent, a.details,
           coalesce(NULLIF(btrim(uc.full_name), ''), uc.email)::TEXT,
           coalesce(NULLIF(btrim(ua.full_name), ''), ua.email)::TEXT,
           l.name::TEXT, a.cash_session_id, a.sale_id, s.sale_number::TEXT,
           count(*) OVER ()
    FROM public.pos_authorization_codes a
    LEFT JOIN public.products p ON p.id = a.product_id
    LEFT JOIN public.users uc ON uc.id = a.used_by
    LEFT JOIN public.users ua ON ua.id = a.created_by
    LEFT JOIN public.locations l ON l.id = a.location_id
    LEFT JOIN public.sales s ON s.id = a.sale_id
    WHERE a.company_id = v_company_id
      AND a.status = 'USED'
      AND (p_from IS NULL OR a.used_at >= p_from)
      AND (p_to IS NULL OR a.used_at < p_to)
    ORDER BY a.used_at DESC, a.id
    LIMIT greatest(coalesce(p_limit, 50), 0) OFFSET greatest(coalesce(p_offset, 0), 0);
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. Descuentos de ventas POS: exigir autorización en el servidor
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pos_require_discount_authorization()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_sale RECORD;
    v_auth_id UUID;
BEGIN
    SELECT id, cash_session_id INTO v_sale FROM public.sales WHERE id = NEW.sale_id;

    -- Solo ventas POS (con turno de caja); el módulo Ventas no usa turno.
    IF v_sale.cash_session_id IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT a.id INTO v_auth_id
    FROM public.pos_authorization_codes a
    WHERE a.cash_session_id = v_sale.cash_session_id
      AND a.action = 'DISCOUNT'
      AND a.status = 'USED'
      AND a.sale_id IS NULL
      AND a.product_id = NEW.product_id
      AND a.discount_percent >= NEW.discount_percent
      AND a.used_at > NOW() - INTERVAL '24 hours'
    ORDER BY a.used_at DESC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_auth_id IS NULL THEN
        RAISE EXCEPTION 'El descuento del producto requiere el código de autorización del administrador o encargado de caja.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.pos_authorization_codes SET sale_id = NEW.sale_id WHERE id = v_auth_id;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pos_require_discount_authorization ON public.sale_items;
CREATE TRIGGER trg_pos_require_discount_authorization
    AFTER INSERT ON public.sale_items
    FOR EACH ROW
    WHEN (NEW.discount_percent > 0)
    EXECUTE FUNCTION public.fn_pos_require_discount_authorization();

-- ------------------------------------------------------------------------------
-- 6. Permisos de ejecución
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_pos_generate_authorization_code() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_pos_use_authorization_code(TEXT, TEXT, UUID, UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_pos_list_authorizations(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_pos_require_discount_authorization() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_pos_generate_authorization_code() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_pos_use_authorization_code(TEXT, TEXT, UUID, UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_pos_list_authorizations(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, INTEGER) TO authenticated, service_role;

COMMIT;
