import { useState } from 'react'
import type { FormEvent } from 'react'

export interface Trade {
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

function toNumberInput(value: number | null): string {
  return value === null ? '' : String(value)
}

function toDateInput(value: string | null): string {
  if (!value) return ''
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) return ''
  return new Date(parsed).toISOString().slice(0, 10)
}

function emptyForm(): FormState {
  return {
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
}

function formFromTrade(trade: Trade): FormState {
  return {
    id: trade.id,
    symbol: trade.symbol,
    capital: toNumberInput(trade.capital),
    limitPrice: toNumberInput(trade.limitPrice),
    entryDate: toDateInput(trade.entryDate),
    entryPrice: toNumberInput(trade.entryPrice),
    exitDate: toDateInput(trade.exitDate),
    exitPrice: toNumberInput(trade.exitPrice),
    stopLossPrice: toNumberInput(trade.stopLossPrice),
    takeProfitPrice: toNumberInput(trade.takeProfitPrice),
  }
}

interface TradeFormProps {
  /** null = nuova operazione */
  trade: Trade | null
  onSaved: () => void
  onCancel: () => void
}

export function TradeForm({ trade, onSaved, onCancel }: TradeFormProps) {
  const [form, setForm] = useState<FormState>(() =>
    trade === null ? emptyForm() : formFromTrade(trade),
  )
  const [error, setError] = useState('')

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setError('')
    if (!form.symbol.trim()) {
      setError('Inserisci il simbolo (es. AAPL).')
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
        setError(`${label}: inserisci un numero valido.`)
        return
      }
      payload[field] = parsed
    }
    for (const field of ['entryDate', 'exitDate'] as const) {
      const raw = form[field]
      payload[field] = raw === '' ? null : raw
      if (raw !== '' && Number.isNaN(Date.parse(raw))) {
        setError('Inserisci una data valida.')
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
      onSaved()
    } catch {
      setError('Salvataggio non riuscito. Riprova.')
    }
  }

  return (
    <form className="trade-form" onSubmit={handleSubmit}>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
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
        <button type="button" onClick={onCancel}>
          Annulla
        </button>
      </div>
    </form>
  )
}
