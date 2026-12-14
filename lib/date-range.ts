/**
 * Límites de un día calendario en hora de Colombia (UTC-5, sin horario de verano).
 * Las fechas de los filtros llegan como "YYYY-MM-DD"; compararlas contra created_at (UTC) como
 * medianoche UTC corría el día 5 horas: se perdían las ventas después de las 7 p. m. y entraban
 * las de la noche anterior.
 */
const BOGOTA_OFFSET = '-05:00'

export function bogotaDayStartIso(date: string): string {
  if (date.includes('T')) return date
  return new Date(`${date}T00:00:00.000${BOGOTA_OFFSET}`).toISOString()
}

export function bogotaDayEndIso(date: string): string {
  if (date.includes('T')) return date
  return new Date(`${date}T23:59:59.999${BOGOTA_OFFSET}`).toISOString()
}

/** Fecha de hoy en Colombia como "YYYY-MM-DD" (para filtros por defecto del día). */
export function bogotaTodayDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}
