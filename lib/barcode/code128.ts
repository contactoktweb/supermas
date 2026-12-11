/**
 * Código de barras Code 128 (lo lee cualquier lector de caja) generado como SVG, sin librerías.
 * - Solo dígitos y longitud par (≥ 4): juego C (dos dígitos por símbolo, código más corto).
 * - Cualquier otro texto ASCII imprimible: juego B.
 * También genera códigos internos EAN-13 de uso en tienda (prefijo 2) para productos sin código.
 */

// Anchos de barra/espacio de cada símbolo (valores 0..106; 106 = parada).
const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]
const START_B = 104
const START_C = 105
const STOP = 106

/** Valores Code 128 (inicio, datos, dígito de control y parada). */
export function encodeCode128(text: string): number[] {
  const value = String(text ?? '')
  if (!value) throw new Error('El código de barras está vacío.')
  const values: number[] = []
  if (/^\d+$/.test(value) && value.length % 2 === 0 && value.length >= 4) {
    values.push(START_C)
    for (let i = 0; i < value.length; i += 2) values.push(Number(value.slice(i, i + 2)))
  } else {
    values.push(START_B)
    for (const ch of value) {
      const code = ch.charCodeAt(0)
      if (code < 32 || code > 126) throw new Error(`El carácter "${ch}" no se puede poner en el código de barras.`)
      values.push(code - 32)
    }
  }
  let checksum = values[0]
  for (let i = 1; i < values.length; i++) checksum += values[i] * i
  values.push(checksum % 103)
  values.push(STOP)
  return values
}

/** Anchos alternados barra/espacio en módulos, empezando por barra. */
export function code128Widths(text: string): number[] {
  return encodeCode128(text).flatMap((v) => PATTERNS[v].split('').map(Number))
}

/**
 * SVG del código. `moduleWidth` y `height` en las unidades del viewBox; el SVG escala al ancho
 * que se le dé en la etiqueta. Incluye la zona en blanco (10 módulos) a cada lado.
 */
export function code128Svg(text: string, opts: { height?: number; quietZone?: number } = {}): string {
  const widths = code128Widths(text)
  const quiet = opts.quietZone ?? 10
  const height = opts.height ?? 50
  let x = quiet
  const rects: string[] = []
  widths.forEach((w, i) => {
    if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${w}" height="${height}"/>`)
    x += w
  })
  const total = x + quiet
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height}" preserveAspectRatio="none" ` +
    `shape-rendering="crispEdges" role="img" aria-label="Código de barras ${escapeXml(text)}">` +
    `<rect width="${total}" height="${height}" fill="#fff"/><g fill="#000">${rects.join('')}</g></svg>`
  )
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c] as string)
}

/** Dígito de control EAN-13 para 12 dígitos. */
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) throw new Error('Se necesitan 12 dígitos.')
  const sum = first12.split('').reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10
}

/**
 * Código interno EAN-13 de uso en tienda: empieza por 29 (rango reservado para uso interno),
 * así nunca choca con un código de fabricante.
 */
export function generateInternalEan13(): string {
  let body = '29'
  const random = new Uint32Array(10)
  globalThis.crypto.getRandomValues(random)
  for (let i = 0; i < 10; i++) body += String(random[i] % 10)
  return body + ean13CheckDigit(body)
}
