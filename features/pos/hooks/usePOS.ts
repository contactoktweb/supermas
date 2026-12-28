'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { posService } from '../services/pos.service'
import { computePOSLineAmounts } from '../utils/line-amounts'
import {
  POSProduct,
  POSCustomer,
  POSCartItem,
  POSPaymentMethod,
  POSTicketReceipt,
  POSDailySaleSummary,
  POSUserContext,
  POSBankAccountOption,
  POSOpenCashSession,
  POSAuthorizationAction,
  POSAuthorizationResult,
} from '../types'
import { supabaseClient } from '@/lib/supabase/client'
import { getRuntimeSettings } from '@/features/settings/services/runtime-settings'

/** Horas que se conserva un carrito sin cobrar para recuperarlo tras recargar la página. */
const CART_RESTORE_MAX_AGE_MS = 12 * 60 * 60 * 1000

/** Datáfono Redeban configurado para el POS. */
export interface POSRedebanConfig {
  merchantCode: string
  terminalId: string
  /** Cuenta bancaria donde Redeban abona los pagos con tarjeta */
  bankAccountId: string
}

/** Acción del carrito que espera el código de autorización. */
export interface PendingPOSAuthorization {
  action: POSAuthorizationAction
  productId?: string | null
  title: string
  description: string
  details: Record<string, unknown>
  run: () => void
}

/** Productos por página en el catálogo del POS. */
const POS_PAGE_SIZE = 60

export function usePOS() {
  // Real active locations state
  const [locations, setLocations] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [locationsLoading, setLocationsLoading] = useState(true)

  // Current cashier context (initial empty locationId, resolved dynamically)
  const [userContext, setUserContext] = useState<POSUserContext>({
    userId: '',
    userName: 'Cajero Operativo',
    userRole: 'Cajero Operativo',
    locationId: '',
    locationName: 'Cargando sede...',
    cashRegisterNumber: undefined,
    permissions: [
      'pos.access',
      'pos.create_sale',
      'pos.discount',
      'pos.view_history',
    ],
  })

  // Catalog State
  const [products, setProducts] = useState<POSProduct[]>([])
  const [totalProducts, setTotalProducts] = useState(0)
  const [catalogPage, setCatalogPage] = useState(1)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogLoadingMore, setCatalogLoadingMore] = useState(false)
  // Texto de búsqueda al que corresponden los productos cargados (para no usar resultados viejos)
  const [catalogQuery, setCatalogQuery] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('ALL')
  const [categories, setCategories] = useState<string[]>(['ALL'])

  // Customer State
  const [currentCustomer, setCurrentCustomer] = useState<POSCustomer | null>(null)
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false)
  const [customerSearchQuery, setCustomerSearchQuery] = useState('')
  const [customerSearchResults, setCustomerSearchResults] = useState<POSCustomer[]>([])

  // Cart State
  const [cart, setCart] = useState<POSCartItem[]>([])

  // Caja abierta del cajero en la sede seleccionada (módulo Cajas)
  const [cashSession, setCashSession] = useState<POSOpenCashSession | null>(null)
  const [cashSessionLoading, setCashSessionLoading] = useState(true)

  // Checkout State
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false)
  const [paymentMethod, setPaymentMethod] = useState<POSPaymentMethod>('EFECTIVO')
  const [amountPaid, setAmountPaid] = useState<number>(0)
  // Cuenta bancaria que recibe el dinero (tarjeta / transferencia / parte bancaria del mixto)
  const [bankAccounts, setBankAccounts] = useState<POSBankAccountOption[]>([])
  const [bankAccountId, setBankAccountId] = useState<string>('')
  const [mixedCashAmount, setMixedCashAmount] = useState<number>(0)
  const [mixedRestMethod, setMixedRestMethod] = useState<'TARJETA' | 'TRANSFERENCIA'>('TRANSFERENCIA')
  // Número de aprobación del voucher del datáfono Redeban
  const [cardApprovalCode, setCardApprovalCode] = useState('')
  // Datáfono Redeban configurado (Configuración → Punto de venta)
  const [redeban, setRedeban] = useState<POSRedebanConfig | null>(null)

  useEffect(() => {
    posService
      .listPaymentBankAccounts()
      .then((list) => setBankAccounts(list))
      .catch(() => setBankAccounts([]))
  }, [])
  const [paymentLoading, setPaymentLoading] = useState(false)
  // Clave de idempotencia del cobro en curso y bloqueo inmediato contra doble envío
  const checkoutKeyRef = useRef<string | null>(null)
  const checkoutInFlightRef = useRef(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)

  // Receipt Modal State
  const [ticketReceipt, setTicketReceipt] = useState<POSTicketReceipt | null>(null)
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false)

  // Daily Sales Drawer State
  const [isDailySalesOpen, setIsDailySalesOpen] = useState(false)
  const [dailySales, setDailySales] = useState<POSDailySaleSummary[]>([])
  const [dailySalesLoading, setDailySalesLoading] = useState(false)

  // Discount Modal State
  const [itemForDiscount, setItemForDiscount] = useState<POSCartItem | null>(null)
  const [isDiscountModalOpen, setIsDiscountModalOpen] = useState(false)

  const isMountedRef = useRef(true)

  // 1. Load active locations from PostgreSQL and authenticated cashier
  useEffect(() => {
    async function initPOSLocationsAndUser() {
      try {
        setLocationsLoading(true)
        const [locsRes, authUserRes, catsRes, runtimeSettings] = await Promise.all([
          supabaseClient
            .from('locations')
            .select('id, code, name')
            .eq('status', 'ACTIVE')
            .order('name', { ascending: true }),
          supabaseClient.auth.getUser(),
          supabaseClient
            .from('categories')
            .select('name')
            .eq('is_active', true)
            .order('name', { ascending: true }),
          getRuntimeSettings(),
        ])

        const activeLocs: Array<{ id: string; code: string; name: string }> = [...(locsRes.data || [])]
        // Sedes con un turno de caja abierto también se pueden elegir en el POS, aunque la
        // sede no esté marcada como activa (si no, la caja abierta queda inalcanzable).
        try {
          const { data: openSessions } = await supabaseClient
            .from('cash_sessions')
            .select('cash_registers!inner ( location_id, locations ( id, code, name ) )')
            .eq('status', 'OPEN')
          for (const row of (openSessions as any[]) || []) {
            const reg = Array.isArray(row?.cash_registers) ? row.cash_registers[0] : row?.cash_registers
            const loc = Array.isArray(reg?.locations) ? reg.locations[0] : reg?.locations
            if (loc?.id && !activeLocs.some((l) => l.id === loc.id)) {
              activeLocs.push({ id: loc.id, code: loc.code, name: loc.name })
            }
          }
          activeLocs.sort((a, b) => a.name.localeCompare(b.name, 'es'))
        } catch {
          // Sin acceso a los turnos: se quedan solo las sedes activas.
        }
        if (isMountedRef.current) {
          setLocations(activeLocs)
          const rp = runtimeSettings.pos
          setRedeban(
            rp.redebanEnabled
              ? { merchantCode: rp.redebanMerchantCode, terminalId: rp.redebanTerminalId, bankAccountId: rp.redebanBankAccountId }
              : null
          )
          if (catsRes.data && catsRes.data.length > 0) {
            setCategories(['ALL', ...catsRes.data.map((c: any) => c.name)])
          }

          let currentUserId = authUserRes.data?.user?.id || ''
          let currentUserName = authUserRes.data?.user?.email?.split('@')[0] || 'Cajero Operativo'
          let currentUserRole = 'Cajero'
          let currentIsAdmin = false

          if (authUserRes.data?.user) {
            const { data: userProfile } = await supabaseClient
              .from('users')
              .select('full_name, role_id, roles(name, code)')
              .eq('id', authUserRes.data.user.id)
              .maybeSingle()

            if (userProfile) {
              currentUserName = userProfile.full_name || currentUserName
              currentUserRole = (userProfile.roles as any)?.name || 'Cajero'
              currentIsAdmin = ['ADMIN', 'SUPERADMIN'].includes(String((userProfile.roles as any)?.code || ''))
            }
          }

          if (activeLocs.length > 0) {
            // Si la persona ya tiene su turno de caja abierto, el POS abre en la sede de esa caja
            // (aunque la sede predeterminada sea otra); si no, la sede predeterminada de
            // Configuración → Punto de Venta, si sigue activa.
            let openSessionLocationId: string | null = null
            if (currentUserId) {
              try {
                const ownSession = await posService.getOwnOpenSessionLocation(currentUserId)
                openSessionLocationId = ownSession
              } catch {
                openSessionLocationId = null
              }
            }
            const initialLoc =
              activeLocs.find((loc) => loc.id === openSessionLocationId) ??
              activeLocs.find((loc) => loc.id === runtimeSettings.pos.defaultLocationId) ??
              activeLocs[0]
            setUserContext((prev) => ({
              ...prev,
              userId: currentUserId,
              userName: currentUserName,
              userRole: currentUserRole,
              isAdmin: currentIsAdmin,
              locationId: initialLoc.id,
              locationName: initialLoc.name,
            }))
          }
        }
      } catch (err) {
        console.error('Error al inicializar contexto de bodegas en POS:', err)
      } finally {
        if (isMountedRef.current) {
          setLocationsLoading(false)
        }
      }
    }
    initPOSLocationsAndUser()
  }, [])

  // 2. Switch location handler
  const changeLocation = useCallback(
    (newLocationId: string) => {
      const loc = locations.find((l) => l.id === newLocationId)
      if (!loc) return

      if (cart.length > 0) {
        const confirmed = window.confirm(
          'Cambiar de sede/bodega vaciará los productos actuales del carrito para evitar inconsistencias de inventario. ¿Deseas continuar?'
        )
        if (!confirmed) return
        setCart([])
      }

      setUserContext((prev) => ({
        ...prev,
        locationId: loc.id,
        locationName: loc.name,
      }))
    },
    [locations, cart.length]
  )

  // 3. Load initial customer (Consumidor Final)
  useEffect(() => {
    async function loadDefaultCustomer() {
      try {
        const generic = await posService.getGenericCustomer()
        if (isMountedRef.current) {
          setCurrentCustomer(generic)
        }
      } catch (err) {
        console.error('Error al cargar consumidor final:', err)
      }
    }
    loadDefaultCustomer()
  }, [])

  // 4. Catálogo de la sede paginado en la base de datos: la búsqueda (nombre, SKU, código de
  //    barras) y la categoría se consultan en el servidor y solo llegan POS_PAGE_SIZE productos
  //    por página; "Cargar más" trae la siguiente. Tras cada venta se refresca en segundo plano.
  const userContextRef = useRef(userContext)
  userContextRef.current = userContext
  const locationId = userContext.locationId

  const [debouncedSearch, setDebouncedSearch] = useState('')
  useEffect(() => {
    const q = searchQuery.trim()
    // Al vaciar la búsqueda (después de agregar un producto) el catálogo vuelve al instante.
    if (!q) {
      setDebouncedSearch('')
      return
    }
    const t = setTimeout(() => setDebouncedSearch(q), 250)
    return () => clearTimeout(t)
  }, [searchQuery])

  // Productos ya vistos, por código de barras y SKU: un código escaneado antes se agrega sin
  // esperar al servidor (las existencias las valida el servidor al cobrar).
  const knownProductsRef = useRef(new Map<string, POSProduct>())
  const rememberProducts = useCallback((list: POSProduct[]) => {
    const map = knownProductsRef.current
    for (const p of list) {
      if (p.barcode) map.set(`${locationId}|${p.barcode.trim().toLowerCase()}`, p)
      if (p.sku) map.set(`${locationId}|${p.sku.trim().toLowerCase()}`, p)
    }
  }, [locationId])
  // Primera página del catálogo sin búsqueda, por sede y categoría, para mostrarla al instante.
  const defaultCatalogCacheRef = useRef(new Map<string, { products: POSProduct[]; total: number }>())

  const catalogRequestRef = useRef(0)
  const fetchProducts = useCallback(
    async (options: { silent?: boolean; page?: number } = {}) => {
      if (!locationId) {
        setCatalogLoading(false)
        return
      }
      const page = options.page ?? 1
      const requestId = ++catalogRequestRef.current
      const cacheKey = `${locationId}|${selectedCategory}`
      const cached = !debouncedSearch && page === 1 ? defaultCatalogCacheRef.current.get(cacheKey) : undefined
      if (cached) {
        setProducts(cached.products)
        setTotalProducts(cached.total)
        setCatalogPage(1)
        setCatalogQuery('')
      }

      try {
        if (page > 1) setCatalogLoadingMore(true)
        else if (!options.silent && !cached) setCatalogLoading(true)
        const { products: pageProducts, total } = await posService.searchProducts(
          locationId,
          { query: debouncedSearch, category: selectedCategory, page, pageSize: POS_PAGE_SIZE },
          userContextRef.current
        )
        // Ignorar respuestas viejas si el cajero siguió escribiendo
        if (!isMountedRef.current || requestId !== catalogRequestRef.current) return
        setProducts((prev) => (page > 1 ? [...prev, ...pageProducts] : pageProducts))
        setTotalProducts(total)
        rememberProducts(pageProducts)
        if (!debouncedSearch && page === 1) defaultCatalogCacheRef.current.set(cacheKey, { products: pageProducts, total })
        setCatalogPage(page)
        setCatalogQuery(debouncedSearch)
      } catch (err) {
        console.error('Error al cargar productos POS:', err)
      } finally {
        if (isMountedRef.current && requestId === catalogRequestRef.current) {
          setCatalogLoading(false)
          setCatalogLoadingMore(false)
        }
      }
    },
    [locationId, debouncedSearch, selectedCategory, rememberProducts]
  )

  useEffect(() => {
    isMountedRef.current = true
    fetchProducts()
    return () => {
      isMountedRef.current = false
    }
  }, [fetchProducts])

  const hasMoreProducts = products.length < totalProducts
  const loadMoreProducts = useCallback(() => {
    if (catalogLoading || catalogLoadingMore || !hasMoreProducts) return
    void fetchProducts({ page: catalogPage + 1 })
  }, [catalogLoading, catalogLoadingMore, hasMoreProducts, fetchProducts, catalogPage])

  const visibleProducts = products

  // 3. Customer search
  const handleSearchCustomers = useCallback(async (query: string) => {
    setCustomerSearchQuery(query)
    try {
      const res = await posService.searchCustomers(query, userContext)
      if (isMountedRef.current) {
        setCustomerSearchResults(res)
      }
    } catch (err) {
      console.error('Error al buscar clientes:', err)
    }
  }, [userContext])

  useEffect(() => {
    if (isCustomerModalOpen) {
      handleSearchCustomers('')
    }
  }, [isCustomerModalOpen, handleSearchCustomers])

  // 4. Cart Operations
  // Descuento autorizado para toda la factura: los productos que se agreguen después lo heredan.
  const [invoiceDiscount, setInvoiceDiscount] = useState<{ percent: number; reason?: string } | null>(null)
  const invoiceDiscountRef = useRef(invoiceDiscount)
  invoiceDiscountRef.current = invoiceDiscount

  const addToCart = useCallback((product: POSProduct, customQuantity: number = 1) => {
    if (!currentCustomer) return

    setCart((prevCart) => {
      const existingIndex = prevCart.findIndex((item) => item.productId === product.id)
      const unitPrice = posService.resolveUnitPrice(product, currentCustomer)
      const taxRatePercent = product.isExempt ? 0 : product.vatRatePercent

      if (existingIndex >= 0) {
        const existing = prevCart[existingIndex]
        const updatedQty = existing.quantity + customQuantity

        // Validar límite de stock
        if (updatedQty > product.availableStock) {
          alert(`Existencia máxima alcanzada para "${product.name}" (${product.availableStock} unidades disponibles).`)
          return prevCart
        }

        const updated = [...prevCart]
        updated[existingIndex] = {
          ...existing,
          quantity: updatedQty,
          ...computePOSLineAmounts(updatedQty, unitPrice, existing.discountPercent, taxRatePercent),
        }
        return updated
      } else {
        if (product.availableStock < customQuantity) {
          alert(`Existencia insuficiente para "${product.name}" (${product.availableStock} disponibles).`)
          return prevCart
        }

        const inheritedDiscount = invoiceDiscountRef.current?.percent ?? 0
        const { subtotal, taxAmount, total, discountAmount: inheritedDiscountAmount } = computePOSLineAmounts(
          customQuantity,
          unitPrice,
          inheritedDiscount,
          taxRatePercent
        )

        return [
          ...prevCart,
          {
            id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            productId: product.id,
            productName: product.name,
            sku: product.sku,
            barcode: product.barcode,
            unitOfMeasure: product.unitOfMeasure,
            imageUrl: product.imageUrl,
            quantity: customQuantity,
            unitPrice,
            discountPercent: inheritedDiscount,
            discountAmount: inheritedDiscountAmount ?? 0,
            ...(inheritedDiscount > 0 ? { discountReason: invoiceDiscountRef.current?.reason } : {}),
            taxRatePercent,
            taxAmount,
            subtotal,
            total,
            availableStock: product.availableStock,
          },
        ]
      }
    })
  }, [currentCustomer])

  const updateQuantityInternal = useCallback((productId: string, newQty: number) => {
    if (newQty <= 0) {
      removeFromCartInternal(productId)
      return
    }

    setCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId) {
          if (newQty > item.availableStock) {
            alert(`No puedes agregar más de ${item.availableStock} unidades disponibles.`)
            return item
          }
          return {
            ...item,
            quantity: newQty,
            ...computePOSLineAmounts(newQty, item.unitPrice, item.discountPercent, item.taxRatePercent),
          }
        }
        return item
      })
    )
  }, [])

  const applyDiscountInternal = useCallback((productId: string, percent: number, reason?: string) => {
    const clamped = Math.min(100, Math.max(0, percent))
    setCart((prev) =>
      prev.map((item) => {
        if (item.productId === productId) {
          return {
            ...item,
            discountPercent: clamped,
            ...computePOSLineAmounts(item.quantity, item.unitPrice, clamped, item.taxRatePercent),
            discountReason: reason,
          }
        }
        return item
      })
    )
  }, [])

  const removeFromCartInternal = useCallback((productId: string) => {
    setCart((prev) => prev.filter((i) => i.productId !== productId))
  }, [])

  // 3b. El carrito se guarda en este navegador mientras se factura: si la página se recarga, el
  //     celular suspende la pestaña o se cae la sesión un momento, los productos no se pierden.
  //     Solo se recupera en la misma sede y por unas horas; al cobrar o vaciar se borra.
  const cartStorageKey = userContext.userId ? `supermas:pos-cart:${userContext.userId}` : null
  const cartRestoredRef = useRef(false)
  useEffect(() => {
    if (!cartStorageKey || !userContext.locationId || cartRestoredRef.current) return
    cartRestoredRef.current = true
    try {
      const raw = window.localStorage.getItem(cartStorageKey)
      if (!raw) return
      const saved = JSON.parse(raw) as { locationId?: string; savedAt?: number; items?: POSCartItem[] }
      const fresh = typeof saved.savedAt === 'number' && Date.now() - saved.savedAt < CART_RESTORE_MAX_AGE_MS
      if (fresh && saved.locationId === userContext.locationId && Array.isArray(saved.items) && saved.items.length > 0) {
        const items = saved.items
        setCart((prev) => (prev.length === 0 ? items : prev))
      }
    } catch {
      // Almacenamiento no disponible o dato dañado: se sigue con el carrito vacío.
    }
  }, [cartStorageKey, userContext.locationId])

  useEffect(() => {
    if (!cartStorageKey || !cartRestoredRef.current) return
    try {
      if (cart.length === 0) window.localStorage.removeItem(cartStorageKey)
      else
        window.localStorage.setItem(
          cartStorageKey,
          JSON.stringify({ locationId: userContext.locationId, savedAt: Date.now(), items: cart })
        )
    } catch {
      // Sin almacenamiento (modo privado): el carrito vive solo en memoria.
    }
  }, [cart, cartStorageKey, userContext.locationId])

  const clearCartInternal = useCallback(() => {
    setCart([])
    setInvoiceDiscount(null)
    checkoutKeyRef.current = null
  }, [])

  // 4b. Autorización del administrador o encargado de caja (código de un solo uso, migración 099).
  //     Quitar un producto, bajar su cantidad, vaciar el carrito o aplicar un descuento queda en
  //     espera hasta que el cajero escriba un código válido; el servidor guarda el registro.
  const [pendingAuthorization, setPendingAuthorization] = useState<PendingPOSAuthorization | null>(null)
  const cartRef = useRef(cart)
  cartRef.current = cart

  const requestAuthorization = useCallback(
    (request: PendingPOSAuthorization) => {
      if (!cashSession) {
        alert('Abre un turno de caja para poder autorizar esta acción.')
        return
      }
      setPendingAuthorization(request)
    },
    [cashSession]
  )

  const cancelAuthorization = useCallback(() => setPendingAuthorization(null), [])

  const submitAuthorizationCode = useCallback(
    async (code: string): Promise<POSAuthorizationResult> => {
      const pending = pendingAuthorization
      if (!pending || !cashSession) return { success: false, message: 'No hay una acción pendiente por autorizar.' }
      const result = await posService.useAuthorizationCode(
        {
          code,
          action: pending.action,
          cashSessionId: cashSession.id,
          productId: pending.productId ?? null,
          details: pending.details,
        },
        userContextRef.current
      )
      if (result.success) {
        pending.run()
        setPendingAuthorization(null)
      }
      return result
    },
    [pendingAuthorization, cashSession]
  )

  const lineSummary = (item: POSCartItem) => ({
    product_name: item.productName,
    sku: item.sku,
    quantity: item.quantity,
    unit_price: item.unitPrice,
    discount_percent: item.discountPercent,
    line_total: item.total,
  })

  // Quitar productos (línea, cantidad o toda la factura) lo hace la cajera sin código del encargado.
  // Los descuentos y las devoluciones sí piden el código.
  const removeFromCart = useCallback(
    (productId: string) => removeFromCartInternal(productId),
    [removeFromCartInternal]
  )

  const updateQuantity = useCallback(
    (productId: string, newQty: number) => updateQuantityInternal(productId, newQty),
    [updateQuantityInternal]
  )

  const clearCart = useCallback(() => {
    if (cartRef.current.length === 0) return
    if (!window.confirm('¿Vaciar la factura? Se quitarán todos los productos del carrito.')) return
    clearCartInternal()
  }, [clearCartInternal])

  const applyDiscount = useCallback(
    (productId: string, percent: number, reason?: string) => {
      const item = cartRef.current.find((i) => i.productId === productId)
      if (!item) return
      const clamped = Math.min(100, Math.max(0, percent))
      // Quitar o mantener el mismo descuento no necesita código
      if (clamped <= 0 || clamped === item.discountPercent) {
        applyDiscountInternal(productId, clamped, clamped > 0 ? reason : undefined)
        return
      }
      requestAuthorization({
        action: 'DISCOUNT',
        productId,
        title: `Descuento del ${clamped}%`,
        description: `${item.productName}${reason ? ` · ${reason}` : ''}`,
        details: {
          ...lineSummary(item),
          discount_percent: clamped,
          previous_discount_percent: item.discountPercent,
          reason: reason || null,
        },
        run: () => applyDiscountInternal(productId, clamped, reason),
      })
    },
    [requestAuthorization, applyDiscountInternal]
  )

  // 4c. Descuento a toda la factura: el mismo % en todas las líneas con UN código del encargado.
  //     Quitarlo no necesita código. Los productos que se agreguen después no lo heredan.
  const invoiceDiscountPercent = useMemo(() => {
    if (cart.length === 0) return 0
    if (invoiceDiscount) return invoiceDiscount.percent
    const first = cart[0].discountPercent || 0
    return cart.every((i) => (i.discountPercent || 0) === first) ? first : 0
  }, [cart, invoiceDiscount])
  // Carrito vacío (venta cobrada o vaciada a mano): el descuento de factura termina.
  useEffect(() => {
    if (cart.length === 0 && invoiceDiscountRef.current) setInvoiceDiscount(null)
  }, [cart.length])
  // Cada venta nueva empieza en Efectivo, sin el medio de pago ni los datos de la venta anterior
  // (se haya cobrado, vaciado o quitado producto por producto).
  useEffect(() => {
    if (cart.length > 0) return
    setPaymentMethod('EFECTIVO')
    setMixedCashAmount(0)
    setCardApprovalCode('')
  }, [cart.length])

  const applyInvoiceDiscount = useCallback(
    (percent: number, reason?: string) => {
      const lines = cartRef.current
      if (lines.length === 0) return
      const clamped = Math.min(100, Math.max(0, percent))
      const applyAll = () => {
        for (const l of cartRef.current) applyDiscountInternal(l.productId, clamped, clamped > 0 ? reason : undefined)
        setInvoiceDiscount(clamped > 0 ? { percent: clamped, reason } : null)
      }
      if (clamped <= 0) {
        applyAll()
        return
      }
      const total = lines.reduce((a, l) => a + l.total, 0)
      requestAuthorization({
        action: 'DISCOUNT',
        productId: lines[0].productId,
        title: `Descuento del ${clamped}% a toda la factura`,
        description: `${lines.length} ${lines.length === 1 ? 'producto' : 'productos'}${reason ? ` · ${reason}` : ''}`,
        details: {
          scope: 'INVOICE',
          discount_percent: clamped,
          reason: reason || null,
          invoice_total_before: Math.round(total),
          // Productos al autorizar; el servidor acepta el % en todas las líneas de esa venta (migración 111).
          product_ids: lines.map((l) => l.productId),
          lines: lines.map(lineSummary),
        },
        run: applyAll,
      })
    },
    [requestAuthorization, applyDiscountInternal]
  )

  // 5. Scan Barcode directly
  const focusProductSearch = useCallback(() => {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      const input = document.getElementById('pos-product-search') as HTMLInputElement | null
      input?.focus()
    })
  }, [])

  // Agregar desde la pantalla (clic o escáner): limpia la búsqueda y deja el cursor listo para el
  // siguiente código.
  const addProductAndReset = useCallback(
    (product: POSProduct, quantity: number = 1) => {
      addToCart(product, quantity)
      setSearchQuery('')
      focusProductSearch()
    },
    [addToCart, focusProductSearch]
  )

  const handleScanBarcode = useCallback(async (code: string) => {
    const clean = code.trim()
    if (!clean) return
    const known = knownProductsRef.current.get(`${userContext.locationId}|${clean.toLowerCase()}`)
    if (known) {
      addProductAndReset(known, 1)
      return
    }
    try {
      const match = await posService.scanBarcode(clean, userContext.locationId, userContext)
      if (match) {
        rememberProducts([match])
        addProductAndReset(match, 1)
      } else {
        alert(`No se encontró ningún producto con el código de barras "${clean}".`)
        setSearchQuery('')
        focusProductSearch()
      }
    } catch (err) {
      console.error('Error al escanear código:', err)
    }
  }, [userContext, addProductAndReset, rememberProducts, focusProductSearch])

  // 6. Totals calculation
  const totals = useMemo(() => {
    return posService.calculateTotals(cart)
  }, [cart])

  // Set default amount paid equal to total
  useEffect(() => {
    if (isPaymentModalOpen) {
      setAmountPaid(totals.totalAmount)
      setPaymentError(null)
    }
  }, [isPaymentModalOpen, totals.totalAmount])

  // 7. Process Payment / Complete Sale
  const handleProcessSale = async () => {
    // Doble clic: el estado de carga llega en el siguiente render, la referencia bloquea de inmediato.
    if (checkoutInFlightRef.current) return
    if (!currentCustomer) {
      setPaymentError('Debe haber un cliente seleccionado.')
      return
    }
    if (cart.length === 0) {
      setPaymentError('El carrito está vacío.')
      return
    }

    // Una clave por intento de cobro: se reutiliza en los reintentos (error de red, timeout) hasta que
    // la venta se confirme, para que el servidor devuelva la misma venta en vez de crear otra.
    if (!checkoutKeyRef.current) {
      checkoutKeyRef.current = crypto.randomUUID()
    }

    try {
      checkoutInFlightRef.current = true
      setPaymentLoading(true)
      setPaymentError(null)

      const receipt = await posService.processSale(
        {
          customerId: currentCustomer.id,
          locationId: userContext.locationId,
          paymentMethod,
          amountPaid,
          bankAccountId: bankAccountId || undefined,
          mixedCashAmount: paymentMethod === 'MIXTO' ? mixedCashAmount : undefined,
          mixedRestMethod: paymentMethod === 'MIXTO' ? mixedRestMethod : undefined,
          cardApprovalCode: cardApprovalCode.trim() || undefined,
          cashSessionId: cashSession?.id,
          idempotencyKey: checkoutKeyRef.current,
          items: cart.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
            discountPercent: i.discountPercent,
            discountReason: i.discountReason,
          })),
        },
        userContext
      )

      checkoutKeyRef.current = null
      setTicketReceipt(receipt)
      setIsPaymentModalOpen(false)
      setIsReceiptModalOpen(true)
      clearCartInternal()
      setMixedCashAmount(0)
      setCardApprovalCode('')
      void fetchProducts({ silent: true }) // Actualiza existencias sin bloquear el catálogo
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error al procesar la venta POS'
      setPaymentError(msg)
    } finally {
      checkoutInFlightRef.current = false
      setPaymentLoading(false)
    }
  }

  // 8. Daily Sales
  const fetchDailySales = useCallback(async () => {
    try {
      setDailySalesLoading(true)
      const data = await posService.getDailySales(
        userContext.userName,
        userContext.locationId,
        userContext,
        { cashSessionId: cashSession?.id ?? null, userId: userContext.userId }
      )
      if (isMountedRef.current) {
        setDailySales(data)
      }
    } catch (err) {
      console.error('Error al cargar ventas del día:', err)
    } finally {
      if (isMountedRef.current) {
        setDailySalesLoading(false)
      }
    }
  }, [userContext, cashSession?.id])

  // Un administrador sin turno propio puede trabajar en la caja abierta de un cajero (elige cuál).
  const [availableCashSessions, setAvailableCashSessions] = useState<POSOpenCashSession[]>([])
  const preferredSessionRef = useRef<string | null>(null)

  const refreshCashSession = useCallback(async () => {
    if (!userContext.userId || !userContext.locationId) return
    try {
      setCashSessionLoading(true)
      const { session, available } = await posService.getOpenCashSession(userContext.locationId, userContext.userId, {
        isAdmin: Boolean(userContext.isAdmin),
        preferredSessionId: preferredSessionRef.current,
      })
      if (!isMountedRef.current) return
      setCashSession(session)
      setAvailableCashSessions(available)
      const registerCode = session?.registerCode || undefined
      // Solo se actualiza si la caja cambió: un objeto nuevo en cada foco disparaba recargas en cascada.
      setUserContext((prev) => (prev.cashRegisterNumber === registerCode ? prev : { ...prev, cashRegisterNumber: registerCode }))
    } catch {
      if (isMountedRef.current) setCashSession(null)
    } finally {
      if (isMountedRef.current) setCashSessionLoading(false)
    }
  }, [userContext.userId, userContext.locationId, userContext.isAdmin])

  const selectCashSession = useCallback(
    (sessionId: string) => {
      preferredSessionRef.current = sessionId
      void refreshCashSession()
    },
    [refreshCashSession]
  )

  // La caja se abre o cierra en el módulo Cajas (otra pestaña): se revisa al volver al POS.
  useEffect(() => {
    void refreshCashSession()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshCashSession()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshCashSession])

  const openDailySales = () => {
    setIsDailySalesOpen(true)
    fetchDailySales()
  }

  return {
    // Locations
    locations,
    locationsLoading,
    changeLocation,
    // User / Context
    userContext,
    setUserContext,
    // Caja
    cashSession,
    cashSessionLoading,
    refreshCashSession,
    availableCashSessions,
    selectCashSession,
    // Catalog
    products: visibleProducts,
    totalProducts,
    catalogQuery,
    hasMoreProducts,
    loadMoreProducts,
    catalogLoadingMore,
    catalogLoading,
    searchQuery,
    setSearchQuery,
    selectedCategory,
    setSelectedCategory,
    categories,
    handleScanBarcode,
    refreshProducts: () => fetchProducts(),
    // Customer
    currentCustomer,
    setCurrentCustomer,
    isCustomerModalOpen,
    setIsCustomerModalOpen,
    customerSearchQuery,
    customerSearchResults,
    handleSearchCustomers,
    // Cart
    cart,
    addToCart: addProductAndReset,
    focusProductSearch,
    updateQuantity,
    applyDiscount,
    applyInvoiceDiscount,
    invoiceDiscountPercent,
    removeFromCart,
    clearCart,
    // Autorizaciones
    pendingAuthorization,
    submitAuthorizationCode,
    cancelAuthorization,
    totals,
    // Checkout
    isPaymentModalOpen,
    setIsPaymentModalOpen,
    paymentMethod,
    setPaymentMethod,
    amountPaid,
    setAmountPaid,
    bankAccounts,
    bankAccountId,
    setBankAccountId,
    mixedCashAmount,
    setMixedCashAmount,
    mixedRestMethod,
    setMixedRestMethod,
    cardApprovalCode,
    setCardApprovalCode,
    // La terminal es la del datáfono de la caja abierta; si la caja no tiene, la general.
    redeban: redeban
      ? { ...redeban, terminalId: cashSession?.redebanTerminalId || redeban.terminalId }
      : null,
    paymentLoading,
    paymentError,
    handleProcessSale,
    // Receipt
    ticketReceipt,
    isReceiptModalOpen,
    setIsReceiptModalOpen,
    // Daily Sales
    isDailySalesOpen,
    setIsDailySalesOpen,
    dailySales,
    dailySalesLoading,
    openDailySales,
    // Discount modal
    itemForDiscount,
    setItemForDiscount,
    isDiscountModalOpen,
    setIsDiscountModalOpen,
  }
}
