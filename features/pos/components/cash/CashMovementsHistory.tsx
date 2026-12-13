'use client'

import React, { useEffect, useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'
import type { CashMovement } from '../../types'
import { cashSessionService } from '../../services/cash-session.service'
import { formatCOP, formatDateTime } from './cashUi'

const TYPE_LABEL: Record<string, { label: string; sign: '+' | '-'; className: string }> = {
  OPENING_FLOAT: { label: 'Base inicial', sign: '+', className: 'text-gray-700' },
  CASH_IN: { label: 'Entrada (inyección)', sign: '+', className: 'text-emerald-700' },
  CASH_OUT: { label: 'Salida (retiro)', sign: '-', className: 'text-red-700' },
  SALE_CASH: { label: 'Venta en efectivo', sign: '+', className: 'text-gray-700' },
}

interface CashMovementsHistoryProps {
  sessionId: string
  /** Cambia el valor para volver a consultar (por ejemplo, tras registrar un movimiento). */
  refreshKey?: number
  title?: string
}

/**
 * Historial de la plata que entró o salió de la gaveta en un turno (base, inyecciones y retiros),
 * en orden de hora, con quién lo registró y el motivo. Se muestra al registrar movimientos,
 * al final del arqueo y en el histórico de turnos.
 */
export function CashMovementsHistory({ sessionId, refreshKey = 0, title = 'Historial de movimientos del turno' }: CashMovementsHistoryProps) {
  const [movements, setMovements] = useState<CashMovement[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setError(null)
    cashSessionService
      .getMovements(sessionId)
      .then((rows) => {
        if (!alive) return
        // Orden cronológico: primero lo más antiguo, para leerlo como pasó el turno.
        setMovements([...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : 'No se pudo cargar el historial.')
      })
    return () => {
      alive = false
    }
  }, [sessionId, refreshKey])

  const totalIn = (movements || []).filter((m) => m.type === 'CASH_IN').reduce((s, m) => s + m.amount, 0)
  const totalOut = (movements || []).filter((m) => m.type === 'CASH_OUT').reduce((s, m) => s + m.amount, 0)

  return (
    <section className="p-3 rounded-xl bg-white border border-slate-200 space-y-2 text-[11px]" aria-label={title}>
      <h4 className="font-extrabold uppercase tracking-wider text-[var(--navy)] flex items-center gap-1.5">
        <AppIcon name="arrowLeftRight" size={13} />
        <span>{title}</span>
      </h4>

      {error ? (
        <p role="alert" className="text-red-700">{error}</p>
      ) : movements === null ? (
        <p className="text-gray-500" aria-busy="true">Cargando movimientos...</p>
      ) : movements.length === 0 ? (
        <p className="text-gray-500">No hay movimientos de efectivo registrados en este turno.</p>
      ) : (
        <>
          <ol className="divide-y divide-slate-100">
            {movements.map((m) => {
              const meta = TYPE_LABEL[m.type] || { label: m.type, sign: '+' as const, className: 'text-gray-700' }
              return (
                <li key={m.id} className="py-1.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-bold text-gray-800">{meta.label}</p>
                    <p className="text-gray-500">
                      {formatDateTime(m.createdAt)} · {m.authorizerName || 'Cajero'}
                    </p>
                    {m.reason && <p className="text-gray-600 break-words">{m.reason}</p>}
                  </div>
                  <span className={`font-mono font-bold whitespace-nowrap ${meta.className}`}>
                    {meta.sign} {formatCOP(m.amount)}
                  </span>
                </li>
              )
            })}
          </ol>
          <dl className="pt-2 border-t border-slate-200 space-y-1">
            <div className="flex justify-between gap-3">
              <dt className="text-gray-600">Total entradas (inyecciones)</dt>
              <dd className="font-mono font-bold text-emerald-700">{formatCOP(totalIn)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-gray-600">Total salidas (retiros)</dt>
              <dd className="font-mono font-bold text-red-700">{formatCOP(totalOut)}</dd>
            </div>
          </dl>
        </>
      )}
    </section>
  )
}
