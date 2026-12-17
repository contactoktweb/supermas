'use client'

import React, { useEffect, useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'

interface POSInvoiceDiscountModalProps {
  isOpen: boolean
  onClose: () => void
  /** Total actual de la factura (con IVA) */
  totalAmount: number
  itemCount: number
  /** % de descuento que ya tiene toda la factura (0 si no hay o si es distinto por línea) */
  currentPercent: number
  /** Aplica el % a todas las líneas; si es mayor que 0 pide el código del encargado. */
  onApply: (percent: number, reason: string) => void
}

const PRESETS = [5, 10, 15, 20]
const REASONS = ['Cliente frecuente', 'Promoción', 'Compra al por mayor', 'Convenio', 'Ajuste de precio']

const formatCOP = (v: number) =>
  new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(v)

/** Descuento a toda la factura: un mismo % para todos los productos, con un solo código del encargado. */
export function POSInvoiceDiscountModal({ isOpen, onClose, totalAmount, itemCount, currentPercent, onApply }: POSInvoiceDiscountModalProps) {
  const [percent, setPercent] = useState(0)
  const [reason, setReason] = useState(REASONS[0])
  const [customReason, setCustomReason] = useState('')

  useEffect(() => {
    if (isOpen) {
      setPercent(currentPercent || 0)
      setReason(REASONS[0])
      setCustomReason('')
    }
  }, [isOpen, currentPercent])

  if (!isOpen) return null

  // Valor aproximado: el total ya puede traer descuentos; se estima sobre el total sin descuento.
  const baseTotal = currentPercent > 0 && currentPercent < 100 ? totalAmount / (1 - currentPercent / 100) : totalAmount
  const newTotal = Math.round(baseTotal * (1 - percent / 100))
  const finalReason = reason === 'OTRO' ? customReason.trim() : reason
  const canApply = percent > 0 && percent <= 100 && finalReason.length >= 3

  return (
    <div className="drawer-backdrop modal-center" onClick={onClose}>
      <div
        className="modal-card animate-scale-up"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-invoice-discount-title"
        style={{ width: 'min(100%, 440px)', background: '#fff', borderRadius: 16, padding: 22, display: 'flex', flexDirection: 'column', gap: 16, border: '1px solid var(--line)' }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h3 id="pos-invoice-discount-title" style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--navy)' }}>
              Descuento a toda la factura
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748b' }}>
              Se aplica a los {itemCount} productos del carrito. Pide el código del encargado.
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Cerrar" style={{ width: 32, height: 32 }}>
            <AppIcon name="close" size={16} />
          </button>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Porcentaje</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="text"
              inputMode="decimal"
              autoFocus
              value={percent === 0 ? '' : String(percent)}
              placeholder="0"
              onChange={(e) => {
                const v = Number(e.target.value.replace(',', '.'))
                setPercent(Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0)
              }}
              style={{ width: 110, height: 48, padding: '0 12px', fontSize: 24, fontWeight: 800, borderRadius: 10, border: '2px solid #cbd5e1', color: 'var(--navy)' }}
            />
            <span style={{ fontSize: 22, fontWeight: 800, color: '#94a3b8' }}>%</span>
            <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
              {PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPercent(p)}
                  className={percent === p ? 'primary-button compact' : 'outline-button compact'}
                  style={{ height: 36, padding: '0 10px', fontSize: 12 }}
                >
                  {p}%
                </button>
              ))}
            </div>
          </div>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Motivo</span>
          <select
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            style={{ height: 42, padding: '0 10px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 13 }}
          >
            {REASONS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
            <option value="OTRO">Otro motivo</option>
          </select>
          {reason === 'OTRO' && (
            <input
              value={customReason}
              onChange={(e) => setCustomReason(e.target.value)}
              maxLength={120}
              placeholder="Describe el motivo"
              style={{ height: 40, padding: '0 10px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 13 }}
            />
          )}
        </label>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', borderRadius: 10, background: '#f8fafc', border: '1px solid var(--line)' }}>
          <span style={{ fontSize: 13, color: '#334155' }}>Nuevo total aprox.</span>
          <strong style={{ fontSize: 20, fontWeight: 900, color: 'var(--navy)' }}>{formatCOP(newTotal)}</strong>
        </div>

        <div style={{ display: 'flex', gap: 10 }}>
          {currentPercent > 0 && (
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                onApply(0, '')
                onClose()
              }}
              style={{ height: 44 }}
            >
              Quitar descuento
            </button>
          )}
          <button
            type="button"
            className="primary-button"
            disabled={!canApply}
            onClick={() => {
              onApply(percent, finalReason)
              onClose()
            }}
            style={{ flex: 1, height: 44, justifyContent: 'center', background: 'var(--red)', opacity: canApply ? 1 : 0.5 }}
          >
            <AppIcon name="key" size={16} />
            <span>Aplicar {percent > 0 ? `${percent}%` : ''} con código</span>
          </button>
        </div>
      </div>
    </div>
  )
}
