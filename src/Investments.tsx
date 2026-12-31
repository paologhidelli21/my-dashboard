import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'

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

interface Trade {
  id: number
  symbol: string
  capital: number | null
  entryDate: string | null
  entryPrice: number | null
  exitDate: string | null
  exitPrice: number | null
  limitPrice: number | null
  stopLossPrice: number | null
  takeProfitPrice: number | null
}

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

interface FormState {
  id: number | null
  symbol: string
  capital: string
  limitPrice: string
  entryDate: string
  entryPrice: string
  exitDate: string
  exitPrice: string
  stopLossPrice: string
  takeProfitPrice: string
}

const EMPTY_FORM: FormState = {
  id: null,
  symbol: '',
  capital: '',
  limitPrice: '',
  entryDate: '',
  entryPrice: '',
  exitDate: '',
  exitPrice: '',
  stopLossPrice: '',
  takeProfitPrice: '',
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

function toNumberInput(value: number | null): string {
  return value === null ? '' : String(value)
}

function toDateInput(value: string | null): string {
  if (!value) return ''
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) return ''
  return new Date(parsed).toISOString().slice(0, 10)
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

export function Investments() {
  const [trades, setTrades] = useState<Trade[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [saveError, setSaveError] = useState('')
  const [formError, setFormError] = useState('')
  const [form, setForm] = useState<FormState | null>(null)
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

  function openNewForm() {
    setFormError('')
    setForm({ ...EMPTY_FORM })
  }

  function openEditForm(row: TradeRow) {
    setFormError('')
    setForm({
      id: row.id,
      symbol: row.symbol,
      capital: toNumberInput(row.capital),
      limitPrice: toNumberInput(row.limitPrice),
      entryDate: toDateInput(row.entryDate),
      entryPrice: toNumberInput(row.entryPrice),
      exitDate: toDateInput(row.exitDate),
      exitPrice: toNumberInput(row.exitPrice),
      stopLossPrice: toNumberInput(row.stopLossPrice),
      takeProfitPrice: toNumberInput(row.takeProfitPrice),
    })
  }

  async function handleDelete(id: number) {
    setSaveError('')
    try {
      const res = await fetch(`/api/trades/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error('request failed')
      setTrades((prev) => prev.filter((trade) => trade.id !== id))
    } catch {
      setSaveError('Impossibile eliminare l\u2019operazione. Riprova.')
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    setFormError('')
    if (!form.symbol.trim()) {
      setFormError('Inserisci il simbolo (es. AAPL).')
      return
    }
    const numberFields: [
      'capital' | 'limitPrice' | 'entryPrice' | 'exitPrice' | 'stopLossPrice' | 'takeProfitPrice',
      string,
    ][] = [
      ['capital', 'Capitale investito'],
      ['limitPrice', 'Prezzo ordine limite'],
      ['entryPrice', 'Prezzo di ingresso'],
      ['exitPrice', 'Prezzo di uscita'],
      ['stopLossPrice', 'Stop loss'],
      ['takeProfitPrice', 'Take profit'],
    ]
    const payload: Record<string, unknown> = { symbol: form.symbol.trim().toUpperCase() }
    for (const [field, label] of numberFields) {
      const raw = form[field].trim()
      if (raw === '') {
        payload[field] = null
        continue
      }
      const parsed = Number(raw.replace(',', '.'))
      if (!Number.isFinite(parsed)) {
        setFormError(`${label}: inserisci un numero valido.`)
        return
      }
      payload[field] = parsed
    }
    for (const field of ['entryDate', 'exitDate'] as const) {
      const raw = form[field]
      payload[field] = raw === '' ? null : raw
      if (raw !== '' && Number.isNaN(Date.parse(raw))) {
        setFormError('Inserisci una data valida.')
        return
      }
    }
    try {
      const isNew = form.id === null
      const res = await fetch(isNew ? '/api/trades' : `/api/trades/${form.id}`, {
        method: isNew ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) throw new Error('request failed')
      setForm(null)
      setRefreshTick((tick) => tick + 1)
    } catch {
      setFormError('Salvataggio non riuscito. Riprova.')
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

        {form && (
          <article className="card">
            <h2>{form.id === null ? 'Nuova operazione' : `Modifica operazione #${form.id}`}</h2>
            {formError && (
              <p className="error" role="alert">
                {formError}
              </p>
            )}
            <form className="trade-form" onSubmit={handleSubmit}>
              <label>
                Simbolo
                <input
                  value={form.symbol}
                  onChange={(event) => setForm({ ...form, symbol: event.target.value })}
                  placeholder="es. AAPL"
                  aria-label="Simbolo"
                />
              </label>
              <label>
                Capitale investito
                <input
                  value={form.capital}
                  onChange={(event) => setForm({ ...form, capital: event.target.value })}
                  inputMode="decimal"
                  placeholder="es. 5000"
                  aria-label="Capitale investito"
                />
              </label>
              <label>
                Prezzo ordine limite
                <input
                  value={form.limitPrice}
                  onChange={(event) => setForm({ ...form, limitPrice: event.target.value })}
                  inputMode="decimal"
                  aria-label="Prezzo ordine limite"
                />
              </label>
              <label>
                Data ingresso
                <input
                  type="date"
                  value={form.entryDate}
                  onChange={(event) => setForm({ ...form, entryDate: event.target.value })}
                  aria-label="Data ingresso"
                />
              </label>
              <label>
                Prezzo di ingresso
                <input
                  value={form.entryPrice}
                  onChange={(event) => setForm({ ...form, entryPrice: event.target.value })}
                  inputMode="decimal"
                  aria-label="Prezzo di ingresso"
                />
              </label>
              <label>
                Data uscita
                <input
                  type="date"
                  value={form.exitDate}
                  onChange={(event) => setForm({ ...form, exitDate: event.target.value })}
                  aria-label="Data uscita"
                />
              </label>
              <label>
                Prezzo di uscita
                <input
                  value={form.exitPrice}
                  onChange={(event) => setForm({ ...form, exitPrice: event.target.value })}
                  inputMode="decimal"
                  aria-label="Prezzo di uscita"
                />
              </label>
              <label>
                Stop loss
                <input
                  value={form.stopLossPrice}
                  onChange={(event) => setForm({ ...form, stopLossPrice: event.target.value })}
                  inputMode="decimal"
                  aria-label="Stop loss"
                />
              </label>
              <label>
                Take profit
                <input
                  value={form.takeProfitPrice}
                  onChange={(event) => setForm({ ...form, takeProfitPrice: event.target.value })}
                  inputMode="decimal"
                  aria-label="Take profit"
                />
              </label>
              <div className="trade-form-actions">
                <button type="submit">Salva</button>
                <button type="button" onClick={() => setForm(null)}>
                  Annulla
                </button>
              </div>
            </form>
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
                      <span className="symbol">{row.symbol}</span>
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
                        onClick={() => openEditForm(row)}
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
