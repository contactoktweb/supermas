-- 108: Los roles que facturan en el POS pueden registrar clientes.
-- Al facturar electrónicamente a nombre de un cliente, la cajera necesita crearlo en el momento;
-- sin customers.write la base de datos rechazaba el registro ("row-level security policy").
-- Solo agrega el permiso a los roles de caja; no toca los demás roles.

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('customers.read', 'customers.write')
WHERE r.code IN ('FACTURACION_POS', 'CASHIER', 'ENCARGADA_VENTA', 'POINT_ADMIN')
  AND NOT EXISTS (
      SELECT 1 FROM public.role_permissions rp
      WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

-- Verificación: roles de caja y si ya tienen el permiso
SELECT r.code AS rol,
       EXISTS (
           SELECT 1 FROM public.role_permissions rp
           JOIN public.permissions p ON p.id = rp.permission_id
           WHERE rp.role_id = r.id AND p.code = 'customers.write'
       ) AS puede_registrar_clientes
FROM public.roles r
WHERE r.code IN ('FACTURACION_POS', 'CASHIER', 'ENCARGADA_VENTA', 'POINT_ADMIN')
ORDER BY r.code;
