import { supabaseClient } from '@/lib/supabase/client'
import { resolveUserCompanyId } from '@/lib/supabase/tenant'
import { fetchAllRows } from '@/lib/supabase/fetch-all-rows'
import {
  POSProduct,
  POSCustomer,
  POSDailySaleSummary,
  POSPaymentMethod,
  POSBankAccountOption,
  POSExecuteSaleInput,
  POSExecuteSaleResult,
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

export class POSRepository {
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
   * Obtiene productos seguros para POS (sin costos ni proveedores) filtrados por bodega real
   */
  async getProductsForLocation(
    locationId: string,
    query?: string,
    category?: string
  ): Promise<POSProduct[]> {
    // 1. Obtener productos activos desde public.products
    const { data: rawProducts, error: prodErr } = await fetchAllRows((from, to) => {
      let prodQuery = supabaseClient
        .from('products')
        .select(`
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
          categories ( name )
        `)
        .eq('is_active', true)

      if (category && category !== 'ALL') {
        prodQuery = prodQuery.ilike('categories.name', category)
      }

      return prodQuery.order('id', { ascending: true }).range(from, to)
    })
    if (prodErr || !rawProducts) {
      console.error('Error al consultar productos para POS:', prodErr)
      return []
    }

    // 2. Obtener niveles de stock reales para esta bodega
    const { data: rawStock, error: stockErr } = await fetchAllRows((from, to) => supabaseClient
      .from('stock_levels')
      .select('product_id, quantity, reserved_quantity')
      .eq('location_id', locationId)
      .order('id', { ascending: true })
      .range(from, to))

    if (stockErr) {
      console.error('Error al consultar stock_levels para POS:', stockErr)
    }

    const stockMap = new Map<string, number>()
    if (rawStock) {
      for (const s of rawStock) {
        const available = Math.max(0, Number(s.quantity || 0) - Number(s.reserved_quantity || 0))
        stockMap.set(s.product_id, available)
      }
    }

    const q = query ? query.toLowerCase().trim() : ''

    const filtered = (rawProducts as any[])
      .filter((p) => {
        if (q) {
          const matchName = p.name?.toLowerCase().includes(q)
          const matchSku = p.sku?.toLowerCase().includes(q)
          const matchBarcode = p.barcode ? p.barcode.toLowerCase().includes(q) : false
          if (!matchName && !matchSku && !matchBarcode) return false
        }
        return true
      })
      .map((p) => {
        const availableStock = stockMap.get(p.id) || 0
        const taxRate = p.is_tax_exempt ? 0 : Number(p.tax_rate_percent || 19)
        const isExempt = Boolean(p.is_tax_exempt || taxRate === 0)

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
          availableStock,
          vatRatePercent: taxRate,
          isExempt,
          status: p.is_active ? 'ACTIVE' : 'INACTIVE',
        }
        return sanitized
      })

    return filtered
  }

  /**
   * Búsqueda por código de barras o SKU exacto para lector óptico
   */
  async findByBarcodeOrSku(code: string, locationId: string): Promise<POSProduct | null> {
    const clean = code.trim().toLowerCase()
    if (!clean) return null

    const products = await this.getProductsForLocation(locationId)
    return (
      products.find(
        (p) => p.barcode.toLowerCase() === clean || p.sku.toLowerCase() === clean
      ) || null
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
  async getActiveSession(registerId?: string, locationId?: string, userId?: string): Promise<any | null> {
    let query = supabaseClient
      .from('cash_sessions')
      .select(`
        id,
        cash_register_id,
        user_id,
        status,
        opening_time,
        opening_float,
        cash_registers ( id, code, name, location_id )
      `)
      .eq('status', 'OPEN')

    if (registerId) {
      query = query.eq('cash_register_id', registerId)
    }
    if (userId) {
      query = query.eq('user_id', userId)
    }

    const { data, error } = await query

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

    // Sesión de caja abierta del propio cajero en esta sede (null si no tiene: transferencia sin caja)
    const activeSession = await this.getActiveSession(undefined, input.locationId, sellerUserId)
    const sessionId = activeSession?.id || null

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
    locationId: string
  ): Promise<POSDailySaleSummary[]> {
    const today = new Date()
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0).toISOString()

    const { data: sales, error } = await supabaseClient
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
      .gte('created_at', todayStart)
      .order('created_at', { ascending: false })

    if (error || !sales) {
      return []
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
