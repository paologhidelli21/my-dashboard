import { useEffect, useState } from 'react'
import { checkSession, logout } from './auth'
import { Login } from './Login'
import { Dashboard } from './Dashboard'
import { Markets } from './Markets'
import { Chart } from './Chart'
import { Investments } from './Investments'
import { TradeDetail } from './TradeDetail'
import { Sidebar } from './Sidebar'
import type { Page } from './Sidebar'

type AuthState = 'checking' | 'out' | 'in'

const PAGE_KEY = 'my-dashboard-page'
const CHART_SYMBOL_KEY = 'my-dashboard-chart-symbol'
const TRADE_ID_KEY = 'my-dashboard-trade-id'

function loadPage(): Page {
  const saved = localStorage.getItem(PAGE_KEY)
  if (saved === 'trade') {
    return localStorage.getItem(TRADE_ID_KEY) ? 'trade' : 'investments'
  }
  return saved === 'markets' || saved === 'chart' || saved === 'investments' ? saved : 'overview'
}

function loadTradeId(): number | null {
  const raw = localStorage.getItem(TRADE_ID_KEY)
  const parsed = raw === null ? Number.NaN : Number(raw)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function loadChartSymbol(): string {
  return localStorage.getItem(CHART_SYMBOL_KEY) ?? ''
}

export default function App() {
  const [authState, setAuthState] = useState<AuthState>('checking')
  const [page, setPage] = useState<Page>(loadPage)
  const [chartSymbol, setChartSymbol] = useState<string>(loadChartSymbol)
  const [tradeId, setTradeId] = useState<number | null>(loadTradeId)

  useEffect(() => {
    let cancelled = false
    checkSession().then((authenticated) => {
      if (!cancelled) setAuthState(authenticated ? 'in' : 'out')
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    localStorage.setItem(PAGE_KEY, page)
  }, [page])

  useEffect(() => {
    localStorage.setItem(CHART_SYMBOL_KEY, chartSymbol)
  }, [chartSymbol])

  useEffect(() => {
    if (tradeId !== null) localStorage.setItem(TRADE_ID_KEY, String(tradeId))
  }, [tradeId])

  async function handleLogout() {
    await logout()
    setAuthState('out')
  }

  if (authState === 'checking') {
    return (
      <main className="login-screen">
        <p className="subtitle">Caricamento…</p>
      </main>
    )
  }

  if (authState === 'out') {
    return <Login onSuccess={() => setAuthState('in')} />
  }

  return (
    <div className="app-shell">
      <Sidebar current={page} onNavigate={setPage} onLogout={handleLogout} />
      <main className="page-content">
        {page === 'overview' && <Dashboard />}
        {page === 'markets' && (
          <Markets
            onSelectSymbol={(symbol) => {
              setChartSymbol(symbol)
              setPage('chart')
            }}
          />
        )}
        {page === 'chart' && (
          <Chart symbol={chartSymbol} onSymbolChange={setChartSymbol} />
        )}
        {page === 'investments' && (
          <Investments
            onOpenTrade={(id) => {
              setTradeId(id)
              setPage('trade')
            }}
          />
        )}
        {page === 'trade' && tradeId !== null && (
          <TradeDetail tradeId={tradeId} onBack={() => setPage('investments')} />
        )}
      </main>
    </div>
  )
}
