'use client'

import React from 'react'

/**
 * Convierte lo que escribe la cajera a pesos. Acepta "100000", "100.000", "100,000", "$ 100.000"
 * y "100.000,00": los puntos y comas de miles se ignoran y los centavos tras una coma se descartan
 * (con punto no, porque al borrar un dígito de "10.000" queda "10.00" y debe leerse 1.000).
 * (Con un input type="number", "100.000" se leía como 100 y en celulares con coma quedaba en 0.)
 */
export function parseCOPInput(raw: string): number {
  const trimmed = raw.trim().replace(/,\d{1,2}$/, '')
  const digits = trimmed.replace(/\D/g, '')
  if (!digits) return 0
  const n = Number(digits)
  return Number.isFinite(n) ? n : 0
}

const groupFormatter = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 })

type MoneyInputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: number
  onValueChange: (value: number) => void
  /** Muestra el campo vacío (con placeholder) cuando el valor es 0. */
  emptyWhenZero?: boolean
}

/** Campo de dinero en pesos con separador de miles, pensado para teclado numérico en celular. */
export const MoneyInput = React.forwardRef<HTMLInputElement, MoneyInputProps>(function MoneyInput(
  { value, onValueChange, emptyWhenZero = false, ...rest },
  ref
) {
  const display = value === 0 && emptyWhenZero ? '' : groupFormatter.format(Math.round(value || 0))
  return (
    <input
      {...rest}
      ref={ref}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={display}
      onChange={(e) => onValueChange(parseCOPInput(e.target.value))}
    />
  )
})
