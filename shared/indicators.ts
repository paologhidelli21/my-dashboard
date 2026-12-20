/**
 * Indicatori tecnici calcolati su serie giornaliere di chiusura/max/min.
 * Tutte le funzioni restituiscono array allineati all'input, con `null`
 * dove l'indicatore non è ancora definito (primi N-1 periodi).
 */

export function ema(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null)
  if (period <= 0 || values.length < period) return out
  const k = 2 / (period + 1)
  let seed = 0
  for (let i = 0; i < period; i++) seed += values[i]
  let prev = seed / period
  out[period - 1] = prev
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k)
    out[i] = prev
  }
  return out
}

/** EMA su un array che può contenere null iniziali (allineamento preservato). */
function emaAligned(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null)
  const firstIdx = values.findIndex((v) => v !== null)
  if (firstIdx === -1) return out
  const dense = values.slice(firstIdx).map((v) => v as number)
  const denseEma = ema(dense, period)
  for (let i = 0; i < denseEma.length; i++) {
    out[firstIdx + i] = denseEma[i]
  }
  return out
}

/** Canale Donchian: massimo dei massimi / minimo dei minimi sugli ultimi `period` giorni (incluso il corrente). */
export function donchian(
  highs: number[],
  lows: number[],
  period: number,
): { upper: (number | null)[]; lower: (number | null)[] } {
  const n = highs.length
  const upper: (number | null)[] = new Array(n).fill(null)
  const lower: (number | null)[] = new Array(n).fill(null)
  for (let i = period - 1; i < n; i++) {
    let hi = -Infinity
    let lo = Infinity
    for (let j = i - period + 1; j <= i; j++) {
      if (highs[j] > hi) hi = highs[j]
      if (lows[j] < lo) lo = lows[j]
    }
    upper[i] = hi
    lower[i] = lo
  }
  return { upper, lower }
}

export interface MacdResult {
  macdLine: (number | null)[]
  signalLine: (number | null)[]
  histogram: (number | null)[]
}

/** MACD (fast, slow, signal): macd = emaFast - emaSlow, segnale = ema del macd, istogramma = macd - segnale. */
export function macd(values: number[], fast: number, slow: number, signal: number): MacdResult {
  const emaFast = ema(values, fast)
  const emaSlow = ema(values, slow)
  const macdLine: (number | null)[] = values.map((_, i) => {
    const f = emaFast[i]
    const s = emaSlow[i]
    return f !== null && s !== null ? f - s : null
  })
  const signalLine = emaAligned(macdLine, signal)
  const histogram: (number | null)[] = macdLine.map((m, i) => {
    const s = signalLine[i]
    return m !== null && s !== null ? m - s : null
  })
  return { macdLine, signalLine, histogram }
}
