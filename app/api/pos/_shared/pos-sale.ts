/**
 * Utilidades de servidor para las rutas /api/pos.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * ¿La venta se hizo en el POS?
 * Las ventas en efectivo llevan turno de caja, pero el POS también cobra con transferencia o tarjeta
 * sin caja abierta: esas quedan sin turno. Toda venta del POS deja en auditoría el registro
 * "SALE_CREATED" del módulo POS (fn_execute_pos_sale), que se usa como respaldo.
 */
export async function isPosSale(
  admin: SupabaseClient<any, 'public', any>,
  sale: { id: string; cash_session_id: string | null }
): Promise<boolean> {
  if (sale.cash_session_id) return true
  const { data } = await admin
    .from('audit_logs')
    .select('id')
    .eq('entity_name', 'sales')
    .eq('entity_id', sale.id)
    .eq('module', 'POS')
    .eq('action', 'SALE_CREATED')
    .limit(1)
  return Boolean(data && data.length > 0)
}
