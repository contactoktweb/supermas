/**
 * Devoluciones desde el POS (cliente). La devolución, la nota crédito y el reembolso se hacen en
 * el servidor: POST /api/pos/sales/:saleId/return (migraciones 099 y 101).
 */
import { supabaseClient } from '@/lib/supabase/client'

export interface POSReturnSaleOption {
  id: string
  saleNumber: string
  createdAt: string
  totalAmount: number
  customerName: string
}

export interface POSReturnLine {
  productId: string
  name: string
  sku: string
  soldQuantity: number
  returnedQuantity: number
  /** Valor por unidad con IVA y descuento (lo que pagó el cliente) */
  unitTotal: number
}

export interface POSReturnSale {
  id: string
  saleNumber: string
  createdAt: string
  customerName: string
  totalAmount: number
  status: string
  /** Medios de pago de la venta: CASH, CREDIT_CARD, DEBIT_CARD, BANK_TRANSFER, CREDIT */
  paymentMethods: string[]
  lines: POSReturnLine[]
}

export interface POSReturnRefund {
  method: 'CASH' | 'CARD' | 'BANK_TRANSFER'
  amount: number
  status: 'PAID' | 'PENDING'
  reference: string | null
}

export interface POSReturnResult {
  returnId: string
  returnCode: string | null
  authorizationId: string
  creditNote: { id: string; number: string; dianStatus: string; message: string }
  total: number
  refunds: POSReturnRefund[]
}

export interface POSReturnResume {
  returnId: string
  returnCode: string | null
  authorizationId: string
}

export class POSReturnError extends Error {
  constructor(
    message: string,
    public stage: string,
    public resume: POSReturnResume | null
  ) {
    super(message)
  }
}

const customerName = (c: any) =>
  c ? c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Consumidor Final' : 'Consumidor Final'

/**
 * Ventas por número (VTA-…), las más recientes primero. No se filtra por turno de caja: las ventas
 * del POS con transferencia o tarjeta pueden no tenerlo; el servidor confirma que sean del POS.
 */
export async function searchPOSSales(term: string): Promise<POSReturnSaleOption[]> {
  const q = term.trim().replace(/[%_,()]/g, '')
  if (!q) return []
  const select = 'id, sale_number, created_at, total_amount, customer:customers ( first_name, last_name, company_name )'

  // También por número de factura electrónica (p. ej. "FB449" o "449"): cualquier día y cualquier caja.
  const invMatch = q.toUpperCase().match(/^([A-Z]*)\s*-?\s*(\d+)$/)
  let invoiceSaleIds: string[] = []
  if (invMatch) {
    let invQuery = supabaseClient
      .from('electronic_invoices')
      .select('sale_id')
      .eq('document_type', 'INVOICE')
      .eq('number', Number(invMatch[2]))
      .not('sale_id', 'is', null)
      .limit(10)
    if (invMatch[1]) invQuery = invQuery.eq('prefix', invMatch[1])
    const { data: invs } = await invQuery
    invoiceSaleIds = ((invs as any[]) || []).map((i) => i.sale_id).filter(Boolean)
  }

  const [bySaleNumber, byInvoice] = await Promise.all([
    supabaseClient.from('sales').select(select).ilike('sale_number', `%${q}%`).order('created_at', { ascending: false }).limit(10),
    invoiceSaleIds.length
      ? supabaseClient.from('sales').select(select).in('id', invoiceSaleIds)
      : Promise.resolve({ data: [] as any[], error: null }),
  ])
  if (bySaleNumber.error && byInvoice.error) throw new Error('No fue posible buscar la venta.')
  const seen = new Set<string>()
  const data = [...((byInvoice.data as any[]) || []), ...((bySaleNumber.data as any[]) || [])].filter((s) =>
    seen.has(s.id) ? false : (seen.add(s.id), true)
  )
  return data.slice(0, 10).map((s: any) => ({
    id: s.id,
    saleNumber: s.sale_number,
    createdAt: s.created_at,
    totalAmount: Number(s.total_amount || 0),
    customerName: customerName(s.customer),
  }))
}

/** Venta con sus productos y lo ya devuelto de cada uno. */
export async function loadSaleForReturn(saleId: string): Promise<POSReturnSale> {
  const [saleRes, paymentsRes, returnedRes] = await Promise.all([
    supabaseClient
      .from('sales')
      .select(
        'id, sale_number, created_at, total_amount, status, customer:customers ( first_name, last_name, company_name ), items:sale_items ( product_id, quantity, total, product:products ( name, sku ) )'
      )
      .eq('id', saleId)
      .maybeSingle(),
    supabaseClient.from('sale_payments').select('payment_method').eq('sale_id', saleId),
    supabaseClient.rpc('fn_pos_returned_quantities', { p_sale_id: saleId }),
  ])
  if (saleRes.error || !saleRes.data) throw new Error('No se encontró la venta o no tienes acceso desde tu sede.')
  const s: any = saleRes.data

  const returned = new Map<string, number>(
    ((returnedRes.data as any[]) || []).map((r) => [r.product_id, Number(r.returned_quantity || 0)])
  )

  // Un renglón por producto (la devolución se registra por producto)
  const byProduct = new Map<string, POSReturnLine>()
  for (const it of s.items || []) {
    const qty = Number(it.quantity || 0)
    const total = Number(it.total || 0)
    const prev = byProduct.get(it.product_id)
    if (prev) {
      const soldQuantity = prev.soldQuantity + qty
      prev.unitTotal = soldQuantity > 0 ? (prev.unitTotal * prev.soldQuantity + total) / soldQuantity : 0
      prev.soldQuantity = soldQuantity
    } else {
      byProduct.set(it.product_id, {
        productId: it.product_id,
        name: it.product?.name || 'Producto',
        sku: it.product?.sku || '',
        soldQuantity: qty,
        returnedQuantity: returned.get(it.product_id) || 0,
        unitTotal: qty > 0 ? total / qty : 0,
      })
    }
  }

  return {
    id: s.id,
    saleNumber: s.sale_number,
    createdAt: s.created_at,
    customerName: customerName(s.customer),
    totalAmount: Number(s.total_amount || 0),
    status: s.status,
    paymentMethods: Array.from(new Set(((paymentsRes.data as any[]) || []).map((p) => String(p.payment_method)))),
    lines: Array.from(byProduct.values()),
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data } = await supabaseClient.auth.getSession()
  const token = data?.session?.access_token
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/** Registra la devolución (o la reintenta con `resume`). */
export async function submitPOSReturn(
  saleId: string,
  body: {
    reason: string
    cashSessionId: string
    cardReference?: string
    authorizationCode?: string
    items?: Array<{ productId: string; quantity: number }>
    resume?: { returnId: string; authorizationId: string }
  }
): Promise<POSReturnResult> {
  const res = await fetch(`/api/pos/sales/${saleId}/return`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => null)
  if (!res.ok || !payload?.success) {
    const resume =
      payload?.returnId && payload?.authorizationId
        ? { returnId: payload.returnId, returnCode: payload.returnCode ?? null, authorizationId: payload.authorizationId }
        : null
    throw new POSReturnError(payload?.error || `Error ${res.status} al registrar la devolución.`, payload?.stage || 'UNKNOWN', resume)
  }
  return payload.data as POSReturnResult
}
