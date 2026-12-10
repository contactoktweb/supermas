'use client'

import React, { useState, useMemo, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '@/components/ui/Icon'
import { CustomSelect } from '@/components/ui/CustomSelect'
import { salesCalculationService } from '../services/sales-calculation.service'
import { MAX_SALE_DISCOUNT_PERCENT } from '../schemas/sales.schema'
import { CreateSaleDTO, CreateSaleItemDTO, PaymentMethod } from '../types'
import { supabaseClient } from '@/lib/supabase/client'
import { SelectField } from '@/components/ui/SelectField'
import { displayLabel, ID_DOCUMENT_LABELS, PAYMENT_METHOD_LABELS } from '@/lib/labels/display-labels'
import { WithholdingSelector } from '@/features/withholdings/components/WithholdingSelector'

interface NewSaleDrawerProps {
  isOpen: boolean
  onClose: () => void
  onSubmit: (dto: CreateSaleDTO) => Promise<void>
  locations: { id: string; name: string }[]
}

interface CartItem extends CreateSaleItemDTO {
  productName: string
  sku: string
  barcode: string
  imageUrl: string
  unitOfMeasure: string
  availableUnits: number
  unitPrice: number
  unitCost: number
  taxRatePercent: number
  discountAmount: number
  taxAmount: number
  subtotal: number
  total: number
}

function formatCOP(amount: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(amount)
}

export function NewSaleDrawer({
  isOpen,
  onClose,
  onSubmit,
  locations,
}: NewSaleDrawerProps) {
  // Step state (1: Cliente, 2: Productos, 3: Resumen & Pago, 4: Confirmación)
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1)

  // Form State
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('')
  const [selectedLocationId, setSelectedLocationId] = useState<string>(locations[0]?.id || '')
  const [cart, setCart] = useState<CartItem[]>([])
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('EFECTIVO')
  const [documentType, setDocumentType] = useState<'FACTURA_POS' | 'FACTURA_ELECTRONICA' | 'REMISION' | 'NINGUNO'>('FACTURA_POS')
  const [notes, setNotes] = useState<string>('')
  // Una clave por intento de venta: si la respuesta se pierde, reintentar no duplica la venta.
  // Cambia cuando cambia el contenido de la venta (cliente, sede, productos o pago).
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID())
  // Cuenta bancaria destino (contabilidad PUC por cuenta exacta)
  const [bankOptions, setBankOptions] = useState<Array<{ id: string; label: string }>>([])
  const [bankAccountId, setBankAccountId] = useState<string>('')
  const [mixedCashAmount, setMixedCashAmount] = useState<number>(0)
  const [mixedRestMethod, setMixedRestMethod] = useState<'TARJETA' | 'TRANSFERENCIA'>('TRANSFERENCIA')
  // Retenciones que practica el cliente agente retenedor; el servidor las recalcula al grabar.
  const [withholdingConceptIds, setWithholdingConceptIds] = useState<string[]>([])
  const [withholdingTotal, setWithholdingTotal] = useState<number>(0)

  useEffect(() => {
    if (!isOpen) return
    supabaseClient.rpc('fn_list_payment_bank_accounts').then(({ data }) => {
      setBankOptions(
        ((data as any[]) || [])
          .filter((a) => a.has_ledger)
          .map((a) => ({
            id: a.id,
            label: `${a.bank_name} · ${a.account_type === 'CORRIENTE' ? 'Corriente' : 'Ahorros'} *${a.last4}`,
          }))
      )
    })
  }, [isOpen])

  // Search States
  const [customerSearch, setCustomerSearch] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = originalOverflow
    }
  }, [isOpen])
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  // Real data from Supabase
  const [allCustomers, setAllCustomers] = useState<any[]>([])
  const [allProducts, setAllProducts] = useState<any[]>([])
  const [allStockLevels, setAllStockLevels] = useState<any[]>([])
  const [loadingCatalog, setLoadingCatalog] = useState(false)

  // Clientes y productos se buscan en la base de datos mientras se escribe (no se carga todo el
  // catálogo). allCustomers / allProducts guardan los ya vistos (resultados y carrito).
  const mapCustomerRow = (c: any) => ({
    id: c.id,
    displayName: c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Cliente',
    documentType: c.document_type || '',
    documentNumber: c.document_number,
    city: c.city || '',
    phone: c.phone || '',
    email: c.email || '',
    creditLimit: Number(c.credit_limit || 0),
    currentBalance: Number(c.current_balance || 0),
    isWithholdingAgent: Boolean(c.is_withholding_agent),
    defaultWithholdingConceptIds: Array.isArray(c.default_withholding_concept_ids) ? (c.default_withholding_concept_ids as string[]) : [],
    priceList: 'DEFAULT',
    status: 'ACTIVE',
  })

  // Vista previa con el precio vigente y el tratamiento de IVA del producto; el servidor recalcula al grabar.
  const mapProductRow = (p: any) => {
    const isExempt = Boolean(p.is_tax_exempt) || p.iva_treatment === 'EXENTO' || p.iva_treatment === 'EXCLUIDO'
    return {
      id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode || '',
      imageUrl: '',
      unitOfMeasure: p.unit_of_measure || 'UND',
      status: 'ACTIVE',
      normalPrice: Number(p.public_sale_price ?? 0),
      wholesalePrice: p.wholesale_price ? Number(p.wholesale_price) : undefined,
      vatRatePercent: isExempt ? 0 : Number(p.tax_rate_percent ?? 0),
      isExempt,
    }
  }

  const CUSTOMER_COLUMNS =
    'id, first_name, last_name, company_name, document_type, document_number, city, phone, email, is_active, credit_limit, current_balance, is_withholding_agent, default_withholding_concept_ids'
  const PRODUCT_COLUMNS =
    'id, name, sku, barcode, public_sale_price, wholesale_price, unit_of_measure, is_active, tax_rate_percent, is_tax_exempt, iva_treatment'

  const mergeById = <T extends { id: string }>(prev: T[], next: T[]): T[] => {
    const map = new Map(prev.map((x) => [x.id, x]))
    next.forEach((x) => map.set(x.id, x))
    return Array.from(map.values())
  }

  const [customerResults, setCustomerResults] = useState<any[]>([])
  const [initialCustomers, setInitialCustomers] = useState<any[]>([])
  const [productResultIds, setProductResultIds] = useState<string[]>([])

  // Al abrir: consumidor final y los primeros clientes activos
  useEffect(() => {
    if (!isOpen) return
    let isMounted = true
    setLoadingCatalog(true)

    Promise.all([
      supabaseClient.from('customers').select(CUSTOMER_COLUMNS).eq('is_active', true).eq('document_number', '222222222222').limit(1),
      supabaseClient
        .from('customers')
        .select(CUSTOMER_COLUMNS)
        .eq('is_active', true)
        .order('first_name', { ascending: true })
        .order('id', { ascending: true })
        .limit(5),
    ])
      .then(([genericRes, firstRes]) => {
        if (!isMounted) return
        const generic = (genericRes.data || []).map(mapCustomerRow)
        const first = (firstRes.data || []).map(mapCustomerRow)
        setAllCustomers((prev) => mergeById(prev, [...generic, ...first]))
        setInitialCustomers(first)
        const fallback = generic[0] || first[0]
        if (fallback) {
          setSelectedCustomerId((prev) => prev || fallback.id)
        }
      })
      .catch((err) => console.error('Error cargando clientes en NewSaleDrawer:', err))
      .finally(() => {
        if (isMounted) setLoadingCatalog(false)
      })

    return () => {
      isMounted = false
    }
  }, [isOpen])

  // Búsqueda de clientes en la base de datos (nombre, razón social, documento o teléfono)
  useEffect(() => {
    if (!isOpen) return
    const q = customerSearch.trim().replace(/[%_,()]/g, '')
    if (!q) return
    let isMounted = true
    const t = setTimeout(async () => {
      const { data, error } = await supabaseClient
        .from('customers')
        .select(CUSTOMER_COLUMNS)
        .eq('is_active', true)
        .or(`first_name.ilike.%${q}%,last_name.ilike.%${q}%,company_name.ilike.%${q}%,document_number.ilike.%${q}%,phone.ilike.%${q}%`)
        .order('first_name', { ascending: true })
        .limit(20)
      if (!isMounted) return
      if (error) {
        console.error('Error buscando clientes en NewSaleDrawer:', error)
        return
      }
      const mapped = (data || []).map(mapCustomerRow)
      setAllCustomers((prev) => mergeById(prev, mapped))
      setCustomerResults(mapped)
    }, 250)
    return () => {
      isMounted = false
      clearTimeout(t)
    }
  }, [isOpen, customerSearch])

  // Existencias de la bodega seleccionada para una lista de productos
  const loadStockFor = async (productIds: string[], locationId: string) => {
    if (productIds.length === 0 || !locationId) return
    const { data, error } = await supabaseClient
      .from('stock_levels')
      .select('product_id, quantity, reserved_quantity, location_id')
      .eq('location_id', locationId)
      .in('product_id', productIds)
    if (error) {
      console.error('Error cargando existencias por bodega en NewSaleDrawer:', error)
      return
    }
    const found = new Map((data || []).map((s: any) => [s.product_id, s]))
    const entries = productIds.map((productId) => {
      const s: any = found.get(productId)
      return {
        productId,
        locationId,
        availableUnits: s ? Math.max(0, Number(s.quantity || 0) - Number(s.reserved_quantity || 0)) : 0,
      }
    })
    setAllStockLevels((prev) => [
      ...prev.filter((p: any) => !(p.locationId === locationId && productIds.includes(p.productId))),
      ...entries,
    ])
  }

  // Búsqueda de productos en la base de datos (nombre, SKU o código de barras)
  useEffect(() => {
    if (!isOpen) return
    const q = productSearch.trim().replace(/[%_,()]/g, '')
    if (!q) {
      setProductResultIds([])
      return
    }
    let isMounted = true
    const t = setTimeout(async () => {
      const { data, error } = await supabaseClient
        .from('products')
        .select(PRODUCT_COLUMNS)
        .eq('is_active', true)
        .or(`name.ilike.%${q}%,sku.ilike.%${q}%,barcode.ilike.%${q}%`)
        .order('name', { ascending: true })
        .limit(6)
      if (!isMounted) return
      if (error) {
        console.error('Error buscando productos en NewSaleDrawer:', error)
        return
      }
      const mapped = (data || []).map(mapProductRow)
      setAllProducts((prev) => mergeById(prev, mapped))
      setProductResultIds(mapped.map((p) => p.id))
      if (selectedLocationId) await loadStockFor(mapped.map((p) => p.id), selectedLocationId)
    }, 250)
    return () => {
      isMounted = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, productSearch, selectedLocationId])

  // Al cambiar de bodega, actualizar existencias de lo que ya está en el carrito
  useEffect(() => {
    if (!isOpen || !selectedLocationId) return
    const ids = cart.map((i) => i.productId)
    if (ids.length > 0) void loadStockFor(ids, selectedLocationId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, selectedLocationId])

  // Reset form on open
  useEffect(() => {
    if (isOpen) {
      setStep(1)
      setErrorMessage(null)
      setIsSubmitting(false)
      if (locations.length > 0) {
        setSelectedLocationId((prev) => {
          if (prev && locations.some((l) => l.id === prev)) return prev
          return locations[0].id
        })
      }
    }
  }, [isOpen, locations])

  useEffect(() => {
    setIdempotencyKey(crypto.randomUUID())
  }, [isOpen, selectedCustomerId, selectedLocationId, cart, paymentMethod, bankAccountId, mixedCashAmount, mixedRestMethod, withholdingConceptIds])

  // Selected customer object
  const selectedCustomer = useMemo(() => {
    return allCustomers.find((c) => c.id === selectedCustomerId) || null
  }, [allCustomers, selectedCustomerId])

  const customerIsWithholdingAgent = Boolean(selectedCustomer?.isWithholdingAgent)

  // Al cambiar de cliente se precargan sus retenciones habituales (solo si es agente retenedor).
  useEffect(() => {
    setWithholdingConceptIds(customerIsWithholdingAgent ? (selectedCustomer?.defaultWithholdingConceptIds ?? []) : [])
    setWithholdingTotal(0)
  }, [selectedCustomer, customerIsWithholdingAgent])

  // Filtered customers for search
  const filteredCustomers = customerSearch.trim() ? customerResults : initialCustomers

  // Filtered products for search
  const searchResultsProducts = useMemo(() => {
    if (!productSearch.trim()) return []
    const byId = new Map(allProducts.map((p) => [p.id, p]))

    return productResultIds
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((p: any) => {
        // Stock en bodega seleccionada
        const stockEntry = allStockLevels.find(
          (s) => s.productId === p.id && s.locationId === selectedLocationId
        )
        const available = Number((stockEntry as any)?.availableUnits ?? (stockEntry as any)?.quantity ?? 0)
        const priceList = (selectedCustomer?.priceList as any) || 'DEFAULT'
        const unitPrice = salesCalculationService.resolveUnitPrice(p as any, priceList, 1)

        return {
          ...p,
          availableInLocation: available,
          computedUnitPrice: unitPrice,
        }
      })
  }, [allProducts, productResultIds, allStockLevels, productSearch, selectedLocationId, selectedCustomer])

  // Re-calculate cart totals
  const recalculatedCart = useMemo(() => {
    const priceList = (selectedCustomer?.priceList as any) || 'DEFAULT'
    return cart.map((item) => {
      const prod = allProducts.find((p) => p.id === item.productId)
      if (!prod) return item
      const line = salesCalculationService.calculateLineItem(
        prod as any,
        {
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          discountPercent: item.discountPercent,
          notes: item.notes,
        },
        priceList
      )
      return {
        ...item,
        ...line,
      }
    })
  }, [cart, selectedCustomer, allProducts])

  const totals = useMemo(() => {
    return salesCalculationService.calculateSaleTotals(recalculatedCart as any)
  }, [recalculatedCart])

  const netAmount = Math.max(0, totals.totalAmount - withholdingTotal)

  // Add product to cart
  const handleAddProduct = (prod: any) => {
    setErrorMessage(null)
    const existingIndex = cart.findIndex((i) => i.productId === prod.id)

    // Stock check
    const stockEntry = allStockLevels.find(
      (s) => s.productId === prod.id && s.locationId === selectedLocationId
    )
    const available = (stockEntry as any)?.availableUnits ?? (stockEntry as any)?.quantity ?? (prod as any).availableUnits ?? 50

    if (available <= 0) {
      setErrorMessage(`El producto "${prod.name}" no tiene existencias disponibles en la bodega seleccionada.`)
      return
    }

    if (existingIndex >= 0) {
      const existing = cart[existingIndex]
      if (existing.quantity + 1 > available) {
        setErrorMessage(`No puedes agregar más unidades. Existencia máxima: ${available} unidades.`)
        return
      }
      const updated = [...cart]
      updated[existingIndex] = {
        ...existing,
        quantity: existing.quantity + 1,
      }
      setCart(updated)
    } else {
      const priceList = (selectedCustomer?.priceList as any) || 'DEFAULT'
      const unitPrice = salesCalculationService.resolveUnitPrice(prod, priceList, 1)
      const line = salesCalculationService.calculateLineItem(
        prod,
        { productId: prod.id, quantity: 1, unitPrice },
        priceList
      )

      setCart([
        ...cart,
        {
          ...line,
          barcode: prod.barcode || '',
          availableUnits: available,
        },
      ])
    }
    setProductSearch('')
  }

  // Update item quantity
  const handleUpdateQuantity = (productId: string, newQty: number) => {
    if (newQty <= 0) {
      handleRemoveItem(productId)
      return
    }
    setCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId) {
          if (newQty > item.availableUnits) {
            setErrorMessage(`Existencia insuficiente. Disponible: ${item.availableUnits} unidades.`)
            return { ...item, quantity: item.availableUnits }
          }
          return { ...item, quantity: newQty }
        }
        return item
      })
    )
  }

  // Update item discount
  const handleUpdateDiscount = (productId: string, discountPercent: number) => {
    const clamped = Math.min(MAX_SALE_DISCOUNT_PERCENT, Math.max(0, discountPercent))
    setCart((prev) =>
      prev.map((item) =>
        item.productId === productId ? { ...item, discountPercent: clamped } : item
      )
    )
  }

  // Remove item from cart
  const handleRemoveItem = (productId: string) => {
    setCart((prev) => prev.filter((i) => i.productId !== productId))
  }

  // Final Submit
  const handleFinalSubmit = async () => {
    if (!selectedCustomerId) {
      setErrorMessage('Debe seleccionar un cliente para la venta.')
      setStep(1)
      return
    }
    if (cart.length === 0) {
      setErrorMessage('Debe agregar al menos un producto al carrito.')
      setStep(2)
      return
    }

    try {
      setIsSubmitting(true)
      setErrorMessage(null)

      if (paymentMethod === 'MIXTO' && (mixedCashAmount <= 0 || mixedCashAmount >= netAmount)) {
        setErrorMessage('En pago mixto, la parte en efectivo debe ser mayor a cero y menor que el neto a cobrar.')
        setStep(3)
        return
      }

      const payload: CreateSaleDTO = {
        customerId: selectedCustomerId,
        locationId: selectedLocationId,
        paymentMethod,
        idempotencyKey,
        bankAccountId: bankAccountId || undefined,
        mixedCashAmount: paymentMethod === 'MIXTO' ? mixedCashAmount : undefined,
        mixedRestMethod: paymentMethod === 'MIXTO' ? mixedRestMethod : undefined,
        documentTypeToGenerate: documentType,
        notes: notes.trim() || undefined,
        withholdingConceptIds: customerIsWithholdingAgent ? withholdingConceptIds : [],
        items: cart.map((i) => ({
          productId: i.productId,
          quantity: i.quantity,
          discountPercent: i.discountPercent,
          notes: i.notes,
        })),
      }

      await onSubmit(payload)
      onClose()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error al registrar la venta'
      setErrorMessage(msg)
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!isOpen || !mounted) return null

  return createPortal(
    <div
      className="drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Nueva Venta Comercial"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 999999,
        background: 'rgba(10, 24, 48, 0.65)',
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
        display: 'flex',
        justifyContent: 'flex-end',
        alignItems: 'stretch',
      }}
    >
      <div
        className="product-drawer product-drawer-flush page-enter"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 680,
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          background: '#ffffff',
          boxShadow: '-15px 0 45px rgba(0, 27, 92, 0.35)',
          overflowY: 'hidden',
          padding: 0,
          position: 'relative',
          zIndex: 1000000,
        }}
      >
        {/* Header */}
        <div
          className="drawer-header"
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid var(--line)',
            background: '#ffffff',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexShrink: 0,
          }}
        >
          <div>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: 'var(--red)',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              Terminal de Venta / POS
            </span>
            <h2 style={{ fontSize: 18, color: 'var(--navy)', margin: '2px 0 0' }}>
              Nueva Venta Comercial
            </h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Cerrar formulario"
          >
            <AppIcon name="close" size={18} />
          </button>
        </div>

        {/* Multi-step progress bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
            background: '#f8fafc',
            borderBottom: '1px solid var(--line)',
          }}
        >
          {[
            { s: 1, label: '1. Cliente', icon: 'users' },
            { s: 2, label: '2. Productos', icon: 'products' },
            { s: 3, label: '3. Pago & Totales', icon: 'sales' },
            { s: 4, label: '4. Confirmar', icon: 'check' },
          ].map((item) => (
            <button
              key={item.s}
              type="button"
              onClick={() => setStep(item.s as any)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                background: 'transparent',
                border: 'none',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: step === item.s ? 700 : 500,
                color: step === item.s ? 'var(--navy)' : '#64748b',
                padding: '4px 8px',
                borderRadius: 6,
              }}
            >
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background:
                    step === item.s
                      ? 'var(--navy)'
                      : step > item.s
                      ? '#10b981'
                      : '#cbd5e1',
                  color: '#ffffff',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                {step > item.s ? <AppIcon name="checkSimple" size={12} /> : item.s}
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Drawer Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 20 }}>
          {errorMessage && (
            <div
              style={{
                padding: '12px 16px',
                borderRadius: 10,
                background: '#fef2f2',
                border: '1.5px solid #fecaca',
                color: '#991b1b',
                fontSize: 13,
                marginBottom: 16,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <AppIcon name="warning" size={18} color="#dc2626" />
              <div style={{ flex: 1 }}>{errorMessage}</div>
            </div>
          )}

          {/* ================= STEP 1: CLIENTE ================= */}
          {step === 1 && (
            <div className="page-enter" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Quick Consumer Selector */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  background: '#eef4fd',
                  border: '1.5px solid #001b5c24',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div>
                  <strong style={{ fontSize: 13, color: 'var(--navy)', display: 'block' }}>
                    Venta Rápida de Mostrador
                  </strong>
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                    Asignar directamente a Consumidor Final (222222222222)
                  </span>
                </div>
                <button
                  type="button"
                  className="primary-button compact"
                  onClick={() => {
                    const generic = allCustomers.find((c) => c.documentNumber === '222222222222')
                    if (generic) {
                      setSelectedCustomerId(generic.id)
                      setStep(2)
                    }
                  }}
                >
                  <AppIcon name="pos" size={14} /> Consumidor Final
                </button>
              </div>

              {/* Customer Search Box */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', display: 'block', marginBottom: 6 }}>
                  Buscar Cliente por Documento, Nombre o Teléfono
                </label>
                <div className="search-box" style={{ width: '100%' }}>
                  <AppIcon name="search" size={16} />
                  <input
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    placeholder="Escribe CC, NIT o nombre..."
                  />
                </div>
              </div>

              {/* Customers List */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase' }}>
                  Clientes Disponibles
                </span>
                {loadingCatalog && allCustomers.length === 0 && (
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>Cargando clientes...</span>
                )}
                {!loadingCatalog && filteredCustomers.length === 0 && (
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                    No hay clientes que coincidan con la búsqueda.
                  </span>
                )}
                {filteredCustomers.map((cust) => {
                  const isSelected = selectedCustomerId === cust.id
                  return (
                    <div
                      key={cust.id}
                      onClick={() => setSelectedCustomerId(cust.id)}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        border: isSelected ? '2px solid var(--navy)' : '1.5px solid #cbd5e1',
                        background: isSelected ? '#f0f5ff' : '#ffffff',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 13, color: 'var(--navy)', display: 'block' }}>
                          {cust.displayName}
                        </strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                          <span>{displayLabel(ID_DOCUMENT_LABELS, cust.documentType, '')} {cust.documentNumber}</span>
                          {cust.city && (
                            <>
                              <span>•</span>
                              <span>{cust.city}</span>
                            </>
                          )}
                          <span>•</span>
                          <span style={{ color: 'var(--navy)', fontWeight: 600 }}>
                            Lista: {cust.priceList === 'WHOLESALE' ? 'Mayorista' : cust.priceList === 'VIP' ? 'VIP' : 'Normal'}
                          </span>
                        </div>
                      </div>

                      <div style={{ textAlign: 'right', fontSize: 11 }}>
                        {cust.creditLimit > 0 && (
                          <span style={{ display: 'block', color: '#10b981', fontWeight: 600 }}>
                            Cupo: {formatCOP(cust.creditLimit)}
                          </span>
                        )}
                        {cust.currentBalance > 0 && (
                          <span style={{ display: 'block', color: 'var(--red)', fontWeight: 600 }}>
                            Deuda: {formatCOP(cust.currentBalance)}
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* ================= STEP 2: PRODUCTOS ================= */}
          {step === 2 && (
            <div className="page-enter" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Location Selector */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', display: 'block', marginBottom: 6 }}>
                  Bodega / Punto de Venta de Despacho
                </label>
                <CustomSelect
                  value={selectedLocationId}
                  onChange={(val) => {
                    setSelectedLocationId(val)
                    // Reset cart if location changes to avoid cross-warehouse stock discrepancies
                    if (cart.length > 0) {
                      setCart([])
                    }
                  }}
                  options={locations.map((l) => ({ value: l.id, label: l.name }))}
                />
              </div>

              {/* Product Search Box */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', display: 'block', marginBottom: 6 }}>
                  Buscar y Agregar Productos (Nombre, SKU o Código de Barras)
                </label>
                <div className="search-box" style={{ width: '100%' }}>
                  <AppIcon name="search" size={16} />
                  <input
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Nombre, SKU o código de barras..."
                    autoFocus
                  />
                </div>

                {/* Product Search Results Dropdown */}
                {searchResultsProducts.length > 0 && (
                  <div
                    style={{
                      marginTop: 6,
                      borderRadius: 10,
                      border: '1.5px solid var(--navy)',
                      background: '#ffffff',
                      boxShadow: '0 8px 24px rgba(0, 27, 92, 0.12)',
                      maxHeight: 240,
                      overflowY: 'auto',
                      zIndex: 100,
                    }}
                  >
                    {searchResultsProducts.map((p) => (
                      <div
                        key={p.id}
                        onClick={() => handleAddProduct(p)}
                        style={{
                          padding: '10px 14px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          borderBottom: '1px solid var(--line)',
                          cursor: 'pointer',
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = '#f0f5ff')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = '#ffffff')}
                      >
                        <div>
                          <strong style={{ fontSize: 13, color: 'var(--navy)', display: 'block' }}>
                            {p.name}
                          </strong>
                          <small style={{ fontSize: 11, color: 'var(--muted)' }}>
                            SKU: {p.sku} • {p.unitOfMeasure}
                          </small>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--navy)', display: 'block' }}>
                            {formatCOP(p.computedUnitPrice)}
                          </span>
                          <small
                            style={{
                              fontSize: 11,
                              color: p.availableInLocation > 0 ? '#10b981' : 'var(--red)',
                              fontWeight: 600,
                            }}
                          >
                            {p.availableInLocation > 0
                              ? `${p.availableInLocation} disponibles`
                              : 'Agotado'}
                          </small>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Cart Table */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>
                    Productos en la Venta ({recalculatedCart.length})
                  </span>
                  {recalculatedCart.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCart([])}
                      style={{ fontSize: 11, color: 'var(--red)', background: 'transparent', border: 'none', cursor: 'pointer', fontWeight: 600 }}
                    >
                      Vaciar carrito
                    </button>
                  )}
                </div>

                {recalculatedCart.length === 0 ? (
                  <div
                    style={{
                      padding: '32px 16px',
                      borderRadius: 10,
                      border: '1.5px dashed #cbd5e1',
                      textAlign: 'center',
                      color: 'var(--muted)',
                      fontSize: 13,
                    }}
                  >
                    Usa el buscador superior para agregar productos a la venta.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {recalculatedCart.map((item) => (
                      <div
                        key={item.productId}
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          border: '1.5px solid #cbd5e1',
                          background: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong
                            style={{
                              fontSize: 13,
                              color: 'var(--navy)',
                              display: 'block',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {item.productName}
                          </strong>
                          <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                            {formatCOP(item.unitPrice)} c/u • {item.taxRatePercent > 0 ? `IVA ${item.taxRatePercent}% incluido` : 'Sin IVA'}
                          </span>
                        </div>

                        {/* Quantity Stepper */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <button
                            type="button"
                            className="icon-button"
                            onClick={() => handleUpdateQuantity(item.productId, item.quantity - 1)}
                            style={{ width: 28, height: 28 }}
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="1"
                            inputMode="numeric"
                            value={item.quantity}
                            onChange={(e) => handleUpdateQuantity(item.productId, parseInt(e.target.value) || 0)}
                            aria-label={`Cantidad de ${item.productName}`}
                            style={{
                              width: 52,
                              height: 28,
                              padding: '0 4px',
                              textAlign: 'center',
                              fontWeight: 700,
                              fontSize: 12,
                              border: '1.5px solid #cbd5e1',
                              borderRadius: 6,
                            }}
                          />
                          <button
                            type="button"
                            className="icon-button"
                            onClick={() => handleUpdateQuantity(item.productId, item.quantity + 1)}
                            style={{ width: 28, height: 28 }}
                          >
                            +
                          </button>
                        </div>

                        {/* Discount Input */}
                        <div style={{ width: 65 }}>
                          <input
                            type="number"
                            min="0"
                            max={MAX_SALE_DISCOUNT_PERCENT}
                            value={item.discountPercent || 0}
                            onChange={(e) => handleUpdateDiscount(item.productId, parseFloat(e.target.value) || 0)}
                            placeholder="% Dcto"
                            title="Descuento porcentual"
                            aria-label={`Descuento porcentual de ${item.productName}`}
                            style={{
                              width: '100%',
                              height: 28,
                              padding: '0 4px',
                              textAlign: 'center',
                              fontSize: 11,
                              border: '1.5px solid #cbd5e1',
                              borderRadius: 6,
                            }}
                          />
                        </div>

                        {/* Line Total */}
                        <div style={{ textAlign: 'right', minWidth: 90 }}>
                          <strong style={{ fontSize: 13, color: 'var(--navy)', display: 'block' }}>
                            {formatCOP(item.total)}
                          </strong>
                          {item.discountAmount > 0 && (
                            <small style={{ fontSize: 10, color: '#10b981' }}>
                              -{formatCOP(item.discountAmount)}
                            </small>
                          )}
                        </div>

                        {/* Delete button */}
                        <button
                          type="button"
                          className="icon-button"
                          onClick={() => handleRemoveItem(item.productId)}
                          style={{ color: 'var(--red)', width: 28, height: 28 }}
                          aria-label="Eliminar producto"
                        >
                          <AppIcon name="close" size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================= STEP 3: PAGO & TOTALES ================= */}
          {step === 3 && (
            <div className="page-enter" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Payment Method Selector */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', display: 'block', marginBottom: 6 }}>
                  Método de Pago
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
                  {[
                    { id: 'EFECTIVO', label: 'Efectivo', icon: 'dollar' },
                    { id: 'TRANSFERENCIA', label: 'Transferencia', icon: 'wallet' },
                    { id: 'TARJETA', label: 'Tarjeta Débito/Crédito', icon: 'creditCard' },
                    { id: 'CREDITO', label: 'Crédito Comercial', icon: 'accounting' },
                    { id: 'MIXTO', label: 'Pago Mixto', icon: 'sliders' },
                  ].map((pm) => (
                    <button
                      key={pm.id}
                      type="button"
                      onClick={() => setPaymentMethod(pm.id as PaymentMethod)}
                      style={{
                        padding: '12px 10px',
                        borderRadius: 10,
                        border: paymentMethod === pm.id ? '2px solid var(--navy)' : '1.5px solid #cbd5e1',
                        background: paymentMethod === pm.id ? '#f0f5ff' : '#ffffff',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 6,
                        fontWeight: paymentMethod === pm.id ? 700 : 500,
                        color: paymentMethod === pm.id ? 'var(--navy)' : '#475569',
                      }}
                    >
                      <AppIcon name={pm.icon as any} size={18} />
                      <span style={{ fontSize: 12 }}>{pm.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Cuenta bancaria que recibe el dinero */}
              {(paymentMethod === 'TRANSFERENCIA' || paymentMethod === 'TARJETA' || paymentMethod === 'MIXTO') && (
                <div style={{ padding: 14, borderRadius: 12, background: '#f8fafc', border: '1.5px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {paymentMethod === 'MIXTO' && (
                    <>
                      <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>Parte en efectivo</label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={mixedCashAmount === 0 ? '' : mixedCashAmount}
                        onChange={(e) => setMixedCashAmount(Number(e.target.value) || 0)}
                        style={{ height: 38, borderRadius: 8, border: '1.5px solid #cbd5e1', padding: '0 10px', fontSize: 14, fontWeight: 700 }}
                      />
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
                        <span>Resto ({formatCOP(Math.max(0, netAmount - mixedCashAmount))}) con:</span>
                        {(['TRANSFERENCIA', 'TARJETA'] as const).map((m) => (
                          <button key={m} type="button" onClick={() => setMixedRestMethod(m)} className={mixedRestMethod === m ? 'primary-button compact' : 'outline-button compact'} style={{ height: 28, fontSize: 11 }}>
                            {m === 'TRANSFERENCIA' ? 'Transferencia' : 'Tarjeta'}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)' }}>Cuenta bancaria que recibe el dinero *</label>
                  {bankOptions.length === 0 ? (
                    <span style={{ fontSize: 12, color: '#991b1b' }}>No hay cuentas bancarias con subcuenta PUC. Configúrelas en Tesorería.</span>
                  ) : (
                    <SelectField
                      value={bankAccountId}
                      size="md"
                      onChange={(value) => setBankAccountId(value)}
                    >
                      <option value="">Seleccione la cuenta…</option>
                      {bankOptions.map((o) => (
                        <option key={o.id} value={o.id}>{o.label}</option>
                      ))}
                    </SelectField>
                  )}
                </div>
              )}

              {/* Financial Breakdown Box */}
              <div
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: '#f8fafc',
                  border: '1.5px solid #cbd5e1',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>Subtotal sin IVA ({totals.totalUnits} unidades):</span>
                  <strong>{formatCOP(totals.subtotal + totals.discountTotal)}</strong>
                </div>

                {totals.discountTotal > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#10b981' }}>
                    <span>Descuentos comerciales:</span>
                    <strong>-{formatCOP(totals.discountTotal)}</strong>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>Base sin IVA después de descuentos:</span>
                  <span>{formatCOP(totals.subtotal)}</span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                  <span>IVA incluido en los precios:</span>
                  <span>+{formatCOP(totals.taxTotal)}</span>
                </div>

                <div
                  style={{
                    borderTop: '2px solid var(--line)',
                    paddingTop: 10,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <strong style={{ fontSize: 16, color: 'var(--navy)' }}>Total a Pagar:</strong>
                  <strong style={{ fontSize: 20, color: 'var(--navy)' }}>{formatCOP(totals.totalAmount)}</strong>
                </div>

                {customerIsWithholdingAgent && (
                  <>
                    <WithholdingSelector
                      side="SALES"
                      thirdPartyId={selectedCustomerId || null}
                      base={totals.subtotal}
                      tax={totals.taxTotal}
                      selectedIds={withholdingConceptIds}
                      onSelectedChange={setWithholdingConceptIds}
                      onTotalChange={setWithholdingTotal}
                      disabled={isSubmitting}
                    />
                    {withholdingTotal > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong style={{ fontSize: 15, color: 'var(--navy)' }}>Neto a cobrar:</strong>
                        <strong style={{ fontSize: 18, color: 'var(--navy)' }}>{formatCOP(netAmount)}</strong>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Notes */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', display: 'block', marginBottom: 6 }}>
                  Observaciones / Notas de la Venta
                </label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Detalles de entrega, despacho o condiciones pactadas..."
                  rows={2}
                  style={{ width: '100%', resize: 'none' }}
                />
              </div>
            </div>
          )}

          {/* ================= STEP 4: CONFIRMACIÓN ================= */}
          {step === 4 && (
            <div className="page-enter" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Document Type Selector */}
              <div>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--navy)', display: 'block', marginBottom: 6 }}>
                  Documento a Emitir Automáticamente
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
                  {[
                    { id: 'FACTURA_POS', label: 'Factura POS (Mostrador)', icon: 'pos', desc: 'Emisión inmediata de tirilla POS' },
                    { id: 'FACTURA_ELECTRONICA', label: 'Factura Electrónica DIAN', icon: 'fileText', desc: 'Validación con CUFE DIAN' },
                    { id: 'REMISION', label: 'Guía de Remisión', icon: 'remisiones', desc: 'Documento de despacho y entrega' },
                    { id: 'NINGUNO', label: 'Solo Registro de Venta', icon: 'sales', desc: 'Facturar o remitir posteriormente' },
                  ].map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => setDocumentType(doc.id as any)}
                      style={{
                        padding: 12,
                        borderRadius: 10,
                        border: documentType === doc.id ? '2px solid var(--navy)' : '1.5px solid #cbd5e1',
                        background: documentType === doc.id ? '#f0f5ff' : '#ffffff',
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                        <AppIcon name={doc.icon as any} size={16} color="var(--navy)" />
                        <strong style={{ fontSize: 12, color: 'var(--navy)' }}>{doc.label}</strong>
                      </div>
                      <small style={{ fontSize: 11, color: 'var(--muted)', display: 'block' }}>{doc.desc}</small>
                    </button>
                  ))}
                </div>
              </div>

              {/* Final Checklist Card */}
              <div
                style={{
                  padding: 16,
                  borderRadius: 12,
                  background: '#f8fafc',
                  border: '1.5px solid #cbd5e1',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <div>
                  <span style={{ color: 'var(--muted)' }}>Cliente: </span>
                  <strong>{selectedCustomer?.displayName}</strong> ({selectedCustomer?.documentNumber})
                </div>
                <div>
                  <span style={{ color: 'var(--muted)' }}>Bodega: </span>
                  <strong>{locations.find((l) => l.id === selectedLocationId)?.name}</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--muted)' }}>Ítems: </span>
                  <strong>{totals.itemsCount} productos ({totals.totalUnits} unidades)</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--muted)' }}>Método de Pago: </span>
                  <strong>{displayLabel(PAYMENT_METHOD_LABELS, paymentMethod)}</strong>
                </div>
                <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--line)' }}>
                  <span style={{ color: 'var(--muted)' }}>Total Venta: </span>
                  <strong style={{ fontSize: 15, color: 'var(--navy)' }}>{formatCOP(totals.totalAmount)}</strong>
                </div>
                {withholdingTotal > 0 && (
                  <>
                    <div>
                      <span style={{ color: 'var(--muted)' }}>Retenciones: </span>
                      <strong>-{formatCOP(withholdingTotal)}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--muted)' }}>Neto a cobrar: </span>
                      <strong style={{ fontSize: 15, color: 'var(--navy)' }}>{formatCOP(netAmount)}</strong>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigation */}
        <div className="drawer-footer" style={{ display: 'flex', justifyContent: 'space-between' }}>
          {step > 1 ? (
            <button
              type="button"
              className="outline-button"
              onClick={() => setStep((step - 1) as any)}
              disabled={isSubmitting}
            >
              <AppIcon name="chevronLeft" size={14} /> Anterior
            </button>
          ) : (
            <button
              type="button"
              className="outline-button"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancelar
            </button>
          )}

          {step < 4 ? (
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                if (step === 1 && !selectedCustomerId) {
                  setErrorMessage('Por favor seleccione un cliente.')
                  return
                }
                if (step === 2 && cart.length === 0) {
                  setErrorMessage('Por favor agregue al menos un producto a la venta.')
                  return
                }
                setErrorMessage(null)
                setStep((step + 1) as any)
              }}
            >
              Siguiente <AppIcon name="chevronRight" size={14} />
            </button>
          ) : (
            <button
              type="button"
              className="primary-button"
              onClick={handleFinalSubmit}
              disabled={isSubmitting || cart.length === 0}
              style={{ minWidth: 160 }}
            >
              {isSubmitting ? (
                'Procesando...'
              ) : (
                <>
                  <AppIcon name="check" size={15} /> Confirmar Venta
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
