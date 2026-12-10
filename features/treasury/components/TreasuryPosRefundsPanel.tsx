'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '@/components/ui/Icon'
import { SelectField } from '@/components/ui/SelectField'
import { TablePagination } from '@/components/ui/TablePagination'
import { formatDateTimeCO } from '@/lib/utils'
import { supabaseClient } from '@/lib/supabase/client'
import type { BankAccount } from '../types'

const PAGE_SIZE = 20

interface PosRefund {
  id: string
  createdAt: string
  amount: number
  status: 'PENDING' | 'PAID'
  returnCode: string
  returnReason: string | null
  saleNumber: string
  customerName: string
  customerDocument: string | null
  customerPhone: string | null
  customerEmail: string | null
  locationName: string | null
  originalBankLabel: string | null
  createdByName: string | null
  paidAt: string | null
  paidByName: string | null
  paidBankLabel: string | null
  paidReference: string | null
}

const formatCOP = (n: number) =>
  new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n || 0)

/**
 * Tesorería: devoluciones del POS pagadas por transferencia que hay que devolverle al cliente
 * (migraciones 101 y 102). Al registrar el pago se baja el saldo del banco, se crea el
 * movimiento bancario y el asiento contra el saldo a favor del cliente.
 */
export function TreasuryPosRefundsPanel({
  bankAccounts,
  canPay,
  onPaid,
}: {
  bankAccounts: BankAccount[]
  canPay: boolean
  /** Para refrescar saldos y movimientos de Tesorería después de pagar */
  onPaid?: () => void
}) {
  const [status, setStatus] = useState<'PENDING' | 'PAID'>('PENDING')
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState<PosRefund[]>([])
  const [total, setTotal] = useState(0)
  const [pendingTotal, setPendingTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [paying, setPaying] = useState<PosRefund | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const { data, error: err } = await supabaseClient.rpc('fn_list_pos_return_refunds', {
      p_status: status,
      p_limit: PAGE_SIZE,
      p_offset: (page - 1) * PAGE_SIZE,
    })
    if (err) {
      setError(err.message || 'No fue posible consultar las devoluciones.')
      setRows([])
      setTotal(0)
    } else {
      const list = (data as any[]) || []
      setRows(
        list.map((r) => ({
          id: r.id,
          createdAt: r.created_at,
          amount: Number(r.amount || 0),
          status: r.status,
          returnCode: r.return_code,
          returnReason: r.return_reason,
          saleNumber: r.sale_number,
          customerName: r.customer_name,
          customerDocument: r.customer_document,
          customerPhone: r.customer_phone,
          customerEmail: r.customer_email,
          locationName: r.location_name,
          originalBankLabel: r.original_bank_label,
          createdByName: r.created_by_name,
          paidAt: r.paid_at,
          paidByName: r.paid_by_name,
          paidBankLabel: r.paid_bank_label,
          paidReference: r.paid_reference,
        }))
      )
      setTotal(list.length > 0 ? Number(list[0].total_count || 0) : 0)
      if (list.length > 0) setPendingTotal(Number(list[0].pending_total || 0))
      else if (status === 'PENDING' && page === 1) setPendingTotal(0)
    }
    setLoading(false)
  }, [status, page])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-gray-900">Devoluciones del POS por transferencia</h3>
          <p className="text-xs text-gray-500">
            Ventas pagadas por transferencia que se devolvieron en el POS. Haz la transferencia al cliente y regístrala
            aquí.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {status === 'PENDING' && pendingTotal > 0 && (
            <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
              Por pagar: {formatCOP(pendingTotal)}
            </span>
          )}
          <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-xs font-semibold">
            {(['PENDING', 'PAID'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setStatus(s)
                  setPage(1)
                }}
                className={`px-3 py-1.5 ${status === s ? 'bg-slate-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}
                aria-pressed={status === s}
              >
                {s === 'PENDING' ? 'Por pagar' : 'Pagadas'}
              </button>
            ))}
          </div>
          <button type="button" className="outline-button compact" onClick={load} disabled={loading}>
            <AppIcon name="refresh" size={14} />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {toast && (
        <p role="status" className="text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {toast}
        </p>
      )}

      {error ? (
        <p role="alert" className="text-xs text-red-700">{error}</p>
      ) : loading && rows.length === 0 ? (
        <div className="h-24 rounded-lg bg-gray-100 animate-pulse" aria-hidden="true" />
      ) : rows.length === 0 ? (
        <div className="p-8 text-center text-xs text-gray-500 border border-dashed border-gray-200 rounded-xl">
          {status === 'PENDING' ? 'No hay devoluciones por pagar.' : 'Todavía no hay devoluciones pagadas.'}
        </div>
      ) : (
        <div className="table-panel">
          <div className="table-scroll">
            <table aria-label="Devoluciones del POS por transferencia">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Devolución</th>
                  <th>Cliente</th>
                  <th>Contacto</th>
                  <th className="text-right">Valor</th>
                  <th>Pagó originalmente a</th>
                  {status === 'PENDING' ? <th aria-label="Acciones" /> : <th>Pago</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap">{formatDateTimeCO(r.createdAt)}</td>
                    <td>
                      <strong className="mono">{r.returnCode}</strong>
                      <small className="block text-gray-500">
                        Venta {r.saleNumber}
                        {r.locationName ? ` · ${r.locationName}` : ''}
                      </small>
                      {r.returnReason && <small className="block text-gray-500">{r.returnReason}</small>}
                    </td>
                    <td>
                      <strong>{r.customerName}</strong>
                      {r.customerDocument && <small className="block mono text-gray-500">{r.customerDocument}</small>}
                    </td>
                    <td className="text-xs">
                      {r.customerPhone && <span className="block">{r.customerPhone}</span>}
                      {r.customerEmail && <span className="block text-gray-500">{r.customerEmail}</span>}
                      {!r.customerPhone && !r.customerEmail && <span className="text-gray-400">—</span>}
                    </td>
                    <td className="text-right font-bold font-mono">{formatCOP(r.amount)}</td>
                    <td className="text-xs">{r.originalBankLabel || '—'}</td>
                    {status === 'PENDING' ? (
                      <td>
                        {canPay && (
                          <button type="button" className="primary-button compact" onClick={() => setPaying(r)}>
                            <AppIcon name="check" size={14} />
                            <span>Registrar pago</span>
                          </button>
                        )}
                      </td>
                    ) : (
                      <td className="text-xs">
                        <span className="block">{r.paidAt ? formatDateTimeCO(r.paidAt) : '—'}</span>
                        <span className="block text-gray-500">
                          {r.paidBankLabel} · Ref. {r.paidReference}
                        </span>
                        {r.paidByName && <span className="block text-gray-500">Por {r.paidByName}</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={page}
            pageSize={PAGE_SIZE}
            totalRecords={total}
            onPageChange={setPage}
            recordLabel="devoluciones"
          />
        </div>
      )}

      <PayRefundModal
        refund={paying}
        bankAccounts={bankAccounts}
        onClose={() => setPaying(null)}
        onPaid={(msg) => {
          setPaying(null)
          setToast(msg)
          load()
          onPaid?.()
        }}
      />
    </div>
  )
}

function PayRefundModal({
  refund,
  bankAccounts,
  onClose,
  onPaid,
}: {
  refund: PosRefund | null
  bankAccounts: BankAccount[]
  onClose: () => void
  onPaid: (message: string) => void
}) {
  const [bankAccountId, setBankAccountId] = useState('')
  const [reference, setReference] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const usable = bankAccounts.filter(
    (b) => b.status === 'ACTIVE' && b.accountingAccountId && String(b.accountType).toUpperCase() !== 'CAJA_EFECTIVO'
  )

  useEffect(() => {
    if (refund) {
      setBankAccountId(usable.length === 1 ? usable[0].id : '')
      setReference('')
      setError(null)
      setSaving(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refund])

  if (!refund || typeof document === 'undefined') return null

  const selected = usable.find((b) => b.id === bankAccountId)
  const insufficient = Boolean(selected) && Number(selected?.currentBalance || 0) < refund.amount

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving || !bankAccountId || reference.trim().length < 3) return
    setSaving(true)
    setError(null)
    const { data, error: err } = await supabaseClient.rpc('fn_pay_pos_return_refund', {
      p_refund_id: refund.id,
      p_bank_account_id: bankAccountId,
      p_reference: reference.trim(),
    })
    setSaving(false)
    if (err) {
      setError(err.message || 'No fue posible registrar el pago.')
      return
    }
    onPaid(
      `Pago de la devolución ${refund.returnCode} registrado (${formatCOP(refund.amount)}). Movimiento ${data?.bank_movement_number || ''}, asiento ${data?.accounting_entry_number || ''}.`
    )
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onClick={saving ? undefined : onClose}>
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-refund-title"
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-gray-200 p-5 space-y-4"
      >
        <div>
          <h2 id="pay-refund-title" className="text-base font-extrabold text-gray-900">
            Registrar transferencia al cliente
          </h2>
          <p className="text-xs text-gray-500">
            {refund.returnCode} · venta {refund.saleNumber} · {refund.customerName}
          </p>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between">
          <span className="text-xs text-gray-600">Valor a devolver</span>
          <strong className="text-lg font-mono text-gray-900">{formatCOP(refund.amount)}</strong>
        </div>

        <label className="block text-xs font-bold text-gray-700">
          Cuenta bancaria desde donde se transfirió
          {usable.length === 0 ? (
            <p className="mt-1 text-xs font-normal text-red-700">
              No hay cuentas bancarias activas con subcuenta PUC. Configúralas en "Cuentas Bancarias y Saldos".
            </p>
          ) : (
            <div className="mt-1">
              <SelectField value={bankAccountId} size="md" onChange={(v) => setBankAccountId(v)}>
                <option value="">Selecciona la cuenta…</option>
                {usable.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bankName} *{String(b.accountNumber).slice(-4)} · saldo {formatCOP(b.currentBalance)}
                  </option>
                ))}
              </SelectField>
            </div>
          )}
        </label>
        {insufficient && (
          <p role="alert" className="text-xs text-amber-800">
            El saldo registrado de esa cuenta es menor que el valor a devolver; el sistema no dejará registrar el pago.
          </p>
        )}

        <label className="block text-xs font-bold text-gray-700">
          Referencia o comprobante de la transferencia
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value.slice(0, 60))}
            placeholder="Ej. número de la transferencia"
            className="mt-1 w-full h-10 px-3 rounded-lg border border-gray-300 text-sm font-semibold"
          />
        </label>

        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" className="outline-button" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button
            type="submit"
            className="primary-button"
            disabled={saving || !bankAccountId || reference.trim().length < 3 || insufficient}
          >
            {saving ? 'Registrando…' : 'Registrar pago'}
          </button>
        </div>
      </form>
    </div>,
    document.body
  )
}
