'use client'

import React, { useEffect, useRef } from 'react'
import { POSBankAccountOption, POSCustomer, POSPaymentMethod, POSTotals } from '../types'
import { AppIcon } from '@/components/ui/Icon'
import { POS_CARD_PAYMENTS_ENABLED } from '../schemas/pos.schema'
import { SelectField } from '@/components/ui/SelectField'
import { getCustomerCreditStatus } from '../utils/customer-credit'
import { MoneyInput } from './MoneyInput'
import { isCashReceivedTooHigh } from '../utils/cash-received'

interface POSPaymentModalProps {
  isOpen: boolean
  onClose: () => void
  customer: POSCustomer | null
  totals: POSTotals
  paymentMethod: POSPaymentMethod
  setPaymentMethod: (method: POSPaymentMethod) => void
  amountPaid: number
  setAmountPaid: (amount: number) => void
  onConfirmPayment: () => Promise<void>
  loading: boolean
  error: string | null
  bankAccounts?: POSBankAccountOption[]
  bankAccountId?: string
  setBankAccountId?: (id: string) => void
  mixedCashAmount?: number
  setMixedCashAmount?: (v: number) => void
  mixedRestMethod?: 'TARJETA' | 'TRANSFERENCIA'
  setMixedRestMethod?: (m: 'TARJETA' | 'TRANSFERENCIA') => void
  /** Número de aprobación del voucher del datáfono Redeban (pagos con tarjeta). */
  cardApprovalCode?: string
  setCardApprovalCode?: (v: string) => void
  /** Datáfono Redeban configurado: fija la cuenta de abono de los pagos con tarjeta */
  redeban?: { merchantCode: string; terminalId: string; bankAccountId: string } | null
  /** Sin caja abierta en la sede el servidor rechaza efectivo: se deshabilitan Efectivo y Mixto. */
  canReceiveCash?: boolean
}

const ALL_PAYMENT_METHODS: { id: POSPaymentMethod; label: string; iconName: 'sales' | 'creditCard' | 'webOrders' | 'transfers' | 'wallet'; description: string }[] = [
  { id: 'EFECTIVO', label: 'Efectivo', iconName: 'sales', description: 'Pago en caja' },
  { id: 'TARJETA', label: 'Tarjeta', iconName: 'creditCard', description: 'Datáfono Redeban' },
  { id: 'TRANSFERENCIA', label: 'Transferencia', iconName: 'webOrders', description: 'Nequi / Bancolombia' },
  { id: 'MIXTO', label: 'Mixto', iconName: 'transfers', description: POS_CARD_PAYMENTS_ENABLED ? 'Efectivo + otro medio' : 'Efectivo + transferencia' },
  { id: 'CREDITO', label: 'Crédito', iconName: 'wallet', description: 'Cargo a la cuenta del cliente' },
]
// Por ahora el POS no recibe tarjeta (decisión de la empresa).
const PAYMENT_METHODS = ALL_PAYMENT_METHODS.filter((m) => POS_CARD_PAYMENTS_ENABLED || m.id !== 'TARJETA')
const MIXED_REST_METHODS = (POS_CARD_PAYMENTS_ENABLED ? ['TRANSFERENCIA', 'TARJETA'] : ['TRANSFERENCIA']) as Array<'TRANSFERENCIA' | 'TARJETA'>

const QUICK_BILLS = [10000, 20000, 50000, 100000]

function formatCOP(amount: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(amount)
}

export function POSPaymentModal({
  isOpen,
  onClose,
  customer,
  totals,
  paymentMethod,
  setPaymentMethod,
  amountPaid,
  setAmountPaid,
  onConfirmPayment,
  loading,
  error,
  bankAccounts = [],
  bankAccountId = '',
  setBankAccountId,
  mixedCashAmount = 0,
  setMixedCashAmount,
  mixedRestMethod = 'TRANSFERENCIA',
  setMixedRestMethod,
  cardApprovalCode = '',
  setCardApprovalCode,
  redeban = null,
  canReceiveCash = true,
}: POSPaymentModalProps) {
  const cashInputRef = useRef<HTMLInputElement>(null)

  const isCash = paymentMethod === 'EFECTIVO'
  const totalAmount = totals.totalAmount || 0
  // Con cantidades fraccionadas o descuentos el total puede traer centavos: el efectivo se cuenta en pesos.
  const amountDue = Math.round(totalAmount)
  const change = Math.max(0, amountPaid - amountDue)
  const isInsufficient = isCash && amountPaid < amountDue
  const isTooHigh = isCash && isCashReceivedTooHigh(amountPaid, amountDue)
  const needsBank = paymentMethod === 'TARJETA' || paymentMethod === 'TRANSFERENCIA' || paymentMethod === 'MIXTO'
  const usableAccounts = bankAccounts.filter((a) => a.hasLedger)
  const mixedInvalid = paymentMethod === 'MIXTO' && (mixedCashAmount <= 0 || mixedCashAmount >= totalAmount)
  const bankMissing = needsBank && !bankAccountId
  const usesCard = paymentMethod === 'TARJETA' || (paymentMethod === 'MIXTO' && mixedRestMethod === 'TARJETA')
  const approvalMissing = usesCard && cardApprovalCode.trim().length < 4
  const redebanAccount = redeban?.bankAccountId ? usableAccounts.find((a) => a.id === redeban.bankAccountId) : undefined
  const lockToRedeban = usesCard && Boolean(redebanAccount)

  // Con el datáfono configurado, los pagos con tarjeta van siempre a la cuenta donde abona Redeban.
  useEffect(() => {
    if (isOpen && lockToRedeban && redebanAccount && bankAccountId !== redebanAccount.id) {
      setBankAccountId?.(redebanAccount.id)
    }
  }, [isOpen, lockToRedeban, redebanAccount, bankAccountId, setBankAccountId])
  // Si solo hay una cuenta bancaria posible, se elige sola (un paso menos para la cajera).
  useEffect(() => {
    if (isOpen && needsBank && !lockToRedeban && !bankAccountId && usableAccounts.length === 1) {
      setBankAccountId?.(usableAccounts[0].id)
    }
  }, [isOpen, needsBank, lockToRedeban, bankAccountId, usableAccounts, setBankAccountId])
  const isCredit = paymentMethod === 'CREDITO'
  const creditStatus = getCustomerCreditStatus(customer, amountDue)
  const creditBlocked = isCredit && !creditStatus.allowed
  const accountLabel = (a: POSBankAccountOption) =>
    `${a.bankName} · ${a.accountType === 'CORRIENTE' ? 'Corriente' : a.accountType === 'AHORROS' || a.accountType === 'AHORRO' ? 'Ahorros' : a.accountType} *${a.last4}`

  useEffect(() => {
    if (isOpen && isCash) {
      setTimeout(() => {
        cashInputRef.current?.select()
      }, 100)
    }
  }, [isOpen, isCash])

  // Los botones de la ventana no se quedan con el foco: así Enter siempre cobra (si quedara en un
  // botón como "$10k", Enter volvería a oprimir ese botón en vez de cobrar).
  const keepFocus = (e: React.MouseEvent) => e.preventDefault()
  useEffect(() => {
    if (!isOpen) return
    const t = window.setTimeout(() => {
      const target =
        paymentMethod === 'EFECTIVO'
          ? cashInputRef.current
          : paymentMethod === 'TARJETA' || (paymentMethod === 'MIXTO' && mixedRestMethod === 'TARJETA')
            ? (document.getElementById('pos-card-approval') as HTMLInputElement | null)
            : null
      if (target && document.activeElement !== target) {
        target.focus()
        target.select?.()
      }
      if (!target && document.activeElement instanceof HTMLElement && document.activeElement.tagName === 'BUTTON') {
        document.activeElement.blur()
      }
    }, 50)
    return () => window.clearTimeout(t)
  }, [isOpen, paymentMethod, mixedRestMethod])

  // Enter cobra de una (la tirilla se imprime sola si está activada la impresión automática).
  const canConfirmNow =
    !loading && !isInsufficient && !isTooHigh && totalAmount > 0 && !bankMissing && !mixedInvalid && !creditBlocked && !approvalMissing
  const enterConfirmRef = useRef<() => void>(() => {})
  enterConfirmRef.current = () => {
    if (canConfirmNow) void onConfirmPayment()
  }
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.repeat) return
      const t = e.target as HTMLElement | null
      // En un botón, Enter sigue activando ese botón; en listas desplegables no se cobra.
      if (t && (t.tagName === 'BUTTON' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.closest('[role="listbox"]'))) return
      e.preventDefault()
      enterConfirmRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen])

  if (!isOpen) return null

  const totalUnits = totals.totalUnits || totals.itemCount || 0
  const taxTotal = totals.taxTotal || totals.taxAmount || 0
  const confirmDisabled =
    loading || isInsufficient || isTooHigh || totalAmount <= 0 || bankMissing || mixedInvalid || creditBlocked || approvalMissing

  const sectionLabel: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }
  const bigInput = (invalid: boolean): React.CSSProperties => ({
    width: '100%', height: 52, padding: '0 14px 0 30px', fontSize: 24, fontWeight: 800, borderRadius: 10,
    border: invalid ? '2px solid #ef4444' : '2px solid #cbd5e1', background: '#fff', color: 'var(--navy)', outline: 'none',
  })

  return (
    <div className="drawer-backdrop modal-center" onClick={loading ? undefined : onClose}>
      <div
        className="modal-card animate-scale-up"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="payment-modal-title"
        style={{
          width: 'min(100%, 520px)',
          background: '#ffffff',
          borderRadius: 16,
          boxShadow: '0 24px 50px rgba(0, 27, 92, 0.22)',
          maxHeight: '94vh',
          display: 'flex',
          flexDirection: 'column',
          border: '1px solid var(--line)',
          overflow: 'hidden',
        }}
      >
        {/* Encabezado: total grande y cliente */}
        <div style={{ padding: '18px 20px 14px', borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h3 id="payment-modal-title" style={{ margin: 0, fontSize: 13, fontWeight: 700, color: '#64748b' }}>
              Total a cobrar · {customer?.displayName || (customer as any)?.name || 'Consumidor Final'}
            </h3>
            <div style={{ fontSize: 36, fontWeight: 900, color: 'var(--navy)', lineHeight: 1.1, letterSpacing: '-0.02em' }}>
              {formatCOP(totalAmount)}
            </div>
            <p style={{ margin: '2px 0 0', fontSize: 11.5, color: '#64748b' }}>
              {totalUnits} {totalUnits === 1 ? 'producto' : 'productos'} · IVA incluido {formatCOP(taxTotal)}
            </p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={loading} aria-label="Cerrar" style={{ width: 32, height: 32, flexShrink: 0 }}>
            <AppIcon name="close" size={16} />
          </button>
        </div>

        {/* Cuerpo con desplazamiento: el botón Cobrar siempre queda a la vista */}
        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Medio de pago: una sola fila */}
          <div role="radiogroup" aria-label="Medio de pago" style={{ display: 'grid', gridTemplateColumns: `repeat(${PAYMENT_METHODS.length}, minmax(0, 1fr))`, gap: 6 }}>
            {PAYMENT_METHODS.map((method) => {
              const isSelected = paymentMethod === method.id
              const needsCash = method.id === 'EFECTIVO' || method.id === 'MIXTO'
              const creditUnavailable = method.id === 'CREDITO' && !creditStatus.allowed
              const isUnavailable = (needsCash && !canReceiveCash) || creditUnavailable
              return (
                <button
                  key={method.id}
                  type="button"
                  role="radio"
                  onMouseDown={keepFocus}
                  aria-checked={isSelected}
                  disabled={isUnavailable}
                  title={creditUnavailable ? creditStatus.reason : isUnavailable ? 'Requiere caja abierta en esta sede' : method.description}
                  onClick={() => {
                    setPaymentMethod(method.id)
                    if (method.id !== 'EFECTIVO') setAmountPaid(totalAmount)
                  }}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
                    height: 64, padding: '0 4px', borderRadius: 10,
                    border: isSelected ? '2px solid var(--navy)' : '1px solid #cbd5e1',
                    background: isSelected ? 'var(--navy)' : '#ffffff',
                    color: isSelected ? '#ffffff' : '#334155',
                    cursor: isUnavailable ? 'not-allowed' : 'pointer',
                    opacity: isUnavailable ? 0.4 : 1,
                    fontSize: 12, fontWeight: 700, minWidth: 0, overflow: 'hidden',
                  }}
                >
                  <AppIcon name={method.iconName} size={18} color={isSelected ? '#ffffff' : '#64748b'} />
                  <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'clamp(10px, 2.6vw, 12px)' }}>{method.label}</span>
                </button>
              )
            })}
          </div>

          {!canReceiveCash && (
            <p role="note" style={{ margin: 0, padding: '8px 12px', borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 12 }}>
              Sin caja abierta en esta sede no se recibe efectivo. Abre tu caja en Cajas o cobra por transferencia.
            </p>
          )}

          {/* Efectivo: recibido y cambio lado a lado */}
          {isCash && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'end' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={sectionLabel}>Recibido</span>
                  <span style={{ position: 'relative', display: 'block' }}>
                    <span aria-hidden="true" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 20, fontWeight: 800, color: '#94a3b8' }}>$</span>
                    <MoneyInput ref={cashInputRef} value={amountPaid} emptyWhenZero onValueChange={setAmountPaid} placeholder="0" style={bigInput(isInsufficient || isTooHigh)} />
                  </span>
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '0 4px 6px' }}>
                  <span style={sectionLabel}>{isInsufficient ? 'Falta' : isTooHigh ? 'Revisa' : 'Cambio'}</span>
                  {isTooHigh ? (
                    <strong style={{ fontSize: 13, fontWeight: 800, lineHeight: 1.3, color: '#b91c1c' }}>
                      Valor recibido demasiado alto. ¿Se escaneó un código aquí?
                    </strong>
                  ) : (
                    <strong style={{ fontSize: 28, fontWeight: 900, lineHeight: 1.1, color: isInsufficient ? '#b91c1c' : '#15803d' }}>
                      {formatCOP(isInsufficient ? amountDue - amountPaid : change)}
                    </strong>
                  )}
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 6 }}>
                <button type="button" onMouseDown={keepFocus} onClick={() => setAmountPaid(totalAmount)} className="outline-button" style={{ height: 36, fontSize: 12, fontWeight: 700, justifyContent: 'center', color: 'var(--navy)' }}>
                  Exacto
                </button>
                {QUICK_BILLS.map((bill) => (
                  <button key={bill} type="button" onMouseDown={keepFocus} onClick={() => setAmountPaid(bill)} className="outline-button" style={{ height: 36, fontSize: 12, fontWeight: 700, justifyContent: 'center', color: 'var(--navy)' }}>
                    ${(bill / 1000).toFixed(0)}k
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Mixto: parte en efectivo y medio del resto */}
          {paymentMethod === 'MIXTO' && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, alignItems: 'end' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={sectionLabel}>Parte en efectivo</span>
                <span style={{ position: 'relative', display: 'block' }}>
                  <span aria-hidden="true" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 20, fontWeight: 800, color: '#94a3b8' }}>$</span>
                  <MoneyInput value={mixedCashAmount} emptyWhenZero onValueChange={(v) => setMixedCashAmount?.(v)} placeholder="0" style={bigInput(mixedInvalid)} />
                </span>
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={sectionLabel}>Resto {formatCOP(Math.max(0, totalAmount - mixedCashAmount))} con</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {MIXED_REST_METHODS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onMouseDown={keepFocus}
                      onClick={() => setMixedRestMethod?.(m)}
                      className={mixedRestMethod === m ? 'primary-button compact' : 'outline-button compact'}
                      style={{ flex: 1, height: 40, fontSize: 12, justifyContent: 'center' }}
                    >
                      {m === 'TRANSFERENCIA' ? 'Transferencia' : 'Tarjeta'}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Tarjeta: número de aprobación del voucher */}
          {usesCard && (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={sectionLabel}>N.º de aprobación del voucher (cobra primero en el datáfono)</span>
              <input
                id="pos-card-approval"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={12}
                value={cardApprovalCode}
                onChange={(e) => setCardApprovalCode?.(e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 12))}
                placeholder="Ej. 123456"
                style={{ width: '100%', height: 48, padding: '0 14px', fontSize: 20, fontWeight: 800, letterSpacing: '0.08em', borderRadius: 10, border: approvalMissing ? '2px solid #f59e0b' : '2px solid #cbd5e1', color: 'var(--navy)' }}
              />
            </label>
          )}

          {/* Cuenta que recibe: solo se pregunta si hay más de una opción */}
          {needsBank && (
            lockToRedeban && redebanAccount ? (
              <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
                Abona en <strong style={{ color: 'var(--navy)' }}>{accountLabel(redebanAccount)}</strong> (datáfono{redeban?.terminalId ? ` ${redeban.terminalId}` : ''})
              </p>
            ) : usableAccounts.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: '#991b1b' }}>
                No hay cuentas bancarias configuradas. Un administrador debe configurarlas en Tesorería.
              </p>
            ) : usableAccounts.length === 1 ? (
              <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
                Entra a <strong style={{ color: 'var(--navy)' }}>{accountLabel(usableAccounts[0])}</strong>
              </p>
            ) : (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span style={sectionLabel}>{usesCard ? 'Cuenta donde abona el datáfono' : 'Cuenta que recibe'}</span>
                <SelectField value={bankAccountId} size="md" onChange={(value) => setBankAccountId?.(value)}>
                  <option value="">Seleccione la cuenta…</option>
                  {usableAccounts.map((a) => (
                    <option key={a.id} value={a.id}>{accountLabel(a)}</option>
                  ))}
                </SelectField>
              </label>
            )
          )}

          {/* Crédito: cupo */}
          {isCredit && (
            <div role="note" style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: '#334155' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Cupo disponible</span>
                <strong>{formatCOP(creditStatus.available)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Después de esta venta</span>
                <strong style={{ color: creditBlocked ? '#b91c1c' : '#15803d' }}>{formatCOP(creditStatus.available - amountDue)}</strong>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: creditBlocked ? '#991b1b' : '#64748b' }}>
                {creditBlocked ? creditStatus.reason : 'Queda en Cuentas por cobrar con el plazo del cliente.'}
              </p>
            </div>
          )}

          {error && (
            <div role="alert" style={{ padding: '10px 12px', borderRadius: 8, background: '#fee2e2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
              <AppIcon name="warning" size={16} color="#991b1b" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Pie: un solo botón grande para cobrar */}
        <div style={{ padding: '12px 20px 16px', borderTop: '1px solid var(--line)', display: 'flex', gap: 10 }}>
          <button type="button" onClick={onClose} disabled={loading} className="outline-button" style={{ height: 50, padding: '0 16px', borderRadius: 10, fontSize: 13, fontWeight: 700 }}>
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirmPayment}
            disabled={confirmDisabled}
            className="primary-button"
            style={{
              flex: 1, height: 50, borderRadius: 10, fontSize: 16, fontWeight: 800, gap: 8, justifyContent: 'center',
              background: 'var(--red)',
              opacity: confirmDisabled ? 0.5 : 1,
              cursor: confirmDisabled ? 'not-allowed' : 'pointer',
            }}
          >
            <AppIcon name="check" size={18} />
            <span>{loading ? 'Procesando…' : `Cobrar ${formatCOP(totalAmount)}`}</span>
            {!loading && <kbd style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, opacity: 0.8, border: '1px solid rgba(255,255,255,.5)', borderRadius: 4, padding: '1px 5px' }}>Enter</kbd>}
          </button>
        </div>
      </div>
    </div>
  )
}
