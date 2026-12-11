/**
 * POST /api/pos/sales/:saleId/return — Devolución de una venta del POS con código del encargado.
 *
 * Pasos (migraciones 099 y 101):
 *   1. Revisa que la venta sea del POS, que su factura electrónica esté aceptada por la DIAN y que
 *      haya lo necesario para devolver el dinero (caja abierta si hubo efectivo, número de reverso
 *      Redeban si hubo tarjeta). Nada se consume si algo falta.
 *   2. Usa el código de un solo uso del administrador o encargado (acción RETURN, queda registrado).
 *   3. Registra la devolución: la mercancía vuelve al inventario (fn_process_customer_return).
 *   4. Emite la nota crédito electrónica por lo devuelto (deja el valor como saldo a favor).
 *   5. Devuelve el dinero por el mismo medio del pago (fn_pos_refund_customer_return).
 *
 * Si el paso 4 o 5 falla (p. ej. la DIAN no responde), la respuesta trae returnId y authorizationId:
 * la pantalla reintenta con `resume` sin pedir otro código ni repetir la devolución.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { AuthError, requireServerUser, requireAnyPermission } from '@/lib/auth/server-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { DianOrchestratorService } from '@/features/invoices/services/dian/dian-orchestrator.service'
import { dianErrorResponse, isUuid, scheduleCustomerDelivery } from '../../../../dian/_shared'
import { isPosSale } from '../../../_shared/pos-sale'

export const runtime = 'nodejs'

const POS_PERMISSIONS = ['pos.cash_register', 'pos.access', 'invoices.create']

const bodySchema = z.object({
  reason: z.string().trim().min(5, 'Escribe el motivo de la devolución (mínimo 5 caracteres).').max(300),
  cashSessionId: z.string().uuid('No hay un turno de caja abierto.'),
  cardReference: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{4,12}$/, 'El número del reverso Redeban debe tener entre 4 y 12 caracteres.')
    .optional(),
  /** Devolución nueva */
  authorizationCode: z.string().regex(/^\d{6}$/, 'El código de autorización tiene 6 dígitos.').optional(),
  items: z
    .array(z.object({ productId: z.string().uuid(), quantity: z.number().positive().max(100000) }))
    .optional(),
  /** Reintento de una devolución ya registrada (falló la nota crédito o el reembolso) */
  resume: z.object({ returnId: z.string().uuid(), authorizationId: z.string().uuid() }).optional(),
})

type Stage = 'VALIDATION' | 'AUTHORIZATION' | 'RETURN' | 'CREDIT_NOTE' | 'REFUND'

function fail(stage: Stage, error: string, status: number, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ success: false, stage, error, ...extra }, { status })
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ saleId: string }> }) {
  try {
    const user = await requireServerUser(req)
    await requireAnyPermission(user, POS_PERMISSIONS)

    const { saleId } = await params
    if (!isUuid(saleId)) return fail('VALIDATION', 'Venta inválida.', 400)

    const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
    if (!parsed.success) return fail('VALIDATION', parsed.error.issues[0]?.message || 'Datos inválidos.', 400)
    const body = parsed.data

    // La venta debe ser visible para el cajero (RLS: empresa y sede) y del POS.
    const { data: sale } = await user.userClient
      .from('sales')
      .select('id, sale_number, cash_session_id, status, location_id')
      .eq('id', saleId)
      .maybeSingle()
    if (!sale) throw new AuthError('Venta no encontrada o sin acceso desde su sede.', 403)
    if (sale.status === 'CANCELLED') return fail('VALIDATION', 'La venta está anulada.', 400)

    const admin = createAdminClient()
    if (!(await isPosSale(admin, sale))) return fail('VALIDATION', 'La venta no se hizo en el POS.', 400)

    const { data: invoice } = await admin
      .from('electronic_invoices')
      .select('id, transmission_state, cufe')
      .eq('sale_id', saleId)
      .eq('document_type', 'INVOICE')
      .maybeSingle()
    if (!invoice) {
      return fail('VALIDATION', 'La venta no tiene factura electrónica. Emítela primero (botón Reintentar del recibo o Facturación).', 400)
    }
    if (invoice.transmission_state !== 'ACCEPTED' || !invoice.cufe) {
      return fail('VALIDATION', 'La factura electrónica de esta venta aún no está aceptada por la DIAN. Intenta de nuevo cuando la DIAN la acepte.', 400)
    }

    const { data: payments } = await admin.from('sale_payments').select('payment_method, amount').eq('sale_id', saleId)
    const methods = new Set((payments || []).map((p: any) => String(p.payment_method)))
    if (methods.has('CREDIT')) {
      return fail('VALIDATION', 'Las ventas a crédito se devuelven desde Ventas / Cartera, no desde el POS.', 400)
    }
    if ((methods.has('CREDIT_CARD') || methods.has('DEBIT_CARD')) && !body.cardReference) {
      return fail('VALIDATION', 'Haz el reverso en el datáfono Redeban y escribe su número antes de confirmar.', 400)
    }

    let returnId: string
    let returnCode: string | null = null
    let authorizationId: string

    if (body.resume) {
      // Reintento: la devolución ya existe; se verifica que sea de esta venta y de este cajero.
      const { data: ret } = await admin
        .from('returns')
        .select('id, code, source_document_id, return_type, status')
        .eq('id', body.resume.returnId)
        .maybeSingle()
      if (!ret || ret.source_document_id !== saleId || ret.return_type !== 'CUSTOMER_RETURN') {
        return fail('VALIDATION', 'La devolución a reintentar no corresponde a esta venta.', 400)
      }
      const { data: auth } = await admin
        .from('pos_authorization_codes')
        .select('id, action, status, used_by, return_id')
        .eq('id', body.resume.authorizationId)
        .maybeSingle()
      if (!auth || auth.action !== 'RETURN' || auth.status !== 'USED' || auth.used_by !== user.userId || auth.return_id !== ret.id) {
        throw new AuthError('La autorización de esta devolución no es válida.', 403)
      }
      returnId = ret.id
      returnCode = ret.code
      authorizationId = auth.id
    } else {
      if (!body.authorizationCode) return fail('VALIDATION', 'Falta el código de autorización del encargado.', 400)
      const items = (body.items || []).filter((i) => i.quantity > 0)
      if (items.length === 0) return fail('VALIDATION', 'Elige al menos un producto y la cantidad a devolver.', 400)

      // 2. Código del encargado (un solo uso, queda el registro)
      const { data: authRes, error: authErr } = await user.userClient.rpc('fn_pos_use_authorization_code', {
        p_code: body.authorizationCode,
        p_action: 'RETURN',
        p_cash_session_id: body.cashSessionId,
        p_product_id: null,
        p_details: {
          sale_id: saleId,
          sale_number: sale.sale_number,
          reason: body.reason,
          items: items.map((i) => ({ product_id: i.productId, quantity: i.quantity })),
        },
      })
      if (authErr) return fail('AUTHORIZATION', authErr.message || 'No fue posible validar el código.', 400)
      if (!authRes?.success) return fail('AUTHORIZATION', authRes?.message || 'Código incorrecto, vencido o ya usado.', 403)
      authorizationId = String(authRes.authorization_id)

      // 3. Devolución al inventario
      const { data: retRes, error: retErr } = await user.userClient.rpc('fn_process_customer_return', {
        p_sale_id: saleId,
        p_items: items.map((i) => ({ product_id: i.productId, quantity: i.quantity, reason: body.reason, condition: 'BUENO' })),
        p_reason: body.reason,
        p_notes: `Devolución POS autorizada por ${authRes.authorized_by || 'el encargado'}`,
      })
      if (retErr || !retRes?.return_id) {
        return fail('RETURN', `${retErr?.message || 'No fue posible registrar la devolución.'} El código ya se usó; pide uno nuevo.`, 400)
      }
      returnId = String(retRes.return_id)
      returnCode = retRes.code ? String(retRes.code) : null
      await admin.from('pos_authorization_codes').update({ return_id: returnId, sale_id: saleId }).eq('id', authorizationId)
    }

    const resumeInfo = { returnId, returnCode, authorizationId }

    // 4. Nota crédito electrónica (idempotente por devolución)
    let note
    try {
      note = await new DianOrchestratorService().emitNote(
        admin,
        { userId: user.userId, companyId: user.companyId },
        {
          originalInvoiceId: invoice.id,
          documentType: 'CREDIT_NOTE',
          conceptCode: '1',
          reason: `Devolución ${returnCode || ''} - ${body.reason}`.trim(),
          returnId,
        },
        `POS-NC-${returnId}`
      )
      if (!note.idempotentReplay) {
        await admin
          .from('electronic_invoices')
          .update({ created_by_user_id: user.userId })
          .eq('id', note.invoiceId)
          .is('created_by_user_id', null)
      }
      scheduleCustomerDelivery(user, note)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'No fue posible emitir la nota crédito.'
      return fail('CREDIT_NOTE', `La mercancía ya quedó devuelta, pero falló la nota crédito: ${message}`, 502, resumeInfo)
    }

    // 5. Reembolso por el mismo medio del pago
    const { data: refund, error: refundErr } = await admin.rpc('fn_pos_refund_customer_return', {
      p_return_id: returnId,
      p_user_id: user.userId,
      p_authorization_id: authorizationId,
      p_cash_session_id: body.cashSessionId,
      p_card_reference: body.cardReference || null,
    })
    if (refundErr) {
      return fail('REFUND', `La devolución y la nota crédito quedaron registradas, pero falló el reembolso: ${refundErr.message}`, 502, resumeInfo)
    }

    return NextResponse.json({
      success: true,
      data: {
        ...resumeInfo,
        creditNote: {
          id: note.invoiceId,
          number: note.documentNumber,
          dianStatus: note.dianStatus,
          message: note.message,
        },
        total: Number(refund?.total || 0),
        refunds: (refund?.refunds || []).map((r: any) => ({
          method: r.method,
          amount: Number(r.amount),
          status: r.status,
          reference: r.reference || null,
        })),
      },
    })
  } catch (e) {
    return dianErrorResponse(e)
  }
}
