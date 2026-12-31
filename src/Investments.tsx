import { useEffect, useMemo, useState } from 'react'
import { TradeForm } from './TradeForm'
import type { Trade } from './TradeForm'

// Ordinamento persistito in localStorage (come per la watchlist)
const SORT_PREF_KEY = 'my-dashboard-investments-sort-v1'

type SortKey =
  | 'symbol'
  | 'capital'
  | 'limitPrice'
  | 'entryDate'
  | 'entryPrice'
  | 'exitDate'
  | 'exitPrice'
  | 'stopLossPrice'
  | 'takeProfitPrice'
  | 'currentPrice'
  | 'profit'

const SORT_KEYS: SortKey[] = [
  'symbol',
  'capital',
  'limitPrice',
  'entryDate',
  'entryPrice',
  'exitDate',
  'exitPrice',
  'stopLossPrice',
  'takeProfitPrice',
  'currentPrice',
  'profit',
]

interface Quote {
  price: number
  changePercent: number
  currency: string
}

interface TradeRow extends Trade {
  currentPrice: number | null
  currency: string
  /** Guadagno (+) o perdita (−) in valuta; null se non calcolabile */
  profit: number | null
  profitPct: number | null
  /** true se l'operazione è chiusa (prezzo di uscita presente) */
  closed: boolean
}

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

function formatNumber(value: number, digits = 2): string {
  return new Intl.NumberFormat('it-IT', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value)
}

function formatSigned(value: number): string {
  return `${value >= 0 ? '+' : '\u2212'}${formatNumber(Math.abs(value))}`
}

function formatDate(iso: string | null): string {
  if (!iso) return '—'
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return iso
  return new Date(parsed).toLocaleDateString('it-IT')
}

/**
 * Filtro per colonna: testo → "contiene"; numeri → supporta >x, <x, >=x, <=x,
 * "min-max" e valore esatto; date → "contiene" sulla data formattata (es. 01/2025).
 */
function matchesFilter(raw: string, value: string | number | null): boolean {
  const query = raw.trim()
  if (!query) return true
  if (value === null) return false
  if (typeof value === 'string') {
    return value.toLowerCase().includes(query.toLowerCase())
  }
  const exact = query.match(/^(>=|<=|>|<)?\s*(-?\d+(?:[.,]\d+)?)$/)
  if (exact) {
    const x = parseFloat(exact[2].replace(',', '.'))
    switch (exact[1]) {
      case '>':
        return value > x
      case '<':
        return value < x
      case '>=':
        return value >= x
      case '<=':
        return value <= x
      default:
        return Math.abs(value - x) < 1e-9
    }
  }
  const range = query.match(/^(-?\d+(?:[.,]\d+)?)\s*-\s*(-?\d+(?:[.,]\d+)?)$/)
  if (range) {
    const min = parseFloat(range[1].replace(',', '.'))
    const max = parseFloat(range[2].replace(',', '.'))
    return value >= min && value <= max
  }
  return String(value).includes(query)
}

interface InvestmentsProps {
  onOpenTrade?: (id: number) => void
}

export function Investments({ onOpenTrade }: InvestmentsProps) {
  const [trades, setTrades] = useState<Trade[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [saveError, setSaveError] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<number | null>(null)
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const [sortKey, setSortKey] = useState<SortKey | null>(() => loadSortPref().key)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(() => loadSortPref().dir)
  const [filters, setFilters] = useState<Partial<Record<SortKey, string>>>({})
  const [refreshTick, setRefreshTick] = useState(0)

  async function loadTrades() {
    try {
      const res = await fetch('/api/trades')
      if (!res.ok) throw new Error('request failed')
      const body = (await res.json()) as { trades?: Trade[] }
      setTrades(body.trades ?? [])
      setStatus('ready')
    } catch {
      setStatus('error')
    }
  }

  useEffect(() => {
    loadTrades()
  }, [refreshTick])

  // Prezzi attuali dai simboli presenti nelle operazioni (stessa API dei mercati)
  const symbolsParam = useMemo(
    () => Array.from(new Set(trades.map((trade) => trade.symbol))).join(','),
    [trades],
  )

  useEffect(() => {
    if (!symbolsParam) return
    let cancelled = false
    fetch(`/api/markets/quotes?symbols=${encodeURIComponent(symbolsParam)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('request failed'))))
      .then((body: { quotes?: Record<string, Quote> }) => {
        if (!cancelled) setQuotes(body.quotes ?? {})
      })
      .catch(() => {
        // prezzi non critici: in caso di errore restano quelli precedenti
      })
    return () => {
      cancelled = true
    }
  }, [symbolsParam, refreshTick])

  // Righe calcolate: prezzo attuale + guadagno/perdita
  const rows = useMemo<TradeRow[]>(() => {
    return trades.map((trade) => {
      const quote = quotes[trade.symbol]
      const currentPrice = quote?.price ?? null
      const closed = trade.exitPrice !== null && trade.exitPrice !== undefined
      let profit: number | null = null
      let profitPct: number | null = null
      if (trade.capital !== null && trade.entryPrice !== null && trade.entryPrice > 0) {
        // chiusa → prezzo di uscita; aperta → prezzo attuale
        const reference = closed ? trade.exitPrice : currentPrice
        if (reference !== null) {
          const ratio = reference / trade.entryPrice - 1
          profit = trade.capital * ratio
          profitPct = ratio * 100
        }
      }
      return {
        ...trade,
        currentPrice,
        currency: quote?.currency ?? '',
        profit,
        profitPct,
        closed,
      }
    })
  }, [trades, quotes])

  // Filtri per colonna
  const filtered = useMemo(() => {
    return rows.filter((row) => {
      for (const [key, raw] of Object.entries(filters)) {
        if (!raw) continue
        const sortKeyFilter = key as SortKey
        let value: string | number | null
        switch (sortKeyFilter) {
          case 'symbol':
            value = row.symbol
            break
          case 'entryDate':
            value = formatDate(row.entryDate)
            break
          case 'exitDate':
            value = formatDate(row.exitDate)
            break
          case 'currentPrice':
            value = row.currentPrice
            break
          case 'profit':
            value = row.profit
            break
          default:
            value = row[sortKeyFilter]
        }
        if (!matchesFilter(raw, value)) return false
      }
      return true
    })
  }, [rows, filters])

  // Ordinamento
  const sorted = useMemo(() => {
    if (!sortKey) return filtered
    const dir = sortDir === 'asc' ? 1 : -1
    const valueOf = (row: TradeRow): string | number => {
      switch (sortKey) {
        case 'symbol':
          return row.symbol
        case 'entryDate':
          return row.entryDate ? Date.parse(row.entryDate) : Number.NEGATIVE_INFINITY
        case 'exitDate':
          return row.exitDate ? Date.parse(row.exitDate) : Number.NEGATIVE_INFINITY
        case 'currentPrice':
          return row.currentPrice ?? Number.NEGATIVE_INFINITY
        case 'profit':
          return row.profit ?? Number.NEGATIVE_INFINITY
        default:
          return row[sortKey] ?? Number.NEGATIVE_INFINITY
      }
    }
    return [...filtered].sort((a, b) => {
      const va = valueOf(a)
      const vb = valueOf(b)
      if (typeof va === 'string' && typeof vb === 'string') {
        return va.localeCompare(vb) * dir
      }
      return ((va as number) - (vb as number)) * dir
    })
  }, [filtered, sortKey, sortDir])

  function openNewForm() {
    setEditing(null)
    setFormOpen(true)
  }

  async function handleDelete(id: number) {
    setSaveError('')
    try {
      const res = await fetch(`/api/trades/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('request failed')
      setTrades((prev) => prev.filter((trade) => trade.id !== id))
    } catch {
      setSaveError('Impossibile eliminare l’operazione. Riprova.')
    }
  }

  function toggleSort(key: SortKey) {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      persistSort(key, 'asc')
    } else if (sortDir === 'asc') {
      setSortDir('desc')
      persistSort(key, 'desc')
    } else {
      setSortKey(null)
      setSortDir('asc')
      persistSort(null, 'asc')
    }
  }

  const NUMERIC_COLUMNS: { key: SortKey; label: string }[] = [
    { key: 'capital', label: 'Capitale' },
    { key: 'limitPrice', label: 'Ordine limite' },
    { key: 'entryDate', label: 'Data ingresso' },
    { key: 'entryPrice', label: 'Prezzo ingresso' },
    { key: 'exitDate', label: 'Data uscita' },
    { key: 'exitPrice', label: 'Prezzo uscita' },
    { key: 'stopLossPrice', label: 'Stop loss' },
    { key: 'takeProfitPrice', label: 'Take profit' },
    { key: 'currentPrice', label: 'Prezzo attuale' },
    { key: 'profit', label: 'Guadagno' },
  ]

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>Investimenti</h1>
          <p className="date">Le tue operazioni — guadagni e perdite</p>
        </div>
        <div className="topbar-right">
          <button onClick={() => setRefreshTick((tick) => tick + 1)}>Aggiorna</button>
          <button onClick={openNewForm}>+ Nuova operazione</button>
        </div>
      </header>

      <section className="grid">
        {status === 'error' && (
          <p className="error" role="alert">
            Impossibile caricare le operazioni dal server. Ricarica la pagina per riprovare.
          </p>
        )}
        {saveError && (
          <p className="error" role="alert">
            {saveError}
          </p>
        )}

        {formOpen && (
          <article className="card">
            <h2>{editing === null ? 'Nuova operazione' : `Modifica operazione #${editing}`}</h2>
            <TradeForm
              key={editing ?? 'new'}
              trade={editing === null ? null : (trades.find((item) => item.id === editing) ?? null)}
              onSaved={() => {
                setFormOpen(false)
                setRefreshTick((tick) => tick + 1)
              }}
              onCancel={() => setFormOpen(false)}
            />
          </article>
        )}

        <article className="card">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    <button
                      className={`th-sort ${sortKey === 'symbol' ? 'sorted' : ''}`}
                      onClick={() => toggleSort('symbol')}
                      title="Ordina per simbolo"
                    >
                      Simbolo
                      <span className="sort-arrow" aria-hidden="true">
                        {sortKey === 'symbol' ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                      </span>
                    </button>
                  </th>
                  {NUMERIC_COLUMNS.map(({ key, label }) => (
                    <th key={key} className="num">
                      <button
                        className={`th-sort ${sortKey === key ? 'sorted' : ''}`}
                        onClick={() => toggleSort(key)}
                        title={`Ordina per ${label}`}
                      >
                        {label}
                        <span className="sort-arrow" aria-hidden="true">
                          {sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </span>
                      </button>
                    </th>
                  ))}
                  <th aria-label="Azioni" />
                </tr>
                <tr className="filter-row">
                  <th>
                    <input
                      value={filters.symbol ?? ''}
                      onChange={(event) =>
                        setFilters({ ...filters, symbol: event.target.value })
                      }
                      placeholder="filtra…"
                      aria-label="Filtra per simbolo"
                    />
                  </th>
                  {NUMERIC_COLUMNS.map(({ key, label }) => (
                    <th key={key} className="num">
                      <input
                        value={filters[key] ?? ''}
                        onChange={(event) => setFilters({ ...filters, [key]: event.target.value })}
                        placeholder={
                          key === 'entryDate' || key === 'exitDate'
                            ? 'es. 01/2025'
                            : 'es. >100 o 10-20'
                        }
                        aria-label={`Filtra per ${label}`}
                      />
                    </th>
                  ))}
                  <th aria-label="Azioni" />
                </tr>
              </thead>
              <tbody>
                {sorted.length === 0 && (
                  <tr>
                    <td colSpan={13} className="empty-row">
                      {status === 'loading'
                        ? 'Caricamento…'
                        : 'Nessuna operazione. Usa "Nuova operazione" per aggiungerne una.'}
                    </td>
                  </tr>
                )}
                {sorted.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <button
                        className="link-symbol"
                        title={`Apri il dettaglio di ${row.symbol}`}
                        onClick={() => onOpenTrade?.(row.id)}
                      >
                        <span className="symbol">{row.symbol}</span>
                      </button>
                      {row.closed && <span className="closed-tag">chiusa</span>}
                    </td>
                    <td className="num">{row.capital !== null ? formatNumber(row.capital) : '—'}</td>
                    <td className="num">
                      {row.limitPrice !== null ? formatNumber(row.limitPrice) : '—'}
                    </td>
                    <td className="num">{formatDate(row.entryDate)}</td>
                    <td className="num">
                      {row.entryPrice !== null ? formatNumber(row.entryPrice) : '—'}
                    </td>
                    <td className="num">{formatDate(row.exitDate)}</td>
                    <td className="num">
                      {row.exitPrice !== null ? formatNumber(row.exitPrice) : '—'}
                    </td>
                    <td className="num">
                      {row.stopLossPrice !== null ? formatNumber(row.stopLossPrice) : '—'}
                    </td>
                    <td className="num">
                      {row.takeProfitPrice !== null ? formatNumber(row.takeProfitPrice) : '—'}
                    </td>
                    <td className="num">
                      {row.currentPrice !== null
                        ? `${formatNumber(row.currentPrice)}${row.currency ? ` ${row.currency}` : ''}`
                        : '—'}
                    </td>
                    <td
                      className={`num ${row.profit !== null ? (row.profit >= 0 ? 'value-pos' : 'value-neg') : ''}`}
                      title={
                        row.profitPct !== null
                          ? `${row.closed ? 'Chiusa' : 'Aperta'}: ${formatSigned(row.profitPct)}%`
                          : undefined
                      }
                    >
                      {row.profit !== null ? formatSigned(row.profit) : '—'}
                      {row.profitPct !== null && (
                        <span className="profit-pct"> ({formatSigned(row.profitPct)}%)</span>
                      )}
                    </td>
                    <td className="num">
                      <button
                        className="link-symbol"
                        onClick={() => {
                          setEditing(row.id)
                          setFormOpen(true)
                        }}
                        aria-label={`Modifica ${row.symbol}`}
                      >
                        Modifica
                      </button>
                      <button
                        className="link-remove"
                        onClick={() => handleDelete(row.id)}
                        aria-label={`Elimina ${row.symbol}`}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="demo-note">
            Guadagno/perdita: per le posizioni aperte usa il prezzo attuale (Yahoo Finance),
            per quelle chiuse il prezzo di uscita; in entrambi i casi rapportato al capitale
            investito rispetto al prezzo di ingresso. Filtri numerici: <code>&gt;100</code>,{' '}
            <code>&lt;50</code>, <code>10-20</code>; per le date filtra sul testo (es. <code>01/2025</code>).
          </p>
        </article>
      </section>
    </div>
  )
}
