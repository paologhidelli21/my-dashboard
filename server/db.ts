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

export interface WatchItem {
  name: string
  symbol: string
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
  const rows = await supabaseRequest<WatchlistRow[]>(
    config,
    '/rest/v1/watchlist?select=symbol,name,position&order=position.asc',
  )
  return rows.map((row) => ({ symbol: row.symbol, name: row.name }))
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
  sqliteDb = db
  return db
}

function sqliteGetWatchlist(): WatchItem[] {
  const rows = getSqliteDb()
    .prepare('SELECT symbol, name FROM watchlist ORDER BY position ASC')
    .all() as { symbol: string; name: string }[]
  return rows.map((row) => ({ symbol: row.symbol, name: row.name }))
}

function sqliteSetWatchlist(items: WatchItem[]): void {
  const db = getSqliteDb()
  const replace = db.transaction((list: WatchItem[]) => {
    db.prepare('DELETE FROM watchlist').run()
    const insert = db.prepare(
      'INSERT INTO watchlist (symbol, name, position) VALUES (?, ?, ?)',
    )
    list.forEach((item, index) => insert.run(item.symbol, item.name, index))
  })
  replace(items)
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
