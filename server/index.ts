import path from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'

try {
  process.loadEnvFile()
} catch {
  // .env assente o non leggibile: si procede con le variabili d'ambiente esistenti
}
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  createSession,
  destroySession,
  isValidSession,
  verifyPassword,
  verifyPasswordFormat,
} from './auth'
import { MARKETS_SYSTEM_PROMPT, buildMarketsUserPrompt } from './prompts'
import { ema, macd } from '../shared/indicators'
import { getWatchlist, setWatchlist, getLatestAnalysis, saveAnalysis, getLatestSymbolAnalysis, saveSymbolAnalysis, getTrades, insertTrade, updateTrade, deleteTrade } from './db'
import type { WatchItem, OrderStatus, Trade, TradeStatus } from './db'
import type { PromptQuote } from './prompts'
import { SYMBOL_SYSTEM_PROMPT, buildSymbolUserPrompt } from './prompts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.join(__dirname, '..', 'dist')

const PORT = Number(process.env.PORT ?? 8787)
const PASSWORD_HASH = process.env.DASHBOARD_PASSWORD_HASH?.trim()
const COOKIE_SECURE = process.env.COOKIE_SECURE
  ? process.env.COOKIE_SECURE !== '0'
  : process.env.NODE_ENV === 'production'

const MAX_ATTEMPTS = 5
const BLOCK_MS = 15 * 60 * 1000
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000

const failedAttempts = new Map<string, { count: number; firstAttempt: number; blockedUntil: number }>()

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '10kb' }))

function getSessionToken(req: Request): string | undefined {
  const header = req.headers.cookie
  if (!header) return undefined
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=')
    if (name === SESSION_COOKIE) return decodeURIComponent(rest.join('='))
  }
  return undefined
}

function sessionCookie(token: string, maxAge: number): string {
  const attrs = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ]
  if (COOKIE_SECURE) attrs.push('Secure')
  return attrs.join('; ')
}

function blockedForMs(ip: string): number {
  const record = failedAttempts.get(ip)
  if (!record) return 0
  return Math.max(0, record.blockedUntil - Date.now())
}

function registerFailure(ip: string): void {
  const now = Date.now()
  const record = failedAttempts.get(ip)
  if (!record || now - record.firstAttempt > ATTEMPT_WINDOW_MS) {
    failedAttempts.set(ip, { count: 1, firstAttempt: now, blockedUntil: 0 })
    return
  }
  record.count += 1
  if (record.count >= MAX_ATTEMPTS) {
    record.blockedUntil = now + BLOCK_MS
    record.count = 0
    record.firstAttempt = now
  }
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isValidSession(getSessionToken(req))) {
    res.status(401).json({ error: 'unauthorized' })
    return
  }
  next()
}

app.post('/api/login', async (req: Request, res: Response) => {
  try {
    const ip = req.ip ?? 'unknown'
    if (blockedForMs(ip) > 0) {
      res.status(429).json({ error: 'rate_limited' })
      return
    }

    const password = req.body?.password
    if (typeof password !== 'string' || password.length === 0 || password.length > 1024) {
      res.status(400).json({ error: 'bad_request' })
      return
    }

    if (!PASSWORD_HASH || !verifyPasswordFormat(PASSWORD_HASH)) {
      res.status(503).json({ error: 'not_configured' })
      return
    }

    const ok = await verifyPassword(password, PASSWORD_HASH)
    if (!ok) {
      registerFailure(ip)
      res.status(401).json({ error: 'invalid_password' })
      return
    }

    failedAttempts.delete(ip)
    const token = createSession()
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_TTL_SECONDS))
    res.json({ ok: true })
  } catch {
    res.status(500).json({ error: 'server_error' })
  }
})

app.post('/api/logout', (req: Request, res: Response) => {
  destroySession(getSessionToken(req))
  res.setHeader('Set-Cookie', sessionCookie('', 0))
  res.json({ ok: true })
})

app.get('/api/session', (req: Request, res: Response) => {
  res.json({ authenticated: isValidSession(getSessionToken(req)) })
})

app.get('/api/protected', requireAuth, (_req: Request, res: Response) => {
  res.json({ message: 'Dati riservati accessibili solo con sessione valida' })
})

interface Quote {
  price: number
  changePercent: number
  currency: string
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number
        chartPreviousClose?: number
        previousClose?: number
        currency?: string
      }
    }>
  }
}

interface MistralChatResponse {
  choices?: Array<{
    message?: {
      content?: string
    }
  }>
}

const SYMBOL_PATTERN = /^[A-Z0-9.\-=^]{1,12}$/
const QUOTE_TTL_MS = 60_000
const MAX_SYMBOLS = 30
const CANDLE_TTL_MS = 5 * 60 * 1000

const quoteCache = new Map<string, { expiresAt: number; quote: Quote }>()

async function fetchQuotes(symbols: string[]): Promise<Record<string, Quote>> {
  const now = Date.now()
  const quotes: Record<string, Quote> = {}

  await Promise.all(
    symbols.map(async (symbol) => {
      const cached = quoteCache.get(symbol)
      if (cached && cached.expiresAt > now) {
        quotes[symbol] = cached.quote
        return
      }
      try {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`
        const response = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' },
        })
        if (!response.ok) return
        const body = (await response.json()) as YahooChartResponse
        const meta = body.chart?.result?.[0]?.meta
        const price = meta?.regularMarketPrice
        const previousClose = meta?.chartPreviousClose ?? meta?.previousClose
        if (typeof price !== 'number' || typeof previousClose !== 'number') return
        const quote: Quote = {
          price,
          changePercent: previousClose !== 0 ? ((price - previousClose) / previousClose) * 100 : 0,
          currency: meta?.currency ?? '',
        }
        quoteCache.set(symbol, { expiresAt: now + QUOTE_TTL_MS, quote })
        quotes[symbol] = quote
      } catch {
        // simbolo non disponibile: semplicemente assente dalla risposta
      }
    }),
  )

  return quotes
}

// --- Watchlist salvata su database (condivisa tra i dispositivi) ---

const MAX_NAME_LENGTH = 80

function parseWatchlistBody(body: unknown): WatchItem[] | null {
  if (typeof body !== 'object' || body === null) return null
  const raw = (body as { watchlist?: unknown }).watchlist
  if (!Array.isArray(raw) || raw.length > MAX_SYMBOLS) return null
  const seen = new Set<string>()
  const items: WatchItem[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return null
    const { name, symbol, orderStatus } = entry as {
      name?: unknown
      symbol?: unknown
      orderStatus?: unknown
    }
    if (typeof name !== 'string' || typeof symbol !== 'string') return null
    // Nome vuoto ammesso: viene completato lato server da Yahoo Finance.
    // Stato ordine: ciclo 'ordine' -> 'aperto' -> 'nessuno' (default 'nessuno')
    const status: OrderStatus =
      orderStatus === 'ordine' || orderStatus === 'aperto' ? orderStatus : 'nessuno'
    const cleanName = name.trim().slice(0, MAX_NAME_LENGTH)
    const cleanSymbol = symbol.trim().toUpperCase()
    if (!SYMBOL_PATTERN.test(cleanSymbol) || seen.has(cleanSymbol)) {
      return null
    }
    seen.add(cleanSymbol)
    items.push({ name: cleanName, symbol: cleanSymbol, orderStatus: status })
  }
  return items
}

// Metadati del titolo da Yahoo Finance (nome, valuta, mercato), con cache permanente
interface SymbolMeta {
  name: string
  currency: string
  exchange: string
}

const symbolMetaCache = new Map<string, SymbolMeta>()

async function fetchSymbolMeta(symbol: string): Promise<SymbolMeta> {
  const cached = symbolMetaCache.get(symbol)
  if (cached) return cached
  const fallback: SymbolMeta = { name: symbol, currency: '', exchange: '' }
  try {
    const response = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`,
      { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' }, signal: AbortSignal.timeout(10_000) },
    )
    if (!response.ok) return fallback
    const meta = (await response.json())?.chart?.result?.[0]?.meta as
      | { shortName?: unknown; longName?: unknown; currency?: unknown; fullExchangeName?: unknown }
      | undefined
    const rawName =
      typeof meta?.shortName === 'string' && meta.shortName.trim()
        ? meta.shortName.trim()
        : typeof meta?.longName === 'string' && meta.longName.trim()
          ? meta.longName.trim()
          : ''
    const exchange =
      typeof meta?.fullExchangeName === 'string' ? meta.fullExchangeName.trim() : ''
    const metaInfo: SymbolMeta = {
      name: (rawName || symbol).slice(0, MAX_NAME_LENGTH),
      currency: typeof meta?.currency === 'string' ? meta.currency : '',
      exchange,
    }
    symbolMetaCache.set(symbol, metaInfo)
    return metaInfo
  } catch {
    return fallback
  }
}

async function fetchSymbolName(symbol: string): Promise<string> {
  return (await fetchSymbolMeta(symbol)).name
}

app.get('/api/markets/watchlist', requireAuth, async (_req: Request, res: Response) => {
  try {
    res.json({ watchlist: await getWatchlist() })
  } catch (error) {
    console.error('watchlist: errore lettura dal database:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

app.put('/api/markets/watchlist', requireAuth, async (req: Request, res: Response) => {
  const items = parseWatchlistBody(req.body)
  if (!items) {
    res.status(400).json({ error: 'bad_request' })
    return
  }
  try {
    // Completa i nomi mancanti da Yahoo Finance
    const named = await Promise.all(
      items.map(async (item) => ({
        symbol: item.symbol,
        name: item.name || (await fetchSymbolName(item.symbol)),
        orderStatus: item.orderStatus,
      })),
    )
    await setWatchlist(named)
    res.json({ watchlist: await getWatchlist() })
  } catch (error) {
    console.error('watchlist: errore salvataggio su database:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

app.get('/api/markets/quotes', requireAuth, async (req: Request, res: Response) => {
  try {
    const symbolsParam = req.query.symbols
    if (typeof symbolsParam !== 'string') {
      res.status(400).json({ error: 'bad_request' })
      return
    }
    const symbols = Array.from(
      new Set(
        symbolsParam
          .split(',')
          .map((symbol) => symbol.trim().toUpperCase())
          .filter((symbol) => SYMBOL_PATTERN.test(symbol)),
      ),
    ).slice(0, MAX_SYMBOLS)

    if (symbols.length === 0) {
      res.status(400).json({ error: 'bad_request' })
      return
    }

    const quotes = await fetchQuotes(symbols)

    res.json({ quotes })
  } catch {
    res.status(500).json({ error: 'server_error' })
  }
})

// Serie giornaliera OHLCV (2 anni) per il grafico a candele di un titolo.
// 2 anni: serve per calcolare indicatori lunghi (Donchian 360) da mostrare sull'ultimo anno.
interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

const candleCache = new Map<string, { expiresAt: number; candles: Candle[] }>()

async function fetchCandles(symbol: string): Promise<Candle[] | null> {
  const now = Date.now()
  const cached = candleCache.get(symbol)
  if (cached && cached.expiresAt > now) return cached.candles

  const response = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=2y`,
    { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' }, signal: AbortSignal.timeout(15_000) },
  )
  if (!response.ok) return null
  const body = (await response.json()) as {
    chart?: {
      result?: {
        timestamp?: number[]
        indicators?: {
          quote?: {
            open?: (number | null)[]
            high?: (number | null)[]
            low?: (number | null)[]
            close?: (number | null)[]
            volume?: (number | null)[]
          }[]
        }
      }[]
    }
  }
  const result = body.chart?.result?.[0]
  const quote = result?.indicators?.quote?.[0]
  const timestamps = result?.timestamp
  if (!result || !quote || !timestamps) return null

  const candles: Candle[] = []
  for (let i = 0; i < timestamps.length; i++) {
    const open = quote.open?.[i]
    const high = quote.high?.[i]
    const low = quote.low?.[i]
    const close = quote.close?.[i]
    const volume = quote.volume?.[i]
    if (
      typeof open !== 'number' ||
      typeof high !== 'number' ||
      typeof low !== 'number' ||
      typeof close !== 'number'
    ) {
      continue
    }
    candles.push({
      time: timestamps[i],
      open,
      high,
      low,
      close,
      volume: typeof volume === 'number' ? volume : 0,
    })
  }

  if (candles.length === 0) return null
  candleCache.set(symbol, { expiresAt: now + CANDLE_TTL_MS, candles })
  return candles
}

app.get('/api/markets/candles/:symbol', requireAuth, async (req: Request, res: Response) => {
  try {
    const symbol = req.params.symbol?.trim().toUpperCase() ?? ''
    if (!SYMBOL_PATTERN.test(symbol)) {
      res.status(400).json({ error: 'bad_request' })
      return
    }
    const candles = await fetchCandles(symbol)
    if (!candles) {
      res.status(502).json({ error: 'upstream_error' })
      return
    }
    res.json({ candles })
  } catch (error) {
    console.error('candles: errore durante il fetch:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

// Ultimi valori dell'istogramma MACD (21,34,9) e differenza EMA50-EMA200 per ciascun simbolo
app.get('/api/markets/indicators', requireAuth, async (req: Request, res: Response) => {
  try {
    const symbolsParam = typeof req.query.symbols === 'string' ? req.query.symbols : ''
    const symbols = symbolsParam
      .split(',')
      .map((symbol) => symbol.trim().toUpperCase())
      .filter((symbol) => SYMBOL_PATTERN.test(symbol))
    const unique = Array.from(new Set(symbols)).slice(0, MAX_SYMBOLS)

    const entries = await Promise.all(
      unique.map(async (symbol) => {
        try {
          const candles = await fetchCandles(symbol)
          if (!candles || candles.length < 200) return null
          const closes = candles.map((c) => c.close)
          const e50 = ema(closes, 50)
          const e200 = ema(closes, 200)
          const m = macd(closes, 21, 34, 9)
          const lastOf = (arr: (number | null)[]): number | null => {
            for (let i = arr.length - 1; i >= 0; i--) {
              if (arr[i] !== null) return arr[i]
            }
            return null
          }
          const ema50 = lastOf(e50)
          const ema200 = lastOf(e200)

          // Giorni dall'ultimo cambio di segno dell'istogramma MACD:
          // si risale la serie finché il segno resta uguale a quello attuale.
          const hist = m.histogram
          const lastHist = lastOf(hist)
          let histDays: number | null = null
          if (lastHist !== null) {
            const signOf = (value: number): number => (value >= 0 ? 1 : -1)
            const currentSign = signOf(lastHist)
            let i = hist.length - 1
            while (i > 0) {
              const prev = hist[i - 1]
              if (prev === null || signOf(prev) !== currentSign) break
              i--
            }
            histDays = hist.length - 1 - i
          }

          return [
            symbol,
            {
              macd: lastHist,
              emaDiff: ema50 !== null && ema200 !== null ? ema50 - ema200 : null,
              histDays,
              date: candles[candles.length - 1].time,
            },
          ] as const
        } catch {
          return null
        }
      }),
    )

    const indicators: Record<
      string,
      { macd: number | null; emaDiff: number | null; histDays: number | null; date: number }
    > = {}
    for (const entry of entries) {
      if (entry) indicators[entry[0]] = entry[1]
    }
    res.json({ indicators })
  } catch (error) {
    console.error('indicators: errore durante il calcolo:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

// Analisi di mercato: la più recente salvata su database (nessuna generazione automatica)
app.get('/api/markets/analysis', requireAuth, async (_req: Request, res: Response) => {
  try {
    res.json({ analysis: await getLatestAnalysis() })
  } catch (error) {
    console.error('analysis: errore lettura dal database:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

// Genera una nuova analisi (solo su richiesta esplicita) e la salva su database
app.post('/api/markets/analysis', requireAuth, async (_req: Request, res: Response) => {
  const apiKey = process.env.MISTRAL_API_KEY
  if (!apiKey) {
    res.status(503).json({ error: 'not_configured' })
    return
  }
  const model = process.env.MISTRAL_MODEL || 'mistral-large-latest'
  const mistralUrl =
    process.env.MISTRAL_API_URL?.trim() || 'https://api.mistral.ai'

  try {
    // I simboli vengono dalla watchlist salvata sul database (fonte unica)
    const watchlist = await getWatchlist()
    const symbols = watchlist.map((item) => item.symbol).slice(0, MAX_SYMBOLS)
    const referenceDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Rome',
    }).format(Date.now())

    const quotes: Record<string, PromptQuote> = await fetchQuotes(symbols)
    const userPrompt = buildMarketsUserPrompt(symbols, quotes, referenceDate)

    const response = await fetch(`${mistralUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: MARKETS_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    })

    if (!response.ok) {
      console.error(
        `analysis: Mistral ha risposto ${response.status}: ${(await response.text()).slice(0, 300)}`,
      )
      res.status(502).json({ error: 'upstream_error' })
      return
    }

    const body = (await response.json()) as MistralChatResponse
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== 'string' || content.trim().length === 0) {
      res.status(502).json({ error: 'upstream_error' })
      return
    }

    const analysis = {
      content,
      model,
      symbols,
      createdAt: new Date().toISOString(),
    }
    await saveAnalysis(analysis)
    res.json({ analysis })
  } catch (error) {
    console.error('analysis: errore durante la generazione:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

function parseSymbolParam(value: string | undefined): string | null {
  const symbol = value?.trim().toUpperCase() ?? ''
  return SYMBOL_PATTERN.test(symbol) ? symbol : null
}

function romeDate(timestampMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(timestampMs)
}

// Analisi per singolo titolo: la più recente salvata su database (nessuna generazione automatica)
app.get('/api/markets/symbol-analysis/:symbol', requireAuth, async (req: Request, res: Response) => {
  const symbol = parseSymbolParam(req.params.symbol)
  if (!symbol) {
    res.status(400).json({ error: 'bad_request' })
    return
  }
  try {
    res.json({ analysis: await getLatestSymbolAnalysis(symbol) })
  } catch (error) {
    console.error('symbol-analysis: errore lettura dal database:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

// Genera l'analisi per un titolo (solo su richiesta esplicita) e la salva su database
app.post('/api/markets/symbol-analysis/:symbol', requireAuth, async (req: Request, res: Response) => {
  const symbol = parseSymbolParam(req.params.symbol)
  if (!symbol) {
    res.status(400).json({ error: 'bad_request' })
    return
  }
  const apiKey = process.env.MISTRAL_API_KEY
  if (!apiKey) {
    res.status(503).json({ error: 'not_configured' })
    return
  }
  const model = process.env.MISTRAL_MODEL || 'mistral-large-latest'
  const mistralUrl =
    process.env.MISTRAL_API_URL?.trim() || 'https://api.mistral.ai'

  try {
    const now = Date.now()
    const referenceDate = romeDate(now)

    // Prezzo FATTO da Yahoo Finance e data dell'ultima quotazione disponibile
    const quote = (await fetchQuotes([symbol]))[symbol]
    const meta = await fetchSymbolMeta(symbol)
    const candles = await fetchCandles(symbol)
    const priceDate = candles ? romeDate(candles[candles.length - 1].time * 1000) : referenceDate

    const userPrompt = buildSymbolUserPrompt({
      symbol,
      name: meta.name,
      market: meta.exchange || 'mercato non specificato',
      price: quote?.price ?? null,
      currency: quote?.currency || meta.currency,
      changePercent: quote?.changePercent ?? null,
      priceDate,
      referenceDate,
    })

    const response = await fetch(`${mistralUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: SYMBOL_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    })

    if (!response.ok) {
      console.error(
        `symbol-analysis: Mistral ha risposto ${response.status}: ${(await response.text()).slice(0, 300)}`,
      )
      res.status(502).json({ error: 'upstream_error' })
      return
    }

    const body = (await response.json()) as MistralChatResponse
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== 'string' || content.trim().length === 0) {
      res.status(502).json({ error: 'upstream_error' })
      return
    }

    const analysis = {
      symbol,
      content,
      model,
      dataDate: priceDate,
      createdAt: new Date().toISOString(),
    }
    await saveSymbolAnalysis(analysis)
    res.json({ analysis })
  } catch (error) {
    console.error('symbol-analysis: errore durante la generazione:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

// --- Operazioni (trades): eseguite, in esecuzione o in ordine ---

const TRADE_STATUSES: TradeStatus[] = ['ordine', 'in_corso', 'eseguito']
const TRADE_NUMBER_FIELDS = [
  'capital',
  'entryPrice',
  'exitPrice',
  'limitPrice',
  'stopLossPrice',
  'takeProfitPrice',
] as const
const TRADE_DATE_FIELDS = ['entryDate', 'exitDate'] as const

// Valida e normalizza i campi di un'operazione. I numeri devono essere finiti
// (o null), le date stringhe ISO valide (o null); statusdefault 'ordine'.
function parseTradeFields(
  body: Record<string, unknown>,
  opts: { requireSymbol: boolean },
): Partial<Omit<Trade, 'id'>> | null {
  const out: Partial<Omit<Trade, 'id'>> = {}

  if (opts.requireSymbol || body.symbol !== undefined) {
    if (typeof body.symbol !== 'string') return null
    const symbol = body.symbol.trim().toUpperCase()
    if (!SYMBOL_PATTERN.test(symbol)) return null
    out.symbol = symbol
  }

  if (body.status !== undefined || opts.requireSymbol) {
    const status = body.status ?? 'ordine'
    if (typeof status !== 'string' || !TRADE_STATUSES.includes(status as TradeStatus)) {
      return null
    }
    out.status = status as TradeStatus
  }

  for (const field of TRADE_NUMBER_FIELDS) {
    const value = body[field]
    if (value === undefined) continue
    if (value === null) {
      out[field] = null
      continue
    }
    const parsed = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(parsed)) return null
    out[field] = parsed
  }

  for (const field of TRADE_DATE_FIELDS) {
    const value = body[field]
    if (value === undefined) continue
    if (value === null) {
      out[field] = null
      continue
    }
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return null
    out[field] = value
  }

  return out
}

app.get('/api/trades', requireAuth, async (_req: Request, res: Response) => {
  try {
    res.json({ trades: await getTrades() })
  } catch (error) {
    console.error('GET trades: errore:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

app.post('/api/trades', requireAuth, async (req: Request, res: Response) => {
  const fields = parseTradeFields(req.body ?? {}, { requireSymbol: true })
  if (!fields || !fields.symbol) {
    return res.status(400).json({ error: 'invalid_body' })
  }
  try {
    const trade = await insertTrade({
      symbol: fields.symbol,
      status: fields.status ?? 'ordine',
      capital: fields.capital ?? null,
      entryDate: fields.entryDate ?? null,
      entryPrice: fields.entryPrice ?? null,
      exitDate: fields.exitDate ?? null,
      exitPrice: fields.exitPrice ?? null,
      limitPrice: fields.limitPrice ?? null,
      stopLossPrice: fields.stopLossPrice ?? null,
      takeProfitPrice: fields.takeProfitPrice ?? null,
    })
    res.status(201).json({ trade })
  } catch (error) {
    console.error('POST trades: errore:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

app.put('/api/trades/:id', requireAuth, async (req: Request, res: Response) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'invalid_id' })
  }
  const fields = parseTradeFields(req.body ?? {}, { requireSymbol: false })
  if (!fields || Object.keys(fields).length === 0) {
    return res.status(400).json({ error: 'invalid_body' })
  }
  try {
    const trade = await updateTrade(id, fields)
    res.json({ trade })
  } catch (error) {
    if (error instanceof Error && error.message === 'trade_non_trovato') {
      return res.status(404).json({ error: 'not_found' })
    }
    console.error('PUT trades: errore:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

app.delete('/api/trades/:id', requireAuth, async (req: Request, res: Response) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'invalid_id' })
  }
  try {
    await deleteTrade(id)
    res.json({ ok: true })
  } catch (error) {
    console.error('DELETE trades: errore:', error)
    res.status(500).json({ error: 'server_error' })
  }
})

app.use(express.static(distDir))

app.use((req: Request, res: Response) => {
  if (req.path.startsWith('/api/')) {
    res.status(404).json({ error: 'not_found' })
    return
  }
  res.sendFile(path.join(distDir, 'index.html'))
})

app.listen(PORT, () => {
  console.log(`my-dashboard server in ascolto su http://localhost:${PORT}`)
  const supabaseUrl = process.env.SUPABASE_URL?.trim()
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (supabaseUrl && supabaseKey) {
    console.log(
      `watchlist: backend Supabase (${supabaseUrl}, chiave service_role: ${supabaseKey.slice(0, 4)}…${supabaseKey.slice(-4)}, lunghezza ${supabaseKey.length})`,
    )
  } else {
    console.log('watchlist: backend SQLite locale (Supabase non configurato)')
  }
  if (!PASSWORD_HASH) {
    console.warn(
      'DASHBOARD_PASSWORD_HASH non configurato: il login è disabilitato. ' +
        'Genera l\'hash con "npm run generate:hash -- \\"la-tua-password\\"" e inseriscilo nel file .env',
    )
  } else if (!verifyPasswordFormat(PASSWORD_HASH)) {
    const parts = PASSWORD_HASH.split(':')
    console.warn(
      `DASHBOARD_PASSWORD_HASH ha un formato non valido (prefisso "scrypt:": ${parts[0] === 'scrypt'}, ` +
        `blocchi: ${parts.length}, lunghezza salt: ${parts[1]?.length ?? 0}, lunghezza hash: ${parts[2]?.length ?? 0}). ` +
        'Il login è disabilitato. Formato atteso: scrypt:salt:hash. ' +
        'Diagnostica completa: "npm run check:env". ' +
        'Rigenera con "npm run generate:hash -- \\"la-tua-password\\"" e incolla l\'INTERA riga di output, ' +
        'che inizia con "scrypt:".',
    )
  }
})
