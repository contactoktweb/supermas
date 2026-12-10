/**
 * Página de un catálogo web (Super Más o Distribuidora) filtrada, ordenada y paginada en
 * PostgreSQL con fn_catalog_product_page (migración 098). Devuelve solo los ids de la página
 * y el total de productos que cumplen los filtros; el detalle se consulta aparte por ids.
 */
export interface CatalogPageArgs {
  companyId: string
  channel: 'SUPERMAS' | 'DISTRIBUTOR'
  supermasStatus?: string | null
  distributorStatus?: string | null
  search?: string | null
  priceMin?: number | null
  priceMax?: number | null
  category?: string | null
  brand?: string | null
  availability?: string | null
  directPurchase?: string | null
  sortBy?: string | null
  sortOrder?: string | null
  page: number
  pageSize: number
}

export async function fetchCatalogPageIds(
  client: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: any }> },
  args: CatalogPageArgs
): Promise<{ ids: string[]; total: number }> {
  const params = {
    p_company_id: args.companyId,
    p_channel: args.channel,
    p_supermas_status: args.supermasStatus ?? null,
    p_distributor_status: args.distributorStatus ?? null,
    p_search: args.search?.trim() || null,
    p_price_min: typeof args.priceMin === 'number' ? args.priceMin : null,
    p_price_max: typeof args.priceMax === 'number' ? args.priceMax : null,
    p_category: args.category ?? null,
    p_brand: args.brand ?? null,
    p_availability: args.availability ?? null,
    p_direct_purchase: args.directPurchase ?? null,
    p_sort_by: args.sortBy || 'name',
    p_sort_dir: args.sortOrder === 'desc' ? 'desc' : 'asc',
  }
  const { data, error } = await client.rpc('fn_catalog_product_page', {
    ...params,
    p_limit: args.pageSize,
    p_offset: (args.page - 1) * args.pageSize,
  })
  if (error) throw new Error(`Error al consultar catálogo: ${error.message}`)
  const rows = (data as Array<{ product_id: string; total_count: number }>) || []
  if (rows.length > 0) {
    return { ids: rows.map((r) => r.product_id), total: Number(rows[0].total_count || 0) }
  }
  if (args.page <= 1) return { ids: [], total: 0 }
  // Página fuera de rango: solo el total.
  const { data: first } = await client.rpc('fn_catalog_product_page', { ...params, p_limit: 1, p_offset: 0 })
  return { ids: [], total: Number((first as any[])?.[0]?.total_count || 0) }
}

/** Ordena filas según la lista de ids (el orden que dio la base de datos). */
export function orderByIds<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const pos = new Map(ids.map((id, i) => [id, i]))
  return [...rows].sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0))
}

/** Parte una lista de ids en bloques (para `.in('id', …)` sin pasar el largo máximo de la URL). */
export function chunkIds(ids: string[], size = 200): string[][] {
  const out: string[][] = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}
