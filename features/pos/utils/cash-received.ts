/**
 * Tope del efectivo recibido: el total más $1.000.000. Un valor mayor casi siempre es un error de
 * digitación o un código de barras escaneado dentro del campo "Recibido" (pasó: salió en la tirilla
 * "Efectivo recibido $50.007.702.090.022.710").
 */
export const MAX_CASH_OVER_TOTAL = 1_000_000

export function isCashReceivedTooHigh(received: number, total: number): boolean {
  return received > Math.round(total) + MAX_CASH_OVER_TOTAL
}
