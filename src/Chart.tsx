import { useEffect, useMemo, useRef, useState } from 'react'
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
} from 'lightweight-charts'
import type { IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts'
import { donchian, ema, macd } from '../shared/indicators'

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

export interface ChartProps {
  symbol: string
  onSymbolChange: (symbol: string) => void
}

export function Chart({ symbol, onSymbolChange }: ChartProps) {
  const [watchlist, setWatchlist] = useState<{ name: string; symbol: string }[]>([])
  const [state, setState] = useState<LoadState>({ status: 'idle' })
  const [indicators, setIndicators] = useState<ChartIndicatorState>(loadIndicators)
  const [reloadTick, setReloadTick] = useState(0)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<SeriesRefs>({})

  useEffect(() => {
    fetch('/api/markets/watchlist')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('failed'))))
      .then((body: { watchlist?: { name: string; symbol: string }[] }) => {
        if (Array.isArray(body.watchlist)) setWatchlist(body.watchlist)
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

    const panes = chart.panes()
    if (panes[1]) panes[1].setHeight(90)
    if (panes[2]) panes[2].setHeight(120)
    chart.timeScale().fitContent()

    seriesRef.current = refs

    return () => {
      chart.remove()
      chartRef.current = null
      seriesRef.current = {}
    }
  }, [state])

  // Aggiorna la visibilità delle serie senza ricostruire il grafico
  useEffect(() => {
    const refs = seriesRef.current
    for (const [key, series] of Object.entries(refs)) {
      if (!series) continue
      const visible = indicators[key as keyof ChartIndicatorState] ?? true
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

  const currentName = useMemo(
    () => watchlist.find((item) => item.symbol === symbol)?.name ?? symbol,
    [watchlist, symbol],
  )

  // Valori più recenti di MACD e differenza EMA50-EMA200, sempre visibili
  const latestValues = useMemo(() => {
    if (state.status !== 'ready') return null
    const candles = state.candles
    const closes = candles.map((c) => c.close)
    const e50 = ema(closes, 50)
    const e200 = ema(closes, 200)
    const m = macd(closes, 21, 34, 9)
    const lastOf = (arr: (number | null)[]): number | null => {
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i] !== null) return arr[i]
      }
      return null
    }
    const ema50 = lastOf(e50)
    const ema200 = lastOf(e200)
    const macdValue = lastOf(m.macdLine)
    return {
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
      <header className="topbar">
        <div>
          <h1>Grafico {currentName}</h1>
          <p className="date">Candele giornaliere — ultimo anno</p>
        </div>
        <div className="topbar-right">
          <select
            className="chart-select"
            value={symbol}
            onChange={(event) => onSymbolChange(event.target.value)}
            aria-label="Seleziona titolo"
          >
            {watchlist.length === 0 && <option value="">Nessun titolo</option>}
            {watchlist.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                {item.name} ({item.symbol})
              </option>
            ))}
          </select>
          <button onClick={() => setReloadTick((tick) => tick + 1)}>Aggiorna</button>
        </div>
      </header>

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
        ])}
        {latestValues && (
          <div className="check-group">
            <h3>
              Valori recenti —{' '}
              {new Date(latestValues.date * 1000).toLocaleDateString('it-IT')}
            </h3>
            {latestValues.macd !== null && (
              <div
                className={`value-row ${latestValues.macd >= 0 ? 'value-pos' : 'value-neg'}`}
              >
                MACD: {formatSigned(latestValues.macd)}{' '}
                {latestValues.macd >= 0 ? '\u25b2 positivo' : '\u25bc negativo'}
              </div>
            )}
            {latestValues.diff !== null && (
              <div
                className={`value-row ${latestValues.diff >= 0 ? 'value-pos' : 'value-neg'}`}
              >
                EMA50\u2212EMA200: {formatSigned(latestValues.diff)}{' '}
                {latestValues.diff >= 0 ? '\u25b2 positiva' : '\u25bc negativa'}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="chart-wrapper">
        {state.status === 'loading' && <p className="demo-note">Caricamento del grafico…</p>}
        <div ref={containerRef} className="chart-container" />
      </div>
    </div>
  )
}
