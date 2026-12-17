'use client'

import React, { useEffect, useState } from 'react'
import { supabaseClient } from '@/lib/supabase/client'
import { AppIcon } from '@/components/ui/Icon'
import { getAuthenticatedCompany } from '@/lib/supabase/tenant'
import { usePOS } from '../hooks/usePOS'
import { POSHeader } from './POSHeader'
import { POSProductGrid } from './POSProductGrid'
import { POSCart } from './POSCart'
import { POSCustomerModal } from './POSCustomerModal'
import { POSPaymentModal } from './POSPaymentModal'
import { POSTicketReceiptModal, type POSReceiptRef } from './POSTicketReceiptModal'
import { POSDailySalesDrawer } from './POSDailySalesDrawer'
import { POSDiscountModal } from './POSDiscountModal'
import { POSInvoiceDiscountModal } from './POSInvoiceDiscountModal'
import { POSAuthorizationModal } from './POSAuthorizationModal'
import { POSReturnModal } from './POSReturnModal'
import { useCustomerDisplayBroadcast } from '../customer-display/useCustomerDisplayBroadcast'

interface POSViewProps {
  onExit?: () => void
}

export const POSView: React.FC<POSViewProps> = ({ onExit }) => {
  const [isReturnOpen, setIsReturnOpen] = useState(false)
  const [isInvoiceDiscountOpen, setIsInvoiceDiscountOpen] = useState(false)
  const [reprintReceipt, setReprintReceipt] = useState<POSReceiptRef | null>(null)
  const [returnSaleId, setReturnSaleId] = useState<string | null>(null)
  const [isCompanyConfigured, setIsCompanyConfigured] = useState(true)

  const {
    // Locations
    locations,
    locationsLoading,
    changeLocation,
    // User / Context
    userContext,
    cashSession,
    cashSessionLoading,
    availableCashSessions,
    selectCashSession,
    // Catalog
    products,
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
    refreshProducts,
    // Customer
    currentCustomer,
    setCurrentCustomer,
    isCustomerModalOpen,
    setIsCustomerModalOpen,
    customerSearchResults,
    handleSearchCustomers,
    // Cart
    cart,
    addToCart,
    focusProductSearch,
    applyInvoiceDiscount,
    invoiceDiscountPercent,
    updateQuantity,
    applyDiscount,
    removeFromCart,
    clearCart,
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
    cardApprovalCode,
    setCardApprovalCode,
    redeban,
    setMixedRestMethod,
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
  } = usePOS()

  const [isFullscreen, setIsFullscreen] = useState(false)

  // Pantalla del cliente: refleja el carrito y la venta cerrada en otra ventana.
  useCustomerDisplayBroadcast({
    cart,
    totals,
    customerName: currentCustomer?.displayName || currentCustomer?.name || 'Consumidor Final',
    locationName: userContext.locationName,
    lastReceipt: ticketReceipt,
  })

  const openPayment = () => {
    if (cart.length === 0) return
    // Sin caja abierta no se recibe efectivo: se propone transferencia.
    if (!cashSession && (paymentMethod === 'EFECTIVO' || paymentMethod === 'MIXTO')) {
      setPaymentMethod('TRANSFERENCIA')
    }
    setIsPaymentModalOpen(true)
  }

  // Verify company configuration from PostgreSQL
  useEffect(() => {
    async function checkCompany() {
      try {
        const comp = await getAuthenticatedCompany()
        if (comp) {
          setIsCompanyConfigured(Boolean((comp.business_name || comp.trade_name) && comp.tax_id))
        }
      } catch {
        setIsCompanyConfigured(true)
      }
    }
    checkCompany()
  }, [])

  // Fullscreen toggle handler
  const handleToggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch((err) => {
        console.error('Error al entrar en pantalla completa:', err)
      })
      setIsFullscreen(true)
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch((err) => {
          console.error('Error al salir de pantalla completa:', err)
        })
        setIsFullscreen(false)
      }
    }
  }

  // Keyboard shortcut listeners (F2, F4, F8, F9, Escape)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger if user is typing in an input unless it's a function key
      if (e.key === 'F2') {
        e.preventDefault()
        const searchInput = document.getElementById('pos-product-search') as HTMLInputElement
        searchInput?.focus()
      } else if (e.key === 'F4') {
        e.preventDefault()
        setIsCustomerModalOpen(true)
      } else if (e.key === 'F8') {
        e.preventDefault()
        openPayment()
      } else if (e.key === 'F9') {
        e.preventDefault()
        openDailySales()
      } else if (e.key === 'Escape') {
        if (isCustomerModalOpen) setIsCustomerModalOpen(false)
        if (isPaymentModalOpen) setIsPaymentModalOpen(false)
        if (isReceiptModalOpen) setIsReceiptModalOpen(false)
        if (isDailySalesOpen) setIsDailySalesOpen(false)
        if (isDiscountModalOpen) setIsDiscountModalOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    cart.length,
    cashSession,
    paymentMethod,
    isCustomerModalOpen,
    isPaymentModalOpen,
    isReceiptModalOpen,
    isDailySalesOpen,
    isDiscountModalOpen,
    openDailySales,
    setIsCustomerModalOpen,
    setIsPaymentModalOpen,
    setIsReceiptModalOpen,
    setIsDailySalesOpen,
    setIsDiscountModalOpen,
  ])

  const handleOpenDiscountModal = (item: typeof cart[0]) => {
    setItemForDiscount(item)
    setIsDiscountModalOpen(true)
  }

  return (
    <div className="h-dvh w-full flex flex-col bg-slate-100 overflow-hidden font-sans select-none">
      {/* 1. POS Top Bar */}
      <POSHeader
        userContext={userContext}
        locations={locations}
        onLocationChange={changeLocation}
        locationsLoading={locationsLoading}
        cashSession={cashSession}
        cashSessionLoading={cashSessionLoading}
        availableCashSessions={availableCashSessions}
        onSelectCashSession={selectCashSession}
        onOpenDailySales={openDailySales}
        onOpenReturn={() => {
          setReturnSaleId(null)
          setIsReturnOpen(true)
        }}
        onToggleFullscreen={handleToggleFullscreen}
        isFullscreen={isFullscreen}
        onExit={onExit}
      />

      {/* Alerta si la empresa no está configurada */}
      {!isCompanyConfigured && (
        <div style={{
          background: '#fffbeb',
          borderBottom: '1px solid #fde68a',
          padding: '10px 20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          color: '#92400e',
          fontSize: '13px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <AppIcon name="warning" size={16} aria-hidden="true" />
            <strong>Configure la empresa antes de operar</strong>
            <span style={{ color: '#b45309' }}>
              — Debes registrar la información legal y tributaria de tu empresa para habilitar la facturación y ventas en caja.
            </span>
          </div>
          <a
            href="/configuracion"
            style={{
              padding: '6px 14px',
              background: '#d97706',
              color: '#fff',
              borderRadius: 6,
              textDecoration: 'none',
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: 'nowrap'
            }}
          >
            Configurar Empresa
          </a>
        </div>
      )}

      {/* 2. Main POS Workspace: Split Screen */}
      <main className="flex-1 flex flex-col md:flex-row overflow-hidden">
        {/* Left Side: Product Catalog, Search & Quick Filters */}
        <section 
          className="flex-1 min-h-0 flex flex-col overflow-hidden bg-slate-50 border-r border-slate-200"
          aria-label="Catálogo de productos"
        >
          <POSProductGrid
            products={products}
            totalProducts={totalProducts}
            resultsQuery={catalogQuery}
            hasMore={hasMoreProducts}
            onLoadMore={loadMoreProducts}
            loadingMore={catalogLoadingMore}
            loading={catalogLoading}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            categories={categories}
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
            onAddToCart={(product) => addToCart(product, 1)}
            onScanBarcode={handleScanBarcode}
          />
        </section>

        {/* Right Side: Active Cart & Total Summary */}
        <aside 
          className="w-full max-h-[50dvh] md:max-h-none md:w-[340px] lg:w-[420px] xl:w-[460px] shrink-0 flex flex-col overflow-hidden bg-white shadow-xl z-10"
          aria-label="Carrito de compras"
        >
          <POSCart
            items={cart}
            totals={totals}
            customer={currentCustomer}
            onOpenCustomerModal={() => setIsCustomerModalOpen(true)}
            onUpdateQuantity={updateQuantity}
            onRemoveItem={removeFromCart}
            onOpenDiscountModal={handleOpenDiscountModal}
            onCheckout={() => {
              if (!isCompanyConfigured) {
                alert('Configure la empresa antes de operar.')
                return
              }
              openPayment()
            }}
            onClearCart={clearCart}
            onOpenInvoiceDiscount={() => setIsInvoiceDiscountOpen(true)}
            invoiceDiscountPercent={invoiceDiscountPercent}
          />
        </aside>
      </main>

      {/* 3. Interactive Modals & Drawers */}
      
      <POSInvoiceDiscountModal
        isOpen={isInvoiceDiscountOpen}
        onClose={() => setIsInvoiceDiscountOpen(false)}
        totalAmount={totals.totalAmount || 0}
        itemCount={cart.length}
        currentPercent={invoiceDiscountPercent}
        onApply={(percent, reason) => applyInvoiceDiscount(percent, reason)}
      />

      {/* Customer Lookup & Select Modal */}
      <POSCustomerModal
        isOpen={isCustomerModalOpen}
        onClose={() => setIsCustomerModalOpen(false)}
        currentCustomer={currentCustomer}
        onSelectCustomer={setCurrentCustomer}
        onSearch={handleSearchCustomers}
        searchResults={customerSearchResults}
      />

      {/* Payment & Checkout Modal */}
      <POSPaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => {
          setIsPaymentModalOpen(false)
          focusProductSearch()
        }}
        customer={currentCustomer}
        totals={totals}
        paymentMethod={paymentMethod}
        setPaymentMethod={setPaymentMethod}
        amountPaid={amountPaid}
        setAmountPaid={setAmountPaid}
        onConfirmPayment={handleProcessSale}
        loading={paymentLoading}
        error={paymentError}
        bankAccounts={bankAccounts}
        bankAccountId={bankAccountId}
        setBankAccountId={setBankAccountId}
        mixedCashAmount={mixedCashAmount}
        setMixedCashAmount={setMixedCashAmount}
        mixedRestMethod={mixedRestMethod}
        setMixedRestMethod={setMixedRestMethod}
        cardApprovalCode={cardApprovalCode}
        setCardApprovalCode={setCardApprovalCode}
        redeban={redeban}
        canReceiveCash={Boolean(cashSession)}
      />

      {/* Thermal Ticket Receipt Modal */}
      <POSTicketReceiptModal
        isOpen={isReceiptModalOpen}
        onClose={() => {
          setIsReceiptModalOpen(false)
          focusProductSearch()
        }}
        receipt={ticketReceipt}
      />

      {/* Shift Daily Sales Drawer */}
      <POSDailySalesDrawer
        isOpen={isDailySalesOpen}
        onClose={() => setIsDailySalesOpen(false)}
        sales={dailySales}
        loading={dailySalesLoading}
        cashierName={userContext.userName}
        cashRegisterNumber={userContext.cashRegisterNumber || 'CAJA-01'}
        onRefresh={openDailySales}
        onReturnSale={(id) => {
          setReturnSaleId(id)
          setIsReturnOpen(true)
        }}
        onSearchReturn={() => {
          setReturnSaleId(null)
          setIsReturnOpen(true)
        }}
        onReprintSale={(sale) =>
          setReprintReceipt({
            saleId: sale.saleId,
            invoiceNumber: sale.invoiceNumber || sale.saleNumber,
            cashierName: sale.cashierName || '',
            paymentMethod: sale.paymentMethod,
            amountPaid: 0,
          })
        }
      />

      {/* Reimpresión de la tirilla de una venta del turno */}
      <POSTicketReceiptModal
        key={reprintReceipt?.saleId ?? 'reprint'}
        isOpen={Boolean(reprintReceipt)}
        onClose={() => setReprintReceipt(null)}
        receipt={reprintReceipt}
        reprint
      />

      {/* Devolución con código del encargado (nota crédito y reembolso por el mismo medio) */}
      <POSReturnModal
        isOpen={isReturnOpen}
        saleId={returnSaleId}
        cashSessionId={cashSession?.id ?? null}
        onClose={() => setIsReturnOpen(false)}
        onCompleted={() => {
          refreshProducts()
          openDailySales()
        }}
      />

      {/* Item Discount Modal */}
      <POSDiscountModal
        isOpen={isDiscountModalOpen}
        onClose={() => setIsDiscountModalOpen(false)}
        item={itemForDiscount}
        onApplyDiscount={applyDiscount}
      />

      {/* Código de autorización para quitar, reducir, vaciar o descontar */}
      <POSAuthorizationModal
        request={pendingAuthorization}
        onSubmit={submitAuthorizationCode}
        onCancel={cancelAuthorization}
      />
    </div>
  )
}
