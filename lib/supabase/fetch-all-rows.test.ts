import assert from 'node:assert/strict'
import { fetchAllRows } from './fetch-all-rows'

// Simula una tabla de 2.345 filas detrás de una API que entrega máximo 1000 por consulta.
const TABLE = Array.from({ length: 2345 }, (_, i) => ({ id: i + 1 }))
const fakePage = (from: number, to: number) =>
  Promise.resolve({ data: TABLE.slice(from, Math.min(to + 1, from + 1000)), error: null })

async function main() {
  const all = await fetchAllRows(fakePage)
  assert.equal(all.error, null)
  assert.equal(all.data.length, 2345)
  assert.equal(new Set(all.data.map((r) => r.id)).size, 2345)
  console.log('  ✅ Trae las 2.345 filas, no solo 1000.')

  const exact = await fetchAllRows((from, to) => Promise.resolve({ data: TABLE.slice(0, 1000).slice(from, to + 1), error: null }))
  assert.equal(exact.data.length, 1000)
  console.log('  ✅ Exactamente 1000 filas: hace una consulta extra vacía y termina.')

  const failing = await fetchAllRows((from) =>
    Promise.resolve(from === 0 ? { data: TABLE.slice(0, 1000), error: null } : { data: null, error: { message: 'boom' } })
  )
  assert.equal(failing.error?.message, 'boom')
  console.log('  ✅ Si una página falla, devuelve el error.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
