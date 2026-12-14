'use client'

import React, { useEffect, useRef, useState } from 'react'
import { POSTicketReceipt } from '../types'
import { AppIcon } from '@/components/ui/Icon'
import { customerReceiptHref, CustomerReceiptData } from '@/features/customer-receipt'
import { customerReceiptService } from '@/features/customer-receipt/services/customer-receipt.service'
import { getRuntimeSettings } from '@/features/settings/services/runtime-settings'
import { POSThermalTicket } from './ticket/POSThermalTicket'
import { posThermalTicketStyles } from './ticket/posThermalTicketStyles'
import { printThermalTicket } from '../utils/print-thermal-ticket'
import { dianApiClient } from '@/features/invoices/services/dian-api.client'

/** Lo mínimo para armar la tirilla de una venta (al cobrar o al reimprimir). */
export type POSReceiptRef = Pick<POSTicketReceipt, 'saleId' | 'invoiceNumber' | 'cashierName' | 'paymentMethod' | 'amountPaid'>

interface POSTicketReceiptModalProps {
  isOpen: boolean
  onClose: () => void
  receipt: POSReceiptRef | null
  /**
   * Reimpresión: arma la tirilla con lo guardado sin volver a emitir la factura electrónica.
   * Si la venta no tiene factura o la DIAN aún no la acepta, avisa y ofrece Reintentar.
   */
  reprint?: boolean
}

type TicketState =
  | { status: 'invoicing' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; saleId: string; data: CustomerReceiptData; invoiceError: string | null; invoicePending: string | null }

export const POSTicketReceiptModal: React.FC<POSTicketReceiptModalProps> = ({
  isOpen,
  onClose,
  receipt,
  reprint = false,
}) => {
  const ticketRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<TicketState>({ status: 'loading' })
  const saleId = receipt?.saleId ?? null
  // Al reimprimir no se sabe cuánto entregó el cliente: no se muestran efectivo recibido ni cambio.
  const cashReceived = !reprint && receipt?.paymentMethod === 'EFECTIVO' ? receipt.amountPaid : undefined

  const [attempt, setAttempt] = useState(0)
  // Venta a la que ya se le hizo la impresión automática (una sola vez por venta).
  const autoPrintedSaleRef = useRef<string | null>(null)

  // Al cambiar de venta se descarta todo lo de la anterior: nunca se muestra ni se imprime
  // la tirilla de otra venta mientras se arma la nueva.
  const prevSaleIdRef = useRef<string | null>(saleId)
  if (prevSaleIdRef.current !== saleId) {
    prevSaleIdRef.current = saleId
    if (attempt !== 0) setAttempt(0)
  }
  const view: TicketState =
    state.status === 'ready' && state.saleId !== saleId ? { status: 'loading' } : state

  // Cada venta del POS se factura electrónicamente; luego la tirilla se arma con los datos guardados
  // de la venta y su documento DIAN (resolución, CUFE y QR). Si la factura falla, sale el tiquete normal.
  useEffect(() => {
    if (!isOpen || !saleId) return
    let alive = true
    const build = async () => {
      let invoiceError: string | null = null
      let invoicePending: string | null = null
      // Al reimprimir no se vuelve a facturar, salvo que el usuario pida Reintentar.
      const shouldEmit = !reprint || attempt > 0
      setState({ status: shouldEmit ? 'invoicing' : 'loading' })
      if (shouldEmit) try {
        // Al cobrar: máximo 3 s esperando a la DIAN; si no responde, la tirilla sale con CUFE/QR y la
        // leyenda "en proceso de validación", y el envío sigue solo en el servidor.
        const res = await dianApiClient.emitPosSale(saleId, reprint ? {} : { maxWaitMs: 3000 })
        // La factura tiene número y CUFE pero la DIAN no la aceptó (sin respuesta, rechazo, configuración).
        if (res.dianStatus !== 'ACCEPTED') {
          invoicePending = res.deferred
            ? 'La DIAN aún está validando la factura (se envía sola en segundo plano). La tirilla sale con la leyenda "en proceso de validación".'
            : res.transmissionState === 'COMMUNICATION_ERROR'
              ? 'La DIAN no respondió. La factura conserva su número y CUFE.'
              : res.dianStatus === 'REJECTED'
                ? `La DIAN rechazó la factura: ${res.message || 'revise el detalle en Facturación.'}`
                : res.message || 'La factura aún no está aceptada por la DIAN.'
          // Qué falta exactamente (p. ej. producto sin clasificar en Tributación), para corregirlo.
          const reasons = (res.dianErrors || []).filter(Boolean).slice(0, 4)
          if (reasons.length > 0) invoicePending = `${invoicePending} ${reasons.join(' · ')}`
        }
      } catch (e: unknown) {
        invoiceError = e instanceof Error ? e.message : 'No se pudo emitir la factura electrónica.'
      }
      if (!alive) return
      setState({ status: 'loading' })
      const data = await customerReceiptService.getBySaleId(saleId, { cashReceived })
      if (!alive) return
      if (!shouldEmit && data && (!data.fiscal || !data.fiscal.isAccepted)) {
        // Al reimprimir una venta cuya factura quedó sin aceptar (la DIAN no respondió a tiempo),
        // se reintenta sola una vez: conserva el mismo número y CUFE.
        if (!alive) return
        setAttempt(1)
        return
      }
      setState(
        data
          ? { status: 'ready', saleId, data, invoiceError, invoicePending }
          : { status: 'error', message: 'No se encontró la venta para armar la tirilla.' }
      )
    }
    build().catch((e: unknown) => {
      if (alive) setState({ status: 'error', message: e instanceof Error ? e.message : 'No se pudo cargar la tirilla.' })
    })
    return () => {
      alive = false
    }
  }, [isOpen, saleId, cashReceived, attempt, reprint])

  /** La tirilla en pantalla es exactamente la de la venta actual. */
  const ticketMatchesSale = (): HTMLElement | null => {
    const el = ticketRef.current
    if (!el || !saleId) return null
    const owner = el.closest('[data-sale-id]')
    return owner && owner.getAttribute('data-sale-id') === saleId ? el : null
  }

  const printedSaleRef = useRef<string | null>(null)
  const handlePrint = () => {
    const el = ticketMatchesSale()
    if (!el) return
    printedSaleRef.current = saleId
    void printThermalTicket(el)
  }

  // Enter en el comprobante: imprime la tirilla; si ya salió, pasa a la siguiente venta.
  const enterActionRef = useRef<() => void>(() => {})
  enterActionRef.current = () => {
    if (view.status !== 'ready') return
    if (printedSaleRef.current === saleId || autoPrintedSaleRef.current === saleId) onClose()
    else handlePrint()
  }
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.repeat || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'BUTTON' || t.tagName === 'A' || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
      e.preventDefault()
      enterActionRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen])

  // Configuración → Punto de Venta: impresión automática de la tirilla al cobrar (una vez por venta,
  // y solo cuando la tirilla cargada es la de esta venta).
  const isReady = view.status === 'ready'
  const readySaleId = view.status === 'ready' ? view.saleId : null
  useEffect(() => {
    if (!isOpen || !readySaleId) return
    if (autoPrintedSaleRef.current === readySaleId) return
    let cancelled = false
    getRuntimeSettings().then((settings) => {
      if (cancelled || !settings.pos.autoPrintReceipt) return
      const el = ticketMatchesSale()
      if (!el || autoPrintedSaleRef.current === readySaleId) return
      autoPrintedSaleRef.current = readySaleId
      void printThermalTicket(el)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, readySaleId, reprint])

  if (!isOpen || !receipt) return null

  return (
    <div className="drawer-backdrop modal-center" onClick={onClose}>
      <div
        className="modal-card animate-scale-up"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="receipt-modal-title"
        style={{
          width: 'min(100%, 460px)',
          background: '#ffffff',
          borderRadius: 16,
          boxShadow: '0 24px 50px rgba(0, 27, 92, 0.22)',
          padding: 24,
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          border: '1px solid var(--line)',
        }}
      >
        {/* Header */}
        <div className="modal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="modal-header-title" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              className="modal-icon-badge"
              style={{
                width: 42,
                height: 42,
                borderRadius: 10,
                background: '#dcfce7',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <AppIcon name="check" size={20} color="#15803d" />
            </div>
            <div>
              <h3 id="receipt-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--navy)' }}>
                {reprint ? 'Reimprimir comprobante' : '¡Venta Exitosa!'}
              </h3>
              <p style={{ margin: '2px 0 0', fontSize: 12, color: '#15803d', fontWeight: 600 }}>
                {reprint ? `Venta ${receipt.invoiceNumber}` : 'Comprobante generado correctamente'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar recibo"
            style={{ width: 32, height: 32 }}
          >
            <AppIcon name="close" size={16} />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', background: '#f8fafc', padding: 12, borderRadius: 12, border: '1px solid var(--line)' }}>
          <style>{posThermalTicketStyles}</style>
          {view.status === 'ready' && view.invoiceError && (
            <div
              role="alert"
              style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10 }}
            >
              <AppIcon name="alertTriangle" size={16} />
              <span style={{ flex: 1 }}>No se emitió la factura electrónica: {view.invoiceError}</span>
              <button type="button" className="outline-button" onClick={() => setAttempt((n) => n + 1)} style={{ height: 32, fontSize: 12, fontWeight: 700 }}>
                Reintentar
              </button>
            </div>
          )}
          {view.status === 'ready' && !view.invoiceError && view.invoicePending && (
            <div
              role="status"
              style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10 }}
            >
              <AppIcon name="alertTriangle" size={16} />
              <span style={{ flex: 1 }}>
                {view.invoicePending} Puedes reintentar ahora o después desde Facturación → Reenviar pendientes.
              </span>
              <button type="button" className="outline-button" onClick={() => setAttempt((n) => n + 1)} style={{ height: 32, fontSize: 12, fontWeight: 700 }}>
                Reintentar
              </button>
            </div>
          )}
          {view.status === 'ready' && (
            <div data-sale-id={view.saleId} style={{ background: '#ffffff', padding: '12px 8px', border: '1px dashed #cbd5e1', borderRadius: 8 }}>
              <POSThermalTicket ref={ticketRef} data={view.data} voucherNumber={receipt.invoiceNumber} cashierName={receipt.cashierName} />
            </div>
          )}
          {(view.status === 'invoicing' || view.status === 'loading') && (
            <p role="status" style={{ margin: 0, padding: 24, textAlign: 'center', fontSize: 13, color: '#64748b' }}>
              {view.status === 'invoicing' ? 'Emitiendo factura electrónica...' : 'Cargando tirilla...'}
            </p>
          )}
          {view.status === 'error' && (
            <p role="alert" style={{ margin: 0, padding: 24, textAlign: 'center', fontSize: 13, color: '#b91c1c', fontWeight: 600 }}>
              {view.message}
            </p>
          )}
        </div>

        {/* Actions */}
        <a
          href={customerReceiptHref(receipt.saleId, {
            cashReceived,
          })}
          target="_blank"
          rel="noopener noreferrer"
          className="outline-button"
          style={{ height: 42, fontSize: 13, fontWeight: 700, gap: 6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none' }}
        >
          <AppIcon name="fileText" size={16} />
          <span>Imprimir para cliente (15×20)</span>
        </a>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 4 }}>
          <button
            type="button"
            onClick={handlePrint}
            disabled={!isReady}
            className="outline-button"
            style={{ flex: 1, height: 42, fontSize: 13, fontWeight: 700, gap: 6 }}
          >
            <AppIcon name="print" size={16} />
            <span>Imprimir Ticket (Enter)</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="primary-button"
            style={{ flex: 1, height: 42, fontSize: 13, fontWeight: 800, background: 'var(--navy)', gap: 6 }}
          >
            <span>Nueva Venta</span>
            <AppIcon name="chevronRight" size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
