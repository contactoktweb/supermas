/**
 * SUPER MÁS ERP/POS — Repositorio de Productos (ProductRepository)
 *
 * Conectado directamente a public.products en Supabase/PostgreSQL.
 * Respeta Row Level Security (RLS) y aislamiento multiempresa por company_id.
 * No inserta directamente en audit_logs (PostgreSQL lo audita automáticamente vía trigger 029).
 */

import { supabaseClient } from '@/lib/supabase/client'
import { resolveUserCompanyId } from '@/lib/supabase/tenant'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'
import {
  Product,
  ProductFilterParams,
  GlobalProductsStats,
  PaginatedProductsResponse,
  CreateProductInput,
  UpdateProductInput,
  TaxRateConfig,
  ProductMovementSummary,
  WarehouseStockDetail,
  PriceTier,
  ProductPrice,
  PriceChangeRequest,
  PriceChangeRequestFilters,
  PriceChangeStatus,
  PriceChangeInput,
  PriceChangeSubmissionResult,
  CreatedProduct,
} from '../types'
import {
  PostingAccountOption,
  PucAccountRow,
  isInventoryAccountCode,
  selectPostingAccounts,
} from '@/features/accounting/utils/posting-accounts'
import { computeStockHealth } from '../utils/stock-health'

const PRODUCT_IMAGES_BUCKET = 'products'
const PRODUCT_IMAGE_EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/**
 * Si la imagen llega embebida (data URL desde el formulario), la sube al almacenamiento
 * de productos y devuelve su dirección pública. Así la foto no viaja en cada consulta de productos.
 */
async function storeProductImage(image: string | null | undefined, companyId: string): Promise<string | null> {
  const value = image?.trim()
  if (!value) return null
  const match = /^data:([^;]+);base64,([\s\S]*)$/.exec(value)
  if (!match) return value

  const extension = PRODUCT_IMAGE_EXTENSIONS[match[1]]
  if (!extension) throw new Error('Formato de imagen no permitido. Use una foto JPG, PNG o WEBP.')
  const bytes = Uint8Array.from(atob(match[2]), (ch) => ch.charCodeAt(0))
  const path = `${companyId}/${crypto.randomUUID()}.${extension}`
  const { error } = await supabaseClient.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .upload(path, bytes, { contentType: match[1], cacheControl: '31536000' })
  if (error) throw new Error(`No se pudo guardar la foto del producto: ${error.message}`)
  return supabaseClient.storage.from(PRODUCT_IMAGES_BUCKET).getPublicUrl(path).data.publicUrl
}

function mapDbToDomain(row: any): Product {
  const categoryRel = row.categories || row.category || null
  const brandRel = row.brands || row.brand || null
  const accountRel = row.accounting_accounts || row.accounting_account || null

  const costPrice = Number(row.cost_price ?? 0)
  const publicSalePrice = Number(row.public_sale_price ?? 0)
  const wholesalePrice = Number(row.wholesale_price ?? 0)
  const isTaxExempt = Boolean(row.is_tax_exempt)
  // Un producto exento/excluido no causa IVA aunque la columna conserve el default (19):
  // la tarifa efectiva es 0 para que el formulario y los cálculos no la reactiven.
  const taxRatePercent =
    isTaxExempt || row.iva_treatment === 'EXENTO' || row.iva_treatment === 'EXCLUIDO'
      ? 0
      : Number(row.tax_rate_percent ?? 19)

  // Margen de utilidad: precio de venta menos costo, ambos con IVA incluido
  const profitMarginAmount = publicSalePrice - costPrice
  const profitMarginPercent = publicSalePrice > 0 ? (profitMarginAmount / publicSalePrice) * 100 : 0

  // Existencias calculadas si existen stock_levels unidos
  const minStock = Number(row.min_stock_threshold ?? 10)
  const criticalStock = Number(row.critical_stock_threshold ?? 5)

  const levels: any[] = Array.isArray(row.stock_levels) ? row.stock_levels : []
  const totalStock = levels.reduce((acc, sl) => acc + Number(sl.quantity || 0), 0)
  const warehouseStock: WarehouseStockDetail[] = levels.map((sl) => {
    const qty = Number(sl.quantity || 0)
    const locationMinStock = Number(sl.min_stock ?? minStock)
    const averageCost = Number(sl.average_cost) > 0 ? Number(sl.average_cost) : costPrice
    return {
      locationId: sl.location_id,
      locationName: sl.locations?.name || 'Bodega',
      locationCode: sl.locations?.code || '',
      locationType: sl.locations?.type,
      quantity: qty,
      minStock: locationMinStock,
      criticalStock,
      averageCost,
      inventoryValueAtCost: qty * averageCost,
      stockHealth: computeStockHealth(qty, criticalStock, locationMinStock),
      percentageOfTotalStock: totalStock > 0 ? Number(((qty / totalStock) * 100).toFixed(1)) : 0,
    }
  })

  const stockHealth = computeStockHealth(totalStock, criticalStock, minStock)

  const webAvailability =
    totalStock <= 0 ? 'OUT_OF_STOCK' : totalStock <= 5 ? 'LOW_STOCK' : 'AVAILABLE'

  const description = row.full_description || row.short_description || ''

  const rawPrices = Array.isArray(row.product_prices) ? row.product_prices : []
    let mappedPrices: PriceTier[] = []

    if (rawPrices.length > 0) {
      mappedPrices = rawPrices.map((pp: any) => ({
        id: pp.id,
        name: pp.price_list_name,
        code: pp.price_list_code,
        price: Number(pp.price ?? 0),
        minQuantity: Number(pp.min_quantity ?? 1),
        isDefault: Boolean(pp.is_default),
        isActive: Boolean(pp.is_active),
        startDate: pp.start_date || null,
        endDate: pp.end_date || null,
      }))
    } else {
      mappedPrices = [
        {
          id: 'tier-normal',
          name: 'Precio Normal (Público)',
          code: 'NORMAL',
          price: publicSalePrice,
          minQuantity: 1,
          isDefault: true,
          isActive: true,
        },
        {
          id: 'tier-mayorista',
          name: 'Precio Mayorista',
          code: 'MAYORISTA',
          price: wholesalePrice,
          minQuantity: Number(row.min_wholesale_quantity ?? 6),
          isDefault: false,
          isActive: true,
        },
      ]
    }

    const defaultPriceItem = mappedPrices.find((p) => p.code === 'NORMAL' || p.isDefault)
    const mayoristaPriceItem = mappedPrices.find((p) => p.code === 'MAYORISTA')
    const distributorPriceItem = mappedPrices.find((p) => p.code === 'DISTRIBUIDOR')

    const resolvedNormalPrice = defaultPriceItem?.price ?? publicSalePrice
    const resolvedWholesalePrice = mayoristaPriceItem?.price ?? wholesalePrice
    const resolvedDistributorPrice = distributorPriceItem?.price ?? 0

    return {
      id: row.id,
      companyId: row.company_id,
      categoryId: row.category_id,
      brandId: row.brand_id,

      sku: row.sku,
      barcode: row.barcode || '',
      name: row.name,
      slug: row.slug,
      shortDescription: row.short_description || '',
      fullDescription: row.full_description || '',
      unitOfMeasure: row.unit_of_measure || 'UND',

      costPrice,
      publicSalePrice: resolvedNormalPrice,
      wholesalePrice: resolvedWholesalePrice,
      minWholesaleQuantity: Number(row.min_wholesale_quantity ?? 6),
      taxRatePercent,
      isTaxExempt,

      primaryImageUrl: row.primary_image_url || '',
      secondaryImages: Array.isArray(row.secondary_images) ? row.secondary_images : [],

      minStockThreshold: minStock,
      criticalStockThreshold: criticalStock,

      isActive: Boolean(row.is_active),
      isPublishedSupermas: Boolean(row.is_published_supermas),
      isPublishedDistributor: Boolean(row.is_published_distributor),
      inventoryType: row.inventory_type || 'MERCHANDISE',
      accountingCategoryId: row.accounting_category_id || null,
      accountingAccountId: row.accounting_account_id || row.accounting_category_id || null,
      accountingAccount: accountRel
        ? {
            id: accountRel.id,
            code: accountRel.code,
            name: accountRel.name,
          }
        : null,

      createdAt: row.created_at,
      updatedAt: row.updated_at,

      category: categoryRel
        ? {
            id: categoryRel.id,
            name: categoryRel.name,
            code: categoryRel.code || undefined,
            slug: categoryRel.slug || undefined,
          }
        : null,
      brand: brandRel
        ? {
            id: brandRel.id,
            name: brandRel.name,
            slug: brandRel.slug || undefined,
          }
        : null,
      categoryName: categoryRel?.name || '—',
      brandName: brandRel?.name || '—',

      imageUrl:
        row.primary_image_url ||
        'https://images.unsplash.com/photo-1586201375761-83865001e31c?w=400&auto=format&fit=crop&q=80',
      images: Array.isArray(row.secondary_images) ? row.secondary_images : [],
      description,
      status: row.is_active ? 'ACTIVE' : 'INACTIVE',
      // Tratamiento DIAN: EXENTO y EXCLUIDO se reportan distinto en la factura electrónica.
      // 'IVA_0' = producto al 0 % sin clasificar (no se puede facturar electrónicamente hasta clasificarlo).
      taxProfile:
        row.iva_treatment === 'EXCLUIDO'
          ? 'EXCLUIDO'
          : row.iva_treatment === 'EXENTO'
          ? 'EXENTO'
          : isTaxExempt || taxRatePercent === 0
          ? 'IVA_0'
          : taxRatePercent === 5
          ? 'IVA_5'
          : 'IVA_19',
      vatRatePercent: taxRatePercent,
      isExempt: isTaxExempt,

      prices: mappedPrices,
      normalPrice: resolvedNormalPrice,
      distributorPrice: resolvedDistributorPrice,
      averageCost: costPrice,
      inventoryValueAtCost: totalStock * costPrice,
      profitMarginAmount,
      profitMarginPercent,
      totalStock,
      availableUnits: totalStock,
      stockHealth,
      webSuperMas: Boolean(row.is_published_supermas),
      webDistribuidora: Boolean(row.is_published_distributor),
      webAvailability,
      warehouseStock,
    }
}

/**
 * Tratamiento de IVA para la DIAN a partir del perfil tributario del formulario.
 * GRAVADO: tarifa > 0. EXENTO (Art. 477 E.T.) y EXCLUIDO (Art. 424 E.T.): tarifa 0, se reportan distinto.
 * null: producto al 0 % sin clasificar (la factura electrónica lo bloquea hasta clasificarlo).
 */
export function productIvaTreatment(taxProfile: string | undefined, ratePercent: number): 'GRAVADO' | 'EXENTO' | 'EXCLUIDO' | null {
  if (taxProfile === 'EXENTO') return 'EXENTO'
  if (taxProfile === 'EXCLUIDO') return 'EXCLUIDO'
  // 'IVA_0' es explícitamente "0 % sin clasificar": nunca debe convertirse en GRAVADO
  // aunque llegue una tarifa residual (p. ej. el default 19 de la columna).
  if (taxProfile === 'IVA_0') return null
  return ratePercent > 0 ? 'GRAVADO' : null
}

/**
 * Resuelve las columnas tributarias (iva_treatment, tax_rate_percent, is_tax_exempt) de forma coherente.
 * - EXENTO / EXCLUIDO: tarifa 0 e is_tax_exempt = true.
 * - GRAVADO: tarifa indicada e is_tax_exempt = false.
 * - Sin clasificar (null): tarifa 0; is_tax_exempt se conserva (undefined = no modificar).
 */
export function resolveProductIvaColumns(
  taxProfile: string | undefined,
  ratePercent: number,
  isTaxExempt?: boolean
): { iva_treatment: 'GRAVADO' | 'EXENTO' | 'EXCLUIDO' | null; tax_rate_percent: number; is_tax_exempt?: boolean } {
  const treatment = productIvaTreatment(taxProfile, ratePercent)
  if (treatment === 'EXENTO' || treatment === 'EXCLUIDO') {
    return { iva_treatment: treatment, tax_rate_percent: 0, is_tax_exempt: true }
  }
  if (treatment === 'GRAVADO') {
    return { iva_treatment: treatment, tax_rate_percent: ratePercent, is_tax_exempt: false }
  }
  return { iva_treatment: null, tax_rate_percent: 0, is_tax_exempt: isTaxExempt }
}

export class ProductRepository {
  /**
   * Resuelve el company_id del usuario autenticado actual de forma estricta
   */
  async resolveCompanyId(preferredCompanyId?: string): Promise<string> {
    return resolveUserCompanyId(supabaseClient, preferredCompanyId)
  }

  /**
   * Consulta productos bajo RLS en Supabase, aplicando filtros, paginación y ordenamiento.
   */
  async findAll(params: ProductFilterParams = {}): Promise<PaginatedProductsResponse> {
    let query = supabaseClient.from('products').select(
      `
        *,
        categories ( id, name, slug, code ),
        brands ( id, name, slug ),
        accounting_accounts ( id, code, name ),
        stock_levels ( quantity, location_id, min_stock, average_cost, locations ( name, code, type ) ),
        product_prices ( * )
      `,
      { count: 'exact' }
    )

    // 1. Text Search (name, sku, barcode)
    if (params.query && params.query.trim()) {
      const q = params.query.trim().replace(/[%_]/g, '')
      if (q) {
        query = query.or(`name.ilike.%${q}%,sku.ilike.%${q}%,barcode.ilike.%${q}%`)
      }
    }

    // 2. Category Filter (UUID)
    if (params.categoryId && params.categoryId !== 'ALL') {
      query = query.eq('category_id', params.categoryId)
    }

    // 3. Brand Filter (UUID)
    if (params.brandId && params.brandId !== 'ALL') {
      query = query.eq('brand_id', params.brandId)
    }

    // 4. Status Filter
    if (params.status && params.status !== 'ALL') {
      query = query.eq('is_active', params.status === 'ACTIVE')
    }

    // 5. Web Channel Filter
    if (params.webChannel && params.webChannel !== 'ALL') {
      if (params.webChannel === 'SUPER_MAS') {
        query = query.eq('is_published_supermas', true)
      } else if (params.webChannel === 'DISTRIBUIDORA') {
        query = query.eq('is_published_distributor', true)
      } else if (params.webChannel === 'BOTH') {
        query = query.eq('is_published_supermas', true).eq('is_published_distributor', true)
      } else if (params.webChannel === 'NONE') {
        query = query.eq('is_published_supermas', false).eq('is_published_distributor', false)
      }
    }

    // 6. Sorting
    const sortDir = params.sortDirection || 'asc'
    const ascending = sortDir === 'asc'

    switch (params.sortField) {
      case 'sku':
        query = query.order('sku', { ascending })
        break
      case 'averageCost':
        query = query.order('cost_price', { ascending })
        break
      case 'normalPrice':
        query = query.order('public_sale_price', { ascending })
        break
      case 'wholesalePrice':
        query = query.order('wholesale_price', { ascending })
        break
      case 'name':
      default:
        query = query.order('name', { ascending })
        break
    }

    // 7. Pagination
    const page = Math.max(1, params.page || 1)
    const pageSize = Math.max(1, params.pageSize || 10)
    const from = (page - 1) * pageSize
    const to = from + pageSize - 1

    query = query.range(from, to)

    const { data: rows, count, error } = await query

    if (error) {
      console.error('Error listando productos desde Supabase:', error)
      throw new Error(this.translateDbError(error))
    }

    const total = count ?? (rows?.length || 0)
    const totalPages = Math.max(1, Math.ceil(total / pageSize))
    const items = (rows || []).map(mapDbToDomain)

    return {
      items,
      total,
      page,
      pageSize,
      totalPages,
      isCostRedacted: false,
    }
  }

  /**
   * Obtiene un producto por ID con relaciones
   */
  async findById(id: string): Promise<Product | null> {
    const { data: row, error } = await supabaseClient
      .from('products')
      .select(`
        *,
        categories ( id, name, slug, code ),
        brands ( id, name, slug ),
        accounting_accounts ( id, code, name ),
        stock_levels ( quantity, location_id, min_stock, average_cost, locations ( name, code, type ) ),
        product_prices ( * )
      `)
      .eq('id', id)
      .maybeSingle()

    if (error || !row) return null
    return mapDbToDomain(row)
  }

  /**
   * Busca si existe un producto por SKU dentro de la empresa
   */
  async findBySku(sku: string, companyId?: string): Promise<Product | null> {
    const resolvedCompanyId = await this.resolveCompanyId(companyId)
    const { data: row, error } = await supabaseClient
      .from('products')
      .select(`
        *,
        categories ( id, name, slug, code ),
        brands ( id, name, slug ),
        accounting_accounts ( id, code, name ),
        stock_levels ( quantity, location_id, min_stock, average_cost, locations ( name, code, type ) ),
        product_prices ( * )
      `)
      .eq('company_id', resolvedCompanyId)
      .ilike('sku', sku.trim())
      .maybeSingle()

    if (error || !row) return null
    return mapDbToDomain(row)
  }

  /**
   * Busca si existe un producto por código de barras dentro de la empresa
   */
  async findByBarcode(barcode: string, companyId?: string): Promise<Product | null> {
    if (!barcode.trim()) return null
    const resolvedCompanyId = await this.resolveCompanyId(companyId)
    const { data: row, error } = await supabaseClient
      .from('products')
      .select(`
        *,
        categories ( id, name, slug, code ),
        brands ( id, name, slug ),
        accounting_accounts ( id, code, name ),
        stock_levels ( quantity, location_id, min_stock, average_cost, locations ( name, code, type ) ),
        product_prices ( * )
      `)
      .eq('company_id', resolvedCompanyId)
      .eq('barcode', barcode.trim())
      .maybeSingle()

    if (error || !row) return null
    return mapDbToDomain(row)
  }


  /**
   * Inserta un nuevo producto en public.products bajo RLS.
   * La auditoría es generada automáticamente por el trigger fn_audit_products() (029).
   */
  async create(
    data: CreateProductInput | (Partial<Product> & { name: string; sku: string; categoryId: string; brandId: string }),
    companyId?: string
  ): Promise<CreatedProduct> {
    const resolvedCompanyId = await this.resolveCompanyId(companyId)

    const normalPrice =
      (data as any).publicSalePrice ??
      (data as any).normalPrice ??
      (data as any).prices?.find((p: any) => p.code === 'NORMAL')?.price ??
      0

    const wholesalePrice =
      (data as any).wholesalePrice ??
      (data as any).prices?.find((p: any) => p.code === 'MAYORISTA')?.price ??
      normalPrice

    const costPrice =
      (data as any).costPrice ??
      (data as any).averageCost ??
      (data as any).estimatedCost ??
      0

    const taxRatePercent =
      (data as any).taxRatePercent ?? (data as any).vatRatePercent ?? 19

    const ivaColumns = resolveProductIvaColumns(
      (data as any).taxProfile,
      Number(taxRatePercent),
      Boolean((data as any).isTaxExempt)
    )

    const rawSlug = (data as any).slug ? (data as any).slug.trim() : this.slugify(data.name)

    const insertPayload = {
      company_id: resolvedCompanyId,
      category_id: data.categoryId,
      brand_id: data.brandId,
      sku: data.sku.trim().toUpperCase(),
      barcode: data.barcode?.trim() || null,
      name: data.name.trim(),
      slug: rawSlug,
      short_description:
        (data as any).shortDescription?.trim() || (data as any).description?.trim() || null,
      full_description:
        (data as any).fullDescription?.trim() || (data as any).description?.trim() || null,
      unit_of_measure: data.unitOfMeasure || 'UND',
      cost_price: costPrice,
      public_sale_price: normalPrice,
      wholesale_price: wholesalePrice,
      min_wholesale_quantity: (data as any).minWholesaleQuantity ?? 12,
      tax_rate_percent: ivaColumns.tax_rate_percent,
      is_tax_exempt: Boolean(ivaColumns.is_tax_exempt),
      iva_treatment: ivaColumns.iva_treatment,
      primary_image_url: await storeProductImage(
        (data as any).primaryImageUrl || (data as any).imageUrl,
        resolvedCompanyId
      ),
      secondary_images: (data as any).secondaryImages || (data as any).images || [],
      min_stock_threshold: (data as any).minStockThreshold ?? 10,
      critical_stock_threshold: (data as any).criticalStockThreshold ?? 5,
      is_active:
        (data as any).isActive !== undefined
          ? (data as any).isActive
          : (data as any).status !== 'INACTIVE',
      is_published_supermas:
        (data as any).isPublishedSupermas ?? (data as any).webSuperMas ?? true,
      is_published_distributor:
        (data as any).isPublishedDistributor ?? (data as any).webDistribuidora ?? true,
      inventory_type: (data as any).inventoryType || 'MERCHANDISE',
      accounting_category_id: (data as any).accountingAccountId || (data as any).accountingCategoryId || null,
      accounting_account_id: (data as any).accountingAccountId || null,
    }

    const { data: createdRow, error } = await supabaseClient
      .from('products')
      .insert(insertPayload)
      .select()
      .single()

    if (error) {
      console.error('Error insertando producto en Supabase:', error)
      throw new Error(this.translateDbError(error))
    }

    // Persistir listas de precios reales en public.product_prices vinculadas por product_id
    const pricesToPersist: any[] = []
    if (Array.isArray(data.prices) && data.prices.length > 0) {
      data.prices.forEach((p) => {
        pricesToPersist.push({
          company_id: resolvedCompanyId,
          product_id: createdRow.id,
          price_list_code: p.code.trim().toUpperCase(),
          price_list_name: p.name.trim(),
          price: Number(p.price ?? 0),
          min_quantity: Number(p.minQuantity ?? 1),
          is_default: Boolean(p.isDefault ?? (p.code.toUpperCase() === 'NORMAL')),
          is_active: Boolean(p.isActive !== undefined ? p.isActive : (p.price > 0 || p.code.toUpperCase() === 'NORMAL')),
          start_date: p.startDate || null,
          end_date: p.endDate || null,
        })
      })
    } else {
      pricesToPersist.push(
        {
          company_id: resolvedCompanyId,
          product_id: createdRow.id,
          price_list_code: 'NORMAL',
          price_list_name: 'Precio Normal (Público)',
          price: normalPrice,
          min_quantity: 1,
          is_default: true,
          is_active: true,
        },
        {
          company_id: resolvedCompanyId,
          product_id: createdRow.id,
          price_list_code: 'MAYORISTA',
          price_list_name: 'Precio Mayorista',
          price: wholesalePrice,
          min_quantity: Number((data as any).minWholesaleQuantity ?? 6),
          is_default: false,
          is_active: true,
        }
      )
    }

    if (pricesToPersist.length > 0) {
      const { error: pricesErr } = await supabaseClient
        .from('product_prices')
        .upsert(pricesToPersist, { onConflict: 'product_id,price_list_code' })

      if (pricesErr) {
        console.error('Error insertando product_prices en Supabase:', pricesErr)
        throw new Error(this.translateDbError(pricesErr))
      }
    }

    // Inventario inicial en el Kardex: todas las bodegas en un solo insert (o entran todas o ninguna).
    // El trigger trg_after_inventory_movement actualiza stock_levels.
    let initialStockError: string | undefined
    const stockItems: Array<{ locationId?: string; quantity?: number; unitCost?: number }> =
      Array.isArray((data as any).initialStock) ? (data as any).initialStock : []
    // Una sola entrada por bodega (costo promedio ponderado) para que el saldo del Kardex cuadre.
    const byLocation = new Map<string, { qty: number; value: number }>()
    for (const item of stockItems) {
      const qty = Number(item.quantity || 0)
      if (qty <= 0 || !item.locationId) continue
      const unitCost = Number(item.unitCost && item.unitCost > 0 ? item.unitCost : costPrice)
      const acc = byLocation.get(item.locationId) || { qty: 0, value: 0 }
      byLocation.set(item.locationId, { qty: acc.qty + qty, value: acc.value + qty * unitCost })
    }
    const movements = Array.from(byLocation, ([locationId, { qty, value }]) => ({ locationId, qty, value }))
      .map(({ locationId, qty, value }) => {
        const itemCost = Math.round((value / qty) * 100) / 100
        return {
          company_id: resolvedCompanyId,
          product_id: createdRow.id,
          location_id: locationId,
          movement_type: 'POSITIVE_ADJUSTMENT',
          quantity_in: qty,
          quantity_out: 0,
          previous_stock: 0,
          new_stock: qty,
          unit_cost: itemCost,
          total_cost: qty * itemCost,
          document_type: 'INVENTARIO_INICIAL',
          document_reference: `INV-INI-${createdRow.sku}`,
          reason: 'Inventario inicial al registrar el producto',
        }
      })

    if (movements.length > 0) {
      const { data: authUser } = await supabaseClient.auth.getUser()
      const currentUserId = authUser?.user?.id || null
      const { error: movErr } = await supabaseClient
        .from('inventory_movements')
        .insert(movements.map((m) => ({ ...m, user_id: currentUserId })))
      if (movErr) {
        const denied = movErr.code === '42501' || (movErr.message || '').includes('row-level security')
        initialStockError = denied
          ? 'No tiene permiso para ajustar inventario en una de las bodegas elegidas.'
          : this.translateDbError(movErr)
      }
    }

    const createdProduct =
      (await this.findById(createdRow.id)) || mapDbToDomain({ ...createdRow, product_prices: pricesToPersist })
    return initialStockError ? { ...createdProduct, initialStockError } : createdProduct
  }

  async resetMocks(): Promise<void> {
    // Compatibilidad no-op para repositorios reales
  }

  /**
   * Actualiza un producto en public.products bajo RLS.
   * La auditoría es generada automáticamente por el trigger fn_audit_products() (029).
   */
  async update(id: string, updates: Partial<Product> | UpdateProductInput): Promise<Product> {
    const u = updates as any
    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    }

    if (u.name !== undefined) updatePayload.name = u.name.trim()
    if (u.sku !== undefined) updatePayload.sku = u.sku.trim().toUpperCase()
    if (u.barcode !== undefined) updatePayload.barcode = u.barcode?.trim() || null
    if (u.slug !== undefined) updatePayload.slug = u.slug.trim()
    if (u.categoryId !== undefined) updatePayload.category_id = u.categoryId
    if (u.brandId !== undefined) updatePayload.brand_id = u.brandId

    if (u.shortDescription !== undefined || u.description !== undefined) {
      updatePayload.short_description =
        u.shortDescription?.trim() || u.description?.trim() || null
    }
    if (u.fullDescription !== undefined || u.description !== undefined) {
      updatePayload.full_description =
        u.fullDescription?.trim() || u.description?.trim() || null
    }
    if (u.unitOfMeasure !== undefined) updatePayload.unit_of_measure = u.unitOfMeasure

    if (u.costPrice !== undefined) updatePayload.cost_price = u.costPrice
    else if (u.estimatedCost !== undefined) updatePayload.cost_price = u.estimatedCost
    else if (u.averageCost !== undefined) updatePayload.cost_price = u.averageCost

    if (u.publicSalePrice !== undefined) updatePayload.public_sale_price = u.publicSalePrice
    else if (u.normalPrice !== undefined) updatePayload.public_sale_price = u.normalPrice

    if (u.wholesalePrice !== undefined) updatePayload.wholesale_price = u.wholesalePrice
    if (u.minWholesaleQuantity !== undefined)
      updatePayload.min_wholesale_quantity = u.minWholesaleQuantity

    if (u.taxProfile !== undefined || u.taxRatePercent !== undefined || u.vatRatePercent !== undefined) {
      const rate = Number(u.taxRatePercent ?? u.vatRatePercent ?? 0)
      const ivaColumns = resolveProductIvaColumns(u.taxProfile, rate, u.isTaxExempt)
      updatePayload.iva_treatment = ivaColumns.iva_treatment
      updatePayload.tax_rate_percent = ivaColumns.tax_rate_percent
      if (ivaColumns.is_tax_exempt !== undefined) updatePayload.is_tax_exempt = ivaColumns.is_tax_exempt
    } else if (u.isTaxExempt !== undefined) {
      updatePayload.is_tax_exempt = u.isTaxExempt
    }

    if (u.primaryImageUrl !== undefined || u.imageUrl !== undefined) {
      updatePayload.primary_image_url = await storeProductImage(
        u.primaryImageUrl !== undefined ? u.primaryImageUrl : u.imageUrl,
        await this.resolveCompanyId()
      )
    }

    if (u.secondaryImages !== undefined)
      updatePayload.secondary_images = u.secondaryImages
    else if (u.images !== undefined) updatePayload.secondary_images = u.images

    if (u.minStockThreshold !== undefined)
      updatePayload.min_stock_threshold = u.minStockThreshold
    if (u.criticalStockThreshold !== undefined)
      updatePayload.critical_stock_threshold = u.criticalStockThreshold

    if (u.isActive !== undefined) updatePayload.is_active = u.isActive
    else if (u.status !== undefined) updatePayload.is_active = u.status === 'ACTIVE'

    if (u.isPublishedSupermas !== undefined)
      updatePayload.is_published_supermas = u.isPublishedSupermas
    else if (u.webSuperMas !== undefined)
      updatePayload.is_published_supermas = u.webSuperMas

    if (u.isPublishedDistributor !== undefined)
      updatePayload.is_published_distributor = u.isPublishedDistributor
    else if (u.webDistribuidora !== undefined)
      updatePayload.is_published_distributor = u.webDistribuidora

    if (u.accountingAccountId !== undefined) {
      updatePayload.accounting_account_id = u.accountingAccountId || null
      updatePayload.accounting_category_id = u.accountingAccountId || null
    } else if (u.accountingCategoryId !== undefined) {
      updatePayload.accounting_account_id = u.accountingCategoryId || null
      updatePayload.accounting_category_id = u.accountingCategoryId || null
    }

    const { data: updatedRow, error } = await supabaseClient
      .from('products')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single()

    if (error) {
      console.error(`Error actualizando producto ${id} en Supabase:`, error)
      throw new Error(this.translateDbError(error))
    }

    // Sincronizar listas de precios en public.product_prices si se proveen
    if (Array.isArray(u.prices) && u.prices.length > 0) {
      const resolvedCompanyId = updatedRow.company_id || (await this.resolveCompanyId())
      const pricesToUpsert = u.prices.map((p: any) => ({
        company_id: resolvedCompanyId,
        product_id: id,
        price_list_code: p.code.trim().toUpperCase(),
        price_list_name: p.name.trim(),
        price: Number(p.price ?? 0),
        min_quantity: Number(p.minQuantity ?? 1),
        is_default: Boolean(p.isDefault ?? (p.code.toUpperCase() === 'NORMAL')),
        is_active: Boolean(p.isActive !== undefined ? p.isActive : (p.price > 0 || p.code.toUpperCase() === 'NORMAL')),
        start_date: p.startDate || null,
        end_date: p.endDate || null,
        updated_at: new Date().toISOString(),
      }))

      const { error: pricesErr } = await supabaseClient
        .from('product_prices')
        .upsert(pricesToUpsert, { onConflict: 'product_id,price_list_code' })

      if (pricesErr) {
        console.error('Error actualizando product_prices en Supabase:', pricesErr)
        throw new Error(this.translateDbError(pricesErr))
      }
    }

    const reloaded = await this.findById(id)
    return reloaded || mapDbToDomain(updatedRow)
  }

  /**
   * Desactivación segura (is_active = false)
   */
  async softDelete(id: string): Promise<Product> {
    return this.update(id, {
      isActive: false,
      status: 'INACTIVE',
      isPublishedSupermas: false,
      isPublishedDistributor: false,
    })
  }

  /**
   * Comprueba transacciones históricas en Kardex, ventas y compras
   */
  async checkProductTransactions(productId: string): Promise<{
    movementsCount: number
    salesCount: number
    purchasesCount: number
    hasHistoricalRecords: boolean
  }> {
    const [movementsRes, salesRes, purchasesRes] = await Promise.all([
      supabaseClient
        .from('inventory_movements')
        .select('id', { count: 'exact', head: true })
        .eq('product_id', productId),
      supabaseClient
        .from('sale_items')
        .select('id', { count: 'exact', head: true })
        .eq('product_id', productId),
      supabaseClient
        .from('purchase_items')
        .select('id', { count: 'exact', head: true })
        .eq('product_id', productId),
    ])

    const movementsCount = movementsRes.count || 0
    const salesCount = salesRes.count || 0
    const purchasesCount = purchasesRes.count || 0
    const hasHistoricalRecords = movementsCount > 0 || salesCount > 0 || purchasesCount > 0

    return {
      movementsCount,
      salesCount,
      purchasesCount,
      hasHistoricalRecords,
    }
  }

  /**
   * Eliminación física (utilizada exclusivamente para limpieza Zero Pollution o borrado definitivo)
   */
  async delete(id: string): Promise<void> {
    const { error } = await supabaseClient
      .from('products')
      .delete()
      .eq('id', id)

    if (error) {
      console.error(`Error eliminando producto ${id} en Supabase:`, error)
      throw new Error(this.translateDbError(error))
    }
  }

  /**
   * Obtiene estadísticas agregadas de catálogo desde public.products bajo RLS
   */
  async getGlobalStats(): Promise<GlobalProductsStats> {
    const { data: rows, error } = await fetchAllRows((from, to) => supabaseClient
      .from('products')
      .select('id, is_active, is_published_supermas, is_published_distributor, cost_price, min_stock_threshold, critical_stock_threshold, stock_levels(quantity)')
      .order('id', { ascending: true })
      .range(from, to))

    if (error) {
      console.error('Error obteniendo estadísticas de productos:', error)
      return {
        totalProducts: 0,
        activeProducts: 0,
        outOfStockProducts: 0,
        lowStockProducts: 0,
        totalInventoryValueAtCost: 0,
        webPublishedProducts: 0,
        isCostRedacted: false,
      }
    }

    const totalProducts = rows?.length || 0
    const activeProducts = rows?.filter((p: any) => p.is_active).length || 0
    let outOfStockProducts = 0
    let lowStockProducts = 0
    let totalInventoryValueAtCost = 0
    let webPublishedProducts = 0

    rows?.forEach((p: any) => {
      if (p.is_published_supermas || p.is_published_distributor) {
        webPublishedProducts++
      }
      let stock = 0
      if (Array.isArray(p.stock_levels)) {
        stock = p.stock_levels.reduce((acc: number, sl: any) => acc + Number(sl.quantity || 0), 0)
      }
      totalInventoryValueAtCost += stock * Number(p.cost_price || 0)
      if (!p.is_active) return

      const health = computeStockHealth(
        stock,
        Number(p.critical_stock_threshold ?? 5),
        Number(p.min_stock_threshold ?? 10)
      )
      if (health === 'OUT_OF_STOCK') outOfStockProducts++
      else if (health !== 'AVAILABLE') lowStockProducts++
    })

    return {
      totalProducts,
      activeProducts,
      outOfStockProducts,
      lowStockProducts,
      totalInventoryValueAtCost,
      webPublishedProducts,
      isCostRedacted: false,
    }
  }

  /**
   * Obtiene las listas de precios asociadas desde public.product_prices
   */
  async getPrices(productId: string): Promise<any[]> {
    const { data: rawPrices, error } = await supabaseClient
      .from('product_prices')
      .select('*')
      .eq('product_id', productId)
    if (error) {
      console.warn('Error consultando product_prices:', error.message)
      return []
    }
    return rawPrices || []
  }

  /**
   * Obtiene el desglose de existencias multibodega desde public.stock_levels
   */
  async getStockLevels(productId: string): Promise<any[]> {
    const { data: rawStock, error } = await supabaseClient
      .from('stock_levels')
      .select('*, locations(id, name, code, type)')
      .eq('product_id', productId)
    if (error) {
      console.warn('Error consultando stock_levels:', error.message)
      return []
    }
    return rawStock || []
  }

  /**
   * Consulta las tarifas impositivas activas directamente desde public.tax_rates en Supabase.
   */
  async getTaxRates(): Promise<TaxRateConfig[]> {
    const { data, error } = await supabaseClient
      .from('tax_rates')
      .select('*')
      .eq('is_active', true)
      .order('percentage', { ascending: false })

    if (error) {
      console.error('Error consultando public.tax_rates:', error)
      return []
    }

    return (data || []).map((t: any) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      ratePercent: Number(t.percentage ?? 0),
      percentage: Number(t.percentage ?? 0),
      type: t.type,
      isActive: Boolean(t.is_active),
      isDefault: t.code === 'IVA_19',
    }))
  }

  /**
   * Cuentas auxiliares activas de inventario (grupo 14 del PUC) que admite un producto.
   * Se leen también las inactivas para saber qué cuentas tienen subcuentas.
   */
  async getInventoryPostingAccounts(): Promise<PostingAccountOption[]> {
    const { data, error } = await supabaseClient
      .from('accounting_accounts')
      .select('id, code, name, parent_id, is_active')
      .like('code', '14%')
      .order('code', { ascending: true })

    if (error) {
      throw new Error(`No se pudieron consultar las cuentas de inventario del PUC: ${error.message}`)
    }

    return selectPostingAccounts((data || []) as PucAccountRow[], isInventoryAccountCode)
  }

  /**
   * Consulta los movimientos de Kardex históricos del producto desde public.inventory_movements.
   */
  async getProductMovements(productId: string): Promise<ProductMovementSummary[]> {
    const { data, error } = await supabaseClient
      .from('inventory_movements')
      .select('id, created_at, movement_type, quantity_in, quantity_out, unit_cost, previous_stock, new_stock, document_type, document_reference, locations(name), users(full_name)')
      .eq('product_id', productId)
      .order('created_at', { ascending: false })
      .limit(50)

    if (error) {
      console.warn('Error consultando public.inventory_movements:', error.message)
      return []
    }

    return (data || []).map((m: any) => ({
      id: m.id,
      timestamp: m.created_at,
      type: m.document_type === 'INVENTARIO_INICIAL' ? 'INVENTARIO_INICIAL' : m.movement_type,
      quantity: Number(m.quantity_in ?? 0) - Number(m.quantity_out ?? 0),
      unitCost: Number(m.unit_cost ?? 0),
      previousBalance: Number(m.previous_stock ?? 0),
      newBalance: Number(m.new_stock ?? 0),
      documentRef: m.document_reference || 'N/A',
      locationName: m.locations?.name || 'Bodega',
      userName: m.users?.full_name || 'Sistema',
    }))
  }

  /**
   * Obtiene todas las listas de precios reales de un producto desde public.product_prices
   */
  async getProductPrices(productId: string): Promise<ProductPrice[]> {
    const { data, error } = await supabaseClient
      .from('product_prices')
      .select('*')
      .eq('product_id', productId)
      .order('is_default', { ascending: false })
      .order('price', { ascending: true })

    if (error) {
      console.error('Error consultando product_prices:', error)
      return []
    }

    return (data || []).map((pp: any) => ({
      id: pp.id,
      companyId: pp.company_id,
      productId: pp.product_id,
      priceListCode: pp.price_list_code,
      priceListName: pp.price_list_name,
      price: Number(pp.price ?? 0),
      minQuantity: Number(pp.min_quantity ?? 1),
      isDefault: Boolean(pp.is_default),
      isActive: Boolean(pp.is_active),
      startDate: pp.start_date || null,
      endDate: pp.end_date || null,
      createdAt: pp.created_at,
      updatedAt: pp.updated_at,
    }))
  }

  /**
   * Activa o desactiva una lista de precios específica
   */
  async togglePriceListActive(
    productId: string,
    priceListCode: string,
    isActive: boolean
  ): Promise<void> {
    const { error } = await supabaseClient
      .from('product_prices')
      .update({
        is_active: isActive,
        updated_at: new Date().toISOString(),
      })
      .eq('product_id', productId)
      .eq('price_list_code', priceListCode.trim().toUpperCase())

    if (error) {
      console.error('Error modificando estado de lista de precio:', error)
      throw new Error(this.translateDbError(error))
    }
  }

  /**
   * Envía cambios de precio a fn_submit_price_changes (069). La base decide:
   * - aprobador (prices.approve): aplica el precio de forma atómica y lo audita (APPLIED);
   * - solicitante (prices.request): crea solicitudes PENDING y notifica a los administradores (PENDING).
   */
  async submitPriceChanges(
    productId: string,
    changes: PriceChangeInput[],
    reason?: string
  ): Promise<PriceChangeSubmissionResult> {
    const { data, error } = await supabaseClient.rpc('fn_submit_price_changes', {
      p_product_id: productId,
      p_changes: changes.map((change) => ({
        price_list_code: change.priceListCode.trim().toUpperCase(),
        price_list_name: change.priceListName.trim(),
        proposed_price: change.proposedPrice,
        min_quantity: change.minQuantity ?? 1,
        is_active: change.isActive ?? true,
        start_date: change.startDate || null,
        end_date: change.endDate || null,
      })),
      p_reason: reason?.trim() || null,
    })

    if (error) {
      console.error('Error al enviar cambios de precio:', error)
      throw new Error(error.message || 'No se pudo registrar el cambio de precio.')
    }

    const result = (data || {}) as Record<string, unknown>
    const mode = result.mode === 'APPLIED' || result.mode === 'PENDING' ? result.mode : 'NO_CHANGES'
    const requestIds = Array.isArray(result.request_ids) ? (result.request_ids as string[]) : []

    return {
      mode,
      requestIds,
      notifiedApprovers: Number(result.notified_approvers ?? 0),
      message: typeof result.message === 'string' ? result.message : 'Cambio de precio registrado.',
    }
  }

  /**
   * Aprueba o rechaza una solicitud de cambio de precio (fn_review_price_change, 069).
   * La base exige prices.approve, misma empresa, sin autoaprobación y motivo al rechazar.
   */
  async reviewPriceChange(
    requestId: string,
    approved: boolean,
    reviewNotes?: string
  ): Promise<{ success: boolean; status: string; message: string }> {
    const { data, error } = await supabaseClient.rpc('fn_review_price_change', {
      p_request_id: requestId,
      p_approved: approved,
      p_review_notes: reviewNotes?.trim() || null,
    })

    if (error) {
      console.error('Error al revisar solicitud de cambio de precio:', error)
      throw new Error(error.message || 'Error al procesar la aprobación de precio.')
    }

    return {
      success: data?.success ?? true,
      status: data?.status,
      message: data?.message || (approved ? 'Precio aprobado.' : 'Precio rechazado.'),
    }
  }

  /**
   * Cuenta solicitudes de cambio de precio visibles para el usuario (RLS) en un estado.
   */
  async countPriceChangeRequests(status: PriceChangeStatus): Promise<number> {
    const { count, error } = await supabaseClient
      .from('price_change_requests')
      .select('id', { count: 'exact', head: true })
      .eq('status', status)

    if (error) {
      throw new Error('No se pudo consultar el número de solicitudes de precio.')
    }
    return count ?? 0
  }

  /**
   * Consulta solicitudes de cambio de precio bajo RLS: el solicitante ve las suyas y
   * el aprobador todas las de su empresa.
   */
  async getPriceChangeRequests(filters: PriceChangeRequestFilters = {}): Promise<PriceChangeRequest[]> {
    let query = supabaseClient
      .from('price_change_requests')
      .select(`
        id,
        company_id,
        product_id,
        price_list_code,
        price_list_name,
        previous_price,
        proposed_price,
        variation_percent,
        cost_at_request,
        status,
        request_group_id,
        requested_by,
        requested_by_name,
        requested_at,
        reason,
        reviewed_by,
        reviewed_by_name,
        reviewed_at,
        review_notes,
        price_at_review,
        created_at,
        updated_at,
        products:product_id ( id, name, sku, cost_price, tax_rate_percent )
      `)
      .order('requested_at', { ascending: false })
      .limit(filters.limit ?? 200)

    if (filters.status && filters.status !== 'ALL') {
      query = query.eq('status', filters.status)
    }
    if (filters.productId) {
      query = query.eq('product_id', filters.productId)
    }
    if (filters.requestedBy) {
      query = query.eq('requested_by', filters.requestedBy)
    }

    const { data, error } = await query

    if (error) {
      console.error('Error al consultar price_change_requests:', error)
      throw new Error('No se pudieron consultar las solicitudes de cambio de precio.')
    }

    return (data || []).map((row: any) => {
      const product = Array.isArray(row.products) ? row.products[0] : row.products
      const toNumberOrNull = (value: unknown) =>
        value === null || value === undefined ? null : Number(value)

      return {
        id: row.id,
        companyId: row.company_id,
        productId: row.product_id,
        productName: product?.name || 'Producto',
        productSku: product?.sku || '',
        priceListCode: row.price_list_code,
        priceListName: row.price_list_name,
        previousPrice: Number(row.previous_price ?? 0),
        proposedPrice: Number(row.proposed_price ?? 0),
        variationPercent: toNumberOrNull(row.variation_percent),
        costAtRequest: toNumberOrNull(row.cost_at_request),
        currentCost: toNumberOrNull(product?.cost_price),
        taxRatePercent: Number(product?.tax_rate_percent ?? 0),
        status: row.status,
        requestGroupId: row.request_group_id ?? null,
        requestedBy: row.requested_by,
        requestedByName: row.requested_by_name || 'Colaborador',
        requestedAt: row.requested_at,
        reason: row.reason,
        reviewedBy: row.reviewed_by,
        reviewedByName: row.reviewed_by_name || (row.reviewed_by ? 'Administrador' : null),
        reviewedAt: row.reviewed_at,
        reviewNotes: row.review_notes,
        priceAtReview: toNumberOrNull(row.price_at_review),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    })
  }

  private slugify(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  }

  private translateDbError(error: any): string {
    const msg = error.message || ''
    const details = error.details || ''
    const code = error.code || ''

    if (code === '23505' || msg.includes('duplicate key') || details.includes('already exists')) {
      if (msg.includes('products_company_id_sku_key') || details.includes('sku') || msg.includes('sku')) {
        return 'Ya existe un producto con este SKU en su empresa.'
      }
      if (msg.includes('products_company_id_slug_key') || details.includes('slug') || msg.includes('slug')) {
        return 'Ya existe un producto con este slug o nombre en su empresa.'
      }
      if (msg.includes('products_barcode_key') || details.includes('barcode') || msg.includes('barcode')) {
        return 'El código de barras ya se encuentra registrado para otro producto.'
      }
      return 'Ya existe un producto con este identificador único en su empresa.'
    }

    if (code === '23503' || msg.includes('foreign key') || details.includes('violates foreign key constraint')) {
      if (msg.includes('category_id') || details.includes('categories')) {
        return 'La categoría seleccionada no existe o no es válida.'
      }
      if (msg.includes('brand_id') || details.includes('brands')) {
        return 'La marca seleccionada no existe o no es válida.'
      }
      if (msg.includes('company_id') || details.includes('companies')) {
        return 'La empresa asignada no es válida.'
      }
      return 'Referencia relacional inválida al guardar el producto.'
    }

    if (code === '42501' || msg.includes('row-level security') || msg.includes('permission denied')) {
      return 'No tiene permisos suficientes para realizar esta operación sobre los productos.'
    }

    return msg || 'No se pudo completar la operación con el producto.'
  }
}

export const productRepository = new ProductRepository()
