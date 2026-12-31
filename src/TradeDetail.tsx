import { useEffect, useMemo, useState } from 'react'
import { Chart } from './Chart'
import type { ChartTradeLevels } from './Chart'
import { TradeForm } from './TradeForm'
import type { Trade } from './TradeForm'

interface TradeDetailProps {
  tradeId: number
  onBack: () => void
}

export function TradeDetail({ tradeId, onBack }: TradeDetailProps) {
  const [trade, setTrade] = useState<Trade | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading')
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    fetch('/api/trades')
      .then((res) => {
        if (!res.ok) throw new Error('request failed')
        return res.json() as Promise<{ trades?: Trade[] }>
      })
      .then((body) => {
        if (cancelled) return
        const found = (body.trades ?? []).find((item) => item.id === tradeId) ?? null
        setTrade(found)
        setStatus(found ? 'ready' : 'missing')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [tradeId, reloadTick])

  // Livelli passati al grafico: riferimento stabile per evitare rebuild inutili
  const levels = useMemo<ChartTradeLevels | null>(
    () =>
      trade
        ? {
            limitPrice: trade.limitPrice,
            entryPrice: trade.entryPrice,
            exitPrice: trade.exitPrice,
            stopLossPrice: trade.stopLossPrice,
            takeProfitPrice: trade.takeProfitPrice,
            entryDate: trade.entryDate,
            exitDate: trade.exitDate,
          }
        : null,
    [trade],
  )

  return (
    <div className="dashboard">
      <header className="topbar">
        <div>
          <h1>
            Operazione — <span className="symbol">{trade?.symbol ?? '…'}</span>
          </h1>
          <p className="date">Dettaglio, modifica e grafico dell&apos;investimento</p>
        </div>
        <div className="topbar-right">
          <button onClick={onBack}>← Torna a Investimenti</button>
        </div>
      </header>

      <section className="grid">
        {status === 'error' && (
          <p className="error" role="alert">
            Impossibile caricare l&apos;operazione. Ricarica la pagina per riprovare.
          </p>
        )}
        {status === 'missing' && (
          <p className="error" role="alert">
            Operazione non trovata: potrebbe essere stata eliminata.
          </p>
        )}

        {trade && (
          <>
            <article className="card">
              <h2>Modifica operazione</h2>
              <TradeForm
                key={trade.id}
                trade={trade}
                onSaved={() => setReloadTick((tick) => tick + 1)}
                onCancel={() => setReloadTick((tick) => tick + 1)}
              />
            </article>

            <Chart symbol={trade.symbol} trade={levels} hideToolbar />
          </>
        )}
      </section>
    </div>
  )
}
