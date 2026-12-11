import { z } from 'zod'

/**
 * El POS recibe pagos con tarjeta (datáfono). Se habilitó con la migración 100, que retira el bloqueo
 * de la 091; el pago con tarjeta pide la cuenta bancaria donde abona el datáfono.
 */
export const POS_CARD_PAYMENTS_ENABLED = true

export const posPaymentMethodSchema = z.enum([
  'EFECTIVO',
  'TARJETA',
  'TRANSFERENCIA',
  'MIXTO',
  'CREDITO',
])

export const posCartItemSchema = z.object({
  productId: z.string().min(1, 'El ID del producto es requerido'),
  quantity: z
    .number()
    .positive('La cantidad debe ser mayor a 0')
    .max(5000, 'La cantidad máxima en POS es de 5,000 unidades'),
  discountPercent: z.number().min(0).max(100).default(0),
  discountReason: z.string().optional(),
})

export const posSalePayloadSchema = z.object({
  customerId: z.string().min(1, 'Debe seleccionar un cliente'),
  locationId: z.string().min(1, 'La bodega o punto de venta es requerido'),
  paymentMethod: posPaymentMethodSchema.default('EFECTIVO'),
  amountPaid: z.number().nonnegative('El valor recibido no puede ser negativo'),
  items: z
    .array(posCartItemSchema)
    .min(1, 'Debe haber al menos un producto en la venta POS'),
  notes: z.string().optional(),
  /** Cuenta bancaria que recibe el dinero (tarjeta, transferencia o parte no efectivo del pago mixto) */
  bankAccountId: z.string().uuid().optional(),
  /** Pago mixto: valor recibido en efectivo; el resto va a la cuenta bancaria */
  mixedCashAmount: z.number().nonnegative().optional(),
  /** Pago mixto: medio del valor restante */
  mixedRestMethod: z.enum(['TARJETA', 'TRANSFERENCIA']).optional(),
  /** Número de aprobación del voucher del datáfono Redeban (obligatorio si se paga con tarjeta) */
  cardApprovalCode: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{4,12}$/, 'El número de aprobación del datáfono debe tener entre 4 y 12 caracteres.')
    .optional(),
  /** Turno de caja con el que vende el POS (el servidor valida que sea del cajero o de un administrador) */
  cashSessionId: z.string().uuid().optional(),
  /** Clave del intento de cobro (UUID): se repite en los reintentos para no duplicar la venta */
  idempotencyKey: z.string().uuid('Clave de cobro inválida').optional(),
})
