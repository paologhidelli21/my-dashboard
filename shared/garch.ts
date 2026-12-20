/**
 * Volatilità con modello GARCH(1,1) stimato per massima verosimiglianza (MLE).
 *
 * Modello (rendimenti percentuali logaritmici r_t):
 *   r_t = mu + eps_t
 *   sigma2_t = omega + alpha * eps_{t-1}^2 + beta * sigma2_{t-1}
 *
 * La stima usa un Nelder-Mead sui parametri trasformati (exp / softmax) per
 * garantire automaticamente omega > 0, alpha, beta >= 0 e alpha + beta < 1.
 * La previsione a h giorni usa la formula ricorsiva della condizione attesa:
 *   sigma2_{n+h} = omega + (alpha + beta) * sigma2_{n+h-1}
 */

export const GARCH_MIN_CANDLES = 120
export const GARCH_HORIZON_DAYS = 30
const ANNUALIZATION = Math.sqrt(252)

export interface GarchResult {
  omega: number
  alpha: number
  beta: number
  /** alpha + beta: persistenza della volatilità */
  persistence: number
  /** Volatilità di lungo periodo, annualizzata (%) */
  longRunVolAnnual: number
  /** Volatilità condizionale storica annualizzata (%), allineata alle candele (null prima del primo rendimento) */
  hist: (number | null)[]
  /** Previsione di volatilità annualizzata (%) per i prossimi `horizon` giorni di borsa */
  forecast: { day: number; volAnnual: number }[]
  /** Intervallo di previsione al 95% del prezzo a fine orizzonte (±1,96·σ cumulata, log-return) */
  band30: { lower: number; upper: number } | null
}

interface Point {
  p: number[]
  v: number
}

/** Nelder-Mead compatto per la minimizzazione senza vincoli. */
function nelderMead(f: (x: number[]) => number, x0: number[], maxIter: number): number[] {
  const n = x0.length
  const simplex: Point[] = [{ p: [...x0], v: f(x0) }]
  for (let i = 0; i < n; i++) {
    const p = [...x0]
    p[i] = p[i] !== 0 ? p[i] * 1.1 : 0.5
    simplex.push({ p, v: f(p) })
  }

  for (let iter = 0; iter < maxIter; iter++) {
    simplex.sort((a, b) => a.v - b.v)
    if (simplex[n].v - simplex[0].v < 1e-10) break

    const worst = simplex[n]
    const centroid = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) centroid[j] += simplex[i].p[j] / n
    }

    const reflect = centroid.map((c, j) => c + (c - worst.p[j]))
    const vReflect = f(reflect)
    if (vReflect < simplex[0].v) {
      const expand = centroid.map((c, j) => c + 2 * (c - worst.p[j]))
      const vExpand = f(expand)
      simplex[n] = vExpand < vReflect ? { p: expand, v: vExpand } : { p: reflect, v: vReflect }
    } else if (vReflect < simplex[n - 1].v) {
      simplex[n] = { p: reflect, v: vReflect }
    } else {
      const contract = centroid.map((c, j) => c + 0.5 * (worst.p[j] - c))
      const vContract = f(contract)
      if (vContract < worst.v) {
        simplex[n] = { p: contract, v: vContract }
      } else {
        for (let i = 1; i <= n; i++) {
          const p = simplex[i].p.map((v, j) => simplex[0].p[j] + 0.5 * (v - simplex[0].p[j]))
          simplex[i] = { p, v: f(p) }
        }
      }
    }
  }

  simplex.sort((a, b) => a.v - b.v)
  return simplex[0].p
}

interface GarchFit {
  omega: number
  alpha: number
  beta: number
  /** Varianza condizionale (%^2) per ogni rendimento */
  sigma2: number[]
}

function fitGarch11(returns: number[]): GarchFit {
  const mu = returns.reduce((s, r) => s + r, 0) / returns.length
  const eps = returns.map((r) => r - mu)
  const eps2 = eps.map((e) => e * e)
  const v0 = eps2.reduce((s, e) => s + e, 0) / Math.max(eps2.length - 1, 1)
  const count = eps.length

  const paramsFrom = (l: number[]): GarchFit => {
    const e1 = Math.exp(l[0])
    const e2 = Math.exp(l[1])
    const share = 0.9999 / (1 + e1 + e2)
    return { omega: Math.exp(l[2]), alpha: e1 * share, beta: e2 * share, sigma2: [] }
  }

  const negLogLik = (l: number[]): number => {
    const { omega, alpha, beta } = paramsFrom(l)
    let sigma2 = v0
    let ll = 0
    for (let t = 0; t < count; t++) {
      if (t > 0) sigma2 = omega + alpha * eps2[t - 1] + beta * sigma2
      if (!(sigma2 > 0)) return Number.MAX_VALUE
      ll += Math.log(sigma2) + eps2[t] / sigma2
      if (!Number.isFinite(ll)) return Number.MAX_VALUE
    }
    return ll
  }

  const start = [0, 0, Math.log(Math.max(v0 * 0.05, 1e-6))]
  const best = paramsFrom(nelderMead(negLogLik, start, 400))

  const sigma2: number[] = []
  let s = v0
  for (let t = 0; t < count; t++) {
    if (t > 0) s = best.omega + best.alpha * eps2[t - 1] + best.beta * s
    sigma2.push(Math.max(s, 0))
  }
  return { ...best, sigma2 }
}

/**
 * Stima il GARCH(1,1) sui prezzi di chiusura e proietta la volatilità
 * `horizon` giorni di borsa avanti. Restituisce null se i dati non bastano.
 */
export function fitGarch(closes: number[], horizon = GARCH_HORIZON_DAYS): GarchResult | null {
  if (closes.length < GARCH_MIN_CANDLES) return null

  const returns: number[] = []
  for (let i = 1; i < closes.length; i++) {
    returns.push(closes[i - 1] > 0 && closes[i] > 0 ? Math.log(closes[i] / closes[i - 1]) * 100 : 0)
  }

  const fit = fitGarch11(returns)
  const persistence = fit.alpha + fit.beta
  const longRunDaily = persistence < 1 ? Math.sqrt(fit.omega / (1 - persistence)) : 0
  const hist: (number | null)[] = [
    null,
    ...fit.sigma2.map((s) => Math.sqrt(s) * ANNUALIZATION),
  ]

  let s = fit.sigma2[fit.sigma2.length - 1]
  const forecast: GarchResult['forecast'] = []
  let cumVar = 0
  for (let h = 1; h <= horizon; h++) {
    s = fit.omega + persistence * s
    const sigmaDaily = Math.sqrt(Math.max(s, 0))
    cumVar += sigmaDaily * sigmaDaily
    forecast.push({ day: h, volAnnual: sigmaDaily * ANNUALIZATION })
  }

  // Intervallo di previsione al 95% del prezzo a fine orizzonte:
  // deviazione standard cumulata dei rendimenti previsti (drift nullo).
  const lastClose = closes[closes.length - 1]
  const sigmaCumPct = Math.sqrt(cumVar)
  const band30: GarchResult['band30'] =
    lastClose > 0
      ? {
          lower: lastClose * Math.exp((-1.96 * sigmaCumPct) / 100),
          upper: lastClose * Math.exp((1.96 * sigmaCumPct) / 100),
        }
      : null

  return {
    omega: fit.omega,
    alpha: fit.alpha,
    beta: fit.beta,
    persistence,
    longRunVolAnnual: longRunDaily * ANNUALIZATION,
    hist,
    forecast,
    band30,
  }
}
