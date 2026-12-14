'use client'

import React, { useEffect, useState } from 'react'
import Link from 'next/link'
import { AppIcon } from '@/components/ui/Icon'
import { SelectField } from '@/components/ui/SelectField'
import type { POSOpenCashSession, POSUserContext } from '../types'
import { openCustomerDisplayWindow } from '../customer-display/customerDisplayChannel'

interface POSHeaderProps {
  userContext: POSUserContext
  locations: Array<{ id: string; code: string; name: string }>
  onLocationChange: (locationId: string) => void
  locationsLoading: boolean
  cashSession: POSOpenCashSession | null
  cashSessionLoading: boolean
  /** Administrador sin turno propio: cajas abiertas por cajeros en la sede */
  availableCashSessions?: POSOpenCashSession[]
  onSelectCashSession?: (sessionId: string) => void
  onOpenDailySales: () => void
  /** Devolución de una venta del POS (pide el código del encargado) */
  onOpenReturn?: () => void
  onToggleFullscreen: () => void
  isFullscreen: boolean
  onExit?: () => void
}

const CLOCK_INTERVAL_MS = 15_000

function useClock() {
  const [time, setTime] = useState('')
  useEffect(() => {
    const update = () =>
      setTime(new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: true }))
    update()
    const timer = window.setInterval(update, CLOCK_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [])
  return time
}

function formatRegisterLabel(name?: string | null, code?: string | null): string {
  const n = (name || '').trim();
  const c = (code || '').trim();
  if (n && c && n.toUpperCase() !== c.toUpperCase()) return `${n} (${c})`;
  return n || c || 'Caja';
}

export function POSHeader({
  userContext,
  locations,
  onLocationChange,
  locationsLoading,
  cashSession,
  cashSessionLoading,
  availableCashSessions = [],
  onSelectCashSession,
  onOpenDailySales,
  onOpenReturn,
  onToggleFullscreen,
  isFullscreen,
  onExit,
}: POSHeaderProps) {
  const time = useClock()
  const initials = userContext.userName
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

  const exit = () => (onExit ? onExit() : window.location.assign('/'))

  return (
    <header className="pos-header">
      <div className="pos-header-group">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-distribuidora-blanco.png" alt="Distribuidora Super Más" className="pos-header-logo" />

        <button type="button" onClick={exit} className="pos-header-button" title="Volver al panel administrativo">
          <AppIcon name="chevronLeft" size={15} />
          <span className="pos-header-hide-md">Panel</span>
        </button>

        <div className="pos-header-location">
          <AppIcon name="warehouse" size={15} />
          {locations.length > 0 ? (
            <SelectField
              id="pos-warehouse-select"
              value={userContext.locationId}
              disabled={locationsLoading}
              aria-label="Sede de venta"
              size="sm"
              onChange={onLocationChange}
            >
              {locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name}
                </option>
              ))}
            </SelectField>
          ) : (
            <span>{userContext.locationName}</span>
          )}
        </div>

        {cashSessionLoading ? (
          <span className="pos-header-cash is-loading">Verificando caja…</span>
        ) : cashSession && cashSession.isOwn === false && availableCashSessions.length > 1 && onSelectCashSession ? (
          // Administrador en la caja de un cajero: elige cuál de las cajas abiertas de la sede usar.
          <span className="pos-header-cash is-open" title="Caja abierta por un cajero (solo administradores)">
            <i aria-hidden="true" />
            <SelectField
              value={cashSession.id}
              size="sm"
              aria-label="Caja abierta con la que vendes"
              onChange={onSelectCashSession}
            >
              {availableCashSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {formatRegisterLabel(s.registerName, s.registerCode) + (s.ownerName ? ` · de ${s.ownerName}` : '')}
                </option>
              ))}
            </SelectField>
          </span>
        ) : cashSession ? (
          <span
            className="pos-header-cash is-open"
            title={
              cashSession.isOwn === false
                ? `${cashSession.registerName} abierta por ${cashSession.ownerName || 'otro cajero'} (solo administradores)`
                : `${cashSession.registerName} abierta`
            }
          >
            <i aria-hidden="true" />
            <span className="pos-header-cash-label">
              {formatRegisterLabel(cashSession.registerName, cashSession.registerCode)}
              {cashSession.isOwn === false && cashSession.ownerName ? ` · de ${cashSession.ownerName}` : ''}
            </span>
          </span>
        ) : (
          <Link href="/cajas" className="pos-header-cash is-closed" title="Solo transferencias hasta abrir la caja">
            <AppIcon name="lock" size={13} />
            <span>Caja cerrada · Abrir</span>
          </Link>
        )}
      </div>

      <div className="pos-header-group">
        <span className="pos-header-clock pos-header-hide-md" aria-label="Hora actual">
          <AppIcon name="clock" size={14} />
          {time}
        </span>

        <button type="button" onClick={openCustomerDisplayWindow} className="pos-header-button" title="Abrir la pantalla que ve el cliente">
          <AppIcon name="laptop" size={15} />
          <span className="pos-header-hide-md">Pantalla cliente</span>
        </button>

        <button type="button" onClick={onOpenDailySales} className="pos-header-button" title="Ventas del turno (F9)">
          <AppIcon name="sales" size={15} />
          <span className="pos-header-hide-md">Mis ventas</span>
        </button>

        {onOpenReturn && (
          <button type="button" onClick={onOpenReturn} className="pos-header-button" title="Devolución de una venta (código del encargado)">
            <AppIcon name="returns" size={15} />
            <span className="pos-header-hide-md">Devolución</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleFullscreen}
          className="pos-header-icon"
          aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
          title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
        >
          <AppIcon name="dashboard" size={16} />
        </button>

        <div className="pos-header-user">
          <span className="pos-header-avatar" aria-hidden="true">
            {initials || 'CJ'}
          </span>
          <span className="pos-header-user-text pos-header-hide-lg">
            <strong>{userContext.userName}</strong>
            <small>{userContext.userRole}</small>
          </span>
        </div>

        <button type="button" onClick={exit} className="pos-header-icon" aria-label="Salir del POS" title="Salir del POS">
          <AppIcon name="logout" size={16} />
        </button>
      </div>
    </header>
  )
}
