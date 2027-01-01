import { useEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
} from 'lightweight-charts'
import type { IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts'
import { donchian, ema, macd } from '../shared/indicators'
import { fitGarch } from '../shared/garch'
import { tradeOrderStatus } from './orderIcons'

const INDICATORS_KEY = 'my-dashboard-chart-indicators-v1'
const DISPLAY_DAYS = 365 // mostra l'ultimo anno (i dati restano 2 anni per Donchian 360)

export interface ChartIndicatorState {
  ema50: boolean
  ema200: boolean
  dcUpper5: boolean
  dcUpper10: boolean
  dcUpper180: boolean
  dcUpper360: boolean
  dcLower5: boolean
  dcLower10: boolean
  dcLower180: boolean
  dcLower360: boolean
  volume: boolean
  macd: boolean
  garch: boolean
}

const DEFAULT_INDICATORS: ChartIndicatorState = {
  ema50: true,
  ema200: true,
  dcUpper5: true,
  dcUpper10: true,
  dcUpper180: false,
  dcUpper360: false,
  dcLower5: true,
  dcLower10: true,
  dcLower180: false,
  dcLower360: false,
  volume: true,
  macd: true,
  garch: true,
}

function loadIndicators(): ChartIndicatorState {
  try {
    const raw = localStorage.getItem(INDICATORS_KEY)
    if (!raw) return DEFAULT_INDICATORS
    return { ...DEFAULT_INDICATORS, ...(JSON.parse(raw) as Partial<ChartIndicatorState>) }
  } catch {
    return DEFAULT_INDICATORS
  }
}

interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

// Analisi AI per il titolo selezionato: la più recente salvata su database
type SymbolAnalysisState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'unconfigured' }
  | { status: 'error' }
  | { status: 'ready'; content: string; model: string; dataDate: string; createdAt: string }

type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; candles: Candle[] }

interface SeriesRefs {
  ema50?: ISeriesApi<'Line'>
  ema200?: ISeriesApi<'Line'>
  dcUpper5?: ISeriesApi<'Line'>
  dcUpper10?: ISeriesApi<'Line'>
  dcUpper180?: ISeriesApi<'Line'>
  dcUpper360?: ISeriesApi<'Line'>
  dcLower5?: ISeriesApi<'Line'>
  dcLower10?: ISeriesApi<'Line'>
  dcLower180?: ISeriesApi<'Line'>
  dcLower360?: ISeriesApi<'Line'>
  volume?: ISeriesApi<'Histogram'>
  garchHist?: ISeriesApi<'Line'>
  garchForecast?: ISeriesApi<'Line'>
  garchBandUpper?: ISeriesApi<'Line'>
  garchBandLower?: ISeriesApi<'Line'>
  macdLine?: ISeriesApi<'Line'>
  signalLine?: ISeriesApi<'Line'>
  histogram?: ISeriesApi<'Histogram'>
}

const DONCHIAN_COLORS = {
  5: { up: '#2ecc71', down: '#ff6b6b' },
  10: { up: '#7dcea0', down: '#ff9e9e' },
  180: { up: '#48c9b0', down: '#e59866' },
  360: { up: '#1a8a72', down: '#b9770e' },
}

function toLineData(candles: Candle[], values: (number | null)[]) {
  const out: { time: UTCTimestamp; value: number }[] = []
  for (let i = 0; i < candles.length; i++) {
    const v = values[i]
    if (v !== null) out.push({ time: candles[i].time as UTCTimestamp, value: v })
  }
  return out
}

/** Livelli dell'operazione da disegnare sul grafico (pagina dettaglio investimento) */
export interface ChartTradeLevels {
  limitPrice: number | null
  entryPrice: number | null
  exitPrice: number | null
  stopLossPrice: number | null
  takeProfitPrice: number | null
  entryDate: string | null
  exitDate: string | null
}

export interface ChartProps {
  symbol: string
  onSymbolChange?: (symbol: string) => void
  /** Livelli dell'operazione: linee orizzontali sui prezzi e verticali su ingresso/uscita */
  trade?: ChartTradeLevels | null
  /** Nasconde la barra con il selettore del titolo (pagina dettaglio investimento) */
  hideToolbar?: boolean
}

export function Chart({ symbol, onSymbolChange, trade, hideToolbar }: ChartProps) {
  const [watchlist, setWatchlist] = useState<
    { name: string; symbol: string; orderStatus?: 'ordine' | 'aperto' | 'nessuno' }[]
  >([])
  const [state, setState] = useState<LoadState>({ status: 'idle' })
  const [indicators, setIndicators] = useState<ChartIndicatorState>(loadIndicators)
  const [reloadTick, setReloadTick] = useState(0)
  const [analysis, setAnalysis] = useState<SymbolAnalysisState>({ status: 'idle' })
  const [trades, setTrades] = useState<{ symbol: string; limitPrice: number | null; entryDate: string | null; exitDate: string | null }[]>([])

  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<SeriesRefs>({})

  useEffect(() => {
    fetch('/api/markets/watchlist')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('failed'))))
      .then((body: {
        watchlist?: { name: string; symbol: string; orderStatus?: 'ordine' | 'aperto' | 'nessuno' }[]
      }) => {
        if (Array.isArray(body.watchlist)) setWatchlist(body.watchlist)
      })
      .catch(() => undefined)
    fetch('/api/trades')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('failed'))))
      .then((body: { trades?: typeof trades }) => {
        if (Array.isArray(body.trades)) setTrades(body.trades)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!symbol) {
      setState({ status: 'idle' })
      return
    }
    let cancelled = false
    setState({ status: 'loading' })
    fetch(`/api/markets/candles/${encodeURIComponent(symbol)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('failed')
        const body = (await res.json()) as { candles?: Candle[] }
        if (!Array.isArray(body.candles) || body.candles.length === 0) {
          throw new Error('empty')
        }
        return body.candles
      })
      .then((candles) => {
        if (!cancelled) setState({ status: 'ready', candles })
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [symbol, reloadTick])

  // Stima GARCH(1,1) e previsione di volatilità (30 giorni) sulle candele caricate
  const garchInfo = useMemo(
    () => (state.status === 'ready' ? fitGarch(state.candles.map((c) => c.close)) : null),
    [state],
  )

  // Costruisce il grafico quando cambiano i dati (simbolo) o l'insieme di indicatori visibili
  useEffect(() => {
    if (state.status !== 'ready') return
    const container = containerRef.current
    if (!container) return

    const candles = state.candles
    const cutoff = candles[candles.length - 1].time - DISPLAY_DAYS * 24 * 60 * 60
    const view = candles.filter((c) => c.time >= cutoff)

    const closes = candles.map((c) => c.close)
    const highs = candles.map((c) => c.high)
    const lows = candles.map((c) => c.low)

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { color: '#11151f' },
        textColor: '#c6cddd',
        panes: { separatorColor: '#2a3242', separatorHoverColor: '#3a4458' },
      },
      grid: {
        vertLines: { color: '#1c2230' },
        horzLines: { color: '#1c2230' },
      },
      crosshair: { mode: 1 },
      timeScale: { borderColor: '#2a3242', timeVisible: false },
      rightPriceScale: { borderColor: '#2a3242' },
    })
    chartRef.current = chart
    const refs: SeriesRefs = {}

    // Pannello 0: candele + overlay
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#26a69a',
      downColor: '#ef5350',
      borderVisible: false,
      wickUpColor: '#26a69a',
      wickDownColor: '#ef5350',
    })
    candleSeries.setData(
      view.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    )

    // Livelli dell'operazione: linee orizzontali ai prezzi chiave
    if (trade) {
      const levels: {
        price: number | null
        color: string
        title: string
        style: LineStyle
      }[] = [
        { price: trade.limitPrice, color: '#8b93a7', title: 'Limite', style: LineStyle.Dashed },
        { price: trade.entryPrice, color: '#4aa3ff', title: 'Ingresso', style: LineStyle.Solid },
        { price: trade.exitPrice, color: '#f5a623', title: 'Uscita', style: LineStyle.Solid },
        { price: trade.stopLossPrice, color: '#ff6b6b', title: 'SL', style: LineStyle.Dashed },
        { price: trade.takeProfitPrice, color: '#2ecc71', title: 'TP', style: LineStyle.Dashed },
      ]
      for (const level of levels) {
        if (level.price === null || level.price === undefined) continue
        candleSeries.createPriceLine({
          price: level.price,
          color: level.color,
          lineWidth: 1,
          lineStyle: level.style,
          axisLabelVisible: true,
          title: level.title,
        })
      }

      // Linee verticali nei giorni di ingresso e uscita (segmento sul range
      // alto/basso della candela del giorno; saltate se la data non è in borsa)
      const verticalLines: { iso: string | null; color: string }[] = [
        { iso: trade.entryDate, color: '#4aa3ff' },
        { iso: trade.exitDate, color: '#f5a623' },
      ]
      for (const line of verticalLines) {
        if (!line.iso) continue
        const target = Math.floor(Date.parse(line.iso) / 1000)
        if (Number.isNaN(target)) continue
        const candle = candles.find((c) => c.time >= target)
        if (!candle) continue
        const vertical = chart.addSeries(
          LineSeries,
          {
            color: line.color,
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          0,
        )
        vertical.setData([
          { time: candle.time as UTCTimestamp, value: candle.low * 0.997 },
          { time: candle.time as UTCTimestamp, value: candle.high * 1.003 },
        ])
      }
    }

    function addLine(values: (number | null)[], color: string, paneIndex = 0, dashed = false) {
      const series = chart.addSeries(
        LineSeries,
        {
          color,
          lineWidth: 2,
          lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        paneIndex,
      )
      series.setData(toLineData(candles, values))
      return series
    }

    refs.ema50 = addLine(ema(closes, 50), '#f5a623')
    refs.ema200 = addLine(ema(closes, 200), '#4aa3ff')

    const periods = [5, 10, 180, 360] as const
    for (const period of periods) {
      const channel = donchian(highs, lows, period)
      const colors = DONCHIAN_COLORS[period]
      refs[`dcUpper${period}`] = addLine(channel.upper, colors.up, 0, period >= 180)
      refs[`dcLower${period}`] = addLine(channel.lower, colors.down, 0, period >= 180)
    }

    // Pannello 1: volume
    const volumeSeries = chart.addSeries(HistogramSeries, { priceScaleId: 'volume' }, 1)
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.2, bottom: 0 } })
    volumeSeries.setData(
      view.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(38,166,154,0.55)' : 'rgba(239,83,80,0.55)',
      })),
    )
    refs.volume = volumeSeries

    // Pannello 2: MACD (21, 34, 9) — linee e istogramma nella stessa scala dedicata
    const macdResult = macd(closes, 21, 34, 9)
    refs.macdLine = addLine(macdResult.macdLine, '#f5a623', 2)
    refs.signalLine = addLine(macdResult.signalLine, '#4aa3ff', 2)
    const histSeries = chart.addSeries(HistogramSeries, {}, 2)
    histSeries.setData(
      toLineData(candles, macdResult.histogram).map((d) => ({
        ...d,
        color: d.value >= 0 ? 'rgba(38,166,154,0.6)' : 'rgba(239,83,80,0.6)',
      })),
    )
    refs.histogram = histSeries

    // Pannello 3: volatilità GARCH(1,1) storica + previsione a 30 giorni (tratteggiata)
    if (garchInfo) {
      const lastVol = garchInfo.hist[garchInfo.hist.length - 1] ?? garchInfo.forecast[0].volAnnual
      refs.garchHist = addLine(garchInfo.hist, '#b58cff', 3)
      const forecastSeries = chart.addSeries(
        LineSeries,
        {
          color: '#b58cff',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        },
        3,
      )
      // Proietta le date dei prossimi giorni di borsa (salta sabato e domenica)
      let nextTime = candles[candles.length - 1].time
      const forecastData = [
        { time: nextTime as UTCTimestamp, value: lastVol },
        ...garchInfo.forecast.map((f) => {
          do {
            nextTime += 24 * 60 * 60
          } while (
            new Date(nextTime * 1000).getUTCDay() === 0 ||
            new Date(nextTime * 1000).getUTCDay() === 6
          )
          return { time: nextTime as UTCTimestamp, value: f.volAnnual }
        }),
      ]
      forecastSeries.setData(forecastData)
      refs.garchForecast = forecastSeries

      // Cono di previsione al 95% sul grafico dei prezzi: partendo dall'ultima
      // chiusura, la deviazione standard cumulata dei rendimenti previsti dal
      // GARCH definisce il bordo superiore/inferiore (log-return ±1,96·σ_cum).
      const ANNUAL = Math.sqrt(252)
      const lastClose = candles[candles.length - 1].close
      let cumVar = 0
      let bandTime = candles[candles.length - 1].time
      const bandUpper: { time: UTCTimestamp; value: number }[] = [
        { time: bandTime as UTCTimestamp, value: lastClose },
      ]
      const bandLower: { time: UTCTimestamp; value: number }[] = [
        { time: bandTime as UTCTimestamp, value: lastClose },
      ]
      for (const f of garchInfo.forecast) {
        cumVar += (f.volAnnual / ANNUAL) ** 2
        const sigmaCumPct = Math.sqrt(cumVar)
        do {
          bandTime += 24 * 60 * 60
        } while (
          new Date(bandTime * 1000).getUTCDay() === 0 ||
          new Date(bandTime * 1000).getUTCDay() === 6
        )
        bandUpper.push({
          time: bandTime as UTCTimestamp,
          value: lastClose * Math.exp((1.96 * sigmaCumPct) / 100),
        })
        bandLower.push({
          time: bandTime as UTCTimestamp,
          value: lastClose * Math.exp((-1.96 * sigmaCumPct) / 100),
        })
      }
      const bandOptions = {
        color: 'rgba(181,140,255,0.75)',
        lineWidth: 1 as const,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      }
      const upperSeries = chart.addSeries(LineSeries, bandOptions, 0)
      upperSeries.setData(bandUpper)
      const lowerSeries = chart.addSeries(LineSeries, bandOptions, 0)
      lowerSeries.setData(bandLower)
      refs.garchBandUpper = upperSeries
      refs.garchBandLower = lowerSeries
    }

    const panes = chart.panes()
    if (panes[1]) panes[1].setHeight(90)
    if (panes[2]) panes[2].setHeight(120)
    if (panes[3]) panes[3].setHeight(90)
    chart.timeScale().fitContent()

    seriesRef.current = refs

    return () => {
      chart.remove()
      chartRef.current = null
      seriesRef.current = {}
    }
  }, [state, garchInfo, trade])

  // Aggiorna la visibilità delle serie senza ricostruire il grafico
  useEffect(() => {
    const refs = seriesRef.current
    for (const [key, series] of Object.entries(refs)) {
      if (!series) continue
      const indicatorKey =
        key === 'garchHist' ||
        key === 'garchForecast' ||
        key === 'garchBandUpper' ||
        key === 'garchBandLower'
          ? 'garch'
          : (key as keyof ChartIndicatorState)
      const visible = indicators[indicatorKey] ?? true
      series.applyOptions({ visible })
    }
  }, [indicators, state])

  function toggle(key: keyof ChartIndicatorState) {
    setIndicators((current) => {
      const next = { ...current, [key]: !current[key] }
      localStorage.setItem(INDICATORS_KEY, JSON.stringify(next))
      return next
    })
  }

  // Recupera l'ultima analisi salvata per il titolo (nessuna generazione automatica)
  async function loadLatestSymbolAnalysis(target: string) {
    setAnalysis({ status: 'loading' })
    try {
      const res = await fetch(`/api/markets/symbol-analysis/${encodeURIComponent(target)}`)
      if (!res.ok) throw new Error('request failed')
      const body = (await res.json()) as {
        analysis?: {
          symbol: string
          content: string
          model: string
          dataDate: string
          createdAt: string
        } | null
      }
      if (body.analysis && body.analysis.symbol === target && body.analysis.content) {
        setAnalysis({
          status: 'ready',
          content: body.analysis.content,
          model: body.analysis.model ?? '',
          dataDate: body.analysis.dataDate ?? '',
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
    if (!symbol) {
      setAnalysis({ status: 'idle' })
      return
    }
    loadLatestSymbolAnalysis(symbol)
  }, [symbol])

  // Genera una nuova analisi SOLO su richiesta esplicita e la salva su database
  async function generateSymbolAnalysis() {
    if (!symbol) return
    setAnalysis({ status: 'loading' })
    try {
      const res = await fetch(`/api/markets/symbol-analysis/${encodeURIComponent(symbol)}`, {
        method: 'POST',
      })
      if (res.status === 503) {
        setAnalysis({ status: 'unconfigured' })
        return
      }
      if (!res.ok) throw new Error('request failed')
      const body = (await res.json()) as {
        analysis?: { content: string; model: string; dataDate: string; createdAt: string }
      }
      if (!body.analysis?.content) throw new Error('invalid response')
      setAnalysis({
        status: 'ready',
        content: body.analysis.content,
        model: body.analysis.model ?? '',
        dataDate: body.analysis.dataDate ?? '',
        createdAt: body.analysis.createdAt ?? '',
      })
    } catch {
      setAnalysis({ status: 'error' })
    }
  }

  const sortedWatchlist = useMemo(
    () =>
      [...watchlist].sort((a, b) =>
        a.name.localeCompare(b.name, 'it', { sensitivity: 'base' }) ||
        a.symbol.localeCompare(b.symbol),
      ),
    [watchlist],
  )

  const currentName = useMemo(
    () => watchlist.find((item) => item.symbol === symbol)?.name ?? symbol,
    [watchlist, symbol],
  )

  // Valori recenti del titolo (prezzo, Donchian, istogramma MACD, EMA), sempre visibili
  const latestValues = useMemo(() => {
    if (state.status !== 'ready') return null
    const candles = state.candles
    const closes = candles.map((c) => c.close)
    const highs = candles.map((c) => c.high)
    const lows = candles.map((c) => c.low)
    const e50 = ema(closes, 50)
    const e200 = ema(closes, 200)
    const m = macd(closes, 21, 34, 9)
    const dc5 = donchian(highs, lows, 5)
    const dc180 = donchian(highs, lows, 180)
    const dc360 = donchian(highs, lows, 360)
    const lastOf = (arr: (number | null)[]): number | null => {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i] !== null) return arr[i]
      }
      return null
    }
    const ema50 = lastOf(e50)
    const ema200 = lastOf(e200)
    const macdValue = lastOf(m.histogram)
    return {
      price: candles[candles.length - 1].close,
      dc5Lower: lastOf(dc5.lower),
      dc180Upper: lastOf(dc180.upper),
      dc360Upper: lastOf(dc360.upper),
      macd: macdValue,
      diff:
        ema50 !== null && ema200 !== null ? ema50 - ema200 : null,
      date: candles[candles.length - 1].time,
    }
  }, [state])

  function formatSigned(value: number): string {
    const formatted = new Intl.NumberFormat('it-IT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(value))
    return `${value >= 0 ? '+' : '\u2212'}${formatted}`
  }

  function formatPrice(value: number): string {
    return new Intl.NumberFormat('it-IT', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value)
  }

  function renderCheckGroup(title: string, keys: { key: keyof ChartIndicatorState; label: string; color?: string }[]) {
    return (
      <div className="check-group">
        <h3>{title}</h3>
        {keys.map(({ key, label, color }) => (
          <label key={key} className="check-item">
            <input
              type="checkbox"
              checked={indicators[key]}
              onChange={() => toggle(key)}
            />
            <span className="check-swatch" style={color ? { background: color } : undefined} />
            <span className="check-label">{label}</span>
          </label>
        ))}
      </div>
    )
  }

  return (
    <div className="dashboard">
      {!hideToolbar && (
      <header className="topbar">
        <div>
          <h1>Grafico {currentName}</h1>
          <p className="date">Candele giornaliere — ultimo anno</p>
        </div>
        <div className="topbar-right">
          <select
            className="chart-select"
            value={symbol}
            onChange={(event) => onSymbolChange?.(event.target.value)}
            aria-label="Seleziona titolo"
          >
            {watchlist.length === 0 && <option value="">Nessun titolo</option>}
            {sortedWatchlist.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                {item.name} ({item.symbol})
              </option>
            ))}
          </select>
          <button onClick={() => setReloadTick((tick) => tick + 1)}>Aggiorna</button>
        </div>
      </header>
      )}

      {state.status === 'error' && (
        <p className="error" role="alert">
          Impossibile caricare i dati del grafico per {symbol}. Riprova con "Aggiorna".
        </p>
      )}

      {state.status === 'idle' && (
        <p className="demo-note">
          Seleziona un titolo dalla watchlist nella sezione Mercati, o dal menu qui sopra.
        </p>
      )}

      {latestValues && (
        <section className="chart-indicators recent-values">
          <div className="check-group">
            <h3>
              Valori recenti —{' '}
              {new Date(latestValues.date * 1000).toLocaleDateString('it-IT')}
            </h3>
            {(() => {
              const orderStatus = tradeOrderStatus(trades, symbol)
              if (!orderStatus.open && !orderStatus.limit) {
                return (
                  <div className="value-row">
                    <span className="check-label">nessuna operazione</span>
                  </div>
                )
              }
              return (
                <div className="value-row">
                  <span className="check-label">
                    {orderStatus.limit && <>🕐 ordine limite impostato</>}
                    {orderStatus.limit && orderStatus.open && ' · '}
                    {orderStatus.open && (
                      <span className="order-open">✓ posizione aperta</span>
                    )}
                  </span>
                </div>
              )
            })()}
            <div className="value-row">
              <span className="check-swatch" style={{ background: '#c6cddd' }} />
              <span className="check-label">
                Prezzo attuale: <strong>{formatPrice(latestValues.price)}</strong>
              </span>
            </div>
            {latestValues.dc5Lower !== null && (
              <div className="value-row">
                <span className="check-swatch" style={{ background: DONCHIAN_COLORS[5].down }} />
                <span className="check-label">
                  DC 5 inferiore: {formatPrice(latestValues.dc5Lower)}
                </span>
              </div>
            )}
            {latestValues.dc180Upper !== null && (
              <div className="value-row">
                <span className="check-swatch" style={{ background: DONCHIAN_COLORS[180].up }} />
                <span className="check-label">
                  DC 180 superiore: {formatPrice(latestValues.dc180Upper)}
                </span>
              </div>
            )}
            {latestValues.dc360Upper !== null && (
              <div className="value-row">
                <span className="check-swatch" style={{ background: DONCHIAN_COLORS[360].up }} />
                <span className="check-label">
                  DC 360 superiore: {formatPrice(latestValues.dc360Upper)}
                </span>
              </div>
            )}
            {garchInfo && (
              <div className="value-row">
                <span className="check-swatch" style={{ background: '#b58cff' }} />
                <span className="check-label">
                  Vol. GARCH attuale: {garchInfo.hist[garchInfo.hist.length - 1]?.toFixed(1)}% ann.
                </span>
              </div>
            )}
            {garchInfo && (
              <div className="value-row">
                <span className="check-swatch" style={{ background: '#b58cff' }} />
                <span className="check-label">
                  Previsione GARCH (30 gg): {garchInfo.forecast[29].volAnnual.toFixed(1)}% ann.
                </span>
              </div>
            )}
            {garchInfo && garchInfo.band30 && (
              <div className="value-row">
                <span className="check-swatch" style={{ background: '#b58cff' }} />
                <span className="check-label">
                  Intervallo 95% (30 gg): {formatPrice(garchInfo.band30.lower)} – {formatPrice(garchInfo.band30.upper)}
                </span>
              </div>
            )}
            {latestValues.macd !== null && (
              <div
                className={`value-row ${latestValues.macd >= 0 ? 'value-pos' : 'value-neg'}`}
              >
                Istogramma MACD: {formatSigned(latestValues.macd)}{' '}
                {latestValues.macd >= 0 ? '\u25b2 positivo' : '\u25bc negativo'}
              </div>
            )}
            {latestValues.diff !== null && (
              <div
                className={`value-row ${latestValues.diff >= 0 ? 'value-pos' : 'value-neg'}`}
              >
                EMA50−EMA200: {formatSigned(latestValues.diff)}{' '}
                {latestValues.diff >= 0 ? '\u25b2 positiva' : '\u25bc negativa'}
              </div>
            )}
          </div>
        </section>
      )}

      <div className="chart-indicators">
        {renderCheckGroup('Medie mobili', [
          { key: 'ema50', label: 'EMA 50', color: '#f5a623' },
          { key: 'ema200', label: 'EMA 200', color: '#4aa3ff' },
        ])}
        {renderCheckGroup('Donchian superiore', [
          { key: 'dcUpper5', label: 'DC 5', color: DONCHIAN_COLORS[5].up },
          { key: 'dcUpper10', label: 'DC 10', color: DONCHIAN_COLORS[10].up },
          { key: 'dcUpper180', label: 'DC 180', color: DONCHIAN_COLORS[180].up },
          { key: 'dcUpper360', label: 'DC 360', color: DONCHIAN_COLORS[360].up },
        ])}
        {renderCheckGroup('Donchian inferiore', [
          { key: 'dcLower5', label: 'DC 5', color: DONCHIAN_COLORS[5].down },
          { key: 'dcLower10', label: 'DC 10', color: DONCHIAN_COLORS[10].down },
          { key: 'dcLower180', label: 'DC 180', color: DONCHIAN_COLORS[180].down },
          { key: 'dcLower360', label: 'DC 360', color: DONCHIAN_COLORS[360].down },
        ])}
        {renderCheckGroup('Indicatori', [
          { key: 'volume', label: 'Volume' },
          { key: 'macd', label: 'MACD (21, 34, 9)' },
          { key: 'garch', label: 'Volatilità GARCH (1,1)' },
        ])}
      </div>

      <div className="chart-wrapper">
        {state.status === 'loading' && <p className="demo-note">Caricamento del grafico…</p>}
        <div ref={containerRef} className="chart-container" />
      </div>

      {symbol && (
        <article className="card analysis symbol-analysis">
          <div className="card-head">
            <div>
              <h2>Analisi di {currentName} (AI)</h2>
              {analysis.status === 'ready' && analysis.createdAt && (
                <p className="analysis-date">
                  Analisi creata il{' '}
                  {new Date(analysis.createdAt).toLocaleString('it-IT')}
                </p>
              )}
              {analysis.status === 'ready' && analysis.dataDate && (
                <p className="analysis-date">
                  Dati del{' '}
                  {new Date(`${analysis.dataDate}T00:00:00`).toLocaleDateString('it-IT')}{' '}
                  (fonte: Yahoo Finance)
                </p>
              )}
            </div>
            <button
              onClick={generateSymbolAnalysis}
              disabled={analysis.status === 'loading'}
            >
              {analysis.status === 'loading'
                ? 'Generazione…'
                : analysis.status === 'ready'
                  ? 'Rigenera'
                  : 'Genera analisi'}
            </button>
          </div>
          {analysis.status === 'loading' && (
            <p className="demo-note">Generazione dell'analisi in corso… (può richiedere un minuto)</p>
          )}
          {analysis.status === 'none' && (
            <p className="demo-note">
              Nessuna analisi salvata per {symbol}: premi "Genera analisi" per crearne una.
              Ogni analisi viene salvata su database con data di creazione e data dei dati.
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
                <Markdown remarkPlugins={[remarkGfm]}>{analysis.content}</Markdown>
              </div>
              <p className="generated-at">
                Generata il{' '}
                {new Date(analysis.createdAt).toLocaleString('it-IT')}
                {analysis.model ? ` con ${analysis.model}` : ''} — dati del{' '}
                {new Date(`${analysis.dataDate}T00:00:00`).toLocaleDateString('it-IT')} —
                salvata su database.
              </p>
            </>
          )}
          <p className="demo-note">
            Analisi informativa, non consulenza finanziaria personalizzata. Verifica prezzi e
            livelli sul grafico del tuo broker prima di operare.
          </p>
        </article>
      )}
    </div>
  )
}
