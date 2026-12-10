/**
 * Supabase (PostgREST) entrega como máximo 1000 filas por consulta. Las listas que pueden
 * pasar de ese número (productos, existencias por bodega, etc.) se deben leer por páginas,
 * o lo que sobra se pierde sin ningún error.
 *
 * Uso: pasar una función que arme la consulta COMPLETA (con su orden) y le aplique el rango:
 *   const { data, error } = await fetchAllRows((from, to) =>
 *     supabaseClient.from('products').select('id, name').order('name').order('id').range(from, to)
 *   )
 * El orden debe ser estable (terminar en una columna única como `id`) para no repetir ni
 * saltar filas entre páginas.
 */

export const SUPABASE_PAGE_SIZE = 1000

/** Tope de seguridad: 500 páginas = 500.000 filas. */
const MAX_PAGES = 500

type PageResponse<T> = PromiseLike<{ data: T[] | null; error: any }>

export async function fetchAllRows<T = any>(
  buildPage: (from: number, to: number) => PageResponse<T>,
  pageSize: number = SUPABASE_PAGE_SIZE
): Promise<{ data: T[]; error: any }> {
  const rows: T[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * pageSize
    const { data, error } = await buildPage(from, from + pageSize - 1)
    if (error) return { data: rows, error }
    const batch = data || []
    rows.push(...batch)
    if (batch.length < pageSize) break
  }
  return { data: rows, error: null }
}
