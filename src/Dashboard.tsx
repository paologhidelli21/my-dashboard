import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { tradeOrderStatus } from './orderIcons'
import type { TradeLike } from './orderIcons'

const NOTES_KEY = 'my-dashboard-notes'
const LINKS_KEY = 'my-dashboard-links'

interface WatchItem {
  name: string
  symbol: string
}

interface Quote {
  price: number
  currency: string
}

interface LinkItem {
  label: string
  url: string
}

const DEFAULT_LINKS: LinkItem[] = [
  { label: 'Gmail', url: 'https://mail.google.com' },
  { label: 'GitHub', url: 'https://github.com' },
  { label: 'Calendar', url: 'https://calendar.google.com' },
]

function loadLinks(): LinkItem[] {
  const raw = localStorage.getItem(LINKS_KEY)
  if (!raw) return DEFAULT_LINKS
  try {
    const parsed = JSON.parse(raw) as LinkItem[]
    return Array.isArray(parsed) ? parsed : DEFAULT_LINKS
  } catch {
    return DEFAULT_LINKS
  }
}

export function Dashboard() {
  const [now, setNow] = useState(() => new Date())
  const [notes, setNotes] = useState(() => localStorage.getItem(NOTES_KEY) ?? '')
  const [links, setLinks] = useState<LinkItem[]>(loadLinks)
  const [watchlist, setWatchlist] = useState<WatchItem[]>([])
  const [trades, setTrades] = useState<TradeLike[]>([])
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  // Watchlist + operazioni: le icone di stato ordine derivano dai trades
  useEffect(() => {
    let cancelled = false
    Promise.all([
      fetch('/api/markets/watchlist').then((res) =>
        res.ok ? res.json() : Promise.reject(new Error('request failed')),
      ),
      fetch('/api/trades').then((res) =>
        res.ok ? res.json() : Promise.reject(new Error('request failed')),
      ),
    ])
      .then(([watchBody, tradesBody]: [{ watchlist?: WatchItem[] }, { trades?: TradeLike[] }]) => {
        if (cancelled) return
        const list = watchBody.watchlist ?? []
        setWatchlist(list)
        setTrades(tradesBody.trades ?? [])
        const symbols = list.map((item) => item.symbol).join(',')
        if (!symbols) return
        fetch(`/api/markets/quotes?symbols=${encodeURIComponent(symbols)}`)
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error('request failed'))))
          .then((body: { quotes?: Record<string, Quote> }) => {
            if (!cancelled) setQuotes(body.quotes ?? {})
          })
          .catch(() => {
            // prezzi non critici nella panoramica
          })
      })
      .catch(() => {
        // la panoramica resta utilizzabile anche senza watchlist
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    localStorage.setItem(NOTES_KEY, notes)
  }, [notes])

  useEffect(() => {
    localStorage.setItem(LINKS_KEY, JSON.stringify(links))
  }, [links])

  const dateLabel = now.toLocaleDateString('it-IT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
  const timeLabel = now.toLocaleTimeString('it-IT')

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>Panoramica</h1>
          <p className="date">{dateLabel}</p>
        </div>
        <div className="topbar-right">
          <span className="clock">{timeLabel}</span>
        </div>
      </header>

      <section className="grid">
        <article className="card">
          <h2>Benvenuto</h2>
          <p>Questo è il tuo spazio personale. Modifica i widget qui sotto per iniziare.</p>
        </article>

        <article className="card">
          <h2>Watchlist</h2>
          <p className="demo-note">
            Stato ordine derivato dalle tue operazioni: ✓ posizione aperta, 🕐 ordine limite impostato.
          </p>
          <table>
            <thead>
              <tr>
                <th>Strumento</th>
                <th className="num">Prezzo</th>
                <th className="num">Ordine</th>
              </tr>
            </thead>
            <tbody>
              {watchlist.length === 0 && (
                <tr>
                  <td colSpan={3} className="empty-row">Nessun titolo in watchlist</td>
                </tr>
              )}
              {watchlist.map((item) => {
                const orderStatus = tradeOrderStatus(trades, item.symbol)
                const quote = quotes[item.symbol]
                return (
                  <tr key={item.symbol}>
                    <td>
                      {item.name} <span className="symbol">{item.symbol}</span>
                    </td>
                    <td className="num">
                      {quote
                        ? `${new Intl.NumberFormat('it-IT', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          }).format(quote.price)}${quote.currency ? ` ${quote.currency}` : ''}`
                        : '—'}
                    </td>
                    <td className="num order-icons">
                      {orderStatus.open && <span className="order-open">✓</span>}
                      {orderStatus.limit && <span className="order-clock">🕐</span>}
                      {!orderStatus.open && !orderStatus.limit && (
                        <span className="order-none">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </article>

        <article className="card">
          <h2>Link rapidi</h2>
          <ul className="links">
            {links.map((link, index) => (
              <li key={`${link.url}-${index}`}>
                <a href={link.url} target="_blank" rel="noreferrer">{link.label}</a>
                <button
                  className="link-remove"
                  aria-label={`Rimuovi ${link.label}`}
                  onClick={() => setLinks(links.filter((_, i) => i !== index))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <AddLink onAdd={(link) => setLinks([...links, link])} />
        </article>

        <article className="card notes">
          <h2>Note</h2>
          <textarea
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Scrivi qui le tue note (salvate nel browser)…"
            rows={8}
          />
        </article>
      </section>
    </div>
  )
}

function AddLink({ onAdd }: { onAdd: (link: LinkItem) => void }) {
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!label.trim() || !url.trim()) return
    onAdd({ label: label.trim(), url: url.trim() })
    setLabel('')
    setUrl('')
  }

  return (
    <form className="add-link" onSubmit={handleSubmit}>
      <input
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        placeholder="Nome"
        aria-label="Nome del link"
      />
      <input
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://…"
        aria-label="URL del link"
        type="url"
      />
      <button type="submit" disabled={!label.trim() || !url.trim()}>Aggiungi</button>
    </form>
  )
}
