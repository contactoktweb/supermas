'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'
import { TablePagination } from '@/components/ui/TablePagination'
import { formatDateTimeCO } from '@/lib/utils'
import { cashSessionService } from '../../services/cash-session.service'
import type { POSAuthorizationCode, POSAuthorizationLogEntry } from '../../types'
import { REDUCED_MOTION_CLASS, getErrorMessage } from './cashUi'

const LOG_PAGE_SIZE = 20

const ACTION_LABELS: Record<string, string> = {
  REMOVE_ITEM: 'Quitó producto',
  REDUCE_QUANTITY: 'Redujo cantidad',
  CLEAR_CART: 'Vació factura',
  DISCOUNT: 'Descuento',
  RETURN: 'Devolución',
}

const formatCOP = (value: unknown) =>
  new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(
    Number(value) || 0
  )

/** Texto corto con lo que se autorizó, según la acción. */
function describeEntry(entry: POSAuthorizationLogEntry): string {
  const d = entry.details || {}
  switch (entry.action) {
    case 'REMOVE_ITEM':
      return `${d.quantity ?? '?'} und · ${formatCOP(d.line_total)}`
    case 'REDUCE_QUANTITY':
      return `De ${d.from_quantity ?? '?'} a ${d.to_quantity ?? '?'} (−${d.removed_quantity ?? '?'}) · ${formatCOP(d.removed_total)}`
    case 'CLEAR_CART':
      return `${d.items_count ?? '?'} producto(s) · ${formatCOP(d.total)}`
    case 'RETURN': {
      const items = Array.isArray(d.items) ? d.items : []
      const units = items.reduce((acc: number, i: any) => acc + (Number(i.quantity) || 0), 0)
      return `${units} und de ${items.length} producto(s)${d.reason ? ` · ${d.reason}` : ''}`
    }
    case 'DISCOUNT':
      return `${entry.discountPercent ?? d.discount_percent ?? '?'}%${d.reason ? ` · ${d.reason}` : ''}`
    default:
      return ''
  }
}

function useCountdown(expiresAt: string | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!expiresAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expiresAt])
  if (!expiresAt) return 0
  return Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000))
}

/**
 * Para el administrador o encargado de caja: genera códigos de un solo uso que el cajero pide
 * para quitar, reducir, vaciar o descontar en la factura POS, y muestra el registro de su uso.
 */
export function PosAuthorizationPanel() {
  const [current, setCurrent] = useState<POSAuthorizationCode | null>(null)
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const [log, setLog] = useState<POSAuthorizationLogEntry[]>([])
  const [logTotal, setLogTotal] = useState(0)
  const [logPage, setLogPage] = useState(1)
  const [logLoading, setLogLoading] = useState(true)
  const [logError, setLogError] = useState<string | null>(null)

  const secondsLeft = useCountdown(current?.expiresAt ?? null)
  const expired = Boolean(current) && secondsLeft <= 0

  const loadLog = useCallback(async (page: number) => {
    try {
      setLogLoading(true)
      setLogError(null)
      const res = await cashSessionService.listAuthorizations(page, LOG_PAGE_SIZE)
      setLog(res.data)
      setLogTotal(res.total)
    } catch (err) {
      setLogError(getErrorMessage(err, 'No fue posible consultar el registro de autorizaciones.'))
    } finally {
      setLogLoading(false)
    }
  }, [])

  useEffect(() => {
    loadLog(logPage)
  }, [loadLog, logPage])

  const handleGenerate = async () => {
    try {
      setGenerating(true)
      setGenError(null)
      setCopied(false)
      setCurrent(await cashSessionService.generateAuthorizationCode())
    } catch (err) {
      setGenError(getErrorMessage(err, 'No fue posible generar el código.'))
    } finally {
      setGenerating(false)
    }
  }

  const handleCopy = async () => {
    if (!current) return
    try {
      await navigator.clipboard.writeText(current.code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0')
  const ss = String(secondsLeft % 60).padStart(2, '0')

  return (
    <section
      aria-labelledby="pos-auth-panel-title"
      className={`page-enter bg-white rounded-xl border border-gray-200 shadow-xs p-5 flex flex-col gap-4 ${REDUCED_MOTION_CLASS}`}
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <span
            className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center bg-orange-50 text-orange-700"
            aria-hidden="true"
          >
            <AppIcon name="key" size={20} />
          </span>
          <div className="min-w-0">
            <h2 id="pos-auth-panel-title" className="text-sm font-bold text-gray-900">
              Códigos de autorización del POS
            </h2>
            <p className="text-xs text-gray-500">
              El cajero lo pide para quitar productos, bajar cantidades, vaciar la factura o dar descuentos.
              Sirve una sola vez y vence a los 10 minutos.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {current && !expired && (
            <>
              <output
                aria-label={`Código: ${current.code.split('').join(' ')}`}
                className="min-w-[8.5rem] text-center px-4 py-2 rounded-lg bg-slate-50 border border-slate-200 font-mono text-xl font-bold tracking-[0.3em] text-gray-900 select-all"
              >
                {current.code}
              </output>
              <span className="text-xs text-gray-500" aria-live="polite">
                Vence en {mm}:{ss}
              </span>
              <button type="button" className={`outline-button compact ${REDUCED_MOTION_CLASS}`} onClick={handleCopy}>
                <AppIcon name={copied ? 'check' : 'copy'} size={14} />
                <span>{copied ? 'Copiado' : 'Copiar'}</span>
              </button>
            </>
          )}
          {current && expired && <span className="text-xs text-gray-500">El último código venció.</span>}
          <button
            type="button"
            className={`primary-button compact ${REDUCED_MOTION_CLASS}`}
            onClick={handleGenerate}
            disabled={generating}
          >
            <AppIcon name="plus" size={14} />
            <span>{generating ? 'Generando…' : current ? 'Generar otro' : 'Generar código'}</span>
          </button>
        </div>
      </div>

      {genError && (
        <p role="alert" className="text-xs text-red-700 flex items-center gap-1.5">
          <AppIcon name="warning" size={14} />
          {genError}
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-gray-900">Registro de eliminaciones y descuentos</h3>
        <button
          type="button"
          className={`outline-button compact ${REDUCED_MOTION_CLASS}`}
          onClick={() => loadLog(logPage)}
          disabled={logLoading}
        >
          <AppIcon name="refresh" size={14} />
          <span>Actualizar</span>
        </button>
      </div>

      {logError ? (
        <p role="alert" className="text-xs text-red-700">
          {logError}
        </p>
      ) : logLoading && log.length === 0 ? (
        <div className="h-24 rounded-lg bg-gray-100 animate-pulse motion-reduce:animate-none" aria-hidden="true" />
      ) : log.length === 0 ? (
        <p className="text-xs text-gray-500">Todavía no hay autorizaciones usadas.</p>
      ) : (
        <div className="table-panel">
          <div className="table-scroll">
            <table aria-label="Registro de autorizaciones del POS">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Acción</th>
                  <th>Producto</th>
                  <th>Detalle</th>
                  <th>Cajero</th>
                  <th>Autorizó</th>
                  <th>Sede</th>
                  <th>Venta</th>
                </tr>
              </thead>
              <tbody>
                {log.map((entry) => (
                  <tr key={entry.id}>
                    <td className="whitespace-nowrap">{formatDateTimeCO(entry.usedAt)}</td>
                    <td>
                      <span className={`state ${entry.action === 'DISCOUNT' ? 'stock-bajo' : 'agotado'}`}>
                        {ACTION_LABELS[entry.action] || entry.action}
                      </span>
                    </td>
                    <td>
                      {entry.action === 'CLEAR_CART' ? (
                        <span className="text-gray-500">Toda la factura</span>
                      ) : entry.action === 'RETURN' ? (
                        <span className="text-gray-500">Venta {entry.details?.sale_number || ''}</span>
                      ) : (
                        <>
                          <strong>{entry.productName || 'Producto'}</strong>
                          {entry.productSku && <small className="mono block">{entry.productSku}</small>}
                        </>
                      )}
                    </td>
                    <td>{describeEntry(entry)}</td>
                    <td>{entry.cashierName}</td>
                    <td>{entry.approverName}</td>
                    <td>{entry.locationName || '—'}</td>
                    <td className="mono">{entry.saleNumber || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={logPage}
            pageSize={LOG_PAGE_SIZE}
            totalRecords={logTotal}
            onPageChange={setLogPage}
            recordLabel="autorizaciones"
          />
        </div>
      )}
    </section>
  )
}
