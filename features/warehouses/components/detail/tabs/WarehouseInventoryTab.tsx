'use client'

import React, { useEffect, useState } from 'react'
import { AppIcon } from '@/components/ui/Icon'
import { WarehouseInventoryItem, LocationWithMetrics } from '../../../types'
import { WarehousePermissions } from '../../../hooks/useWarehousePermissions'
import { WarehouseEmptyState } from '../../WarehouseEmptyState'
import { SelectField } from '@/components/ui/SelectField'
import { TablePagination } from '@/components/ui/TablePagination'
import { formatDateTimeCO } from '@/lib/utils'
import { warehouseService } from '../../../services/warehouse.service'
import { categoryService } from '@/features/categories/services/category.service'

interface WarehouseInventoryTabProps {
  warehouse: LocationWithMetrics
  /** Cambia después de un ajuste o traslado para volver a consultar la página actual. */
  refreshKey: number
  permissions: WarehousePermissions
  canReadCost: boolean
  onAdjustStock: (item: WarehouseInventoryItem | null) => void
  onTransferStock: (item: WarehouseInventoryItem) => void
  onViewKardex: (productId: string) => void
}

/**
 * Inventario de la bodega paginado en la base de datos: solo se trae la página visible
 * y se muestra el total de productos que cumplen los filtros.
 */
export function WarehouseInventoryTab({
  warehouse,
  refreshKey,
  permissions,
  canReadCost,
  onAdjustStock,
  onTransferStock,
  onViewKardex,
}: WarehouseInventoryTabProps) {
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [items, setItems] = useState<WarehouseInventoryItem[]>([])
  const [total, setTotal] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  const [categories, setCategories] = useState<string[]>([])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 300)
    return () => clearTimeout(t)
  }, [query])

  useEffect(() => {
    setPage(1)
  }, [debouncedQuery, categoryFilter, statusFilter, pageSize])

  useEffect(() => {
    let active = true
    categoryService
      .listCategories({ status: 'ACTIVE', sortBy: 'SORT_ORDER_ASC' })
      .then(({ data }) => {
        if (active) setCategories(data.map((c) => c.name))
      })
      .catch((err) => console.error('Error cargando categorías:', err))
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    setIsLoading(true)
    warehouseService
      .getWarehouseInventoryPage(warehouse.id, {
        query: debouncedQuery,
        category: categoryFilter,
        status: statusFilter,
        page,
        pageSize,
      })
      .then((res) => {
        if (!active) return
        setItems(res.data)
        setTotal(res.total)
      })
      .catch((err) => console.error('Error cargando inventario de la bodega:', err))
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => {
      active = false
    }
  }, [warehouse.id, debouncedQuery, categoryFilter, statusFilter, page, pageSize, refreshKey])

  const hasFilters = Boolean(debouncedQuery) || categoryFilter !== 'ALL' || statusFilter !== 'ALL'
  const filtered = items

  return (
    <div className="warehouse-inventory-tab page-enter">
      {/* Toolbar */}
      <div className="toolbar inventory-toolbar">
        <div className="search-box wide">
          <AppIcon name="search" size={16} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por producto, SKU o código de barras..."
            aria-label="Buscar producto en esta bodega"
          />
        </div>

        <div className="filter-select-wrap">
          <SelectField
            value={categoryFilter}
            aria-label="Filtrar por categoría"
            size="sm"
            onChange={(value) => setCategoryFilter(value)}
          >
            <option value="ALL">Categoría: Todas</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </SelectField>
        </div>

        <div className="filter-select-wrap">
          <SelectField
            value={statusFilter}
            aria-label="Filtrar por estado de stock"
            size="sm"
            onChange={(value) => setStatusFilter(value)}
          >
            <option value="ALL">Estado: Todos</option>
            <option value="NORMAL">Normal</option>
            <option value="LOW_STOCK">Stock bajo</option>
            <option value="CRITICAL">Crítico</option>
            <option value="OUT_OF_STOCK">Agotado</option>
          </SelectField>
        </div>

        {permissions.canAdjustStock && warehouse.status === 'ACTIVE' && (
          <button
            type="button"
            className="primary-button compact export"
            onClick={() => onAdjustStock(null)}
            disabled={!hasFilters && total === 0 && !isLoading}
            title="Realizar ajuste de existencias mediante Kardex"
          >
            <AppIcon name="plus" size={15} />
            <span>Ajustar inventario</span>
          </button>
        )}
      </div>

      {isLoading && filtered.length === 0 ? (
        <div className="drawer-empty" style={{ minHeight: 160 }}>
          <p>Cargando inventario…</p>
        </div>
      ) : filtered.length === 0 ? (
        <WarehouseEmptyState
          type="NO_FILTER_RESULTS"
          onAction={() => {
            setQuery('')
            setDebouncedQuery('')
            setCategoryFilter('ALL')
            setStatusFilter('ALL')
          }}
          actionLabel="Limpiar filtros"
        />
      ) : (
        <div className="table-panel animated-table">
          <div className="table-scroll">
            <table aria-label="Inventario por producto en esta bodega">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>SKU</th>
                  <th>Categoría</th>
                  <th>Existencia</th>
                  <th>Estado</th>
                  <th>Stock Mín.</th>
                  <th>Costo promedio</th>
                  <th>Valor total costo</th>
                  <th>Último movimiento</th>
                  <th aria-label="Acciones">Acciones rápidas</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div className="product-cell">
                        <div className="product-thumb">
                          <AppIcon name="products" size={18} />
                        </div>
                        <div>
                          <strong>{item.productName}</strong>
                          <small className="mono">{item.barcode}</small>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="mono">{item.sku}</span>
                    </td>
                    <td>{item.category}</td>
                    <td>
                      <strong className="stock-number">
                        {item.currentStock} {item.unit}
                      </strong>
                    </td>
                    <td>
                      <span
                        className={`state ${
                          item.status === 'OUT_OF_STOCK'
                            ? 'agotado'
                            : item.status === 'CRITICAL'
                            ? 'crítico'
                            : item.status === 'LOW_STOCK'
                            ? 'stock-bajo'
                            : 'disponible'
                        }`}
                      >
                        {item.status === 'OUT_OF_STOCK'
                          ? 'Agotado'
                          : item.status === 'CRITICAL'
                          ? 'Crítico'
                          : item.status === 'LOW_STOCK'
                          ? 'Stock bajo'
                          : 'Normal'}
                      </span>
                    </td>
                    <td>{item.minStock} uds</td>
                    <td>
                      {canReadCost
                        ? `$${item.averageCost.toLocaleString('es-CO')}`
                        : '••••••'}
                    </td>
                    <td>
                      <strong>
                        {canReadCost
                          ? `$${item.totalValueAtCost.toLocaleString('es-CO')}`
                          : '••••••••'}
                      </strong>
                    </td>
                    <td>
                      <span className="time-muted">{formatDateTimeCO(item.lastMovementAt, item.lastMovementAt)}</span>
                    </td>
                    <td>
                      <div className="row-actions" style={{ opacity: 1 }}>
                        {permissions.canAdjustStock && warehouse.status === 'ACTIVE' && (
                          <button
                            type="button"
                            className="icon-button"
                            onClick={() => onAdjustStock(item)}
                            title="Ajustar existencia (Kardex)"
                            aria-label={`Ajustar stock de ${item.productName}`}
                          >
                            <AppIcon name="edit" size={14} />
                          </button>
                        )}
                        {permissions.canTransferStock &&
                          warehouse.status === 'ACTIVE' &&
                          item.currentStock > 0 && (
                            <button
                              type="button"
                              className="icon-button"
                              onClick={() => onTransferStock(item)}
                              title="Transferir a otra bodega"
                              aria-label={`Transferir ${item.productName}`}
                            >
                              <AppIcon name="transfers" size={14} />
                            </button>
                          )}
                        <button
                          type="button"
                          className="icon-button"
                          onClick={() => onViewKardex(item.productId)}
                          title="Ver trazabilidad en Kardex"
                          aria-label={`Ver Kardex de ${item.productName}`}
                        >
                          <AppIcon name="kardex" size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={page}
            pageSize={pageSize}
            totalRecords={total}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            recordLabel="productos"
          />
        </div>
      )}
    </div>
  )
}
