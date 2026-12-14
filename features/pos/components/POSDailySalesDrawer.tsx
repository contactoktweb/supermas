'use client'

import React, { useState } from 'react'
import { POSDailySaleSummary } from '../types'
import { X, Banknote, CreditCard, QrCode, Layers, RefreshCw, ShoppingBag, Undo2, Printer, Receipt, Wallet } from 'lucide-react'
import { displayLabel, PAYMENT_METHOD_LABELS } from '@/lib/labels/display-labels'

interface POSDailySalesDrawerProps {
  isOpen: boolean
  onClose: () => void
  sales: POSDailySaleSummary[]
  loading: boolean
  cashierName: string
  cashRegisterNumber: string
  onRefresh: () => void
  /** Abre la devolución de una venta (código del encargado) */
  onReturnSale?: (saleId: string) => void
  /** Abre la devolución buscando cualquier venta del POS por número de factura o de venta */
  onSearchReturn?: () => void
  /** Reimprime la tirilla de una venta (con su factura electrónica si la tiene) */
  onReprintSale?: (sale: POSDailySaleSummary) => void
}

type Filter = 'ALL' | 'RETURNS'

const money = (v: number) => `$${Math.round(v).toLocaleString('es-CO')}`

const METHOD_STYLE: Record<string, { icon: React.ElementType; className: string }> = {
  EFECTIVO: { icon: Banknote, className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  TARJETA: { icon: CreditCard, className: 'bg-blue-50 text-blue-700 border-blue-200' },
  TRANSFERENCIA: { icon: QrCode, className: 'bg-purple-50 text-purple-700 border-purple-200' },
  MIXTO: { icon: Layers, className: 'bg-amber-50 text-amber-700 border-amber-200' },
  CREDITO: { icon: Wallet, className: 'bg-slate-100 text-slate-700 border-slate-200' },
}

export const POSDailySalesDrawer: React.FC<POSDailySalesDrawerProps> = ({
  isOpen,
  onClose,
  sales,
  loading,
  cashierName,
  cashRegisterNumber,
  onRefresh,
  onReturnSale,
  onSearchReturn,
  onReprintSale,
}) => {
  const [filter, setFilter] = useState<Filter>('ALL')
  if (!isOpen) return null

  // Totales: vendido, devuelto y neto (lo que debe quedar por esas ventas).
  const returnedOf = (s: POSDailySaleSummary) => Math.min(s.totalAmount, s.returnedAmount || 0)
  const netOf = (s: POSDailySaleSummary) => s.totalAmount - returnedOf(s)
  const grossTotal = sales.reduce((a, s) => a + s.totalAmount, 0)
  const returnedTotal = sales.reduce((a, s) => a + returnedOf(s), 0)
  const netTotal = grossTotal - returnedTotal
  const withReturns = sales.filter((s) => returnedOf(s) > 0)
  const byMethod = (m: string) => sales.filter((s) => s.paymentMethod === m).reduce((a, s) => a + netOf(s), 0)
  const methods = [
    { key: 'EFECTIVO', label: 'Efectivo', value: byMethod('EFECTIVO') },
    { key: 'TARJETA', label: 'Tarjeta', value: byMethod('TARJETA') },
    { key: 'TRANSFERENCIA', label: 'Transferencia', value: byMethod('TRANSFERENCIA') },
    { key: 'MIXTO', label: 'Mixto', value: byMethod('MIXTO') },
  ].filter((m) => m.value > 0 || m.key !== 'MIXTO')

  const list = filter === 'RETURNS' ? withReturns : sales

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-black/50 animate-in fade-in duration-200" onClick={onClose}>
      <div className="absolute inset-y-0 right-0 max-w-full flex pl-10">
        <aside
          className="w-screen max-w-md bg-slate-50 shadow-2xl border-l border-slate-200 flex flex-col animate-in slide-in-from-right duration-300"
          onClick={(e) => e.stopPropagation()}
          aria-label="Ventas del turno"
        >
          {/* Encabezado */}
          <header className="bg-white px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-slate-900">Ventas del turno</h2>
              <p className="text-xs text-slate-500 truncate">
                {cashierName} · <span className="font-semibold text-emerald-700">{cashRegisterNumber}</span>
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {onSearchReturn && (
                <button
                  type="button"
                  onClick={onSearchReturn}
                  style={{ fontSize: 12 }}
                  className="h-9 px-3 text-xs font-bold rounded-lg border border-red-200 text-red-700 bg-red-50 hover:bg-red-100 flex items-center gap-1.5"
                  title="Devolución de cualquier venta (buscar por número de factura o de venta)"
                >
                  <Undo2 className="w-4 h-4" />
                  Devolución
                </button>
              )}
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                className="w-9 h-9 grid place-items-center text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 disabled:opacity-50"
                aria-label="Actualizar"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="w-9 h-9 grid place-items-center text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100"
                aria-label="Cerrar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </header>

          {/* Resumen */}
          <section className="p-4 space-y-3 border-b border-slate-200 bg-white">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-slate-200 p-3">
                <p className="text-[11px] font-semibold text-slate-500">Ventas ({sales.length})</p>
                <p className="text-base font-black text-slate-900">{money(grossTotal)}</p>
              </div>
              <div className={`rounded-xl border p-3 ${returnedTotal > 0 ? 'border-red-200 bg-red-50' : 'border-slate-200'}`}>
                <p className="text-[11px] font-semibold text-slate-500">Devoluciones ({withReturns.length})</p>
                <p className={`text-base font-black ${returnedTotal > 0 ? 'text-red-700' : 'text-slate-400'}`}>
                  {returnedTotal > 0 ? `-${money(returnedTotal)}` : '$0'}
                </p>
              </div>
              <div className="rounded-xl bg-slate-900 p-3 text-white">
                <p className="text-[11px] font-semibold text-slate-300">Neto del turno</p>
                <p className="text-base font-black">{money(netTotal)}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {methods.map((m) => {
                const st = METHOD_STYLE[m.key]
                const Icon = st.icon
                return (
                  <span key={m.key} className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-semibold ${st.className}`}>
                    <Icon className="w-3.5 h-3.5" />
                    {m.label}
                    <strong className="font-black">{money(m.value)}</strong>
                  </span>
                )
              })}
            </div>
          </section>

          {/* Filtro */}
          <div className="px-4 pt-3">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-200/70" role="tablist" aria-label="Filtrar ventas">
              {([
                ['ALL', `Todas (${sales.length})`],
                ['RETURNS', `Con devolución (${withReturns.length})`],
              ] as [Filter, string][]).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  onClick={() => setFilter(key)}
                  style={{ fontSize: 12 }}
                  className={`h-8 rounded-lg text-xs font-bold transition-colors ${
                    filter === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Lista */}
          <div className="flex-1 overflow-y-auto p-4 space-y-2">
            {loading && sales.length === 0 ? (
              <p className="text-center text-sm text-slate-500 py-10">Cargando ventas…</p>
            ) : list.length === 0 ? (
              <div className="text-center py-14">
                <ShoppingBag className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                <p className="text-slate-600 font-semibold text-sm">
                  {filter === 'RETURNS' ? 'No hay devoluciones en este turno' : 'Aún no hay ventas en este turno'}
                </p>
              </div>
            ) : (
              list.map((sale) => {
                const st = METHOD_STYLE[sale.paymentMethod] || METHOD_STYLE.EFECTIVO
                const Icon = st.icon
                const returned = returnedOf(sale)
                // Tolerancia de $1 por redondeo de centavos.
                const fullyReturned = returned > 0 && returned >= sale.totalAmount - 1
                return (
                  <article
                    key={sale.saleId || sale.id || sale.saleNumber}
                    className={`rounded-xl border bg-white p-3 ${returned > 0 ? 'border-red-200' : 'border-slate-200'}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                          <Receipt className="w-3.5 h-3.5 text-slate-400" />
                          {sale.electronicNumber || sale.saleNumber}
                          <span className="text-xs font-medium text-slate-400">· {sale.time}</span>
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {sale.electronicNumber ? `${sale.saleNumber} · ` : ''}
                          {sale.customerName}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        {returned > 0 ? (
                          <>
                            <p className="text-[11px] text-slate-400 line-through">{money(sale.totalAmount)}</p>
                            <p className="text-sm font-black text-slate-900">{money(netOf(sale))}</p>
                          </>
                        ) : (
                          <p className="text-sm font-black text-slate-900">{money(sale.totalAmount)}</p>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-bold ${st.className}`}>
                          <Icon className="w-3 h-3" />
                          {displayLabel(PAYMENT_METHOD_LABELS, sale.paymentMethod)}
                        </span>
                        {returned > 0 && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-red-200 bg-red-50 text-red-700 text-[11px] font-bold"
                            title={sale.returnCodes?.join(', ')}
                          >
                            <Undo2 className="w-3 h-3" />
                            {fullyReturned ? 'Devolución' : 'Devolución parcial'} -{money(returned)}
                          </span>
                        )}
                      </div>
                      {sale.saleId && (onReprintSale || onReturnSale) && (
                        <div className="flex items-center gap-1 shrink-0">
                          {onReprintSale && (
                            <button
                              type="button"
                              onClick={() => onReprintSale(sale)}
                              className="h-7 px-2 rounded-md text-[11px] font-bold text-slate-700 hover:bg-slate-100 flex items-center gap-1"
                              style={{ fontSize: 12 }}
                            >
                              <Printer className="w-3.5 h-3.5" />
                              Reimprimir
                            </button>
                          )}
                          {onReturnSale && !fullyReturned && (
                            <button
                              type="button"
                              onClick={() => onReturnSale(sale.saleId)}
                              className="h-7 px-2 rounded-md text-[11px] font-bold text-red-700 hover:bg-red-50 flex items-center gap-1"
                              style={{ fontSize: 12 }}
                            >
                              <Undo2 className="w-3.5 h-3.5" />
                              Devolver
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {returned > 0 && sale.returnCodes && sale.returnCodes.length > 0 && (
                      <p className="mt-1.5 text-[11px] text-red-700/80">{sale.returnCodes.join(' · ')}</p>
                    )}
                  </article>
                )
              })
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
