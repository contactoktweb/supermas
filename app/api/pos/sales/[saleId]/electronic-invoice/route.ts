/**
 * POST /api/pos/sales/:saleId/electronic-invoice — Emite la factura electrónica de una venta del POS.
 *
 * Cada venta del POS se factura electrónicamente al cobrar. El cajero no tiene invoices.create,
 * así que aquí se valida que la venta sea del POS (tiene caja), que la vea por RLS (empresa y sede)
 * y que la haya hecho él; luego se emite en contexto de servidor de confianza.
 * La clave de idempotencia es fija por venta: repetir la llamada devuelve la misma factura.
 */
import { NextRequest, NextResponse, after } from 'next/server'
import { AuthError, requireServerUser, requireAnyPermission } from '@/lib/auth/server-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { DianOrchestratorService } from '@/features/invoices/services/dian/dian-orchestrator.service'
import { dianErrorResponse, isUuid, scheduleCustomerDelivery } from '../../../../dian/_shared'
import { isPosSale } from '../../../_shared/pos-sale'

export const runtime = 'nodejs'

// pos.cash_register es el permiso con el que el cajero vende (fn_execute_pos_sale_with_payments);
// pos.sell y pos.create_sale no existen en la base de datos y dejaban al cajero sin factura.
const POS_INVOICE_PERMISSIONS = ['pos.cash_register', 'pos.access', 'invoices.create']

export async function POST(req: NextRequest, { params }: { params: Promise<{ saleId: string }> }) {
  try {
    const user = await requireServerUser(req)
    await requireAnyPermission(user, POS_INVOICE_PERMISSIONS)

    const { saleId } = await params
    if (!isUuid(saleId)) return NextResponse.json({ success: false, error: 'Venta inválida.' }, { status: 400 })

    const { data: sale } = await user.userClient
      .from('sales')
      .select('id, seller_user_id, cash_session_id')
      .eq('id', saleId)
      .maybeSingle()
    if (!sale) throw new AuthError('Venta no encontrada o sin acceso desde su sede.', 403)
    if (sale.seller_user_id !== user.userId && !user.isAdmin && !(await user.can('invoices.create'))) {
      throw new AuthError('Solo quien hizo la venta puede facturarla desde el POS.', 403)
    }

    const admin = createAdminClient()
    // Las ventas del POS con transferencia o tarjeta pueden no tener turno de caja.
    if (!(await isPosSale(admin, sale))) {
      return NextResponse.json({ success: false, error: 'La venta no se hizo en el POS.' }, { status: 400 })
    }
    const orchestrator = new DianOrchestratorService()
    const actor = { userId: user.userId, companyId: user.companyId }

    const work = (async () => {
      // Si la venta ya tiene factura (emitida desde Facturación o en un intento anterior), se retoma esa.
      const { data: existing } = await admin
        .from('electronic_invoices')
        .select('id')
        .eq('sale_id', saleId)
        .eq('document_type', 'INVOICE')
        .maybeSingle()
      if (existing) {
        const result = await orchestrator.process(actor, existing.id)
        scheduleCustomerDelivery(user, result)
        return result
      }

      const result = await orchestrator.emitFromSale(admin, actor, saleId, `POS-FE-${saleId}`)
      // En contexto de servidor la función SQL no conoce al usuario: se deja constancia de quién facturó.
      if (!result.idempotentReplay) {
        await admin
          .from('electronic_invoices')
          .update({ created_by_user_id: user.userId })
          .eq('id', result.invoiceId)
          .is('created_by_user_id', null)
      }
      scheduleCustomerDelivery(user, result)
      return result
    })()

    // ?maxWaitMs=3000: espera a la DIAN hasta ese tiempo. Si no ha respondido, devuelve la factura con
    // su número, CUFE y QR (ya generados) para imprimir la tirilla "en proceso de validación", y el
    // envío a la DIAN sigue en el servidor después de responder.
    const maxWaitMs = Math.min(15000, Math.max(0, Number(req.nextUrl.searchParams.get('maxWaitMs')) || 0))
    if (!maxWaitMs) return NextResponse.json({ success: true, data: await work })

    const TIMEOUT = Symbol('timeout')
    const raced = await Promise.race([work, new Promise<typeof TIMEOUT>((res) => setTimeout(() => res(TIMEOUT), maxWaitMs))])
    if (raced !== TIMEOUT) return NextResponse.json({ success: true, data: raced })

    after(() => work.catch((err) => console.error('[POS] Envío DIAN en segundo plano:', err?.message || err)))

    // El CUFE se genera antes de transmitir; si aún no está, se espera un poco más (máx. 4 s).
    let workDone = false
    work.then(() => { workDone = true }, () => { workDone = true })
    let inv: any = null
    for (let i = 0; i < 14; i++) {
      const { data } = await admin
        .from('electronic_invoices')
        .select('id, prefix, number, cufe, transmission_state, dian_status, dian_track_id')
        .eq('sale_id', saleId)
        .eq('document_type', 'INVOICE')
        .maybeSingle()
      inv = data
      if ((inv?.cufe) || workDone) break
      await new Promise((res) => setTimeout(res, 300))
    }
    if (workDone) {
      try {
        return NextResponse.json({ success: true, data: await work })
      } catch {
        // si falló, se devuelve lo que hay en la base
      }
    }
    return NextResponse.json({
      success: true,
      data: {
        invoiceId: inv?.id || null,
        documentNumber: inv ? `${inv.prefix || ''}${inv.number}` : '',
        transmissionState: inv?.transmission_state || 'SENDING',
        dianStatus: inv?.dian_status || 'PENDING',
        cufe: inv?.cufe || null,
        trackId: inv?.dian_track_id || null,
        message: 'La DIAN aún está validando la factura; el envío sigue en segundo plano.',
        dianErrors: [],
        deferred: true,
      },
    })
  } catch (e) {
    return dianErrorResponse(e)
  }
}
