import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

// Chiave legacy: la vecchia watchlist locale viene migrata sul server al primo
// avvio e tenuta come backup (utile se il database viene ricreato, es. redeploy).
const LEGACY_MARKETS_KEY = 'my-dashboard-markets-v2'
const REFRESH_MS = 60_000
// L'analisi più vecchia di 7 giorni viene rigenerata automaticamente all'apertura
const ANALYSIS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
// Ultimo ordinamento usato per la tabella watchlist (persistito in localStorage)
const SORT_PREF_KEY = 'my-dashboard-watchlist-sort-v1'

type SortKey = 'name' | 'symbol' | 'price' | 'change' | 'macd' | 'emaDiff' | 'histDays'

const SORT_KEYS: SortKey[] = ['name', 'symbol', 'price', 'change', 'macd', 'emaDiff', 'histDays']

function loadSortPref(): { key: SortKey | null; dir: 'asc' | 'desc' } {
  try {
    const raw = localStorage.getItem(SORT_PREF_KEY)
    if (!raw) return { key: null, dir: 'asc' }
    const parsed = JSON.parse(raw) as { key?: unknown; dir?: unknown }
    const key =
      typeof parsed.key === 'string' && SORT_KEYS.includes(parsed.key as SortKey)
        ? (parsed.key as SortKey)
        : null
    return { key, dir: parsed.dir === 'desc' ? 'desc' : 'asc' }
  } catch {
    return { key: null, dir: 'asc' }
  }
}

function persistSort(key: SortKey | null, dir: 'asc' | 'desc'): void {
  try {
    localStorage.setItem(SORT_PREF_KEY, JSON.stringify({ key, dir }))
  } catch {
    // localStorage non disponibile: si ignora
  }
}

export type OrderStatus = 'ordine' | 'aperto' | 'nessuno'

const ORDER_CYCLE: OrderStatus[] = ['ordine', 'aperto', 'nessuno']

export interface WatchItem {
  name: string
  symbol: string
  /** Stato ordine: 🕐 ordine limite impostato, ✓ posizione aperta, □ nessuno */
  orderStatus?: OrderStatus
}

const DEFAULT_WATCHLIST: WatchItem[] = [
  { name: 'Apple', symbol: 'AAPL' },
  { name: 'Microsoft', symbol: 'MSFT' },
  { name: 'Amazon', symbol: 'AMZN' },
  { name: 'Alphabet', symbol: 'GOOGL' },
  { name: 'Meta', symbol: 'META' },
  { name: 'NVIDIA', symbol: 'NVDA' },
  { name: 'Tesla', symbol: 'TSLA' },
]

interface Quote {
  price: number
  changePercent: number
  currency: string
}

type AnalysisState =
  | { status: 'loading' }
  | { status: 'ready'; content: string; model: string; createdAt: string }
  | { status: 'none' }
  | { status: 'unconfigured' }
  | { status: 'error' }

function loadLegacyWatchlist(): WatchItem[] | null {
  const raw = localStorage.getItem(LEGACY_MARKETS_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as WatchItem[]
    if (!Array.isArray(parsed)) return null
    const valid = parsed.filter(
      (item) => typeof item?.name === 'string' && typeof item?.symbol === 'string',
    )
    return valid.length > 0 ? valid : null
  } catch {
    return null
  }
}

function formatPrice(price: number, currency: string): string {
  const decimals = price < 10 ? 4 : 2
  const formatted = new Intl.NumberFormat('it-IT', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(price)
  if (currency === 'USD') return `$ ${formatted}`
  if (currency === 'EUR') return `€ ${formatted}`
  if (currency === 'GBp') return `£ ${(price / 100).toFixed(2)}`
  return currency ? `${formatted} ${currency}` : formatted
}

interface MarketsProps {
  onSelectSymbol?: (symbol: string) => void
}

export function Markets({ onSelectSymbol }: MarketsProps) {
  const [items, setItems] = useState<WatchItem[]>([])
  const [watchStatus, setWatchStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [watchError, setWatchError] = useState(false)
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const [indicators, setIndicators] = useState<
    Record<
      string,
      { macd: number | null; emaDiff: number | null; histDays: number | null; date: number }
    >
  >({})
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [refreshTick, setRefreshTick] = useState(0)
  // L'ordinamento riprende dall'ultima scelta (persistito in localStorage)
  const [sortKey, setSortKey] = useState<SortKey | null>(() => loadSortPref().key)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => loadSortPref().dir)
  const [analysis, setAnalysis] = useState<AnalysisState>({ status: 'loading' })
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')

  const symbolsParam = items.map((item) => item.symbol).join(',')

  // Carica la watchlist dal server. Se il database è vuoto, migra la lista
  // locale di questo dispositivo (o i default) salvandola lato server.
  useEffect(() => {
    let cancelled = false

    async function loadWatchlist() {
      try {
        const res = await fetch('/api/markets/watchlist')
        if (!res.ok) throw new Error('request failed')
        const body = (await res.json()) as { watchlist?: WatchItem[] }
        let list = body.watchlist
        if (!Array.isArray(list)) throw new Error('invalid response')
        if (list.length === 0) {
          list = loadLegacyWatchlist() ?? DEFAULT_WATCHLIST
          const saved = await fetch('/api/markets/watchlist', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ watchlist: list }),
          })
          if (!saved.ok) throw new Error('save failed')
          const savedBody = (await saved.json()) as { watchlist?: WatchItem[] }
          if (Array.isArray(savedBody.watchlist)) list = savedBody.watchlist
        }
        if (cancelled) return
        setItems(list)
        setWatchStatus('ready')
      } catch {
        if (!cancelled) setWatchStatus('error')
      }
    }

    loadWatchlist()
    return () => {
      cancelled = true
    }
  }, [])

  // Ultimi valori di istogramma MACD / EMA50-EMA200 per i simboli della watchlist
  useEffect(() => {
    if (watchStatus !== 'ready') return
    if (!symbolsParam) return
    let cancelled = false

    async function loadIndicators() {
      try {
        const res = await fetch(`/api/markets/indicators?symbols=${encodeURIComponent(symbolsParam)}`)
        if (!res.ok) throw new Error('request failed')
        const body = (await res.json()) as {
          indicators?: Record<
            string,
            { macd: number | null; emaDiff: number | null; histDays: number | null; date: number }
          >
        }
        if (!cancelled) setIndicators(body.indicators ?? {})
      } catch {
        // indicatori non critici: in caso di errore restano i valori precedenti
      }
    }

    loadIndicators()
    return () => {
      cancelled = true
    }
  }, [watchStatus, symbolsParam, refreshTick])

  // Ordinamento della tabella (visualizzazione; l'ordine salvato non cambia)
  const sortedItems = useMemo(() => {
    if (!sortKey) return items
    const dir = sortDir === 'asc' ? 1 : -1
    const valueOf = (item: WatchItem): string | number => {
      const quote = quotes[item.symbol]
      const ind = indicators[item.symbol]
      switch (sortKey) {
        case 'name':
          return item.name.toLowerCase()
        case 'symbol':
          return item.symbol
        case 'price':
          return quote?.price ?? Number.NEGATIVE_INFINITY
        case 'change':
          return quote?.changePercent ?? Number.NEGATIVE_INFINITY
        case 'macd':
          return ind?.macd ?? Number.NEGATIVE_INFINITY
        case 'emaDiff':
          return ind?.emaDiff ?? Number.NEGATIVE_INFINITY
        case 'histDays':
          return ind?.histDays ?? Number.NEGATIVE_INFINITY
      }
    }
    return [...items].sort((a, b) => {
      const va = valueOf(a)
      const vb = valueOf(b)
      if (typeof va === 'string' && typeof vb === 'string') {
        return va.localeCompare(vb) * dir
      }
      return ((va as number) - (vb as number)) * dir
    })
  }, [items, quotes, indicators, sortKey, sortDir])

  // Ciclo dello stato ordine al click sulla cella: ordine -> aperto -> nessuno -> ordine
  async function cycleOrderStatus(symbolToCycle: string) {
    const current =
      items.find((item) => item.symbol === symbolToCycle)?.orderStatus ?? 'nessuno'
    const next = ORDER_CYCLE[(ORDER_CYCLE.indexOf(current) + 1) % ORDER_CYCLE.length]
    await persistWatchlist(
      items.map((item) =>
        item.symbol === symbolToCycle ? { ...item, orderStatus: next } : item,
      ),
    )
  }

  function toggleSort(key: SortKey) {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      persistSort(key, 'asc')
    } else if (sortDir === 'asc') {
      setSortDir('desc')
      persistSort(sortKey, 'desc')
    } else {
      setSortKey(null)
      setSortDir('asc')
      persistSort(null, 'asc')
    }
  }

  function formatSigned(value: number): string {
    const formatted = new Intl.NumberFormat('it-IT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(value))
    return `${value >= 0 ? '+' : '\u2212'}${formatted}`
  }

  // Salva la lista sul server; in caso di errore torna allo stato precedente.
  async function persistWatchlist(next: WatchItem[]) {
    const previous = items
    setItems(next)
    setWatchError(false)
    try {
      const res = await fetch('/api/markets/watchlist', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ watchlist: next }),
      })
      if (!res.ok) throw new Error('save failed')
      // Il server può aver completato i nomi mancanti: adotta la lista restituita
      const body = (await res.json()) as { watchlist?: WatchItem[] }
      if (Array.isArray(body.watchlist)) {
        setItems(body.watchlist)
        localStorage.setItem(LEGACY_MARKETS_KEY, JSON.stringify(body.watchlist))
      } else {
        localStorage.setItem(LEGACY_MARKETS_KEY, JSON.stringify(next))
      }
    } catch {
      setItems(previous)
      setWatchError(true)
    }
  }

  useEffect(() => {
    if (watchStatus !== 'ready') return
    if (!symbolsParam) {
      setStatus('ready')
      return
    }
    let cancelled = false

    async function loadQuotes() {
      try {
        const res = await fetch(`/api/markets/quotes?symbols=${encodeURIComponent(symbolsParam)}`)
        if (!res.ok) throw new Error('request failed')
        const body = (await res.json()) as { quotes?: Record<string, Quote> }
        if (cancelled) return
        setQuotes(body.quotes ?? {})
        setStatus('ready')
      } catch {
        if (!cancelled) setStatus('error')
      }
    }

    setStatus((current) => (current === 'ready' ? 'ready' : 'loading'))
    loadQuotes()
    const timer = setInterval(loadQuotes, REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [watchStatus, symbolsParam, refreshTick])

  // Carica la più recente analisi salvata sul database.
  // Se è più vecchia di 7 giorni viene rigenerata automaticamente.
  async function loadLatestAnalysis() {
    setAnalysis({ status: 'loading' })
    try {
      const res = await fetch('/api/markets/analysis')
      if (!res.ok) throw new Error('request failed')
      const body = (await res.json()) as {
        analysis?: {
          content: string
          model: string
          createdAt: string
        } | null
      }
      if (body.analysis) {
        setAnalysis({
          status: 'ready',
          content: body.analysis.content,
          model: body.analysis.model ?? '',
          createdAt: body.analysis.createdAt ?? '',
        })
        const createdAt = Date.parse(body.analysis.createdAt ?? '')
        if (!Number.isNaN(createdAt) && Date.now() - createdAt > ANALYSIS_MAX_AGE_MS) {
          void generateAnalysis()
        }
      } else {
        setAnalysis({ status: 'none' })
      }
    } catch {
      setAnalysis({ status: 'error' })
    }
  }

  useEffect(() => {
    if (watchStatus !== 'ready') return
    loadLatestAnalysis()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchStatus])

  // Genera una nuova analisi (su richiesta o automaticamente se più vecchia di 7 giorni) e la salva sul database
  async function generateAnalysis() {
    setAnalysis({ status: 'loading' })
    try {
      const res = await fetch('/api/markets/analysis', { method: 'POST' })
      if (res.status === 503) {
        setAnalysis({ status: 'unconfigured' })
        return
      }
      if (!res.ok) throw new Error('request failed')
      const body = (await res.json()) as {
        analysis?: { content: string; model: string; createdAt: string }
      }
      if (!body.analysis?.content) throw new Error('invalid response')
      setAnalysis({
        status: 'ready',
        content: body.analysis.content,
        model: body.analysis.model ?? '',
        createdAt: body.analysis.createdAt ?? '',
      })
    } catch {
      setAnalysis({ status: 'error' })
    }
  }

  // Aggiunge un titolo dall'analisi alla watchlist: il nome viene
  // completato automaticamente dal server da Yahoo Finance
  async function addSymbolToWatchlist(ticker: string) {
    const cleanSymbol = ticker.trim().toUpperCase()
    if (!cleanSymbol || items.some((item) => item.symbol === cleanSymbol)) return
    await persistWatchlist([...items, { name: '', symbol: cleanSymbol, orderStatus: 'nessuno' }])
  }

  // I ticker tra backtick nell'analisi diventano pulsanti "aggiungi alla watchlist"
  const markdownComponents: Components = {
    code({ children }) {
      const token = String(children ?? '').trim().toUpperCase()
      if (!/^[A-Z0-9.\-=^]{1,12}$/.test(token)) {
        return <code>{children}</code>
      }
      const already = items.some((item) => item.symbol === token)
      return (
        <button
          className={`ticker-btn ${already ? 'in-list' : ''}`}
          title={
            already
              ? `${token} è già nella watchlist`
              : `Aggiungi ${token} alla watchlist`
          }
          onClick={() => addSymbolToWatchlist(token)}
          disabled={already}
        >
          {token}
          {already ? ' ✓' : ' +'}
        </button>
      )
    },
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleanSymbol = symbol.trim().toUpperCase()
    if (!name.trim() || !cleanSymbol) return
    if (items.some((item) => item.symbol === cleanSymbol)) {
      setSymbol('')
      return
    }
    persistWatchlist([...items, { name: name.trim(), symbol: cleanSymbol, orderStatus: 'nessuno' }])
    setName('')
    setSymbol('')
  }

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>Mercati</h1>
          <p className="date">
            <a className="jump-link" href="#watchlist" title="Vai alla watchlist">
              La tua watchlist — prezzi live
            </a>
          </p>
        </div>
        <div className="topbar-right">
          <button onClick={() => setRefreshTick((tick) => tick + 1)}>
            Aggiorna
          </button>
        </div>
      </header>

      <section className="grid">
        {watchStatus === 'error' && (
          <p className="error" role="alert">
            Impossibile caricare la watchlist dal server. Ricarica la pagina per riprovare.
          </p>
        )}
        {watchError && (
          <p className="error" role="alert">
            Impossibile salvare la watchlist sul server: la modifica è stata annullata.
          </p>
        )}
        <article className="card analysis">
          <div className="card-head">
            <div>
              <h2>Analisi di mercato (AI)</h2>
              {analysis.status === 'ready' && analysis.createdAt && (
                <p className="analysis-date">
                  Ultima analisi:{' '}
                  {new Date(analysis.createdAt).toLocaleString('it-IT')}
                </p>
              )}
            </div>
            <button
              onClick={generateAnalysis}
              disabled={analysis.status === 'loading'}
            >
              {analysis.status === 'loading'
                ? 'Generazione…'
                : analysis.status === 'ready'
                  ? 'Rigenera'
                  : 'Genera analisi'}
            </button>
          </div>
          {analysis.status === 'loading' && <p className="demo-note">Generazione dell'analisi in corso… (può richiedere un minuto)</p>}
          {analysis.status === 'none' && (
            <p className="demo-note">
              Nessuna analisi salvata: premi "Genera analisi" per crearne una.
              Ogni analisi generata viene salvata su database con data di creazione.
            </p>
          )}
          {analysis.status === 'unconfigured' && (
            <p className="error" role="alert">
              Analisi AI non configurata: imposta <code>MISTRAL_API_KEY</code> (e opzionalmente{' '}
              <code>MISTRAL_MODEL</code>) nel file <code>.env</code> del server, poi riavvia.
            </p>
          )}
          {analysis.status === 'error' && (
            <p className="error" role="alert">
              Analisi non disponibile in questo momento. Riprova con "Rigenera".
            </p>
          )}
          {analysis.status === 'ready' && (
            <>
              <div className="markdown-body">
                <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{analysis.content}</Markdown>
              </div>
              <p className="demo-note">
                Suggerimento: clicca su un ticker per aggiungerlo alla watchlist.
              </p>
              <p className="generated-at">
                Generata il{' '}
                {new Date(analysis.createdAt).toLocaleString('it-IT')}
                {analysis.model ? ` con ${analysis.model}` : ''} — salvata su database.
              </p>
            </>
          )}
          <p className="demo-note">
            Analisi informativa generativa, non consulenza finanziaria personalizzata. Verifica
            prezzi e dati su fonti ufficiali prima di operare.
          </p>
        </article>

        <article className="card" id="watchlist">
          <h2>Watchlist</h2>
          <p className="demo-note">
            Titoli azionari popolari su eToro — prezzi da Yahoo Finance, aggiornati ogni minuto.
            La lista è salvata sul server e sincronizzata su tutti i tuoi dispositivi.
          </p>
          {status === 'error' && (
            <p className="error" role="alert">
              Impossibile caricare i prezzi live. Riprova con "Aggiorna".
            </p>
          )}
          <table className="market-table">
            <thead>
              <tr>
                {(
                  [
                    ['name', 'Strumento', ''],
                    ['price', 'Prezzo', 'num'],
                    ['change', 'Var. 24h', 'num'],
                    ['emaDiff', 'EMA 50/200', 'num'],
                    ['macd', 'Ist. MACD', 'num'],
                    ['histDays', 'Segno da (gg)', 'num'],
                  ] as const
                ).map(([key, label, extraClass]) => (
                  <th key={key} className={extraClass}>
                    <button
                      className={`th-sort ${sortKey === key ? 'sorted' : ''}`}
                      onClick={() => toggleSort(key as SortKey)}
                      title={`Ordina per ${label}`}
                    >
                      {label}
                      <span className="sort-arrow" aria-hidden="true">
                        {sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                      </span>
                    </button>
                  </th>
                ))}
                <th className="num">Ordine</th>
                <th aria-label="Rimuovi" />
              </tr>
            </thead>
            <tbody>
              {sortedItems.map((item) => {
                const quote = quotes[item.symbol]
                const ind = indicators[item.symbol]
                return (
                  <tr key={item.symbol}>
                    <td>
                      <button
                        className="link-symbol"
                        title={`Apri il grafico di ${item.name}`}
                        onClick={() => onSelectSymbol?.(item.symbol)}
                      >
                        {item.name} <span className="symbol">{item.symbol}</span>
                      </button>
                    </td>
                    <td className="num">
                      {quote ? formatPrice(quote.price, quote.currency) : status === 'error' ? '—' : '…'}
                    </td>
                    <td className={`num ${quote && quote.changePercent >= 0 ? 'change-up' : 'change-down'}`}>
                      {quote
                        ? `${quote.changePercent >= 0 ? '▲' : '▼'} ${Math.abs(quote.changePercent).toFixed(2)}%`
                        : '—'}
                    </td>
                    <td
                      className={`num ${
                        ind?.emaDiff !== null && ind?.emaDiff !== undefined
                          ? ind.emaDiff >= 0
                            ? 'value-pos'
                            : 'value-neg'
                          : ''
                      }`}
                      title={ind ? `Dati al ${new Date(ind.date * 1000).toLocaleDateString('it-IT')}` : undefined}
                    >
                      {ind?.emaDiff !== null && ind?.emaDiff !== undefined ? formatSigned(ind.emaDiff) : '—'}
                    </td>
                    <td
                      className={`num ${
                        ind?.macd !== null && ind?.macd !== undefined
                          ? ind.macd >= 0
                            ? 'value-pos'
                            : 'value-neg'
                          : ''
                      }`}
                      title={ind ? `Dati al ${new Date(ind.date * 1000).toLocaleDateString('it-IT')}` : undefined}
                    >
                      {ind?.macd !== null && ind?.macd !== undefined ? formatSigned(ind.macd) : '—'}
                    </td>
                    <td
                      className={`num ${
                        ind?.macd !== null && ind?.macd !== undefined
                          ? ind.macd >= 0
                            ? 'value-pos'
                            : 'value-neg'
                          : ''
                      }`}
                      title={
                        ind?.histDays !== null && ind?.histDays !== undefined
                          ? `Istogramma MACD ${ind.macd !== null && ind.macd >= 0 ? 'positivo' : 'negativo'} da ${ind.histDays} giorni`
                          : undefined
                      }
                    >
                      {ind?.histDays !== null &&
                      ind?.histDays !== undefined &&
                      ind?.macd !== null &&
                      ind?.macd !== undefined
                        ? `${ind.macd >= 0 ? '+' : '−'}${ind.histDays} gg`
                        : '—'}
                    </td>
                    {(() => {
                      const status = item.orderStatus ?? 'nessuno'
                      const nextStatus =
                        ORDER_CYCLE[(ORDER_CYCLE.indexOf(status) + 1) % ORDER_CYCLE.length]
                      const labels: Record<OrderStatus, string> = {
                        ordine: 'Ordine limite impostato',
                        aperto: 'Posizione aperta',
                        nessuno: 'Nessun ordine',
                      }
                      return (
                        <td className="num">
                          <button
                            className="order-status-btn"
                            title={`${labels[status]} — clicca per passare a "${labels[nextStatus].toLowerCase()}"`}
                            aria-label={`${item.symbol}: ${labels[status]}. Clicca per passare a ${labels[nextStatus]}`}
                            onClick={() => cycleOrderStatus(item.symbol)}
                          >
                            {status === 'ordine' ? (
                              <span className="order-clock">🕐</span>
                            ) : status === 'aperto' ? (
                              <span className="order-open">✓</span>
                            ) : (
                              <span className="order-none">□</span>
                            )}
                          </button>
                        </td>
                      )
                    })()}
                    <td className="num">
                      <button
                        className="link-remove"
                        aria-label={`Rimuovi ${item.name}`}
                        onClick={() =>
                          persistWatchlist(items.filter((i) => i.symbol !== item.symbol))
                        }
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <form className="add-link" onSubmit={handleSubmit}>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Nome (es. Microsoft)"
              aria-label="Nome dello strumento"
            />
            <input
              value={symbol}
              onChange={(event) => setSymbol(event.target.value)}
              placeholder="Simbolo (es. MSFT)"
              aria-label="Simbolo Yahoo Finance"
            />
            <button type="submit" disabled={!name.trim() || !symbol.trim()}>
              Aggiungi
            </button>
          </form>
        </article>
      </section>
    </div>
  )
}
