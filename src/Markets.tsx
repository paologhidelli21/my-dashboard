import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'

const MARKETS_KEY = 'my-dashboard-markets'
const REFRESH_MS = 60_000

export interface WatchItem {
  name: string
  symbol: string
}

const DEFAULT_WATCHLIST: WatchItem[] = [
  { name: 'Bitcoin', symbol: 'BTC-USD' },
  { name: 'Ethereum', symbol: 'ETH-USD' },
  { name: 'Apple', symbol: 'AAPL' },
  { name: 'Amazon', symbol: 'AMZN' },
  { name: 'Tesla', symbol: 'TSLA' },
  { name: 'NVIDIA', symbol: 'NVDA' },
  { name: 'S&P 500 (ETF)', symbol: 'SPY' },
  { name: 'Nasdaq 100 (ETF)', symbol: 'QQQ' },
  { name: 'Oro (GLD)', symbol: 'GLD' },
  { name: 'Petrolio WTI', symbol: 'CL=F' },
  { name: 'EUR/USD', symbol: 'EURUSD=X' },
]

interface Quote {
  price: number
  changePercent: number
  currency: string
}

function loadWatchlist(): WatchItem[] {
  const raw = localStorage.getItem(MARKETS_KEY)
  if (!raw) return DEFAULT_WATCHLIST
  try {
    const parsed = JSON.parse(raw) as WatchItem[]
    if (!Array.isArray(parsed)) return DEFAULT_WATCHLIST
    const valid = parsed.filter(
      (item) => typeof item?.name === 'string' && typeof item?.symbol === 'string',
    )
    return valid.length > 0 ? valid : DEFAULT_WATCHLIST
  } catch {
    return DEFAULT_WATCHLIST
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

export function Markets() {
  const [items, setItems] = useState<WatchItem[]>(loadWatchlist)
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [refreshTick, setRefreshTick] = useState(0)
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')

  const symbolsParam = items.map((item) => item.symbol).join(',')

  useEffect(() => {
    localStorage.setItem(MARKETS_KEY, JSON.stringify(items))
  }, [items])

  useEffect(() => {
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
  }, [symbolsParam, refreshTick])

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleanSymbol = symbol.trim().toUpperCase()
    if (!name.trim() || !cleanSymbol) return
    if (items.some((item) => item.symbol === cleanSymbol)) {
      setSymbol('')
      return
    }
    setItems([...items, { name: name.trim(), symbol: cleanSymbol }])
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
        <article className="card">
          <h2>Watchlist</h2>
          <p className="demo-note">
            Titoli popolari su eToro — prezzi da Yahoo Finance, aggiornati ogni minuto.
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
                      {item.name} <span className="symbol">{item.symbol}</span>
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
                        onClick={() => setItems(items.filter((_, i) => i !== index))}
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
