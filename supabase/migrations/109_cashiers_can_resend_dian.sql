-- 109: Los cajeros pueden REENVIAR a la DIAN facturas y notas ya creadas (cuando la DIAN no
-- respondió). Permiso nuevo dian.resend: solo reintenta o consulta el envío de un documento ya
-- numerado; no permite crear facturas, emitir notas crédito ni anular.

INSERT INTO public.permissions (code, module, description)
VALUES ('dian.resend', 'invoices', 'Reenviar a la DIAN facturas y notas ya creadas (reintento)')
ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('dian.resend', 'invoices.read')
WHERE r.code IN ('FACTURACION_POS', 'CASHIER', 'ENCARGADA_VENTA', 'POINT_ADMIN', 'ADMIN', 'SUPERADMIN')
  AND NOT EXISTS (
      SELECT 1 FROM public.role_permissions rp
      WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

-- Verificación
SELECT r.code AS rol,
       EXISTS (
           SELECT 1 FROM public.role_permissions rp
           JOIN public.permissions p ON p.id = rp.permission_id
           WHERE rp.role_id = r.id AND p.code = 'dian.resend'
       ) AS puede_reenviar_dian
FROM public.roles r
WHERE r.code IN ('FACTURACION_POS', 'CASHIER', 'ENCARGADA_VENTA', 'POINT_ADMIN')
ORDER BY r.code;
