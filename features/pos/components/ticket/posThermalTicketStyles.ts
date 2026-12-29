/**
 * Estilos de la tirilla térmica del POS (papel de 80 mm, ~72 mm imprimibles).
 * Se usan igual en la vista previa del modal y en el documento aislado que se imprime,
 * por eso no dependen de variables CSS de la aplicación.
 */
export const THERMAL_TICKET_WIDTH_MM = 72
export const THERMAL_PAPER_WIDTH_MM = 80

export const posThermalTicketStyles = `
  .tk { width: ${THERMAL_TICKET_WIDTH_MM}mm; max-width: 100%; margin: 0 auto; background: #fff; color: #000;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.35; }
  /* Letra delgada en toda la tirilla: en la térmica la negrita se empasta y se lee peor. */
  .tk, .tk * { box-sizing: border-box; font-weight: 400 !important; }
  .tk p { margin: 0; }
  .tk-center { text-align: center; }
  .tk-logo { display: block; width: 46mm; max-width: 80%; height: auto; margin: 0 auto 4px; }
  .tk-issuer-name { font-size: 12.5px; font-weight: 400; }
  .tk-sep { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
  .tk-doc-title { margin: 0; font-size: 12px; font-weight: 400; letter-spacing: .3px; text-transform: uppercase; }
  .tk-row { display: flex; justify-content: space-between; gap: 8px; }
  .tk-row > :last-child { text-align: right; }
  .tk-strong { font-weight: 400; }
  .tk-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
  .tk-item-name { font-weight: 400; word-break: break-word; }
  .tk-muted { color: #222; font-size: 10px; }
  .tk-total { font-size: 14px; font-weight: 400; }
  .tk-fiscal { font-size: 9.5px; word-break: break-word; display: flex; flex-direction: column; gap: 3px; }
  .tk-cufe { font-size: 8.5px; word-break: break-all; }
  /* QR grande y nítido: con 34 mm cada cuadrito quedaba de ~3 puntos de la impresora y el lector no lo leía. */
  .tk-qr { width: 52mm; height: 52mm; max-width: 100%; margin: 6px auto 2px; }
  .tk-qr svg { width: 100%; height: 100%; display: block; shape-rendering: crispEdges; image-rendering: pixelated; }
  .tk-thanks { font-weight: 400; font-size: 11.5px; }
  .tk-credit { font-size: 10px; }
  /* Única línea en negrilla de la tirilla: el plazo de devolución. */
  .tk .tk-policy { font-size: 11.5px; font-weight: 700 !important; }
`

/**
 * Hoja de impresión: sin tamaño fijo, para que se use el papel configurado en la impresora térmica
 * (rollo de 80 mm). Un tamaño fijo que no coincida con el del controlador de la impresora hace que
 * Chrome reduzca la tirilla y la centre en la hoja (sale diminuta). Sin márgenes del navegador.
 */
export const THERMAL_PRINT_PAGE_RULE = `@page { margin: 0; }`

/** Hoja que se manda a la impresora: solo la tirilla y sin márgenes del navegador. */
export const thermalTicketPrintPageStyles = `
  html, body { margin: 0; padding: 0; background: #fff; }
  body { padding: 2mm 0 6mm; }
  .tk { margin: 0 auto; }
  .tk-logo { filter: grayscale(1) contrast(1.4); }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
`
