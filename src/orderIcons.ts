/**
 * Stato ordine di un titolo, derivato dalla tabella trades:
 * - posizione aperta: esiste un'operazione con data di ingresso ma senza data di uscita
 * - ordine limite: esiste un'operazione con prezzo limite impostato ma senza
 *   data di apertura e/o chiusura (ordine in attesa di esecuzione)
 * Se un titolo rientra in entrambe le categorie, entrambe le icone sono attive.
 */

export interface TradeLike {
  symbol: string
  limitPrice: number | null
  entryDate: string | null
  exitDate: string | null
}

export interface TradeOrderStatus {
  /** ✓ posizione aperta (ingresso senza uscita) */
  open: boolean
  /** 🕐 ordine limite impostato (limite senza ingresso e/o uscita) */
  limit: boolean
}

export function tradeOrderStatus(trades: TradeLike[], symbol: string): TradeOrderStatus {
  let open = false
  let limit = false
  for (const trade of trades) {
    if (trade.symbol !== symbol) continue
    if (trade.entryDate && !trade.exitDate) open = true
    if (trade.limitPrice !== null && (!trade.entryDate || !trade.exitDate)) limit = true
  }
  return { open, limit }
}
