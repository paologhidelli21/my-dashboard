import { mkdirSync } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

/**
 * Persistenza della watchlist.
 *
 * Backend primario: Supabase (Postgres, via API REST di PostgREST) quando
 * SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY sono configurate. Il database
 * sopravvive ai deploy su Render.
 *
 * Fallback: file SQLite locale (WATCHLIST_DB_PATH, default data/watchlist.db)
 * quando Supabase non è configurato — utile in sviluppo.
 *
 * Nota: le variabili d'ambiente vanno lette a runtime (lazy), perché il file
 * .env viene caricato da process.loadEnvFile() nel modulo index.ts, che gira
 * DOPO l'import di questo modulo.
 */

export type OrderStatus = 'ordine' | 'aperto' | 'nessuno'

const ORDER_STATUSES: OrderStatus[] = ['ordine', 'aperto', 'nessuno']

function normalizeOrderStatus(value: unknown): OrderStatus {
  return ORDER_STATUSES.includes(value as OrderStatus) ? (value as OrderStatus) : 'nessuno'
}

export interface WatchItem {
  name: string
  symbol: string
  /** Stato dell'ordine sul titolo: 'ordine' (limite impostato), 'aperto' (posizione aperta), 'nessuno' */
  orderStatus: OrderStatus
}

// --- Configurazione Supabase (lazy) ---

function supabaseConfig(): { url: string; key: string } | null {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  return { url, key }
}

const SUPABASE_TIMEOUT_MS = 10_000

async function supabaseRequest<T>(
  config: { url: string; key: string },
  pathname: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`${config.url}${pathname}`, {
    ...init,
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
      ...init.headers,
    },
    signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Supabase ${response.status}: ${detail.slice(0, 300)}`)
  }
  const text = await response.text()
  return (text ? JSON.parse(text) : null) as T
}

interface WatchlistRow {
  symbol: string
  name: string
  position: number
}

async function supabaseGetWatchlist(config: { url: string; key: string }): Promise<WatchItem[]> {
  const rows = await supabaseRequest<(WatchlistRow & { order_status?: string })[]>(
    config,
    '/rest/v1/watchlist?select=symbol,name,position,order_status&order=position.asc',
  )
  return rows.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    orderStatus: normalizeOrderStatus(row.order_status),
  }))
}

async function supabaseSetWatchlist(
  config: { url: string; key: string },
  items: WatchItem[],
): Promise<void> {
  // PostgREST non ha transazioni: prima cancella tutte le righe, poi inserisce.
  await supabaseRequest(
    config,
    '/rest/v1/watchlist?symbol=not.is.null',
    { method: 'DELETE' },
  )
  if (items.length > 0) {
    await supabaseRequest(config, '/rest/v1/watchlist', {
      method: 'POST',
      body: JSON.stringify(
        items.map((item, index) => ({
          symbol: item.symbol,
          name: item.name,
          position: index,
          order_status: item.orderStatus,
        })),
      ),
    })
  }
}

// --- Fallback SQLite (lazy init) ---

let sqliteDb: Database.Database | null = null

function getSqliteDb(): Database.Database {
  if (sqliteDb) return sqliteDb
  const dbPath = process.env.WATCHLIST_DB_PATH?.trim() || path.join('data', 'watchlist.db')
  try {
    mkdirSync(path.dirname(dbPath), { recursive: true })
  } catch {
    // la directory potrebbe già esistere
  }
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      position INTEGER NOT NULL
    )
  `)
  ensureSqliteSchema(db)
  sqliteDb = db
  return db
}

function sqliteGetWatchlist(): WatchItem[] {
  const rows = getSqliteDb()
    .prepare('SELECT symbol, name, order_status FROM watchlist ORDER BY position ASC')
    .all() as { symbol: string; name: string; order_status?: string }[]
  return rows.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    orderStatus: normalizeOrderStatus(row.order_status),
  }))
}

function sqliteSetWatchlist(items: WatchItem[]): void {
  const db = getSqliteDb()
  const replace = db.transaction((list: WatchItem[]) => {
    db.prepare('DELETE FROM watchlist').run()
    const insert = db.prepare(
      'INSERT INTO watchlist (symbol, name, position, order_status) VALUES (?, ?, ?, ?)',
    )
    list.forEach((item, index) => insert.run(item.symbol, item.name, index, item.orderStatus))
  })
  replace(items)
}

// --- Analisi di mercato: storico su database ---

export interface StoredAnalysis {
  content: string
  model: string
  symbols: string[]
  createdAt: string
}

function supabaseGetLatestAnalysis(
  config: { url: string; key: string },
): Promise<StoredAnalysis | null> {
  return (async () => {
    const rows = await supabaseRequest<
      { content: string; model: string; symbols: string; created_at: string }[]
    >(
      config,
      '/rest/v1/market_analyses?select=content,model,symbols,created_at&order=created_at.desc&limit=1',
    )
    const row = rows[0]
    if (!row) return null
    return {
      content: row.content,
      model: row.model,
      symbols: row.symbols.split(',').filter(Boolean),
      createdAt: row.created_at,
    }
  })()
}

function supabaseSaveAnalysis(
  config: { url: string; key: string },
  analysis: StoredAnalysis,
): Promise<void> {
  return (async () => {
    await supabaseRequest(config, '/rest/v1/market_analyses', {
      method: 'POST',
      body: JSON.stringify([
        {
          content: analysis.content,
          model: analysis.model,
          symbols: analysis.symbols.join(','),
          created_at: analysis.createdAt,
        },
      ]),
    })
  })()
}

function ensureSqliteSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS market_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      model TEXT NOT NULL,
      symbols TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS symbol_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      content TEXT NOT NULL,
      model TEXT NOT NULL,
      data_date TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `)
  // Migrazione: colonna order_status per lo stato ordine di ciascun titolo
  const columns = db.prepare('PRAGMA table_info(watchlist)').all() as { name: string }[]
  if (!columns.some((col) => col.name === 'order_status')) {
    db.exec("ALTER TABLE watchlist ADD COLUMN order_status TEXT NOT NULL DEFAULT 'nessuno'")
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ordine',
      capital REAL,
      entry_date TEXT,
      entry_price REAL,
      exit_date TEXT,
      exit_price REAL,
      limit_price REAL,
      stop_loss_price REAL,
      take_profit_price REAL,
      created_at TEXT NOT NULL
    )
  `)
}

function sqliteGetLatestAnalysis(): StoredAnalysis | null {
  const row = getSqliteDb()
    .prepare(
      'SELECT content, model, symbols, created_at FROM market_analyses ORDER BY created_at DESC, id DESC LIMIT 1',
    )
    .get() as { content: string; model: string; symbols: string; created_at: string } | undefined
  if (!row) return null
  return {
    content: row.content,
    model: row.model,
    symbols: row.symbols.split(',').filter(Boolean),
    createdAt: row.created_at,
  }
}

function sqliteSaveAnalysis(analysis: StoredAnalysis): void {
  getSqliteDb()
    .prepare(
      'INSERT INTO market_analyses (content, model, symbols, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(analysis.content, analysis.model, analysis.symbols.join(','), analysis.createdAt)
}

export async function getLatestAnalysis(): Promise<StoredAnalysis | null> {
  const config = supabaseConfig()
  if (config) return supabaseGetLatestAnalysis(config)
  return sqliteGetLatestAnalysis()
}

export async function saveAnalysis(analysis: StoredAnalysis): Promise<void> {
  const config = supabaseConfig()
  if (config) return supabaseSaveAnalysis(config, analysis)
  sqliteSaveAnalysis(analysis)
}

// --- Analisi per singolo titolo (pagina Grafico): storico su database ---

export interface StoredSymbolAnalysis {
  symbol: string
  content: string
  model: string
  /** Data (ISO) dell'ultima quotazione su cui l'analisi si basa */
  dataDate: string
  createdAt: string
}

async function supabaseGetLatestSymbolAnalysis(
  config: { url: string; key: string },
  symbol: string,
): Promise<StoredSymbolAnalysis | null> {
  const rows = await supabaseRequest<
    { content: string; model: string; data_date: string; created_at: string }[]
  >(
    config,
    `/rest/v1/symbol_analyses?select=content,model,data_date,created_at&symbol=eq.${encodeURIComponent(symbol)}&order=created_at.desc&limit=1`,
  )
  const row = rows[0]
  if (!row) return null
  return {
    symbol,
    content: row.content,
    model: row.model,
    dataDate: row.data_date,
    createdAt: row.created_at,
  }
}

function supabaseSaveSymbolAnalysis(
  config: { url: string; key: string },
  analysis: StoredSymbolAnalysis,
): Promise<void> {
  return (async () => {
    await supabaseRequest(config, '/rest/v1/symbol_analyses', {
      method: 'POST',
      body: JSON.stringify([
        {
          symbol: analysis.symbol,
          content: analysis.content,
          model: analysis.model,
          data_date: analysis.dataDate,
          created_at: analysis.createdAt,
        },
      ]),
    })
  })()
}

function sqliteGetLatestSymbolAnalysis(symbol: string): StoredSymbolAnalysis | null {
  const row = getSqliteDb()
    .prepare(
      'SELECT content, model, data_date, created_at FROM symbol_analyses WHERE symbol = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    )
    .get(symbol) as
    | { content: string; model: string; data_date: string; created_at: string }
    | undefined
  if (!row) return null
  return {
    symbol,
    content: row.content,
    model: row.model,
    dataDate: row.data_date,
    createdAt: row.created_at,
  }
}

function sqliteSaveSymbolAnalysis(analysis: StoredSymbolAnalysis): void {
  getSqliteDb()
    .prepare(
      'INSERT INTO symbol_analyses (symbol, content, model, data_date, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      analysis.symbol,
      analysis.content,
      analysis.model,
      analysis.dataDate,
      analysis.createdAt,
    )
}

export async function getLatestSymbolAnalysis(
  symbol: string,
): Promise<StoredSymbolAnalysis | null> {
  const config = supabaseConfig()
  if (config) return supabaseGetLatestSymbolAnalysis(config, symbol)
  return sqliteGetLatestSymbolAnalysis(symbol)
}

export async function saveSymbolAnalysis(analysis: StoredSymbolAnalysis): Promise<void> {
  const config = supabaseConfig()
  if (config) return supabaseSaveSymbolAnalysis(config, analysis)
  sqliteSaveSymbolAnalysis(analysis)
}

// --- API pubblica (async: Supabase è I/O di rete) ---

export async function getWatchlist(): Promise<WatchItem[]> {
  const config = supabaseConfig()
  if (config) return supabaseGetWatchlist(config)
  return sqliteGetWatchlist()
}

export async function setWatchlist(items: WatchItem[]): Promise<void> {
  const config = supabaseConfig()
  if (config) return supabaseSetWatchlist(config, items)
  sqliteSetWatchlist(items)
}

// --- Operazioni (trades): eseguite, in esecuzione o in ordine ---

export type TradeStatus = 'ordine' | 'in_corso' | 'eseguito'

export interface Trade {
  id: number
  symbol: string
  /** 'ordine' = limite in attesa, 'in_corso' = posizione aperta, 'eseguito' = chiusa */
  status: TradeStatus
  capital: number | null
  entryDate: string | null
  entryPrice: number | null
  exitDate: string | null
  exitPrice: number | null
  limitPrice: number | null
  stopLossPrice: number | null
  takeProfitPrice: number | null
}

interface TradeRow {
  id: number
  symbol: string
  status: string
  capital?: number | string | null
  entry_date?: string | null
  entry_price?: number | string | null
  exit_date?: string | null
  exit_price?: number | string | null
  limit_price?: number | string | null
  stop_loss_price?: number | string | null
  take_profit_price?: number | string | null
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function mapTradeRow(row: TradeRow): Trade {
  return {
    id: row.id,
    symbol: row.symbol,
    status: row.status === 'in_corso' || row.status === 'eseguito' ? row.status : 'ordine',
    capital: toNumberOrNull(row.capital),
    entryDate: row.entry_date ?? null,
    entryPrice: toNumberOrNull(row.entry_price),
    exitDate: row.exit_date ?? null,
    exitPrice: toNumberOrNull(row.exit_price),
    limitPrice: toNumberOrNull(row.limit_price),
    stopLossPrice: toNumberOrNull(row.stop_loss_price),
    takeProfitPrice: toNumberOrNull(row.take_profit_price),
  }
}

const TRADES_SELECT =
  'id,symbol,status,capital,entry_date,entry_price,exit_date,exit_price,limit_price,stop_loss_price,take_profit_price'

function supabaseGetTrades(config: { url: string; key: string }): Promise<Trade[]> {
  return (async () => {
    const rows = await supabaseRequest<TradeRow[]>(
      config,
      `/rest/v1/trades?select=${TRADES_SELECT}&order=created_at.desc,id.desc`,
    )
    return rows.map(mapTradeRow)
  })()
}

function supabaseInsertTrade(
  config: { url: string; key: string },
  trade: Omit<Trade, 'id'>,
): Promise<Trade> {
  return (async () => {
    const rows = await supabaseRequest<TradeRow[]>(config, '/rest/v1/trades', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify([
        {
          symbol: trade.symbol,
          status: trade.status,
          capital: trade.capital,
          entry_date: trade.entryDate,
          entry_price: trade.entryPrice,
          exit_date: trade.exitDate,
          exit_price: trade.exitPrice,
          limit_price: trade.limitPrice,
          stop_loss_price: trade.stopLossPrice,
          take_profit_price: trade.takeProfitPrice,
        },
      ]),
    })
    if (!rows.length) throw new Error('Supabase insert trades: nessuna riga restituita')
    return mapTradeRow(rows[0])
  })()
}

function supabaseUpdateTrade(
  config: { url: string; key: string },
  id: number,
  patch: Partial<Omit<Trade, 'id'>>,
): Promise<Trade> {
  return (async () => {
    const body: Record<string, unknown> = {}
    if (patch.status !== undefined) body.status = patch.status
    if (patch.symbol !== undefined) body.symbol = patch.symbol
    if (patch.capital !== undefined) body.capital = patch.capital
    if (patch.entryDate !== undefined) body.entry_date = patch.entryDate
    if (patch.entryPrice !== undefined) body.entry_price = patch.entryPrice
    if (patch.exitDate !== undefined) body.exit_date = patch.exitDate
    if (patch.exitPrice !== undefined) body.exit_price = patch.exitPrice
    if (patch.limitPrice !== undefined) body.limit_price = patch.limitPrice
    if (patch.stopLossPrice !== undefined) body.stop_loss_price = patch.stopLossPrice
    if (patch.takeProfitPrice !== undefined) body.take_profit_price = patch.takeProfitPrice
    const rows = await supabaseRequest<TradeRow[]>(
      config,
      `/rest/v1/trades?id=eq.${id}&select=${TRADES_SELECT}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(body),
      },
    )
    if (!rows.length) throw new Error('trade_non_trovato')
    return mapTradeRow(rows[0])
  })()
}

function supabaseDeleteTrade(config: { url: string; key: string }, id: number): Promise<void> {
  return (async () => {
    await supabaseRequest(config, `/rest/v1/trades?id=eq.${id}`, { method: 'DELETE' })
  })()
}

function sqliteGetTrades(): Trade[] {
  const rows = getSqliteDb()
    .prepare(
      `SELECT id, symbol, status, capital, entry_date, entry_price, exit_date, exit_price, limit_price, stop_loss_price, take_profit_price FROM trades ORDER BY created_at DESC, id DESC`,
    )
    .all() as TradeRow[]
  return rows.map(mapTradeRow)
}

function sqliteInsertTrade(trade: Omit<Trade, 'id'>): Trade {
  const db = getSqliteDb()
  const result = db
    .prepare(
      `INSERT INTO trades (symbol, status, capital, entry_date, entry_price, exit_date, exit_price, limit_price, stop_loss_price, take_profit_price, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      trade.symbol,
      trade.status,
      trade.capital,
      trade.entryDate,
      trade.entryPrice,
      trade.exitDate,
      trade.exitPrice,
      trade.limitPrice,
      trade.stopLossPrice,
      trade.takeProfitPrice,
      new Date().toISOString(),
    )
  const row = db
    .prepare('SELECT id, symbol, status, capital, entry_date, entry_price, exit_date, exit_price, limit_price, stop_loss_price, take_profit_price FROM trades WHERE id = ?')
    .get(result.lastInsertRowid) as TradeRow | undefined
  if (!row) throw new Error('sqlite insert trade: riga non trovata')
  return mapTradeRow(row)
}

function sqliteUpdateTrade(id: number, patch: Partial<Omit<Trade, 'id'>>): Trade {
  const db = getSqliteDb()
  const fields: Record<string, unknown> = {}
  if (patch.symbol !== undefined) fields.symbol = patch.symbol
  if (patch.status !== undefined) fields.status = patch.status
  if (patch.capital !== undefined) fields.capital = patch.capital
  if (patch.entryDate !== undefined) fields.entry_date = patch.entryDate
  if (patch.entryPrice !== undefined) fields.entry_price = patch.entryPrice
  if (patch.exitDate !== undefined) fields.exit_date = patch.exitDate
  if (patch.exitPrice !== undefined) fields.exit_price = patch.exitPrice
  if (patch.limitPrice !== undefined) fields.limit_price = patch.limitPrice
  if (patch.stopLossPrice !== undefined) fields.stop_loss_price = patch.stopLossPrice
  if (patch.takeProfitPrice !== undefined) fields.take_profit_price = patch.takeProfitPrice
  const keys = Object.keys(fields)
  if (keys.length) {
    const setSql = keys.map((key) => `${key} = ?`).join(', ')
    const info = db
      .prepare(`UPDATE trades SET ${setSql} WHERE id = ?`)
      .run(...keys.map((key) => fields[key]), id)
    if (info.changes === 0) throw new Error('trade_non_trovato')
  }
  const row = db
    .prepare('SELECT id, symbol, status, capital, entry_date, entry_price, exit_date, exit_price, limit_price, stop_loss_price, take_profit_price FROM trades WHERE id = ?')
    .get(id) as TradeRow | undefined
  if (!row) throw new Error('trade_non_trovato')
  return mapTradeRow(row)
}

function sqliteDeleteTrade(id: number): void {
  getSqliteDb().prepare('DELETE FROM trades WHERE id = ?').run(id)
}

export async function getTrades(): Promise<Trade[]> {
  const config = supabaseConfig()
  if (config) return supabaseGetTrades(config)
  return sqliteGetTrades()
}

export async function insertTrade(trade: Omit<Trade, 'id'>): Promise<Trade> {
  const config = supabaseConfig()
  if (config) return supabaseInsertTrade(config, trade)
  return sqliteInsertTrade(trade)
}

export async function updateTrade(id: number, patch: Partial<Omit<Trade, 'id'>>): Promise<Trade> {
  const config = supabaseConfig()
  if (config) return supabaseUpdateTrade(config, id, patch)
  return sqliteUpdateTrade(id, patch)
}

export async function deleteTrade(id: number): Promise<void> {
  const config = supabaseConfig()
  if (config) return supabaseDeleteTrade(config, id)
  sqliteDeleteTrade(id)
}
