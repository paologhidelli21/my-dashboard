import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import Markdown from 'react-markdown'

// Chiave legacy: la vecchia watchlist locale viene migrata sul server al primo
// avvio e tenuta come backup (utile se il database viene ricreato, es. redeploy).
const LEGACY_MARKETS_KEY = 'my-dashboard-markets-v2'
const REFRESH_MS = 60_000

export interface WatchItem {
  name: string
  symbol: string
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
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [refreshTick, setRefreshTick] = useState(0)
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
      // backup locale
      localStorage.setItem(LEGACY_MARKETS_KEY, JSON.stringify(next))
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

  // Carica la più recente analisi salvata sul database (nessuna generazione automatica)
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

  // Genera una nuova analisi SOLO su richiesta esplicita e la salva sul database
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

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleanSymbol = symbol.trim().toUpperCase()
    if (!name.trim() || !cleanSymbol) return
    if (items.some((item) => item.symbol === cleanSymbol)) {
      setSymbol('')
      return
    }
    persistWatchlist([...items, { name: name.trim(), symbol: cleanSymbol }])
    setName('')
    setSymbol('')
  }

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>Mercati</h1>
          <p className="date">La tua watchlist — prezzi live</p>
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
                <Markdown>{analysis.content}</Markdown>
              </div>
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

        <article className="card">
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
                <th>Strumento</th>
                <th className="num">Prezzo</th>
                <th className="num">Var. 24h</th>
                <th aria-label="Rimuovi" />
              </tr>
            </thead>
            <tbody>
              {items.map((item, index) => {
                const quote = quotes[item.symbol]
                return (
                  <tr key={`${item.symbol}-${index}`}>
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
                    <td className="num">
                      <button
                        className="link-remove"
                        aria-label={`Rimuovi ${item.name}`}
                        onClick={() =>
                          persistWatchlist(items.filter((_, i) => i !== index))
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
