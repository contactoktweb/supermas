-- ==============================================================================
-- MIGRACIÓN 098: LISTAS DE PRODUCTOS PAGINADAS EN LA BASE DE DATOS
-- SUPER MÁS ERP/POS
-- ==============================================================================
--
-- Problema: Inventario y los catálogos (Super Más y Distribuidora, incluida la tienda pública)
-- traían TODOS los productos y existencias al navegador para filtrar, ordenar y paginar allí.
-- Con miles de productos eso es lento, y Supabase además corta cada consulta en 1000 filas.
--
-- Qué hace: funciones que filtran, ordenan y paginan en PostgreSQL y devuelven solo la página
-- pedida, con el total de registros (total_count) en cada fila.
--   - fn_inventory_stock_page:        Inventario "por bodega" (producto x bodega) y el inventario
--                                     de una bodega.
--   - fn_inventory_consolidated_page: Inventario "consolidado" (un renglón por producto).
--   - fn_catalog_product_page:        ids de productos de los catálogos web, ya filtrados y
--                                     ordenados; la app carga el detalle solo de esa página.
--
-- Reglas: las mismas que usaba la app (ver inventory.repository.ts y los repositorios de catálogo):
--   - Sin fila en stock_levels => existencia 0, mínimo 10 y costo = costo del producto.
--   - Mínimo 0 o vacío se trata como 10; crítico = max(1, redondear(mínimo x 0,3)).
--   - Estado: <=0 AGOTADO; <=crítico CRÍTICO; <=mínimo BAJO; si no DISPONIBLE.
--   - p_threshold_mode = 'WAREHOUSE' (detalle de una bodega, warehouse.repository.ts): mínimo de la
--     sede o, si es 0/vacío, el del producto; crítico = el del producto o piso(mínimo x 0,3).
--   - p_health = 'ATTENTION' trae todo lo que no está DISPONIBLE (bajo, crítico y agotado).
--
-- Seguridad: SECURITY INVOKER, así que respetan el RLS de quien consulta (misma visibilidad que
-- las consultas que reemplazan). Solo lectura. Se puede re-ejecutar.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Inventario por bodega (producto x bodega activa)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_inventory_stock_page(
    p_location_id UUID DEFAULT NULL,
    p_query TEXT DEFAULT NULL,
    p_category TEXT DEFAULT NULL,
    p_brand TEXT DEFAULT NULL,
    p_health TEXT DEFAULT NULL,
    p_has_stock TEXT DEFAULT NULL,
    p_product_ids UUID[] DEFAULT NULL,
    p_sort_field TEXT DEFAULT 'productName',
    p_sort_dir TEXT DEFAULT 'asc',
    p_limit INTEGER DEFAULT 25,
    p_offset INTEGER DEFAULT 0,
    p_threshold_mode TEXT DEFAULT 'INVENTORY'
)
RETURNS TABLE (
    stock_id UUID,
    product_id UUID,
    sku TEXT,
    barcode TEXT,
    product_name TEXT,
    unit_of_measure TEXT,
    primary_image_url TEXT,
    category_name TEXT,
    brand_name TEXT,
    cost_price NUMERIC,
    public_sale_price NUMERIC,
    location_id UUID,
    location_code TEXT,
    location_name TEXT,
    current_stock NUMERIC,
    reserved_quantity NUMERIC,
    min_stock NUMERIC,
    max_stock NUMERIC,
    critical_stock NUMERIC,
    average_cost NUMERIC,
    total_value_at_cost NUMERIC,
    stock_health TEXT,
    last_movement_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_dir TEXT := CASE WHEN lower(coalesce(p_sort_dir, 'asc')) = 'desc' THEN 'DESC' ELSE 'ASC' END;
    v_order TEXT;
    v_q TEXT := NULLIF(btrim(coalesce(p_query, '')), '');
BEGIN
    v_order := CASE p_sort_field
        WHEN 'sku' THEN 'r.sku'
        WHEN 'category' THEN 'r.category_name'
        WHEN 'currentStock' THEN 'r.current_stock'
        WHEN 'totalStock' THEN 'r.current_stock'
        WHEN 'stockHealth' THEN 'r.stock_health'
        WHEN 'totalValueAtCost' THEN 'r.total_value_at_cost'
        WHEN 'lastMovementAt' THEN 'r.last_movement_at'
        WHEN 'locationName' THEN 'r.location_name'
        ELSE 'r.product_name'
    END;

    RETURN QUERY EXECUTE format($q$
        WITH base AS (
            SELECT
                sl.id AS stock_id,
                p.id AS product_id,
                coalesce(p.sku, 'SKU')::TEXT AS sku,
                coalesce(p.barcode, '')::TEXT AS barcode,
                coalesce(p.name, 'Producto')::TEXT AS product_name,
                coalesce(p.unit_of_measure::TEXT, 'UND') AS unit_of_measure,
                p.primary_image_url::TEXT AS primary_image_url,
                coalesce(c.name, 'General')::TEXT AS category_name,
                coalesce(b.name, 'Genérico')::TEXT AS brand_name,
                coalesce(p.cost_price, 0)::NUMERIC AS cost_price,
                coalesce(p.public_sale_price, 0)::NUMERIC AS public_sale_price,
                l.id AS location_id,
                l.code::TEXT AS location_code,
                l.name::TEXT AS location_name,
                coalesce(sl.quantity, 0)::NUMERIC AS current_stock,
                coalesce(sl.reserved_quantity, 0)::NUMERIC AS reserved_quantity,
                CASE WHEN $10 = 'WAREHOUSE'
                     THEN coalesce(NULLIF(sl.min_stock, 0), p.min_stock_threshold, 0)
                     ELSE coalesce(NULLIF(sl.min_stock, 0), 10) END::NUMERIC AS min_stock,
                p.critical_stock_threshold::NUMERIC AS product_critical,
                sl.max_stock::NUMERIC AS max_stock,
                CASE WHEN sl.id IS NULL THEN coalesce(p.cost_price, 0) ELSE coalesce(sl.average_cost, 0) END::NUMERIC AS average_cost,
                sl.last_movement_at,
                sl.updated_at
            FROM public.products p
            CROSS JOIN public.locations l
            LEFT JOIN public.stock_levels sl ON sl.product_id = p.id AND sl.location_id = l.id
            LEFT JOIN public.categories c ON c.id = p.category_id
            LEFT JOIN public.brands b ON b.id = p.brand_id
            WHERE p.is_active = true
              AND l.status = 'ACTIVE'
              AND l.company_id = p.company_id
              AND ($1::UUID IS NULL OR l.id = $1)
              AND ($7::UUID[] IS NULL OR p.id = ANY($7))
              AND ($2::TEXT IS NULL OR p.name ILIKE '%%' || $2 || '%%' OR p.sku ILIKE '%%' || $2 || '%%' OR p.barcode ILIKE '%%' || $2 || '%%')
              AND ($3::TEXT IS NULL OR coalesce(c.name, 'General') = $3)
              AND ($4::TEXT IS NULL OR coalesce(b.name, 'Genérico') = $4)
        ),
        calc AS (
            SELECT base.*,
                   CASE WHEN $10 = 'WAREHOUSE'
                        THEN coalesce(base.product_critical, floor(base.min_stock * 0.3))
                        ELSE greatest(1, round(base.min_stock * 0.3)) END::NUMERIC AS critical_stock,
                   base.current_stock * base.average_cost AS total_value_at_cost
            FROM base
        ),
        r AS (
            SELECT calc.*,
                   CASE
                       WHEN calc.current_stock <= 0 AND ($10 <> 'WAREHOUSE' OR calc.current_stock = 0) THEN 'OUT_OF_STOCK'
                       WHEN calc.current_stock <= calc.critical_stock THEN 'CRITICAL'
                       WHEN calc.current_stock <= calc.min_stock THEN 'LOW_STOCK'
                       ELSE 'AVAILABLE'
                   END::TEXT AS stock_health
            FROM calc
        ),
        f AS (
            SELECT r.* FROM r
            WHERE ($5::TEXT IS NULL
                   OR ($5 = 'ATTENTION' AND r.stock_health <> 'AVAILABLE')
                   OR r.stock_health = $5)
              AND ($6::TEXT IS NULL
                   OR ($6 = 'WITH_STOCK' AND r.current_stock > 0)
                   OR ($6 = 'ZERO_STOCK' AND r.current_stock = 0))
        )
        SELECT r.stock_id, r.product_id, r.sku, r.barcode, r.product_name, r.unit_of_measure,
               r.primary_image_url, r.category_name, r.brand_name, r.cost_price, r.public_sale_price,
               r.location_id, r.location_code, r.location_name,
               r.current_stock, r.reserved_quantity, r.min_stock, r.max_stock, r.critical_stock,
               r.average_cost, r.total_value_at_cost, r.stock_health, r.last_movement_at, r.updated_at,
               count(*) OVER () AS total_count
        FROM f r
        ORDER BY %s %s NULLS LAST, r.product_name ASC, r.product_id ASC, r.location_name ASC
        LIMIT $8 OFFSET $9
    $q$, v_order, v_dir)
    USING p_location_id, v_q, NULLIF(p_category, 'ALL'), NULLIF(p_brand, 'ALL'),
          NULLIF(p_health, 'ALL'), NULLIF(p_has_stock, 'ALL'), p_product_ids,
          greatest(coalesce(p_limit, 25), 0), greatest(coalesce(p_offset, 0), 0),
          upper(coalesce(p_threshold_mode, 'INVENTORY'));
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. Inventario consolidado (un renglón por producto, sumando bodegas activas)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_inventory_consolidated_page(
    p_location_id UUID DEFAULT NULL,
    p_query TEXT DEFAULT NULL,
    p_category TEXT DEFAULT NULL,
    p_brand TEXT DEFAULT NULL,
    p_health TEXT DEFAULT NULL,
    p_has_stock TEXT DEFAULT NULL,
    p_sort_field TEXT DEFAULT 'productName',
    p_sort_dir TEXT DEFAULT 'asc',
    p_limit INTEGER DEFAULT 25,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
    product_id UUID,
    sku TEXT,
    barcode TEXT,
    product_name TEXT,
    unit_of_measure TEXT,
    primary_image_url TEXT,
    category_name TEXT,
    brand_name TEXT,
    total_stock NUMERIC,
    total_value_at_cost NUMERIC,
    average_cost NUMERIC,
    overall_health TEXT,
    min_stock_consolidated NUMERIC,
    critical_stock_consolidated NUMERIC,
    locations_count BIGINT,
    location_breakdown JSONB,
    last_movement_at TIMESTAMPTZ,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_dir TEXT := CASE WHEN lower(coalesce(p_sort_dir, 'asc')) = 'desc' THEN 'DESC' ELSE 'ASC' END;
    v_order TEXT;
    v_q TEXT := NULLIF(btrim(coalesce(p_query, '')), '');
BEGIN
    v_order := CASE p_sort_field
        WHEN 'sku' THEN 'g.sku'
        WHEN 'category' THEN 'g.category_name'
        WHEN 'currentStock' THEN 'g.total_stock'
        WHEN 'totalStock' THEN 'g.total_stock'
        WHEN 'stockHealth' THEN 'g.overall_health'
        WHEN 'totalValueAtCost' THEN 'g.total_value_at_cost'
        WHEN 'lastMovementAt' THEN 'g.last_movement_at'
        ELSE 'g.product_name'
    END;

    RETURN QUERY EXECUTE format($q$
        WITH cell AS (
            SELECT
                p.id AS product_id,
                coalesce(p.sku, 'SKU')::TEXT AS sku,
                coalesce(p.barcode, '')::TEXT AS barcode,
                coalesce(p.name, 'Producto')::TEXT AS product_name,
                coalesce(p.unit_of_measure::TEXT, 'UND') AS unit_of_measure,
                p.primary_image_url::TEXT AS primary_image_url,
                coalesce(c.name, 'General')::TEXT AS category_name,
                coalesce(b.name, 'Genérico')::TEXT AS brand_name,
                coalesce(p.cost_price, 0)::NUMERIC AS cost_price,
                l.id AS location_id, l.name::TEXT AS location_name, l.code::TEXT AS location_code,
                coalesce(sl.quantity, 0)::NUMERIC AS stock,
                coalesce(NULLIF(sl.min_stock, 0), 10)::NUMERIC AS min_stock,
                CASE WHEN sl.id IS NULL THEN coalesce(p.cost_price, 0) ELSE coalesce(sl.average_cost, 0) END::NUMERIC AS avg_cost,
                sl.last_movement_at
            FROM public.products p
            CROSS JOIN public.locations l
            LEFT JOIN public.stock_levels sl ON sl.product_id = p.id AND sl.location_id = l.id
            LEFT JOIN public.categories c ON c.id = p.category_id
            LEFT JOIN public.brands b ON b.id = p.brand_id
            WHERE p.is_active = true
              AND l.status = 'ACTIVE'
              AND l.company_id = p.company_id
              AND ($2::TEXT IS NULL OR p.name ILIKE '%%' || $2 || '%%' OR p.sku ILIKE '%%' || $2 || '%%' OR p.barcode ILIKE '%%' || $2 || '%%')
              AND ($3::TEXT IS NULL OR coalesce(c.name, 'General') = $3)
              AND ($4::TEXT IS NULL OR coalesce(b.name, 'Genérico') = $4)
        ),
        cell2 AS (
            SELECT cell.*,
                   greatest(1, round(cell.min_stock * 0.3))::NUMERIC AS critical_stock,
                   cell.stock * cell.avg_cost AS value_at_cost
            FROM cell
        ),
        agg AS (
            SELECT
                product_id, sku, barcode, product_name, unit_of_measure, primary_image_url,
                category_name, brand_name, cost_price,
                sum(stock) AS total_stock,
                sum(value_at_cost) AS total_value_at_cost,
                sum(min_stock) AS min_stock_consolidated,
                sum(critical_stock) AS critical_stock_consolidated,
                count(*) AS locations_count,
                max(last_movement_at) AS last_movement_at,
                bool_or($1::UUID IS NOT NULL AND location_id = $1 AND stock > 0) AS in_location,
                jsonb_agg(jsonb_build_object(
                    'locationId', location_id, 'locationName', location_name, 'locationCode', location_code,
                    'stock', stock, 'minStock', min_stock, 'criticalStock', critical_stock,
                    'health', CASE
                        WHEN stock <= 0 THEN 'OUT_OF_STOCK'
                        WHEN stock <= critical_stock THEN 'CRITICAL'
                        WHEN stock <= min_stock THEN 'LOW_STOCK'
                        ELSE 'AVAILABLE' END,
                    'averageCost', avg_cost, 'valueAtCost', value_at_cost,
                    'lastMovementAt', last_movement_at
                ) ORDER BY location_name) AS location_breakdown
            FROM cell2
            GROUP BY product_id, sku, barcode, product_name, unit_of_measure, primary_image_url,
                     category_name, brand_name, cost_price
        ),
        g AS (
            SELECT agg.*,
                   CASE WHEN agg.total_stock > 0 THEN agg.total_value_at_cost / agg.total_stock ELSE agg.cost_price END AS average_cost,
                   CASE
                       WHEN agg.total_stock <= 0 THEN 'OUT_OF_STOCK'
                       WHEN agg.total_stock <= agg.critical_stock_consolidated THEN 'CRITICAL'
                       WHEN agg.total_stock <= agg.min_stock_consolidated THEN 'LOW_STOCK'
                       ELSE 'AVAILABLE'
                   END::TEXT AS overall_health
            FROM agg
        ),
        f AS (
            SELECT g.* FROM g
            WHERE ($1::UUID IS NULL OR g.in_location)
              AND ($5::TEXT IS NULL OR g.overall_health = $5)
              AND ($6::TEXT IS NULL
                   OR ($6 = 'WITH_STOCK' AND g.total_stock > 0)
                   OR ($6 = 'ZERO_STOCK' AND g.total_stock = 0))
        )
        SELECT g.product_id, g.sku, g.barcode, g.product_name, g.unit_of_measure, g.primary_image_url,
               g.category_name, g.brand_name, g.total_stock, g.total_value_at_cost, g.average_cost,
               g.overall_health, g.min_stock_consolidated, g.critical_stock_consolidated,
               g.locations_count, g.location_breakdown, g.last_movement_at,
               count(*) OVER () AS total_count
        FROM f g
        ORDER BY %s %s NULLS LAST, g.product_name ASC, g.product_id ASC
        LIMIT $7 OFFSET $8
    $q$, v_order, v_dir)
    USING p_location_id, v_q, NULLIF(p_category, 'ALL'), NULLIF(p_brand, 'ALL'),
          NULLIF(p_health, 'ALL'), NULLIF(p_has_stock, 'ALL'),
          greatest(coalesce(p_limit, 25), 0), greatest(coalesce(p_offset, 0), 0);
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. Catálogos web (Super Más / Distribuidora): ids de la página pedida
-- ------------------------------------------------------------------------------
-- p_channel: 'SUPERMAS' o 'DISTRIBUTOR'.
-- Precio: Super Más = public_sale_price; Distribuidora = wholesale_price (o el público si no tiene).
-- Disponibilidad: suma de existencias en bodegas ACTIVAS contra min_stock_threshold (10 si vacío).
-- Compra directa: Super Más = publicado y no agotado; Distribuidora = publicado en ambos y no agotado.
CREATE OR REPLACE FUNCTION public.fn_catalog_product_page(
    p_company_id UUID,
    p_channel TEXT,
    p_supermas_status TEXT DEFAULT NULL,
    p_distributor_status TEXT DEFAULT NULL,
    p_search TEXT DEFAULT NULL,
    p_price_min NUMERIC DEFAULT NULL,
    p_price_max NUMERIC DEFAULT NULL,
    p_category TEXT DEFAULT NULL,
    p_brand TEXT DEFAULT NULL,
    p_availability TEXT DEFAULT NULL,
    p_direct_purchase TEXT DEFAULT NULL,
    p_sort_by TEXT DEFAULT 'name',
    p_sort_dir TEXT DEFAULT 'asc',
    p_limit INTEGER DEFAULT 10,
    p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (product_id UUID, total_count BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_dir TEXT := CASE WHEN lower(coalesce(p_sort_dir, 'asc')) = 'desc' THEN 'DESC' ELSE 'ASC' END;
    v_order TEXT;
    v_q TEXT := NULLIF(btrim(coalesce(p_search, '')), '');
BEGIN
    v_order := CASE p_sort_by
        WHEN 'price' THEN 'x.price'
        WHEN 'sku' THEN 'x.sku'
        WHEN 'category' THEN 'x.category_name'
        WHEN 'brand' THEN 'x.brand_name'
        WHEN 'availability' THEN 'x.availability'
        ELSE 'x.name'
    END;

    RETURN QUERY EXECUTE format($q$
        WITH base AS (
            SELECT
                p.id, p.name::TEXT AS name, p.sku::TEXT AS sku,
                coalesce(c.name, 'General')::TEXT AS category_name,
                coalesce(b.name, 'Genérica')::TEXT AS brand_name,
                CASE WHEN $2 = 'DISTRIBUTOR' THEN coalesce(p.wholesale_price, p.public_sale_price, 0)
                     ELSE coalesce(p.public_sale_price, 0) END::NUMERIC AS price,
                p.is_published_supermas, p.is_published_distributor,
                coalesce(p.min_stock_threshold, 10)::NUMERIC AS min_threshold,
                coalesce((
                    SELECT sum(sl.quantity)
                    FROM public.stock_levels sl
                    JOIN public.locations l ON l.id = sl.location_id
                    WHERE sl.product_id = p.id AND l.status = 'ACTIVE'
                ), 0)::NUMERIC AS total_stock
            FROM public.products p
            LEFT JOIN public.categories c ON c.id = p.category_id
            LEFT JOIN public.brands b ON b.id = p.brand_id
            WHERE p.company_id = $1
              AND p.is_active = true
              AND ($3::TEXT IS NULL OR p.is_published_supermas = ($3 = 'PUBLISHED'))
              AND ($4::TEXT IS NULL OR p.is_published_distributor = ($4 = 'PUBLISHED'))
              AND ($5::TEXT IS NULL OR p.name ILIKE '%%' || $5 || '%%' OR p.sku ILIKE '%%' || $5 || '%%' OR p.barcode ILIKE '%%' || $5 || '%%')
              AND ($6::NUMERIC IS NULL OR p.public_sale_price >= $6)
              AND ($7::NUMERIC IS NULL OR p.public_sale_price <= $7)
        ),
        x AS (
            SELECT base.*,
                   CASE WHEN base.total_stock <= 0 THEN 'OUT_OF_STOCK'
                        WHEN base.total_stock <= base.min_threshold THEN 'LOW_STOCK'
                        ELSE 'AVAILABLE' END::TEXT AS availability
            FROM base
        ),
        f AS (
            SELECT x.* FROM x
            WHERE ($8::TEXT IS NULL OR lower(x.category_name) = lower(btrim($8)))
              AND ($9::TEXT IS NULL OR lower(x.brand_name) = lower(btrim($9)))
              AND ($10::TEXT IS NULL OR x.availability = $10)
              AND ($11::TEXT IS NULL OR (
                    CASE WHEN $2 = 'DISTRIBUTOR'
                         THEN coalesce(x.is_published_distributor, false) AND coalesce(x.is_published_supermas, false) AND x.availability <> 'OUT_OF_STOCK'
                         ELSE coalesce(x.is_published_supermas, false) AND x.availability <> 'OUT_OF_STOCK'
                    END) = ($11 = 'ENABLED'))
        )
        SELECT x.id, count(*) OVER () AS total_count
        FROM f x
        ORDER BY %s %s NULLS LAST, x.name ASC, x.id ASC
        LIMIT $12 OFFSET $13
    $q$, v_order, v_dir)
    USING p_company_id, upper(coalesce(p_channel, 'SUPERMAS')),
          NULLIF(NULLIF(p_supermas_status, 'ALL'), ''), NULLIF(NULLIF(p_distributor_status, 'ALL'), ''),
          v_q, p_price_min, p_price_max,
          NULLIF(NULLIF(p_category, 'ALL'), ''), NULLIF(NULLIF(p_brand, 'ALL'), ''),
          NULLIF(NULLIF(p_availability, 'ALL'), ''), NULLIF(NULLIF(p_direct_purchase, 'ALL'), ''),
          greatest(coalesce(p_limit, 10), 0), greatest(coalesce(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_inventory_stock_page(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID[], TEXT, TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_inventory_consolidated_page(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_catalog_product_page(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_inventory_stock_page(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID[], TEXT, TEXT, INTEGER, INTEGER, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_inventory_consolidated_page(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_catalog_product_page(UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated, service_role;

COMMIT;
