'use client'

import React from 'react'
import { AppIcon } from '@/components/ui/Icon'
import { SelectField } from '@/components/ui/SelectField'

/**
 * Números de página a mostrar: primera, última y dos a cada lado de la actual, con "…" en los
 * saltos. Así el paginador no crece con miles de registros.
 */
export function visiblePageNumbers(page: number, totalPages: number): Array<number | 'gap'> {
  const pages = new Set<number>([1, totalPages])
  for (let p = page - 2; p <= page + 2; p++) {
    if (p >= 1 && p <= totalPages) pages.add(p)
  }
  const sorted = Array.from(pages).sort((a, b) => a - b)
  const out: Array<number | 'gap'> = []
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push('gap')
    out.push(p)
  })
  return out
}

interface TablePaginationProps {
  page: number
  pageSize: number
  totalRecords: number
  onPageChange: (page: number) => void
  onPageSizeChange?: (pageSize: number) => void
  /** Palabra para el total, p. ej. "productos". */
  recordLabel?: string
  pageSizeOptions?: number[]
}

export function TablePagination({
  page,
  pageSize,
  totalRecords,
  onPageChange,
  onPageSizeChange,
  recordLabel = 'registros',
  pageSizeOptions = [10, 25, 50, 100],
}: TablePaginationProps) {
  if (totalRecords <= 0) return null
  const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize))
  const fmt = (n: number) => n.toLocaleString('es-CO')

  return (
    <div className="table-pagination-footer">
      <div className="pagination-info">
        <span>
          Mostrando <b>{fmt((page - 1) * pageSize + 1)}</b> a <b>{fmt(Math.min(page * pageSize, totalRecords))}</b> de{' '}
          <b>{fmt(totalRecords)}</b> {recordLabel}
        </span>

        {onPageSizeChange && (
          <div className="page-size-selector">
            <span>Mostrar:</span>
            <SelectField
              value={pageSize}
              aria-label="Registros por página"
              size="md"
              onChange={(value) => onPageSizeChange(Number(value))}
            >
              {pageSizeOptions.map((n) => (
                <option key={n} value={n}>
                  {n} por pág.
                </option>
              ))}
            </SelectField>
          </div>
        )}
      </div>

      <div className="pagination-controls">
        <button
          type="button"
          className="pagination-btn"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          aria-label="Página anterior"
        >
          <AppIcon name="chevronLeft" size={14} />
          <span>Anterior</span>
        </button>

        <div className="pagination-pages">
          {visiblePageNumbers(page, totalPages).map((p, i) =>
            p === 'gap' ? (
              <span key={`gap-${i}`} className="pagination-gap" aria-hidden="true">
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                className={`pagination-number-btn ${p === page ? 'active' : ''}`}
                onClick={() => onPageChange(p)}
                aria-current={p === page ? 'page' : undefined}
              >
                {p}
              </button>
            )
          )}
        </div>

        <button
          type="button"
          className="pagination-btn"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          aria-label="Página siguiente"
        >
          <span>Siguiente</span>
          <AppIcon name="chevronRight" size={14} />
        </button>
      </div>
    </div>
  )
}
