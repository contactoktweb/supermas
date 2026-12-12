'use client'

import React, { useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'
import { evaluatePasswordStrength, newPasswordSchema } from '@/features/auth/schemas/password-policy.schema'
import { PasswordStrengthMeter } from '@/features/auth/components/PasswordStrengthMeter'

/**
 * Restablecer la contraseña de un usuario existente (solo administradores). El administrador escribe
 * una nueva o deja que el sistema genere una temporal; el usuario debe cambiarla al ingresar.
 */
export function UserPasswordResetSection({ userId, userName }: { userId: string; userName: string }) {
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ temporaryPassword?: string } | null>(null)
  const [copied, setCopied] = useState(false)

  const submit = async () => {
    setError(null)
    const trimmed = password.trim()
    if (trimmed) {
      const check = newPasswordSchema.safeParse(trimmed)
      if (!check.success) {
        setError(check.error.issues[0]?.message || 'La contraseña no cumple la política de seguridad.')
        return
      }
    }
    setBusy(true)
    try {
      const res = await fetch(`/api/users/${userId}/password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(trimmed ? { password: trimmed } : {}),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || !body?.success) throw new Error(body?.error || 'No se pudo restablecer la contraseña.')
      setDone({ temporaryPassword: body.temporaryPassword })
      setPassword('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo restablecer la contraseña.')
    } finally {
      setBusy(false)
    }
  }

  const box: React.CSSProperties = {
    padding: 12,
    border: '1px solid var(--line, #cbd5e1)',
    borderRadius: 6,
    background: '#f8fafc',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  }

  if (done) {
    return (
      <div style={{ ...box, background: '#f0fdf4', borderColor: '#bbf7d0' }} role="status">
        <strong style={{ fontSize: 13, color: '#166534' }}>Contraseña restablecida para {userName}</strong>
        {done.temporaryPassword ? (
          <>
            <span style={{ fontSize: 12, color: '#166534' }}>
              Entrégale esta contraseña temporal. Solo se muestra una vez; al ingresar deberá crear la suya.
            </span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <code style={{ flex: 1, padding: '8px 10px', background: '#fff', border: '1px solid #bbf7d0', borderRadius: 6, fontSize: 15, fontWeight: 700, letterSpacing: 1 }}>
                {done.temporaryPassword}
              </code>
              <button
                type="button"
                className="outline-button compact"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(done.temporaryPassword as string)
                    setCopied(true)
                  } catch {
                    setCopied(false)
                  }
                }}
              >
                <AppIcon name={copied ? 'check' : 'copy'} size={14} />
                <span>{copied ? 'Copiada' : 'Copiar'}</span>
              </button>
            </div>
          </>
        ) : (
          <span style={{ fontSize: 12, color: '#166534' }}>
            Quedó la contraseña que escribiste. Al ingresar, el sistema le pedirá crear la suya.
          </span>
        )}
      </div>
    )
  }

  if (!open) {
    return (
      <div>
        <button type="button" className="outline-button compact" onClick={() => setOpen(true)}>
          <AppIcon name="key" size={14} />
          <span>Restablecer contraseña</span>
        </button>
      </div>
    )
  }

  return (
    <div style={box}>
      <label htmlFor="reset-password" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
        Nueva contraseña para {userName} (opcional)
      </label>
      <input
        id="reset-password"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="new-password"
        placeholder="Déjala vacía para generar una temporal"
        style={{ height: 38, padding: '0 10px', border: '1px solid var(--line, #cbd5e1)', borderRadius: 6, fontSize: 13 }}
      />
      {password.trim() && (
        <PasswordStrengthMeter id="reset-password-strength" strength={evaluatePasswordStrength(password.trim())} />
      )}
      <span style={{ fontSize: 11, color: '#64748b' }}>
        En ambos casos, al ingresar el usuario deberá crear su propia contraseña.
      </span>
      {error && (
        <span role="alert" style={{ fontSize: 12, color: '#dc2626' }}>
          {error}
        </span>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="primary-button compact" onClick={submit} disabled={busy}>
          {busy ? 'Guardando…' : password.trim() ? 'Guardar contraseña' : 'Generar contraseña temporal'}
        </button>
        <button type="button" className="outline-button compact" onClick={() => setOpen(false)} disabled={busy}>
          Cancelar
        </button>
      </div>
    </div>
  )
}
