-- 111: El descuento a toda la factura también cubre los productos que se agregan DESPUÉS de
-- autorizarlo. La autorización con details.scope = 'INVOICE' vale para todas las líneas de la
-- misma venta (hasta el % autorizado), estén o no en details.product_ids (reemplaza la 110).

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

    -- 1. Descuento de un producto (código por producto, como antes)
    SELECT a.id INTO v_auth_id
    FROM public.pos_authorization_codes a
    WHERE a.cash_session_id = v_sale.cash_session_id
      AND a.action = 'DISCOUNT'
      AND a.status = 'USED'
      AND a.sale_id IS NULL
      AND a.product_id = NEW.product_id
      AND coalesce(a.details->>'scope', '') <> 'INVOICE'
      AND a.discount_percent >= NEW.discount_percent
      AND a.used_at > NOW() - INTERVAL '24 hours'
    ORDER BY a.used_at DESC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    -- 2. Descuento a toda la factura: una autorización cubre todas las líneas de la misma venta
    IF v_auth_id IS NULL THEN
        SELECT a.id INTO v_auth_id
        FROM public.pos_authorization_codes a
        WHERE a.cash_session_id = v_sale.cash_session_id
          AND a.action = 'DISCOUNT'
          AND a.status = 'USED'
          AND a.details->>'scope' = 'INVOICE'
          AND (a.sale_id IS NULL OR a.sale_id = NEW.sale_id)
          AND a.discount_percent >= NEW.discount_percent
          AND a.used_at > NOW() - INTERVAL '24 hours'
        ORDER BY (a.sale_id IS NOT NULL) DESC, a.used_at DESC
        LIMIT 1
        FOR UPDATE SKIP LOCKED;
    END IF;

    IF v_auth_id IS NULL THEN
        RAISE EXCEPTION 'El descuento del producto requiere el código de autorización del administrador o encargado de caja.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.pos_authorization_codes SET sale_id = NEW.sale_id WHERE id = v_auth_id;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_pos_require_discount_authorization() FROM PUBLIC, anon, authenticated;
