import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'

const MARKETS_KEY = 'my-dashboard-markets'

export interface MarketItem {
  name: string
  price: number
  change: number
}

const DEFAULT_MARKETS: MarketItem[] = [
  { name: 'Bitcoin', price: 97450, change: 2.41 },
  { name: 'Ethereum', price: 3412, change: 1.87 },
  { name: 'Oro (XAU)', price: 2650, change: 0.32 },
  { name: 'S&P 500', price: 5920, change: -0.45 },
  { name: 'EUR/USD', price: 1.085, change: -0.21 },
]

function loadMarkets(): MarketItem[] {
  const raw = localStorage.getItem(MARKETS_KEY)
  if (!raw) return DEFAULT_MARKETS
  try {
    const parsed = JSON.parse(raw) as MarketItem[]
    return Array.isArray(parsed) ? parsed : DEFAULT_MARKETS
  } catch {
    return DEFAULT_MARKETS
  }
}

const priceFormat = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: 'EUR',
})

export function Markets() {
  const [items, setItems] = useState<MarketItem[]>(loadMarkets)
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [change, setChange] = useState('')

  useEffect(() => {
    localStorage.setItem(MARKETS_KEY, JSON.stringify(items))
  }, [items])

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsedPrice = Number(price.replace(',', '.'))
    const parsedChange = Number(change.replace(',', '.'))
    if (!name.trim() || Number.isNaN(parsedPrice) || Number.isNaN(parsedChange)) return
    setItems([...items, { name: name.trim(), price: parsedPrice, change: parsedChange }])
    setName('')
    setPrice('')
    setChange('')
  }

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>Mercati</h1>
          <p className="date">La tua watchlist personale</p>
        </div>
      </header>

      <section className="grid">
        <article className="card">
          <h2>Watchlist</h2>
          <p className="demo-note">Dati dimostrativi — il collegamento a prezzi live arriverà in una prossima versione.</p>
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
              {items.map((item, index) => (
                <tr key={`${item.name}-${index}`}>
                  <td>{item.name}</td>
                  <td className="num">{priceFormat.format(item.price)}</td>
                  <td className={`num ${item.change >= 0 ? 'change-up' : 'change-down'}`}>
                    {item.change >= 0 ? '▲' : '▼'} {Math.abs(item.change).toFixed(2)}%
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
              ))}
            </tbody>
          </table>
          <form className="add-link" onSubmit={handleSubmit}>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Nome (es. Nasdaq)"
              aria-label="Nome dello strumento"
            />
            <input
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              placeholder="Prezzo"
              aria-label="Prezzo"
              inputMode="decimal"
            />
            <input
              value={change}
              onChange={(event) => setChange(event.target.value)}
              placeholder="Var. %"
              aria-label="Variazione percentuale"
              inputMode="decimal"
            />
            <button type="submit" disabled={!name.trim() || price === '' || change === ''}>
              Aggiungi
            </button>
          </form>
        </article>
      </section>
    </div>
  )
}
