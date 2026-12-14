'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Undo2, X, Search, KeyRound, CheckCircle2, AlertTriangle, Banknote, CreditCard, QrCode } from 'lucide-react'
import {
  loadSaleForReturn,
  searchPOSSales,
  submitPOSReturn,
  POSReturnError,
  type POSReturnResult,
  type POSReturnResume,
  type POSReturnSale,
  type POSReturnSaleOption,
} from '../services/pos-return.client'

interface POSReturnModalProps {
  isOpen: boolean
  /** Venta preseleccionada (desde Ventas del día); sin ella se busca por número. */
  saleId: string | null
  cashSessionId: string | null
  onClose: () => void
  /** Después de una devolución exitosa (para refrescar ventas y existencias). */
  onCompleted?: () => void
}

const REASONS = ['Producto defectuoso', 'El cliente no lo quiere', 'Error en la venta', 'Producto vencido o dañado', 'OTRO']

const formatCOP = (n: number) =>
  new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n || 0)

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/**
 * Devolución de una venta del POS: el cajero elige productos y cantidades, el encargado entrega
 * su código de un solo uso, y el sistema devuelve al inventario, emite la nota crédito y
 * reembolsa por el mismo medio del pago.
 */
export function POSReturnModal({ isOpen, saleId, cashSessionId, onClose, onCompleted }: POSReturnModalProps) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const [search, setSearch] = useState('')
  const [options, setOptions] = useState<POSReturnSaleOption[]>([])
  const [searching, setSearching] = useState(false)

  const [currentSaleId, setCurrentSaleId] = useState<string | null>(null)
  const [sale, setSale] = useState<POSReturnSale | null>(null)
  const [loadingSale, setLoadingSale] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [reason, setReason] = useState(REASONS[0])
  const [customReason, setCustomReason] = useState('')
  const [cardReference, setCardReference] = useState('')
  const [code, setCode] = useState('')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resume, setResume] = useState<POSReturnResume | null>(null)
  const [result, setResult] = useState<POSReturnResult | null>(null)

  // Reiniciar al abrir
  useEffect(() => {
    if (!isOpen) return
    setSearch('')
    setOptions([])
    setCurrentSaleId(saleId)
    setSale(null)
    setQuantities({})
    setReason(REASONS[0])
    setCustomReason('')
    setCardReference('')
    setCode('')
    setError(null)
    setResume(null)
    setResult(null)
  }, [isOpen, saleId])

  // Buscar ventas por número
  useEffect(() => {
    if (!isOpen || currentSaleId) return
    const q = search.trim()
    if (q.length < 2) {
      setOptions([])
      return
    }
    let active = true
    setSearching(true)
    const t = setTimeout(() => {
      searchPOSSales(q)
        .then((list) => active && setOptions(list))
        .catch(() => active && setOptions([]))
        .finally(() => active && setSearching(false))
    }, 300)
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [isOpen, search, currentSaleId])

  // Cargar la venta elegida
  useEffect(() => {
    if (!isOpen || !currentSaleId) return
    let active = true
    setLoadingSale(true)
    setError(null)
    loadSaleForReturn(currentSaleId)
      .then((s) => active && setSale(s))
      .catch((e) => active && setError(e instanceof Error ? e.message : 'No fue posible cargar la venta.'))
      .finally(() => active && setLoadingSale(false))
    return () => {
      active = false
    }
  }, [isOpen, currentSaleId])

  const selectedItems = useMemo(
    () =>
      (sale?.lines || [])
        .map((l) => ({ line: l, qty: quantities[l.productId] || 0 }))
        .filter((x) => x.qty > 0),
    [sale, quantities]
  )
  const estimatedTotal = selectedItems.reduce((acc, x) => acc + x.qty * x.line.unitTotal, 0)

  const methods = sale?.paymentMethods || []
  const hasCash = methods.includes('CASH')
  const hasCard = methods.includes('CREDIT_CARD') || methods.includes('DEBIT_CARD')
  const hasTransfer = methods.includes('BANK_TRANSFER')
  const isCreditSale = methods.includes('CREDIT')
  const finalReason = reason === 'OTRO' ? customReason.trim() : reason

  if (!isOpen || !mounted) return null

  const canSubmit =
    !submitting &&
    Boolean(cashSessionId) &&
    (resume
      ? !hasCard || cardReference.length >= 4
      : Boolean(sale) &&
        !isCreditSale &&
        selectedItems.length > 0 &&
        finalReason.length >= 5 &&
        code.length === 6 &&
        (!hasCard || cardReference.length >= 4))

  // Qué falta para poder devolver (el botón deshabilitado sin explicación confundía).
  const missingStep = submitting || result
    ? null
    : !cashSessionId
      ? 'Abre tu caja para hacer devoluciones.'
      : resume
        ? hasCard && cardReference.length < 4 ? 'Escribe el número de la anulación del datáfono.' : null
        : !sale || isCreditSale
          ? null
          : selectedItems.length === 0
            ? 'Escribe cuántas unidades devuelve (columna "Devolver").'
            : finalReason.length < 5
              ? 'Escribe el motivo de la devolución.'
              : hasCard && cardReference.length < 4
                ? 'Escribe el número de la anulación del datáfono.'
                : code.length !== 6
                  ? 'Escribe el código de 6 dígitos del encargado.'
                  : null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sale || !cashSessionId || !canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await submitPOSReturn(sale.id, {
        reason: finalReason.length >= 5 ? finalReason : 'Devolución POS',
        cashSessionId,
        cardReference: hasCard ? cardReference : undefined,
        ...(resume
          ? { resume: { returnId: resume.returnId, authorizationId: resume.authorizationId } }
          : {
              authorizationCode: code,
              items: selectedItems.map((x) => ({ productId: x.line.productId, quantity: x.qty })),
            }),
      })
      setResult(res)
      setResume(null)
      onCompleted?.()
    } catch (err) {
      if (err instanceof POSReturnError) {
        setError(err.message)
        if (err.resume) setResume(err.resume)
        if (err.stage === 'AUTHORIZATION') setCode('')
      } else {
        setError(err instanceof Error ? err.message : 'No fue posible registrar la devolución.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const refundLabel = (method: string, status: string, amount: number, reference: string | null) => {
    if (method === 'CASH') return `Entrega ${formatCOP(amount)} en efectivo de la caja.`
    if (method === 'CARD') return `${formatCOP(amount)} reversados en el datáfono Redeban${reference ? ` (${reference})` : ''}.`
    return `${formatCOP(amount)} por transferencia: ${status === 'PENDING' ? 'pendiente, la devuelve tesorería' : 'devuelta'}.`
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onClick={submitting ? undefined : onClose}>
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-return-title"
        className="w-full max-w-2xl max-h-[92vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
      >
        {/* Encabezado */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 shrink-0 rounded-lg grid place-items-center bg-red-50 text-red-700" aria-hidden="true">
              <Undo2 className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2 id="pos-return-title" className="text-base font-extrabold text-slate-900">
                Devolución de venta
              </h2>
              <p className="text-xs text-slate-500 truncate">
                {sale ? `${sale.saleNumber} · ${formatDate(sale.createdAt)} · ${sale.customerName}` : 'Busca la venta por el número de factura o de venta'}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={submitting} className="icon-button" aria-label="Cerrar">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {result ? (
            // Resultado
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-emerald-700">
                <CheckCircle2 className="w-5 h-5" />
                <strong>Devolución {result.returnCode || ''} registrada</strong>
              </div>
              <ul className="space-y-2 text-sm text-slate-800">
                {result.refunds.map((r, i) => (
                  <li key={i} className="flex items-start gap-2 p-3 rounded-lg bg-slate-50 border border-slate-200">
                    {r.method === 'CASH' ? (
                      <Banknote className="w-4 h-4 mt-0.5 text-emerald-700" />
                    ) : r.method === 'CARD' ? (
                      <CreditCard className="w-4 h-4 mt-0.5 text-blue-700" />
                    ) : (
                      <QrCode className="w-4 h-4 mt-0.5 text-purple-700" />
                    )}
                    <span>{refundLabel(r.method, r.status, r.amount, r.reference)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-slate-600">
                Nota crédito <b>{result.creditNote.number}</b>:{' '}
                {result.creditNote.dianStatus === 'ACCEPTED'
                  ? 'aceptada por la DIAN.'
                  : `${result.creditNote.message || 'enviada a la DIAN'} (se puede reintentar desde Facturación).`}
              </p>
              <p className="text-xs text-slate-500">La mercancía volvió al inventario de la sede.</p>
            </div>
          ) : !currentSaleId ? (
            // Buscar venta
            <div className="space-y-2">
              <label htmlFor="pos-return-search" className="text-xs font-bold text-slate-700">
                Número de la factura (FB…) o de la venta (VTA-…)
              </label>
              <div className="flex items-center gap-2 h-11 px-3 rounded-lg border-2 border-slate-300 bg-slate-50">
                <Search className="w-4 h-4 text-slate-500" />
                <input
                  id="pos-return-search"
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="N.º de factura (FB449) o de venta (VTA-2026-000451)"
                  className="flex-1 bg-transparent outline-none text-sm font-semibold text-slate-900"
                />
              </div>
              {searching && <p className="text-xs text-slate-500">Buscando…</p>}
              {!searching && search.trim().length >= 2 && options.length === 0 && (
                <p className="text-xs text-slate-500">No se encontraron ventas del POS con ese número.</p>
              )}
              <ul className="space-y-1.5">
                {options.map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      onClick={() => setCurrentSaleId(o.id)}
                      className="w-full text-left p-3 rounded-lg border border-slate-200 hover:border-slate-400 flex items-center justify-between gap-3"
                    >
                      <span>
                        <span className="font-mono font-bold text-sm text-slate-900">{o.saleNumber}</span>
                        <span className="block text-xs text-slate-500">
                          {formatDate(o.createdAt)} · {o.customerName}
                        </span>
                      </span>
                      <span className="font-black text-sm text-slate-900">{formatCOP(o.totalAmount)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : loadingSale || !sale ? (
            <p className="text-sm text-slate-500">{loadingSale ? 'Cargando venta…' : ''}</p>
          ) : (
            <>
              {isCreditSale && (
                <p role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                  Esta venta fue a crédito: la devolución se hace desde Ventas / Cartera.
                </p>
              )}
              {sale.status === 'CANCELLED' && (
                <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">
                  La venta está anulada.
                </p>
              )}

              {/* Productos */}
              {/* 1. Qué devuelve: una fila por producto con botones − / + (antes la columna se cortaba) */}
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-600">1. ¿Qué devuelve?</h3>
                  {!resume && (
                    <button
                      type="button"
                      className="outline-button compact"
                      disabled={submitting}
                      onClick={() =>
                        setQuantities(
                          Object.fromEntries(sale.lines.map((l) => [l.productId, Math.max(0, l.soldQuantity - l.returnedQuantity)]))
                        )
                      }
                    >
                      Devolver todo
                    </button>
                  )}
                </div>
                <ul className="space-y-2">
                  {sale.lines.map((l) => {
                    const max = Math.max(0, l.soldQuantity - l.returnedQuantity)
                    const value = quantities[l.productId] || 0
                    const locked = max <= 0 || Boolean(resume) || submitting
                    const setQty = (v: number) =>
                      setQuantities((prev) => ({ ...prev, [l.productId]: Math.min(max, Math.max(0, v)) }))
                    return (
                      <li
                        key={l.productId}
                        className={`flex items-center gap-3 rounded-xl border p-3 ${value > 0 ? 'border-red-300 bg-red-50/40' : 'border-slate-200'}`}
                      >
                        <div className="min-w-0 flex-1">
                          <strong className="block text-sm text-slate-900" style={{ wordBreak: 'break-word' }}>{l.name}</strong>
                          <small className="text-xs text-slate-500">
                            {formatCOP(l.unitTotal)} c/u · vendidas {l.soldQuantity}
                            {l.returnedQuantity > 0 ? ` · ya devueltas ${l.returnedQuantity}` : ''}
                          </small>
                        </div>
                        {max <= 0 ? (
                          <span className="text-xs font-bold text-slate-400">Ya devuelto</span>
                        ) : (
                          <div className="flex items-center gap-1 shrink-0" role="group" aria-label={`Unidades a devolver de ${l.name}`}>
                            <button type="button" className="outline-button compact" style={{ width: 34, padding: 0, justifyContent: 'center' }} disabled={locked || value <= 0} onClick={() => setQty(value - 1)} aria-label="Una menos">
                              −
                            </button>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={value === 0 ? '' : String(value)}
                              disabled={locked}
                              onChange={(e) => setQty(Number(e.target.value.replace(',', '.')) || 0)}
                              placeholder="0"
                              aria-label={`Unidades a devolver de ${l.name}`}
                              className="w-14 h-9 text-center rounded-md border-2 border-slate-300 font-extrabold text-base"
                            />
                            <button type="button" className="outline-button compact" style={{ width: 34, padding: 0, justifyContent: 'center' }} disabled={locked || value >= max} onClick={() => setQty(value + 1)} aria-label="Una más">
                              +
                            </button>
                            <span className="text-xs text-slate-500 w-10 text-right">de {max}</span>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
                <div className="flex items-center justify-between rounded-xl bg-slate-900 text-white px-4 py-3">
                  <span className="text-sm">Total a devolver (con IVA)</span>
                  <strong className="text-xl font-black">{formatCOP(estimatedTotal)}</strong>
                </div>
              </section>

              {/* 2. Motivo */}
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs font-bold text-slate-700">
                  2. Motivo
                  <select
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    disabled={Boolean(resume) || submitting}
                    className="mt-1 w-full h-10 px-2 rounded-lg border border-slate-300 text-sm font-medium"
                  >
                    {REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r === 'OTRO' ? 'Otro motivo' : r}
                      </option>
                    ))}
                  </select>
                </label>
                {reason === 'OTRO' && (
                  <label className="text-xs font-bold text-slate-700">
                    Describe el motivo
                    <input
                      value={customReason}
                      onChange={(e) => setCustomReason(e.target.value)}
                      maxLength={200}
                      disabled={Boolean(resume) || submitting}
                      className="mt-1 w-full h-10 px-2 rounded-lg border border-slate-300 text-sm"
                    />
                  </label>
                )}
              </div>

              {/* Cómo se devuelve el dinero */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-sm text-slate-700">
                <strong className="block text-xs uppercase tracking-wide text-slate-600">3. Devolución del dinero</strong>
                {hasCash && (
                  <p className="flex items-center gap-2">
                    <Banknote className="w-4 h-4 text-emerald-700" /> Lo pagado en efectivo sale de tu caja abierta.
                  </p>
                )}
                {hasTransfer && (
                  <p className="flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-purple-700" /> Lo pagado por transferencia queda pendiente para que
                    tesorería lo devuelva.
                  </p>
                )}
                {hasCard && (
                  <div className="space-y-1">
                    <p className="flex items-center gap-2">
                      <CreditCard className="w-4 h-4 text-blue-700" /> Lo pagado con tarjeta: haz la anulación o reverso en
                      el datáfono Redeban y escribe su número.
                    </p>
                    <input
                      value={cardReference}
                      onChange={(e) => setCardReference(e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 12))}
                      placeholder="Número del reverso Redeban"
                      inputMode="numeric"
                      aria-label="Número del reverso Redeban"
                      disabled={submitting}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-bold tracking-wider"
                    />
                  </div>
                )}
                {!cashSessionId && (
                  <p role="alert" className="text-red-700">Abre tu turno de caja para hacer devoluciones.</p>
                )}
              </div>

              {/* Código del encargado */}
              {!resume && (
                <label className="block text-xs font-bold text-slate-700">
                  <span className="flex items-center gap-1.5">
                    <KeyRound className="w-4 h-4 text-orange-700" /> 4. Código de autorización del encargado
                  </span>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••••"
                    disabled={submitting}
                    className="mt-1 w-full h-12 text-center text-2xl tracking-[0.4em] font-mono font-extrabold rounded-lg border-2 border-slate-300"
                  />
                </label>
              )}
            </>
          )}

          {error && (
            <div role="alert" className="flex items-start gap-2 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                {error}
                {resume && ' Puedes reintentar sin pedir otro código.'}
              </span>
            </div>
          )}
        </div>

        {missingStep && (
          <p className="px-5 pt-2 text-xs font-semibold text-amber-700 text-right">{missingStep}</p>
        )}
        {/* Pie */}
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-slate-200 bg-white">
          {currentSaleId && !saleId && !result && !resume ? (
            <button
              type="button"
              className="outline-button"
              disabled={submitting}
              onClick={() => {
                setCurrentSaleId(null)
                setSale(null)
                setQuantities({})
                setError(null)
              }}
            >
              Otra venta
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="outline-button" onClick={onClose} disabled={submitting}>
              {result ? 'Cerrar' : 'Cancelar'}
            </button>
            {!result && sale && (
              <button type="submit" className="primary-button" disabled={!canSubmit} style={{ background: 'var(--red)' }}>
                {submitting ? 'Procesando…' : resume ? 'Reintentar' : 'Devolver'}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>,
    document.body
  )
}
