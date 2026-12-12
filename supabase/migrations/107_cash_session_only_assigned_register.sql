-- 107: Los cajeros (no administradores) solo pueden abrir turno en su caja asignada.
-- Si el usuario no tiene caja asignada, solo en cajas de las sedes que tenga asignadas.
-- Los administradores pueden abrir cualquier caja de su empresa.
-- Se redefine fn_open_cash_session (versión 093) agregando esa validación.

CREATE OR REPLACE FUNCTION public.fn_open_cash_session(
    p_cash_register_id UUID,
    p_opening_float NUMERIC DEFAULT 0.00,
    p_notes TEXT DEFAULT NULL,
    p_opening_key TEXT DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_user_id UUID;
    v_company_id UUID;
    v_user_name VARCHAR(150);
    v_register RECORD;
    v_session_id UUID;
    v_active_session_count INTEGER;
    v_user_active_count INTEGER;
    -- 093: clave diaria de apertura
    c_max_failed_attempts CONSTANT INTEGER := 5;
    v_business_date DATE;
    v_expected_key TEXT;
    v_given_key TEXT;
    v_failed_count INTEGER;
    v_key_ok BOOLEAN;
    -- 107: caja asignada / sede del cajero
    v_assigned_register UUID;
    v_assigned_register_name TEXT;
    v_target_location UUID;
    v_target_name TEXT;
BEGIN
    v_user_id := auth.uid();
    v_company_id := public.get_auth_company_id();

    -- 077: la sesión es de un usuario autenticado de una empresa; sin fallback a la empresa de la caja.
    IF v_user_id IS NULL OR v_company_id IS NULL THEN
        RAISE EXCEPTION 'Acceso denegado: se requiere un usuario autenticado con empresa asignada.'
            USING ERRCODE = '42501';
    END IF;

    IF NOT (public.has_permission('pos.cash_register') OR public.is_admin()) THEN
        RAISE EXCEPTION 'No tienes permisos para abrir turnos de caja.'
            USING ERRCODE = '42501';
    END IF;

    -- 107: un cajero (no administrador) solo abre turno en SU caja asignada o, si no tiene
    -- caja asignada, en una caja de una sede que tenga asignada. Se valida antes de la clave
    -- del día para no gastar intentos.
    IF NOT public.is_admin() THEN
        SELECT location_id, name INTO v_target_location, v_target_name
        FROM public.cash_registers
        WHERE id = p_cash_register_id AND company_id = v_company_id;

        IF v_target_location IS NULL THEN
            RAISE EXCEPTION 'La caja registradora especificada no existe.'
                USING ERRCODE = '23503';
        END IF;

        SELECT u.assigned_cash_register_id, cr.name
        INTO v_assigned_register, v_assigned_register_name
        FROM public.users u
        LEFT JOIN public.cash_registers cr ON cr.id = u.assigned_cash_register_id
        WHERE u.id = v_user_id;

        IF v_assigned_register IS NOT NULL AND v_assigned_register <> p_cash_register_id THEN
            RAISE EXCEPTION 'Solo puedes abrir turno en tu caja asignada (%). Pide al administrador que cambie tu caja en Usuarios.',
                COALESCE(v_assigned_register_name, 'otra caja')
                USING ERRCODE = '42501';
        END IF;

        IF v_assigned_register IS NULL AND NOT EXISTS (
            SELECT 1 FROM public.user_locations ul
            WHERE ul.user_id = v_user_id AND ul.location_id = v_target_location
        ) THEN
            RAISE EXCEPTION 'La caja "%" es de una sede que no tienes asignada. Pide al administrador que te asigne la caja en Usuarios.',
                v_target_name
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF p_opening_float < 0 THEN
        RAISE EXCEPTION 'La base inicial de apertura no puede ser negativa.'
            USING ERRCODE = '42200';
    END IF;

    SELECT full_name INTO v_user_name FROM public.users WHERE id = v_user_id;
    IF v_user_name IS NULL OR TRIM(v_user_name) = '' THEN
        v_user_name := 'Cajero';
    END IF;

    -- 093: validar la clave del día (aplica a todos, administradores incluidos).
    -- Un fallo devuelve success=false en lugar de lanzar excepción para que el intento quede registrado.
    v_business_date := public.fn_cash_opening_key_business_date();
    PERFORM pg_advisory_xact_lock(hashtext('cash_opening_key_' || v_user_id::text));

    SELECT failed_count INTO v_failed_count
    FROM public.cash_opening_key_attempts
    WHERE user_id = v_user_id AND business_date = v_business_date;

    IF COALESCE(v_failed_count, 0) >= c_max_failed_attempts THEN
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'OPENING_KEY_LOCKED',
            'message', 'Su usuario quedó bloqueado por hoy para abrir caja tras 5 intentos fallidos con la clave. Comuníquese con el administrador.'
        );
    END IF;

    -- La clave del día existe siempre (aunque nadie la haya consultado aún), así un intento
    -- antes de que el administrador la mire falla como cualquier clave errada.
    v_expected_key := public.fn_cash_opening_key_ensure_internal(v_company_id, NULL);

    v_given_key := NULLIF(btrim(COALESCE(p_opening_key, '')), '');
    -- Se comparan resúmenes SHA-256 de igual longitud para no filtrar por tiempo cuántos dígitos coinciden.
    v_key_ok := v_expected_key IS NOT NULL
        AND v_given_key IS NOT NULL
        AND extensions.digest(v_given_key, 'sha256') = extensions.digest(v_expected_key, 'sha256');

    IF NOT v_key_ok THEN
        INSERT INTO public.cash_opening_key_attempts (user_id, business_date, failed_count, last_failed_at)
        VALUES (v_user_id, v_business_date, 1, NOW())
        ON CONFLICT (user_id, business_date) DO UPDATE
        SET failed_count = public.cash_opening_key_attempts.failed_count + 1,
            last_failed_at = NOW()
        RETURNING failed_count INTO v_failed_count;

        INSERT INTO public.audit_logs (
            company_id, user_id, user_name, action, module, entity_name, entity_id, new_value, created_at
        ) VALUES (
            v_company_id,
            v_user_id,
            v_user_name,
            'CASH_OPENING_KEY_FAILED',
            'CASH',
            'cash_registers',
            p_cash_register_id,
            jsonb_build_object('failed_attempts_today', v_failed_count),
            NOW()
        );

        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'INVALID_OPENING_KEY',
            'message', 'La clave de apertura no es válida. Pídasela al administrador.'
        );
    END IF;

    -- Bloqueo pesimista de la caja
    PERFORM pg_advisory_xact_lock(hashtext('cash_register_' || p_cash_register_id::text));

    SELECT id, company_id, location_id, code, name, current_status
    INTO v_register
    FROM public.cash_registers
    WHERE id = p_cash_register_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La caja registradora especificada no existe.'
            USING ERRCODE = '23503';
    END IF;

    IF v_register.company_id != v_company_id THEN
        RAISE EXCEPTION 'La caja pertenece a otra empresa.'
            USING ERRCODE = '42501';
    END IF;

    -- Validar que la caja no tenga ya una sesión abierta
    SELECT COUNT(*) INTO v_active_session_count
    FROM public.cash_sessions
    WHERE cash_register_id = p_cash_register_id AND status = 'OPEN';

    IF v_active_session_count > 0 THEN
        RAISE EXCEPTION 'La caja registradora "%" ya tiene una sesión abierta activa.', v_register.name
            USING ERRCODE = '42200';
    END IF;

    -- Validar que el usuario no tenga ya una sesión abierta en esta empresa
    SELECT COUNT(*) INTO v_user_active_count
    FROM public.cash_sessions
    WHERE user_id = v_user_id AND company_id = v_company_id AND status = 'OPEN';

    IF v_user_active_count > 0 THEN
        RAISE EXCEPTION 'El cajero ya tiene un turno de caja abierto en el sistema.'
            USING ERRCODE = '42200';
    END IF;

    v_session_id := gen_random_uuid();

    -- 1. Crear sesión de caja
    INSERT INTO public.cash_sessions (
        id,
        company_id,
        location_id,
        cash_register_id,
        user_id,
        opening_time,
        opening_float,
        expected_cash_amount,
        counted_cash_amount,
        difference_amount,
        status,
        supervisor_notes,
        created_at
    ) VALUES (
        v_session_id,
        v_company_id,
        v_register.location_id,
        p_cash_register_id,
        v_user_id,
        NOW(),
        p_opening_float,
        p_opening_float,
        NULL,
        NULL,
        'OPEN',
        p_notes,
        NOW()
    );

    -- 2. Actualizar estado de la caja registradora
    UPDATE public.cash_registers
    SET current_status = 'OPEN'
    WHERE id = p_cash_register_id;

    -- 3. Movimiento inicial si base > 0
    IF p_opening_float > 0 THEN
        INSERT INTO public.cash_movements (
            id,
            company_id,
            session_id,
            type,
            amount,
            reason,
            authorized_by_user_id,
            created_at
        ) VALUES (
            gen_random_uuid(),
            v_company_id,
            v_session_id,
            'OPENING_FLOAT',
            p_opening_float,
            'Base inicial de apertura de caja ' || v_register.code,
            v_user_id,
            NOW()
        );
    END IF;

    -- 4. Auditoría
    INSERT INTO public.audit_logs (
        company_id,
        user_id,
        user_name,
        action,
        module,
        entity_name,
        entity_id,
        location_id,
        new_value,
        created_at
    ) VALUES (
        v_company_id,
        v_user_id,
        v_user_name,
        'CASH_SESSION_OPENED',
        'CASH',
        'cash_sessions',
        v_session_id,
        v_register.location_id,
        jsonb_build_object(
            'session_id', v_session_id,
            'cash_register_id', p_cash_register_id,
            'cash_register_code', v_register.code,
            'cash_register_name', v_register.name,
            'opening_float', p_opening_float,
            'notes', p_notes,
            'opening_key_verified', true
        ),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', true,
        'session_id', v_session_id,
        'cash_register_id', p_cash_register_id,
        'cash_register_code', v_register.code,
        'opening_float', p_opening_float,
        'opening_time', NOW(),
        'status', 'OPEN'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_open_cash_session(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_open_cash_session(UUID, NUMERIC, TEXT, TEXT) TO authenticated, service_role;
