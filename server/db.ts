import { mkdirSync } from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

/**
 * Database SQLite per i dati salvati lato server (es. watchlist Mercati).
 * Percorso configurabile con WATCHLIST_DB_PATH (default: ./data/watchlist.db).
 * Su Render il disco è effimero: il file viene ricreato a ogni deploy/restart,
 * a meno di non montare un Persistent Disk su quel percorso.
 */

const DB_PATH = process.env.WATCHLIST_DB_PATH || path.join('data', 'watchlist.db')

try {
  mkdirSync(path.dirname(DB_PATH), { recursive: true })
} catch {
  // la directory potrebbe già esistere
}

const db = new Database(DB_PATH)
db.pragma('journal_mode = WAL')

db.exec(`
  CREATE TABLE IF NOT EXISTS watchlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL
  )
`)

export interface WatchItem {
  name: string
  symbol: string
}

export function getWatchlist(): WatchItem[] {
  const rows = db
    .prepare('SELECT symbol, name FROM watchlist ORDER BY position ASC')
    .all() as { symbol: string; name: string }[]
  return rows.map((row) => ({ symbol: row.symbol, name: row.name }))
}

export function setWatchlist(items: WatchItem[]): void {
  const replace = db.transaction((list: WatchItem[]) => {
    db.prepare('DELETE FROM watchlist').run()
    const insert = db.prepare(
      'INSERT INTO watchlist (symbol, name, position) VALUES (?, ?, ?)',
    )
    list.forEach((item, index) => insert.run(item.symbol, item.name, index))
  })
  replace(items)
}
