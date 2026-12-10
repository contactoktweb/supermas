import {
  InventoryStockLevel,
  ConsolidatedProductStock,
  InventoryFilterParams,
  InventoryKPIs,
  StockAdjustmentInput,
  ThresholdUpdateInput,
  StockHealthStatus,
  LocationStockBreakdown,
} from '../types'
import { supabaseClient } from '@/lib/supabase/client'
import { resolveUserCompanyId } from '@/lib/supabase/tenant'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'
import { computeStockHealth } from '@/features/products/utils/stock-health'

export class InventoryRepository {
  /**
   * Determina la salud del stock dinámicamente con base en saldo actual, mínimo y crítico
   */
  public calculateStockHealth(
    current: number,
    min: number,
    critical: number
  ): StockHealthStatus {
    if (current <= 0) return 'OUT_OF_STOCK'
    if (current <= critical) return 'CRITICAL'
    if (current <= min) return 'LOW_STOCK'
    return 'AVAILABLE'
  }

  /**
   * Resuelve el company_id del usuario autenticado actual bajo RLS de forma estricta
   */
  private async resolveCompanyId(): Promise<string> {
    return resolveUserCompanyId(supabaseClient)
  }

  /**
   * Existencias por bodega (producto x bodega activa), paginadas en PostgreSQL
   * (fn_inventory_stock_page, migración 098). Todo producto activo aparece en cada bodega;
   * si no tiene fila en stock_levels se muestra con cantidad 0, sin crear registros.
   * Solo viaja la página pedida; `total` es el número de registros que cumplen los filtros.
   */
  public async getStockLevelsByLocation(
    params: InventoryFilterParams & { productIds?: string[] }
  ): Promise<{ data: InventoryStockLevel[]; total: number }> {
    const pageSize = Math.max(1, params.pageSize || 10)
    const page = Math.max(1, params.page || 1)
    const { rows, total } = await this.callStockPage(params, pageSize, (page - 1) * pageSize)
    return { data: rows.map((r) => this.mapStockRow(r)), total }
  }

  /**
   * Todas las existencias que cumplen los filtros (por bloques de 1000). Solo para procesos
   * internos que necesitan la lista completa de una bodega (traslados, conteo físico).
   */
  public async getAllStockLevelsByLocation(
    params: InventoryFilterParams & { productIds?: string[] }
  ): Promise<InventoryStockLevel[]> {
    const { data, error } = await fetchAllRows(async (from, to) => {
      const res = await this.callStockPage(params, to - from + 1, from)
      return { data: res.rows, error: res.error }
    })
    if (error) console.error('Error al consultar existencias completas:', error)
    return data.map((r) => this.mapStockRow(r))
  }

  private async callStockPage(
    params: InventoryFilterParams & { productIds?: string[] },
    limit: number,
    offset: number
  ): Promise<{ rows: any[]; total: number; error: any }> {
    const activeTab = params.tab && params.tab !== 'ALL' ? params.tab : params.stockHealth
    const args = {
      p_location_id: params.locationId && params.locationId !== 'ALL' ? params.locationId : null,
      p_query: params.query?.trim() || null,
      p_category: params.category && params.category !== 'ALL' ? params.category : null,
      p_brand: params.brand && params.brand !== 'ALL' ? params.brand : null,
      p_health: activeTab && activeTab !== 'ALL' ? activeTab : null,
      p_has_stock: params.hasStock && params.hasStock !== 'ALL' ? params.hasStock : null,
      p_product_ids: params.productIds && params.productIds.length > 0 ? params.productIds : null,
      p_sort_field: params.sortField || 'productName',
      p_sort_dir: params.sortDirection === 'desc' ? 'desc' : 'asc',
    }
    const { data, error } = await supabaseClient.rpc('fn_inventory_stock_page', { ...args, p_limit: limit, p_offset: offset })
    if (error) {
      console.error('Error al consultar existencias por bodega:', error)
      return { rows: [], total: 0, error }
    }
    const rows = (data as any[]) || []
    if (rows.length > 0) return { rows, total: Number(rows[0].total_count || 0), error: null }
    // Página fuera de rango: pedir solo el total.
    if (offset === 0) return { rows, total: 0, error: null }
    const { data: first } = await supabaseClient.rpc('fn_inventory_stock_page', { ...args, p_limit: 1, p_offset: 0 })
    return { rows, total: Number((first as any[])?.[0]?.total_count || 0), error: null }
  }

  private mapStockRow(r: any): InventoryStockLevel {
    const minStock = Number(r.min_stock || 0)
    return {
      id: r.stock_id || `stock-virtual-${r.product_id}-${r.location_id}`,
      productId: r.product_id,
      productName: r.product_name,
      sku: r.sku,
      barcode: r.barcode || '',
      category: r.category_name,
      brand: r.brand_name,
      unitOfMeasure: r.unit_of_measure || 'UND',
      imageUrl: r.primary_image_url || undefined,
      locationId: r.location_id,
      locationName: r.location_name,
      locationCode: r.location_code,
      currentStock: Number(r.current_stock || 0),
      minStock,
      criticalStock: Number(r.critical_stock || 0),
      reorderPoint: minStock,
      averageCost: Number(r.average_cost || 0),
      totalValueAtCost: Number(r.total_value_at_cost || 0),
      stockHealth: r.stock_health as StockHealthStatus,
      lastMovementAt: r.last_movement_at || undefined,
    }
  }

  /**
   * Inventario consolidado por producto (suma de bodegas activas), paginado en PostgreSQL
   * (fn_inventory_consolidated_page, migración 098).
   */
  public async getConsolidatedStock(
    params: InventoryFilterParams
  ): Promise<{ data: ConsolidatedProductStock[]; total: number }> {
    const pageSize = Math.max(1, params.pageSize || 10)
    const page = Math.max(1, params.page || 1)
    const activeTab = params.tab && params.tab !== 'ALL' ? params.tab : params.stockHealth
    const args = {
      p_location_id: params.locationId && params.locationId !== 'ALL' ? params.locationId : null,
      p_query: params.query?.trim() || null,
      p_category: params.category && params.category !== 'ALL' ? params.category : null,
      p_brand: params.brand && params.brand !== 'ALL' ? params.brand : null,
      p_health: activeTab && activeTab !== 'ALL' ? activeTab : null,
      p_has_stock: params.hasStock && params.hasStock !== 'ALL' ? params.hasStock : null,
      p_sort_field: params.sortField || 'productName',
      p_sort_dir: params.sortDirection === 'desc' ? 'desc' : 'asc',
    }
    const { data, error } = await supabaseClient.rpc('fn_inventory_consolidated_page', {
      ...args,
      p_limit: pageSize,
      p_offset: (page - 1) * pageSize,
    })
    if (error) {
      console.error('Error al consultar inventario consolidado:', error)
      return { data: [], total: 0 }
    }
    const rows = (data as any[]) || []
    let total = rows.length > 0 ? Number(rows[0].total_count || 0) : 0
    if (rows.length === 0 && page > 1) {
      const { data: first } = await supabaseClient.rpc('fn_inventory_consolidated_page', { ...args, p_limit: 1, p_offset: 0 })
      total = Number((first as any[])?.[0]?.total_count || 0)
    }

    return {
      data: rows.map((r) => ({
        productId: r.product_id,
        productName: r.product_name,
        sku: r.sku,
        barcode: r.barcode || '',
        category: r.category_name,
        brand: r.brand_name,
        unitOfMeasure: r.unit_of_measure || 'UND',
        imageUrl: r.primary_image_url || undefined,
        totalStock: Number(r.total_stock || 0),
        totalValueAtCost: Number(r.total_value_at_cost || 0),
        averageCost: Number(r.average_cost || 0),
        overallHealth: r.overall_health as StockHealthStatus,
        minStockConsolidated: Number(r.min_stock_consolidated || 0),
        criticalStockConsolidated: Number(r.critical_stock_consolidated || 0),
        locationsCount: Number(r.locations_count || 0),
        locationBreakdown: ((r.location_breakdown as any[]) || []).map((l) => ({
          locationId: l.locationId,
          locationName: l.locationName,
          locationCode: l.locationCode,
          stock: Number(l.stock || 0),
          minStock: Number(l.minStock || 0),
          criticalStock: Number(l.criticalStock || 0),
          health: l.health as StockHealthStatus,
          averageCost: Number(l.averageCost || 0),
          valueAtCost: Number(l.valueAtCost || 0),
          lastMovementAt: l.lastMovementAt || undefined,
        })),
        lastMovementAt: r.last_movement_at || undefined,
      })),
      total,
    }
  }

  /**
   * Obtiene los KPIs operacionales reales desde PostgreSQL
   */
  public async getKPIs(): Promise<InventoryKPIs> {
    const [{ data: stockData }, { data: products }] = await Promise.all([
      fetchAllRows((from, to) =>
        supabaseClient.from('stock_levels').select('product_id, quantity, average_cost').order('id', { ascending: true }).range(from, to)
      ),
      fetchAllRows((from, to) =>
        supabaseClient
          .from('products')
          .select('id, min_stock_threshold, critical_stock_threshold')
          .eq('is_active', true)
          .order('id', { ascending: true })
          .range(from, to)
      ),
    ])

    let totalValueAtCost = 0
    let totalUnitsAvailable = 0
    const stockByProduct = new Map<string, number>()

    for (const row of stockData || []) {
      const q = Number(row.quantity || 0)
      totalValueAtCost += q * Number(row.average_cost || 0)
      totalUnitsAvailable += q
      stockByProduct.set(row.product_id, (stockByProduct.get(row.product_id) || 0) + q)
    }

    // Igual que Productos: un producto activo cuenta una vez, con su existencia total y sus umbrales.
    let productsWithStock = 0
    let lowStockCount = 0
    let criticalStockCount = 0
    let outOfStockCount = 0
    for (const product of products || []) {
      const stock = stockByProduct.get(product.id) || 0
      const health = computeStockHealth(
        stock,
        Number(product.critical_stock_threshold ?? 5),
        Number(product.min_stock_threshold ?? 10)
      )
      if (stock > 0) productsWithStock++
      if (health === 'OUT_OF_STOCK') outOfStockCount++
      else if (health === 'CRITICAL') criticalStockCount++
      else if (health === 'LOW_STOCK') lowStockCount++
    }

    return {
      totalValueAtCost,
      totalUnitsAvailable,
      productsWithStock,
      lowStockCount,
      criticalStockCount,
      outOfStockCount,
      isCostRedacted: false,
    }
  }

  /**
   * Realiza un ajuste de stock insertando un movimiento real en public.inventory_movements.
   * REGLA FASE 4: No modifica stock_levels directamente; el trigger process_inventory_movement()
   * actualiza stock_levels de forma transaccional e inmutable.
   */
  public async adjustStock(
    input: StockAdjustmentInput
  ): Promise<{
    previousStock: number
    resultingStock: number
    movementId: string
    movementDoc: string
    updatedItem: InventoryStockLevel
  }> {
    // 1. Obtener saldo previo y costo del producto
    const { data: existingSL } = await supabaseClient
      .from('stock_levels')
      .select('*')
      .eq('product_id', input.productId)
      .eq('location_id', input.locationId)
      .maybeSingle()

    const { data: prodData } = await supabaseClient
      .from('products')
      .select('id, name, sku, barcode, cost_price, unit_of_measure, categories(name), brands(name)')
      .eq('id', input.productId)
      .single()

    if (!prodData) {
      throw new Error('El producto seleccionado no existe.')
    }

    const previousStock = existingSL ? Number(existingSL.quantity || 0) : 0
    const unitCost = existingSL ? Number(existingSL.average_cost || 0) : Number(prodData.cost_price || 0)

    if (input.type === 'OUT' && input.quantity > previousStock) {
      throw new Error(
        `No se puede realizar un ajuste de salida de ${input.quantity} unidades porque el saldo actual en esta bodega es de ${previousStock} unidades.`
      )
    }

    const resultingStock = input.type === 'IN' ? previousStock + input.quantity : previousStock - input.quantity
    const companyId = await this.resolveCompanyId()

    const { data: authUser } = await supabaseClient.auth.getUser()
    const userId = input.responsibleUserId || authUser.user?.id || null

    const docRef = `AJ-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`

    // 2. Insertar movimiento inmutable en Kardex (inventory_movements)
    const { data: movRow, error: movError } = await supabaseClient
      .from('inventory_movements')
      .insert({
        company_id: companyId,
        product_id: input.productId,
        location_id: input.locationId,
        movement_type: input.type === 'IN' ? 'POSITIVE_ADJUSTMENT' : 'NEGATIVE_ADJUSTMENT',
        quantity_in: input.type === 'IN' ? input.quantity : 0,
        quantity_out: input.type === 'OUT' ? input.quantity : 0,
        previous_stock: previousStock,
        new_stock: resultingStock,
        unit_cost: unitCost,
        total_cost: input.quantity * unitCost,
        document_type: 'ADJUSTMENT',
        document_reference: docRef,
        reason: `${input.reason}${input.notes ? ` — ${input.notes}` : ''}`,
        user_id: userId,
      })
      .select()
      .single()

    if (movError) {
      console.error('Error insertando movimiento de inventario:', movError)
      throw new Error(`Error al registrar ajuste de inventario: ${movError.message}`)
    }

    // 3. El trigger process_inventory_movement() ya actualizó public.stock_levels.
    // Consultamos la fila resultante actualizada de la base de datos
    const { data: updatedSL } = await supabaseClient
      .from('stock_levels')
      .select('*')
      .eq('product_id', input.productId)
      .eq('location_id', input.locationId)
      .maybeSingle()

    const finalStock = updatedSL ? Number(updatedSL.quantity || 0) : resultingStock
    const finalCost = updatedSL ? Number(updatedSL.average_cost || 0) : unitCost
    const minStock = updatedSL ? Number(updatedSL.min_stock || 10) : 10
    const critStock = Math.max(1, Math.round(minStock * 0.3))
    const health = this.calculateStockHealth(finalStock, minStock, critStock)

    const updatedItem: InventoryStockLevel = {
      id: updatedSL?.id || `stock-virtual-${input.productId}-${input.locationId}`,
      productId: input.productId,
      productName: prodData.name || 'Producto',
      sku: prodData.sku || 'SKU',
      barcode: prodData.barcode || '',
      category: (prodData.categories as any)?.name || 'General',
      brand: (prodData.brands as any)?.name || 'Genérico',
      unitOfMeasure: prodData.unit_of_measure || 'UND',
      locationId: input.locationId,
      locationName: 'Bodega',
      locationCode: 'BOD',
      currentStock: finalStock,
      minStock,
      criticalStock: critStock,
      averageCost: finalCost,
      totalValueAtCost: finalStock * finalCost,
      stockHealth: health,
      lastMovementAt: new Date().toISOString(),
      lastMovementType: input.type === 'IN' ? 'POSITIVE_ADJUSTMENT' : 'NEGATIVE_ADJUSTMENT',
      lastMovementDoc: docRef,
    }

    return {
      previousStock,
      resultingStock: finalStock,
      movementId: movRow.id,
      movementDoc: docRef,
      updatedItem,
    }
  }

  /**
   * Actualiza los umbrales de stock en public.stock_levels
   */
  public async updateThresholds(
    input: ThresholdUpdateInput
  ): Promise<InventoryStockLevel> {
    const { data, error } = await supabaseClient
      .from('stock_levels')
      .update({
        min_stock: input.minStock,
        updated_at: new Date().toISOString(),
      })
      .eq('product_id', input.productId)
      .eq('location_id', input.locationId)
      .select()
      .maybeSingle()

    if (error) {
      console.error('Error al actualizar umbrales de stock:', error)
      throw new Error(`Error al actualizar umbrales: ${error.message}`)
    }

    const { data: prodData } = await supabaseClient
      .from('products')
      .select('name, sku, barcode, cost_price, unit_of_measure, categories(name), brands(name)')
      .eq('id', input.productId)
      .single()

    const currentStock = data ? Number(data.quantity || 0) : 0
    const critStock = Math.max(1, Math.round(input.minStock * 0.3))
    const health = this.calculateStockHealth(currentStock, input.minStock, critStock)
    const cost = data ? Number(data.average_cost || 0) : Number(prodData?.cost_price || 0)

    return {
      id: data?.id || `sl-${input.productId}-${input.locationId}`,
      productId: input.productId,
      productName: prodData?.name || 'Producto',
      sku: prodData?.sku || 'SKU',
      barcode: prodData?.barcode || '',
      category: (prodData?.categories as any)?.name || 'General',
      brand: (prodData?.brands as any)?.name || 'Genérico',
      unitOfMeasure: prodData?.unit_of_measure || 'UND',
      locationId: input.locationId,
      locationName: 'Bodega',
      locationCode: 'BOD',
      currentStock,
      minStock: input.minStock,
      criticalStock: critStock,
      averageCost: cost,
      totalValueAtCost: currentStock * cost,
      stockHealth: health,
    }
  }
}

export const inventoryRepository = new InventoryRepository()
