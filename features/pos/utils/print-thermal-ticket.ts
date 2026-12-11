import {
  posThermalTicketStyles,
  THERMAL_PAPER_WIDTH_MM,
  THERMAL_PRINT_PAGE_RULE,
  thermalTicketPrintPageStyles,
} from '../components/ticket/posThermalTicketStyles'

const IMAGE_LOAD_TIMEOUT_MS = 3000
const IFRAME_CLEANUP_DELAY_MS = 1000

/**
 * Imprime solo la tirilla en un documento aislado (iframe oculto), del ancho del rollo térmico y en
 * el papel que tenga configurado la impresora (sin forzar un tamaño de hoja que Chrome reduciría).
 */
export async function printThermalTicket(ticket: HTMLElement): Promise<void> {
  const iframe = document.createElement('iframe')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.tabIndex = -1
  // El iframe tiene el ancho del rollo para que el alto medido sea el real al imprimir.
  iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${THERMAL_PAPER_WIDTH_MM}mm;height:10px;border:0;`
  document.body.appendChild(iframe)

  const doc = iframe.contentDocument
  const win = iframe.contentWindow
  if (!doc || !win) {
    iframe.remove()
    return
  }

  const ticketHtml = ticket.outerHTML
  const writeDocument = (pageRule: string) => {
    doc.open()
    doc.write(
      `<!doctype html><html lang="es"><head><meta charset="utf-8"><base href="${window.location.origin}/">` +
        `<title>Tirilla</title><style>${pageRule}${posThermalTicketStyles}${thermalTicketPrintPageStyles}</style></head>` +
        `<body>${ticketHtml}</body></html>`
    )
    doc.close()
    return waitForImages(doc)
  }

  // Sin tamaño de hoja fijo: se imprime en el papel de la impresora térmica, al 100 % y desde arriba.
  await writeDocument(THERMAL_PRINT_PAGE_RULE)

  const cleanup = () => setTimeout(() => iframe.remove(), IFRAME_CLEANUP_DELAY_MS)
  win.addEventListener('afterprint', cleanup, { once: true })
  win.focus()
  win.print()
  // Safari no siempre emite afterprint en iframes: print() es bloqueante, así que se limpia igual.
  cleanup()
}

function waitForImages(doc: Document): Promise<void> {
  return Promise.all(
    Array.from(doc.images).map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true })
            img.addEventListener('error', () => resolve(), { once: true })
            setTimeout(resolve, IMAGE_LOAD_TIMEOUT_MS)
          })
    )
  ).then(() => undefined)
}
