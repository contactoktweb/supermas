import { supabaseClient } from '@/lib/supabase/client'
import { resolveUserCompanyId } from '@/lib/supabase/tenant'
import {
  POSProduct,
  POSCustomer,
  POSDailySaleSummary,
  POSPaymentMethod,
  POSBankAccountOption,
  POSExecuteSaleInput,
  POSExecuteSaleResult,
  POSAuthorizationAction,
  POSAuthorizationResult,
} from '../types'
import { SELF_REGISTERED_CUSTOMER_NOTE } from '@/features/customer-self-registration/routes'

function mapPaymentMethodToDb(pm: POSPaymentMethod): 'CASH' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'BANK_TRANSFER' | 'CREDIT' | 'MIXED' {
  switch (pm) {
    case 'EFECTIVO':
      return 'CASH'
    case 'TARJETA':
      return 'CREDIT_CARD'
    case 'TRANSFERENCIA':
      return 'BANK_TRANSFER'
    case 'MIXTO':
      return 'MIXED'
    case 'CREDITO':
      return 'CREDIT'
    default:
      return 'CASH'
  }
}

function mapPaymentMethodFromDb(dbPm: string): POSPaymentMethod {
  switch (dbPm) {
    case 'CASH':
      return 'EFECTIVO'
    case 'CREDIT_CARD':
    case 'DEBIT_CARD':
      return 'TARJETA'
    case 'BANK_TRANSFER':
      return 'TRANSFERENCIA'
    case 'MIXED':
      return 'MIXTO'
    case 'CREDIT':
      return 'CREDITO'
    default:
      return 'EFECTIVO'
  }
}

const CUSTOMER_COLUMNS =
  'id, first_name, last_name, company_name, document_type, document_number, phone, email, address, customer_category, credit_limit, current_balance, is_active, notes'

function mapCustomerRow(c: any): POSCustomer {
  const displayName = c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Cliente'
  const priceList = c.customer_category === 'WHOLESALE' ? 'WHOLESALE' : c.customer_category === 'VIP' ? 'VIP' : 'DEFAULT'
  return {
    id: c.id,
    displayName,
    documentNumber: c.document_number,
    documentType: c.document_type || 'CC',
    phone: c.phone || '',
    email: c.email || undefined,
    address: c.address || undefined,
    priceList,
    creditLimit: Number(c.credit_limit || 0),
    currentBalance: Number(c.current_balance || 0),
    isActive: c.is_active !== false,
    selfRegistered: c.notes === SELF_REGISTERED_CUSTOMER_NOTE,
  }
}

/** Ids por consulta de existencias (van en la URL de PostgREST). */
const STOCK_IDS_CHUNK = 150

/** Valor entre comillas dobles para filtros .or() de PostgREST (admite comas y puntos). */
function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

export class POSRepository {
  /**
   * Valida y consume un código de autorización de un solo uso (fn_pos_use_authorization_code, 099)
   * y deja el registro de la acción (quitar, reducir, vaciar o descuento).
   */
  async useAuthorizationCode(input: {
    code: string
    action: POSAuthorizationAction
    cashSessionId: string
    productId?: string | null
    details?: Record<string, unknown>
  }): Promise<POSAuthorizationResult> {
    const { data, error } = await supabaseClient.rpc('fn_pos_use_authorization_code', {
      p_code: input.code,
      p_action: input.action,
      p_cash_session_id: input.cashSessionId,
      p_product_id: input.productId ?? null,
      p_details: input.details ?? {},
    })
    if (error) {
      console.error('Error al validar código de autorización:', error)
      return { success: false, message: error.message || 'No fue posible validar el código.' }
    }
    return {
      success: Boolean(data?.success),
      message: data?.message,
      locked: Boolean(data?.locked),
      authorizationId: data?.authorization_id,
      authorizedBy: data?.authorized_by,
    }
  }

  /**
   * Resuelve el company_id del usuario autenticado actual bajo RLS de forma estricta
   */
  private async resolveCompanyId(): Promise<string> {
    return resolveUserCompanyId(supabaseClient)
  }

  /**
   * Resuelve el seller_user_id válido en public.users
   */
  private async resolveUserId(preferredUserId?: string): Promise<string> {
    if (preferredUserId && preferredUserId.length === 36) {
      const { data } = await supabaseClient
        .from('users')
        .select('id')
        .eq('id', preferredUserId)
        .maybeSingle()
      if (data?.id) return data.id
    }

    const { data: authUser } = await supabaseClient.auth.getUser()
    if (authUser.user?.id) return authUser.user.id

    throw new Error('No se encontró un usuario autenticado válido para asociar como vendedor.')
  }

  /**
   * Busca productos activos para el POS en la base de datos (nombre, SKU o código de barras,
   * categoría o ids exactos) y devuelve solo la página pedida, con su existencia disponible en
   * la bodega y el total de productos que coinciden.
   */
  async searchProductsForLocation(
    locationId: string,
    options: { query?: string; category?: string; productIds?: string[]; page?: number; pageSize?: number } = {}
  ): Promise<{ products: POSProduct[]; total: number }> {
    const pageSize = Math.max(1, Math.min(options.pageSize || 60, 1000))
    const page = Math.max(1, options.page || 1)
    const byCategory = Boolean(options.category && options.category !== 'ALL')

    let prodQuery = supabaseClient
      .from('products')
      .select(
        `
        id,
        sku,
        barcode,
        name,
        unit_of_measure,
        public_sale_price,
        wholesale_price,
        primary_image_url,
        is_active,
        tax_rate_percent,
        is_tax_exempt,
        ${byCategory ? 'categories!inner ( name )' : 'categories ( name )'}
      `,
        { count: 'exact' }
      )
      .eq('is_active', true)

    if (byCategory) prodQuery = prodQuery.ilike('categories.name', options.category as string)
    if (options.productIds) prodQuery = prodQuery.in('id', options.productIds.length > 0 ? options.productIds : ['00000000-0000-0000-0000-000000000000'])

    const q = options.query?.trim().replace(/[%_,()]/g, '')
    if (q) prodQuery = prodQuery.or(`name.ilike.%${q}%,sku.ilike.%${q}%,barcode.ilike.%${q}%`)

    const { data: rawProducts, error: prodErr, count } = await prodQuery
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .range((page - 1) * pageSize, page * pageSize - 1)

    if (prodErr || !rawProducts) {
      // Página fuera de rango (PostgREST responde 416) u otro error: sin productos.
      if (prodErr && (prodErr as any).code !== 'PGRST103') console.error('Error al consultar productos para POS:', prodErr)
      return { products: [], total: count ?? 0 }
    }

    // Existencias de la bodega solo para los productos de esta página. Los ids van en la URL:
    // en bloques de 150 para no pasar el largo máximo (con 1000 ids la consulta fallaba y todo
    // quedaba con existencia 0 → "Existencia insuficiente" al escanear).
    const ids = (rawProducts as any[]).map((p) => p.id)
    const stockMap = new Map<string, number>()
    for (let i = 0; i < ids.length; i += STOCK_IDS_CHUNK) {
      const chunk = ids.slice(i, i + STOCK_IDS_CHUNK)
      const { data: rawStock, error: stockErr } = await supabaseClient
        .from('stock_levels')
        .select('product_id, quantity, reserved_quantity')
        .eq('location_id', locationId)
        .in('product_id', chunk)
      if (stockErr) {
        console.error('Error al consultar stock_levels para POS:', stockErr)
        throw new Error('No fue posible consultar las existencias. Intenta de nuevo.')
      }
      for (const sl of rawStock || []) {
        const available = Math.max(0, Number(sl.quantity || 0) - Number(sl.reserved_quantity || 0))
        stockMap.set(sl.product_id, available)
      }
    }

    const products = (rawProducts as any[]).map((p) => {
      const taxRate = p.is_tax_exempt ? 0 : Number(p.tax_rate_percent || 19)
      const sanitized: POSProduct = {
        id: p.id,
        name: p.name,
        sku: p.sku,
        barcode: p.barcode || '',
        category: p.categories?.name || 'General',
        unitOfMeasure: p.unit_of_measure || 'UND',
        imageUrl: p.primary_image_url || '',
        normalPrice: Number(p.public_sale_price || 0),
        wholesalePrice: p.wholesale_price ? Number(p.wholesale_price) : undefined,
        availableStock: stockMap.get(p.id) || 0,
        vatRatePercent: taxRate,
        isExempt: Boolean(p.is_tax_exempt || taxRate === 0),
        status: p.is_active ? 'ACTIVE' : 'INACTIVE',
      }
      return sanitized
    })

    return { products, total: count ?? products.length }
  }

  /**
   * Todos los productos que coinciden (por bloques). Solo para procesos que de verdad necesitan
   * la lista completa; la pantalla del POS usa searchProductsForLocation por páginas.
   */
  async getProductsForLocation(locationId: string, query?: string, category?: string): Promise<POSProduct[]> {
    const all: POSProduct[] = []
    for (let page = 1; page <= 500; page++) {
      const { products } = await this.searchProductsForLocation(locationId, { query, category, page, pageSize: 1000 })
      all.push(...products)
      if (products.length < 1000) break
    }
    return all
  }


  /**
   * Búsqueda por código de barras o SKU exacto para lector óptico
   */
  /**
   * Producto por código de barras o SKU exacto, con su existencia en la bodega.
   * Consulta solo ese producto (antes cargaba todo el catálogo).
   */
  async findByBarcodeOrSku(code: string, locationId: string): Promise<POSProduct | null> {
    const clean = code.trim()
    if (!clean) return null

    const { data, error } = await supabaseClient
      .from('products')
      .select('id')
      .eq('is_active', true)
      .or(`barcode.eq.${quotePostgrestValue(clean)},sku.ilike.${quotePostgrestValue(clean.replace(/[%_]/g, ''))}`)
      .limit(2)
    if (error) {
      console.error('Error al buscar producto por código en POS:', error)
      throw new Error('No fue posible buscar el producto. Intenta de nuevo.')
    }
    const rows = (data as any[]) || []
    if (rows.length === 0) return null

    const { products } = await this.searchProductsForLocation(locationId, {
      productIds: rows.map((r) => r.id),
      pageSize: rows.length,
    })
    const lower = clean.toLowerCase()
    return (
      products.find((p) => p.barcode.toLowerCase() === lower) ||
      products.find((p) => p.sku.toLowerCase() === lower) ||
      products[0] ||
      null
    )
  }

  /**
   * Obtiene o busca clientes para el POS desde public.customers
   */
  async searchCustomers(query?: string): Promise<POSCustomer[]> {
    let qBuilder = supabaseClient
      .from('customers')
      .select(CUSTOMER_COLUMNS)
      .eq('is_active', true)
      .limit(20)

    if (query && query.trim() !== '') {
      const q = query.trim()
      qBuilder = qBuilder.or(`document_number.ilike.%${q}%,first_name.ilike.%${q}%,last_name.ilike.%${q}%,company_name.ilike.%${q}%,phone.ilike.%${q}%`)
    }

    const { data, error } = await qBuilder

    if (error || !data) {
      console.error('Error al consultar clientes en PostgreSQL:', error)
      return []
    }

    return data.map(mapCustomerRow)
  }

  /** Cliente activo por id, con su cupo y saldo actuales (no depende del límite de la búsqueda). */
  async getCustomerById(customerId: string): Promise<POSCustomer | null> {
    const { data, error } = await supabaseClient
      .from('customers')
      .select(CUSTOMER_COLUMNS)
      .eq('id', customerId)
      .eq('is_active', true)
      .maybeSingle()
    if (error || !data) return null
    return mapCustomerRow(data)
  }

  /**
   * Obtiene el cliente genérico institucional "Consumidor Final" (NIT/CC: 222222222222)
   */
  async getGenericCustomer(): Promise<POSCustomer> {
    const { data } = await supabaseClient
      .from('customers')
      .select('id, first_name, last_name, company_name, document_type, document_number, phone, email, address, credit_limit, current_balance')
      .eq('document_number', '222222222222')
      .maybeSingle()

    if (data) {
      return {
        id: data.id,
        displayName: data.company_name || 'Consumidor Final',
        documentNumber: data.document_number,
        documentType: data.document_type || 'CC',
        phone: data.phone || '+57 000 000 0000',
        priceList: 'DEFAULT',
        creditLimit: Number(data.credit_limit || 0),
        currentBalance: Number(data.current_balance || 0),
      }
    }

    // Si aún no existe el registro en la BD, crearlo bajo RLS de la empresa
    const companyId = await this.resolveCompanyId()
    const { data: created, error } = await supabaseClient
      .from('customers')
      .insert({
        company_id: companyId,
        document_type: 'CC',
        document_number: '222222222222',
        first_name: 'Consumidor',
        last_name: 'Final',
        company_name: 'Consumidor Final',
        customer_type: 'INDIVIDUAL',
        customer_category: 'RETAIL',
        phone: '+57 000 000 0000',
        city: 'Medellín',
        department: 'Antioquia',
        is_active: true,
      })
      .select()
      .maybeSingle()

    if (created) {
      return {
        id: created.id,
        displayName: 'Consumidor Final',
        documentNumber: '222222222222',
        documentType: 'CC',
        phone: '+57 000 000 0000',
        priceList: 'DEFAULT',
        creditLimit: 0,
        currentBalance: 0,
      }
    }

    return {
      id: '22222222-2222-2222-2222-222222222222',
      displayName: 'Consumidor Final',
      documentNumber: '222222222222',
      documentType: 'CC',
      phone: '+57 000 000 0000',
      priceList: 'DEFAULT',
      creditLimit: 0,
      currentBalance: 0,
    }
  }

  /**
   * Obtiene la sesión activa de caja (cash_sessions) para la ubicación o caja.
   * Con userId solo considera las sesiones de ese cajero (el servidor rechaza sesiones ajenas).
   */
  /** Turnos abiertos de la sede (de cualquier cajero), para que un administrador elija la caja. */
  async getActiveSessionsAtLocation(locationId: string): Promise<any[]> {
    const run = (registerColumns: string) =>
      supabaseClient
        .from('cash_sessions')
        .select(`
          id,
          cash_register_id,
          user_id,
          status,
          opening_time,
          opening_float,
          owner:users ( full_name ),
          cash_registers!inner ( ${registerColumns} )
        `)
        .eq('status', 'OPEN')
        .eq('cash_registers.location_id', locationId)
        .order('opening_time', { ascending: true })

    let { data, error } = await run('id, code, name, location_id, redeban_terminal_id')
    if (error) ({ data, error } = await run('id, code, name, location_id'))
    if (error || !data) return []
    return data as any[]
  }

  async getActiveSession(registerId?: string, locationId?: string, userId?: string): Promise<any | null> {
    const run = (registerColumns: string) => {
      let query = supabaseClient
        .from('cash_sessions')
        .select(`
          id,
          cash_register_id,
          user_id,
          status,
          opening_time,
          opening_float,
          owner:users ( full_name ),
          cash_registers ( ${registerColumns} )
        `)
        .eq('status', 'OPEN')
      if (registerId) query = query.eq('cash_register_id', registerId)
      if (userId) query = query.eq('user_id', userId)
      return query
    }

    let { data, error } = await run('id, code, name, location_id, redeban_terminal_id')
    // Sin la migración 103 la columna no existe: se consulta sin ella para no mostrar "Caja cerrada".
    if (error) ({ data, error } = await run('id, code, name, location_id'))

    if (error || !data || data.length === 0) return null

    // La venta solo acepta la caja abierta de la misma sede: nunca se toma la de otra sede.
    if (locationId) {
      return data.find((s: any) => s.cash_registers?.location_id === locationId) ?? null
    }

    return data[0]
  }

  /**
   * Registra la transacción completa de venta POS en PostgreSQL (fn_execute_pos_sale_with_payments):
   * venta con número asignado por el servidor, líneas, kardex SALE_OUT, caja si hay efectivo,
   * pagos con su cuenta bancaria destino, asiento contable y auditoría, todo en una transacción.
   * La clave de idempotencia hace que un reintento devuelva la misma venta en vez de crear otra.
   */
  async executePOSSale(input: POSExecuteSaleInput): Promise<POSExecuteSaleResult> {
    const companyId = await this.resolveCompanyId()
    const sellerUserId = await this.resolveUserId(input.sellerId)

    // Turno de caja: el que eligió el POS (un administrador puede vender en la caja de un cajero;
    // el servidor lo valida). Si no viene, el turno propio del cajero en esta sede (null si no tiene:
    // transferencia o tarjeta con la caja cerrada).
    let sessionId: string | null = input.cashSessionId || null
    if (!sessionId) {
      const activeSession = await this.getActiveSession(undefined, input.locationId, sellerUserId)
      sessionId = activeSession?.id || null
    }

    const { data: rpcResult, error: rpcErr } = await supabaseClient.rpc('fn_execute_pos_sale_with_payments', {
      p_company_id: companyId,
      p_location_id: input.locationId,
      p_customer_id: input.customerId || null,
      p_seller_user_id: sellerUserId,
      p_cash_session_id: sessionId,
      p_idempotency_key: input.idempotencyKey,
      p_notes: input.notes || null,
      p_items: input.items.map((it) => ({
        product_id: it.productId,
        quantity: it.quantity,
        unit_price: it.unitPrice,
        discount_percent: it.discountPercent || 0,
        tax_rate_percent: it.taxRatePercent || 0,
      })),
      p_payments: input.payments,
    })

    if (rpcErr) {
      console.error('Error al procesar venta POS en fn_execute_pos_sale_with_payments:', rpcErr)
      throw new Error(`Error al procesar venta POS: ${rpcErr.message}`)
    }

    if (!rpcResult?.success || !rpcResult.sale_id || !rpcResult.sale_number) {
      throw new Error('Error al procesar venta POS: la transacción no retornó confirmación de éxito.')
    }

    return {
      saleId: String(rpcResult.sale_id),
      saleNumber: String(rpcResult.sale_number),
      idempotentReplay: Boolean(rpcResult.idempotent_replay),
    }
  }

  /**
   * Cuentas bancarias destino para el cobro (función SQL: solo banco, tipo y últimos 4 dígitos).
   */
  async listPaymentBankAccounts(): Promise<POSBankAccountOption[]> {
    const { data, error } = await supabaseClient.rpc('fn_list_payment_bank_accounts')
    if (error || !data) return []
    return (data as any[]).map((r) => ({
      id: r.id,
      bankName: r.bank_name,
      accountType: r.account_type,
      last4: r.last4,
      hasLedger: Boolean(r.has_ledger),
    }))
  }

  /**
   * Obtiene el listado de ventas del día para el cajero desde public.sales
   */
  async getDailySalesForUser(
    cashierName: string,
    locationId: string,
    scope: { cashSessionId?: string | null; userId?: string | null } = {}
  ): Promise<POSDailySaleSummary[]> {
    const today = new Date()
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0).toISOString()

    let salesQuery = supabaseClient
      .from('sales')
      .select(`
        id,
        sale_number,
        total_amount,
        payment_method,
        status,
        created_at,
        customers ( first_name, last_name, company_name ),
        users ( full_name ),
        sale_items ( id )
      `)
      .eq('location_id', locationId)
      .order('created_at', { ascending: false })

    // Solo las ventas de la caja abierta (su turno). Sin caja: las del día hechas por este usuario.
    if (scope.cashSessionId) {
      salesQuery = salesQuery.eq('cash_session_id', scope.cashSessionId)
    } else {
      salesQuery = salesQuery.gte('created_at', todayStart)
      if (scope.userId) salesQuery = salesQuery.eq('seller_user_id', scope.userId)
    }

    const { data: sales, error } = await salesQuery

    if (error || !sales) {
      return []
    }

    // Devoluciones y número de factura electrónica de cada venta (para mostrarlos en "Mis ventas")
    const saleIds = (sales as any[]).map((s) => s.id)
    const returnsBySale = new Map<string, { amount: number; codes: string[] }>()
    const invoiceBySale = new Map<string, string>()
    if (saleIds.length > 0) {
      const [retRes, invRes, itemsRes] = await Promise.all([
        supabaseClient
          .from('returns')
          .select('source_document_id, code, total_amount, status, return_items ( product_id, quantity )')
          .eq('source_document_type', 'SALE')
          .neq('status', 'CANCELLED')
          .in('source_document_id', saleIds),
        supabaseClient
          .from('electronic_invoices')
          .select('sale_id, prefix, number')
          .eq('document_type', 'INVOICE')
          .in('sale_id', saleIds),
        supabaseClient.from('sale_items').select('sale_id, product_id, quantity, total').in('sale_id', saleIds),
      ])
      // Valor devuelto CON IVA (lo que se le reintegra al cliente): unidades devueltas × precio con
      // IVA de la venta. returns.total_amount es sin IVA y hacía ver como parcial una devolución total.
      const unitTotal = new Map<string, number>()
      const acc = new Map<string, { qty: number; total: number }>()
      for (const it of (itemsRes.data as any[]) || []) {
        const k = `${it.sale_id}|${it.product_id}`
        const cur = acc.get(k) || { qty: 0, total: 0 }
        cur.qty += Number(it.quantity || 0)
        cur.total += Number(it.total || 0)
        acc.set(k, cur)
      }
      for (const [k, v] of acc) unitTotal.set(k, v.qty > 0 ? v.total / v.qty : 0)
      for (const r of (retRes.data as any[]) || []) {
        const cur = returnsBySale.get(r.source_document_id) || { amount: 0, codes: [] }
        const items = (r.return_items as any[]) || []
        const withVat = items.reduce(
          (sum, ri) => sum + Number(ri.quantity || 0) * (unitTotal.get(`${r.source_document_id}|${ri.product_id}`) || 0),
          0
        )
        cur.amount += Math.round(items.length > 0 && withVat > 0 ? withVat : Number(r.total_amount || 0))
        if (r.code) cur.codes.push(r.code)
        returnsBySale.set(r.source_document_id, cur)
      }
      for (const i of (invRes.data as any[]) || []) {
        if (i.sale_id && i.number != null) invoiceBySale.set(i.sale_id, `${i.prefix || ''}${i.number}`)
      }
    }

    return sales.map((s: any) => {
      const cust = s.customers || {}
      const customerName = cust.company_name || `${cust.first_name || ''} ${cust.last_name || ''}`.trim() || 'Consumidor Final'
      const cashier = s.users?.full_name || cashierName

      return {
        id: s.id,
        saleId: s.id,
        saleNumber: s.sale_number,
        invoiceNumber: `POS-${s.sale_number.slice(-4)}`,
        time: new Date(s.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }),
        customerName,
        cashierName: cashier,
        itemsCount: (s.sale_items as any[])?.length || 1,
        totalAmount: Number(s.total_amount || 0),
        paymentMethod: mapPaymentMethodFromDb(s.payment_method),
        status: s.status,
        returnedAmount: returnsBySale.get(s.id)?.amount || 0,
        returnCodes: returnsBySale.get(s.id)?.codes || [],
        electronicNumber: invoiceBySale.get(s.id),
      }
    })
  }

  /**
   * Obtiene sesiones de turnos de caja con filtros reales
   */
  async getSessions(filter?: { locationId?: string; registerId?: string }): Promise<any[]> {
    let query = supabaseClient
      .from('cash_sessions')
      .select(`
        id,
        cash_register_id,
        user_id,
        status,
        opening_time,
        closing_time,
        opening_float,
        cash_registers ( id, code, name, location_id )
      `)
      .order('opening_time', { ascending: false })

    if (filter?.registerId) {
      query = query.eq('cash_register_id', filter.registerId)
    }

    const { data, error } = await query
    if (error || !data) return []

    if (filter?.locationId && filter.locationId !== 'ALL') {
      return data.filter((s: any) => s.cash_registers?.location_id === filter.locationId)
    }

    return data
  }
}

export const posRepository = new POSRepository()
