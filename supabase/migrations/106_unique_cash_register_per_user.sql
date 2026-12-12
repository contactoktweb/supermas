-- ==============================================================================
-- MIGRACIÓN 106: UNA CAJA POR USUARIO
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- Cada cajera tiene su caja asignada (users.assigned_cash_register_id) y una caja no puede quedar
-- asignada a dos usuarios activos. La ruta /api/users ya lo valida; este trigger lo garantiza en la
-- base de datos (también al reactivar un usuario cuya caja ya tomó otra persona).
--
-- No modifica asignaciones existentes: si hoy hay cajas repetidas, siguen así hasta que se edite
-- alguno de esos usuarios (la consulta del final las lista).
-- Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_users_unique_cash_register()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_other TEXT;
    v_register TEXT;
BEGIN
    IF NEW.assigned_cash_register_id IS NULL OR NOT COALESCE(NEW.is_active, false) THEN
        RETURN NEW;
    END IF;

    SELECT u.full_name INTO v_other
    FROM public.users u
    WHERE u.assigned_cash_register_id = NEW.assigned_cash_register_id
      AND u.id <> NEW.id
      AND u.is_active
    LIMIT 1;

    IF v_other IS NOT NULL THEN
        SELECT name INTO v_register FROM public.cash_registers WHERE id = NEW.assigned_cash_register_id;
        RAISE EXCEPTION 'La caja % ya está asignada a %. Elige otra caja o quítasela primero.',
            COALESCE(v_register, ''), COALESCE(v_other, 'otro usuario')
            USING ERRCODE = '23505';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_unique_cash_register ON public.users;
CREATE TRIGGER trg_users_unique_cash_register
    BEFORE INSERT OR UPDATE OF assigned_cash_register_id, is_active ON public.users
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_users_unique_cash_register();

REVOKE ALL ON FUNCTION public.fn_users_unique_cash_register() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Cajas que hoy están asignadas a más de un usuario activo (si sale vacío, todo está bien).
SELECT cr.name AS caja, string_agg(u.full_name, ', ') AS usuarios
FROM public.users u
JOIN public.cash_registers cr ON cr.id = u.assigned_cash_register_id
WHERE u.is_active
GROUP BY cr.name
HAVING COUNT(*) > 1;
