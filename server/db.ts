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
