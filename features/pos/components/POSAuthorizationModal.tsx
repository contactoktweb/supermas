'use client'

import React, { useEffect, useRef, useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'
import type { POSAuthorizationResult } from '../types'
import type { PendingPOSAuthorization } from '../hooks/usePOS'

interface POSAuthorizationModalProps {
  request: PendingPOSAuthorization | null
  onSubmit: (code: string) => Promise<POSAuthorizationResult>
  onCancel: () => void
}

/**
 * Pide el código de un solo uso del administrador o encargado de caja antes de quitar,
 * reducir, vaciar o descontar en la factura POS.
 */
export function POSAuthorizationModal({ request, onSubmit, onCancel }: POSAuthorizationModalProps) {
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (request) {
      setCode('')
      setError(null)
      setSubmitting(false)
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [request])

  if (!request) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    if (code.length !== 6) {
      setError('Escribe los 6 dígitos del código.')
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const result = await onSubmit(code)
      if (!result.success) {
        setError(result.message || 'Código no válido.')
        setCode('')
        inputRef.current?.focus()
      }
    } catch (err: any) {
      setError(err?.message || 'No fue posible validar el código.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="drawer-backdrop modal-center" onClick={submitting ? undefined : onCancel}>
      <form
        className="modal-card animate-scale-up"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-auth-title"
        style={{
          width: 'min(100%, 420px)',
          background: '#ffffff',
          borderRadius: 16,
          boxShadow: '0 24px 50px rgba(0, 27, 92, 0.22)',
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          border: '1px solid var(--line)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: '#fff7ed',
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
            aria-hidden="true"
          >
            <AppIcon name="key" size={20} color="#c2410c" />
          </div>
          <div style={{ minWidth: 0 }}>
            <h3 id="pos-auth-title" style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--navy)' }}>
              {request.title}
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748b' }}>{request.description}</p>
          </div>
        </div>

        <p style={{ margin: 0, fontSize: 12, color: '#475569' }}>
          Pide el código de autorización al administrador o al encargado de caja. Sirve una sola vez y queda
          registrado.
        </p>

        <div>
          <label htmlFor="pos-auth-code" style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>
            Código de autorización
          </label>
          <input
            id="pos-auth-code"
            ref={inputRef}
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
              setError(null)
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'pos-auth-error' : undefined}
            disabled={submitting}
            placeholder="••••••"
            style={{
              marginTop: 6,
              width: '100%',
              height: 48,
              textAlign: 'center',
              fontSize: 24,
              letterSpacing: '0.4em',
              fontFamily: 'monospace',
              fontWeight: 800,
              border: `2px solid ${error ? 'var(--red)' : '#cbd5e1'}`,
              borderRadius: 10,
              color: 'var(--navy)',
            }}
          />
          {error && (
            <p id="pos-auth-error" role="alert" style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--red)', fontWeight: 600 }}>
              {error}
            </p>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button
            type="button"
            onClick={onCancel}
            className="outline-button"
            disabled={submitting}
            style={{ height: 38, padding: '0 16px', fontSize: 12, fontWeight: 700 }}
          >
            Cancelar
          </button>
          <button
            type="submit"
            className="primary-button"
            disabled={submitting || code.length !== 6}
            style={{ height: 38, padding: '0 20px', fontSize: 13, fontWeight: 800, gap: 6, background: 'var(--navy)' }}
          >
            <AppIcon name="check" size={14} />
            <span>{submitting ? 'Validando…' : 'Autorizar'}</span>
          </button>
        </div>
      </form>
    </div>
  )
}
