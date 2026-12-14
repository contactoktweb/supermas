/**
 * SUPER MÁS ERP/POS - Tipos e Interfaces del Módulo POS (Punto de Venta)
 *
 * SEGURIDAD: Ningún tipo expuesto al cajero/operador POS debe incluir
 * costos de adquisición, márgenes de utilidad, cuentas contables ni datos de proveedores.
 */

export type POSPaymentMethod = 'EFECTIVO' | 'TARJETA' | 'TRANSFERENCIA' | 'MIXTO' | 'CREDITO' | 'OTRO'

/** Cuenta bancaria destino visible al cajero: solo banco, tipo y últimos 4 dígitos (sin saldos ni números completos). */
export interface POSBankAccountOption {
  id: string
  bankName: string
  accountType: string
  last4: string
  hasLedger: boolean
}

/** Pago enviado al servidor. amount = null → el servidor asigna el saldo exacto del total calculado. */
export interface POSPaymentLine {
  method: 'CASH' | 'BANK_TRANSFER' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'CREDIT'
  amount: number | null
  bank_account_id?: string | null
  /** Referencia del pago (p. ej. número de aprobación del voucher Redeban) */
  reference?: string
}

/** Datos que se envían a fn_execute_pos_sale_with_payments (el servidor recalcula precios, impuestos y stock). */
export interface POSExecuteSaleInput {
  locationId: string
  customerId: string
  sellerId: string
  notes?: string
  idempotencyKey: string
  /** Turno de caja elegido en el POS; si no viene, se usa el turno propio del vendedor */
  cashSessionId?: string | null
  items: Array<{
    productId: string
    quantity: number
    unitPrice: number
    discountPercent: number
    taxRatePercent: number
  }>
  payments: POSPaymentLine[]
}

/** Venta confirmada por el servidor. idempotentReplay = la clave ya había creado esta venta (reintento). */
export interface POSExecuteSaleResult {
  saleId: string
  saleNumber: string
  idempotentReplay: boolean
}

export interface POSProduct {
  id: string
  name: string
  sku: string
  barcode: string
  category: string
  unitOfMeasure: string
  imageUrl: string
  normalPrice: number
  wholesalePrice?: number
  distributorPrice?: number
  availableStock: number
  vatRatePercent: number
  isExempt: boolean
  status: 'ACTIVE' | 'INACTIVE'
}

export interface POSCustomer {
  id: string
  displayName: string
  documentNumber: string
  documentType: string
  phone: string
  email?: string
  address?: string
  priceList: 'DEFAULT' | 'WHOLESALE' | 'VIP'
  creditLimit: number
  currentBalance: number
  isWholesale?: boolean
  name?: string
  isActive?: boolean
  /** Se registró por el QR: el cajero debe verificar su documento antes de facturar. */
  selfRegistered?: boolean
}

export interface POSCartItem {
  id: string
  productId: string
  productName: string
  sku: string
  barcode: string
  unitOfMeasure: string
  imageUrl: string
  quantity: number
  unitPrice: number
  discountPercent: number
  discountAmount: number
  taxRatePercent: number
  taxAmount: number
  subtotal: number
  total: number
  availableStock: number
  discountReason?: string
}

export interface POSTotals {
  subtotal: number
  discountTotal: number
  taxTotal: number
  totalAmount: number
  totalUnits: number
  itemCount?: number
  discountAmount?: number
  taxAmount?: number
}

export interface POSSalePayload {
  customerId: string
  locationId: string
  paymentMethod: POSPaymentMethod
  amountPaid: number
  notes?: string
  bankAccountId?: string
  mixedCashAmount?: number
  mixedRestMethod?: 'TARJETA' | 'TRANSFERENCIA'
  /** Número de aprobación del voucher del datáfono Redeban */
  cardApprovalCode?: string
  /** Turno de caja con el que vende el POS (el propio o, si es administrador, el de un cajero) */
  cashSessionId?: string
  /** Clave del intento de cobro (UUID). Se reutiliza en los reintentos hasta que la venta se confirme. */
  idempotencyKey?: string
  items: Array<{
    productId: string
    quantity: number
    discountPercent?: number
    discountReason?: string
  }>
}

export interface POSTicketReceipt {
  saleId: string
  invoiceNumber: string
  saleNumber: string
  date: string
  time?: string
  issuedAtBogota?: string
  cashRegisterNumber?: string
  locationId: string
  locationName: string
  cashierName: string
  customerName: string
  customerDoc: string
  items: Array<{
    name: string
    sku: string
    quantity: number
    unitPrice: number
    discountAmount: number
    total: number
    taxRatePercent: number
  }>
  itemsCount: number
  totalUnits: number
  subtotal: number
  discountTotal: number
  discountAmount?: number
  taxTotal: number
  taxAmount?: number
  totalAmount: number
  paymentMethod: POSPaymentMethod
  amountPaid: number
  changeAmount: number
  change?: number
  dianCufe?: string
}

export interface POSDailySaleSummary {
  id?: string
  saleId: string
  saleNumber: string
  invoiceNumber?: string
  time: string
  customerName: string
  cashierName?: string
  itemsCount: number
  totalAmount: number
  paymentMethod: POSPaymentMethod
  status: string
  /** Devoluciones de la venta (valor con IVA) y sus códigos DEV-… */
  returnedAmount?: number
  returnCodes?: string[]
  /** Número de la factura electrónica (p. ej. FB449) */
  electronicNumber?: string
}

export interface POSOpenCashSession {
  id: string
  registerCode: string
  registerName: string
  openedAt: string
  /** Terminal del datáfono Redeban de la caja abierta */
  redebanTerminalId?: string | null
  /** Quién abrió el turno (cuando un administrador trabaja en la caja de un cajero) */
  ownerName?: string
  /** true si el turno es del usuario que está en el POS */
  isOwn?: boolean
}

export interface POSUserContext {
  userId: string
  userName: string
  userRole: string
  locationId: string
  locationName: string
  cashRegisterNumber?: string
  permissions: string[]
  /** Rol ADMIN o SUPERADMIN: puede trabajar en la caja abierta de un cajero */
  isAdmin?: boolean
}

export type CashRegisterStatus = 'OPEN' | 'CLOSED' | 'MAINTENANCE'
export type CashSessionStatus = 'OPEN' | 'CLOSED'
export type CashMovementType = 'OPENING_FLOAT' | 'CASH_IN' | 'CASH_OUT' | 'SALE_CASH'

export interface CashRegister {
  id: string
  companyId: string
  locationId: string
  locationName?: string
  code: string
  name: string
  currentStatus: CashRegisterStatus
  createdAt: string
  activeSessionId?: string | null
  /** Terminal del datáfono Redeban de esta caja (TER del voucher) */
  redebanTerminalId?: string | null
}

export interface CashSession {
  id: string
  companyId: string
  locationId: string
  locationName?: string
  cashRegisterId: string
  cashRegisterCode?: string
  cashRegisterName?: string
  userId: string
  cashierName?: string
  openingTime: string
  closingTime?: string | null
  openingFloat: number
  expectedCashAmount?: number | null
  countedCashAmount?: number | null
  differenceAmount?: number | null
  status: CashSessionStatus
  supervisorNotes?: string | null
  createdAt: string
}

export interface CashMovement {
  id: string
  companyId?: string
  sessionId: string
  type: CashMovementType
  amount: number
  reason: string
  authorizedByUserId?: string | null
  authorizerName?: string | null
  createdAt: string
}

export interface CashSessionSummary {
  sessionId: string
  status: CashSessionStatus
  cashRegisterId: string
  cashRegisterCode: string
  cashRegisterName: string
  cashierName: string
  locationName: string
  openingTime: string
  closingTime?: string | null
  openingFloat: number
  salesCash: number
  cashIn: number
  cashOut: number
  expectedCashAmount: number
  countedCashAmount?: number | null
  differenceAmount?: number | null
  salesCard: number
  salesTransfer: number
  salesCredit: number
  salesMixed: number
  totalSales: number
  transactionsCount: number
  movementsCount: number
  supervisorNotes?: string | null
}

export interface OpenSessionPayload {
  cashRegisterId: string
  openingFloat: number
  notes?: string
  /** Clave de apertura del día (6 dígitos). */
  openingKey: string
}

/** Clave diaria de apertura de caja (se renueva a medianoche, hora de Bogotá). */
export interface CashOpeningKey {
  key: string
  businessDate: string
  validUntil: string
}

/** Acciones del POS que exigen código de autorización (migración 099). */
export type POSAuthorizationAction = 'REMOVE_ITEM' | 'REDUCE_QUANTITY' | 'CLEAR_CART' | 'DISCOUNT' | 'RETURN'

/** Código de un solo uso generado por el administrador o encargado de caja. */
export interface POSAuthorizationCode {
  code: string
  expiresAt: string
  validMinutes: number
}

export interface POSAuthorizationResult {
  success: boolean
  message?: string
  locked?: boolean
  authorizationId?: string
  authorizedBy?: string
}

/** Renglón del registro de autorizaciones (eliminaciones y descuentos). */
export interface POSAuthorizationLogEntry {
  id: string
  usedAt: string
  action: POSAuthorizationAction
  productName: string | null
  productSku: string | null
  discountPercent: number | null
  details: Record<string, any>
  cashierName: string
  approverName: string
  locationName: string | null
  saleNumber: string | null
}

export interface RecordCashMovementPayload {
  sessionId: string
  type: 'CASH_IN' | 'CASH_OUT'
  amount: number
  reason: string
}

export interface CloseSessionPayload {
  sessionId: string
  countedCashAmount: number
  supervisorNotes?: string
}

