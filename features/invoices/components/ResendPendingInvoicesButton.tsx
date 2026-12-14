'use client'

import React, { useEffect, useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'
import { supabaseClient } from '@/lib/supabase/client'
import { dianApiClient } from '../services/dian-api.client'

/** Estados con número asignado que todavía no llegan a la DIAN (se reenvían sin consumir otro consecutivo). */
// BLOCKED_CONFIG también: tras corregir el dato fiscal (p. ej. el redondeo de centavos) se reintenta igual.
const PENDING_STATES = ['PENDING', 'NUMBERED', 'XML_BUILT', 'SIGNED', 'COMMUNICATION_ERROR', 'BLOCKED_CONFIG']
const MAX_PER_RUN = 50

/**
 * Reenvía a la DIAN los documentos electrónicos que quedaron pendientes (p. ej. la DIAN no respondió
 * al cobrar en el POS). Cada documento conserva su número y su CUFE: el reenvío no consume otro
 * consecutivo ni duplica la factura.
 */
export function ResendPendingInvoicesButton({ onDone }: { onDone?: () => void }) {
  const [pendingCount, setPendingCount] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [summary, setSummary] = useState<string | null>(null)

  const countPending = async () => {
    const { count } = await supabaseClient
      .from('electronic_invoices')
      .select('id', { count: 'exact', head: true })
      .in('transmission_state', PENDING_STATES)
    setPendingCount(count ?? 0)
  }

  useEffect(() => {
    void countPending()
  }, [])

  const run = async () => {
    if (running) return
    setRunning(true)
    setSummary(null)
    try {
      const { data, error } = await supabaseClient
        .from('electronic_invoices')
        .select('id')
        .in('transmission_state', PENDING_STATES)
        .order('created_at', { ascending: true })
        .limit(MAX_PER_RUN)
      if (error) throw new Error('No fue posible consultar los documentos pendientes.')
      const ids = (data || []).map((r: any) => r.id as string)
      let accepted = 0
      let stillPending = 0
      let failed = 0
      setProgress({ done: 0, total: ids.length })
      for (let i = 0; i < ids.length; i++) {
        try {
          const res = await dianApiClient.send(ids[i])
          if (res.dianStatus === 'ACCEPTED') accepted++
          else if (res.dianStatus === 'REJECTED') failed++
          else stillPending++
        } catch {
          failed++
        }
        setProgress({ done: i + 1, total: ids.length })
      }
      setSummary(
        ids.length === 0
          ? 'No hay documentos pendientes.'
          : `Reenvío terminado: ${accepted} aceptado(s), ${stillPending} aún pendiente(s), ${failed} con error.`
      )
    } catch (e) {
      setSummary(e instanceof Error ? e.message : 'No fue posible reenviar los documentos.')
    } finally {
      setRunning(false)
      setProgress(null)
      await countPending()
      onDone?.()
    }
  }

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      {summary && (
        <span role="status" style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 260 }}>
          {summary}
        </span>
      )}
      <button
        type="button"
        className="outline-button"
        onClick={run}
        disabled={running || pendingCount === 0}
        title="Reenviar a la DIAN los documentos que quedaron pendientes (conservan su número y CUFE)"
      >
        <AppIcon name="refresh" size={15} />
        {running && progress
          ? `Reenviando ${progress.done}/${progress.total}…`
          : `Reenviar pendientes${pendingCount ? ` (${pendingCount})` : ''}`}
      </button>
    </div>
  )
}
