import Database from 'better-sqlite3'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DeliveryEvent, DeliveryReport } from '../../shared/types'
import { canonicalSender, sharedInboxPath } from './shared-inbox'

const historyLifetime = 30 * 86400000

// Keep history separate from pending jobs. Never persist packet data, names,
// titles, paths, credentials or exception messages in the diagnostic history.
export function appendEvents(db: Database.Database, events: DeliveryEvent[]): void {
  if (!events.length) return
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_events (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, stage TEXT NOT NULL,
    localKey INTEGER, memoId INTEGER, member INTEGER, count INTEGER);
    CREATE INDEX IF NOT EXISTS delivery_events_at ON delivery_events(at)`)
  const insert = db.prepare('INSERT INTO delivery_events(at,stage,localKey,memoId,member,count) VALUES (?,?,?,?,?,?)')
  db.transaction(() => {
    for (const e of events) insert.run(e.at, e.stage, e.key ?? null, e.memoId ?? null, e.member ?? null, e.count ?? null)
    db.exec('DELETE FROM delivery_events WHERE id <= (SELECT MAX(id) - 5000 FROM delivery_events)')
    // Keep the journal bounded even if the user never opens diagnostics.
    db.prepare('DELETE FROM delivery_events WHERE at < ?').run(Date.now() - historyLifetime)
  })()
}

function withLog<T>(path: string, run: (db: Database.Database) => T): T {
  const file = sharedInboxPath(path) + '.delivery.sqlite'
  mkdirSync(dirname(file), { recursive: true })
  const db = new Database(file, { timeout: 200 })
  try { return run(db) } finally { db.close() }
}

export function logDelivery(path: string, event: DeliveryEvent): void {
  withLog(path, db => appendEvents(db, [event]))
}

// Separate from Gentoo's schema and from the bounded diagnostic log. A mailbox
// may be shared by multiple accounts, so the worker also supplies its owner.
export function inboxCheckpoint(path: string, owner: string, through?: number): number | undefined {
  return withLog(path, db => {
    db.exec('CREATE TABLE IF NOT EXISTS inbox_sync (owner TEXT PRIMARY KEY, through INTEGER NOT NULL)')
    if (through !== undefined) {
      db.prepare('INSERT OR REPLACE INTO inbox_sync (owner, through) VALUES (?, ?)').run(owner, through)
    }
    return db.prepare('SELECT through FROM inbox_sync WHERE owner=?').pluck().get(owner) as number | undefined
  })
}

type Identity = { MessageKey: number; SenderKey: string | null; MemoID: number; NativeKey?: number | null }
function identity(row: Identity): string | undefined {
  const sender = canonicalSender(row.SenderKey)
  return sender && row.MemoID > 0 ? sender + row.MemoID : undefined
}

// Compare the two underlying stores, not the merged UI view. The latter hides
// broken links and folds duplicates. An audit never inserts into either mailbox.
export function checkDelivery(path: string, managed: boolean, details: boolean): DeliveryReport {
  const report: DeliveryReport = {
    checkedAt: Date.now(), managed, localOnly: 0, nativeOnly: 0, unconfirmed: 0,
    pending: 0, stalled: 0, events: [], discrepancies: []
  }
  const shared = sharedInboxPath(path)
  if (!managed && !existsSync(shared)) throw new Error('쪽지함 초기화 중')
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 150 })
  try {
    db.pragma('query_only = ON')
    if (!managed) db.prepare('ATTACH DATABASE ? AS app').run(shared)
    db.transaction(() => {
      const missing = (side: 'local' | 'official' | 'sent', row: Pick<Identity, 'MemoID' | 'MessageKey'>) => {
        if (side === 'local') report.localOnly++
        else if (side === 'official') report.nativeOnly++
        else report.unconfirmed++
        if (details) report.discrepancies.push({ side, key: row.MessageKey, memoId: row.MemoID || 0 })
      }
      for (const row of db.prepare('SELECT MessageKey, MemoID FROM tbl_send WHERE MemoID IS NULL OR MemoID <= 0 ORDER BY MessageKey DESC').iterate() as Iterable<Identity>) {
        missing('sent', row)
      }
      if (managed) return
      const local = new Map<string, Identity>()
      for (const row of db.prepare('SELECT MessageKey, NativeKey, MemoID, SenderKey FROM app.tbl_recv WHERE MemoID > 0').iterate() as Iterable<Identity>) {
        const id = identity(row)
        if (id) local.set(id, row)
      }
      const native = new Map<string, Identity>()
      for (const row of db.prepare('SELECT MessageKey, MemoID, SenderKey FROM main.tbl_recv WHERE MemoID > 0').iterate() as Iterable<Identity>) {
        const id = identity(row)
        if (!id) continue
        if (!native.has(id) || local.get(id)?.NativeKey === row.MessageKey) native.set(id, row)
      }
      for (const [id, row] of local) {
        // A negative link denotes a removed native row, not a pending delivery.
        if (!native.has(id) && (row.NativeKey ?? 0) >= 0) missing('local', row)
      }
      for (const [id, row] of native) {
        if (local.get(id)?.NativeKey !== row.MessageKey) missing('official', row)
      }
    })()
  } finally { db.close() }
  return withLog(path, log => {
    if (log.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='jobs'").get()) {
      const row = log.prepare('SELECT COUNT(*) AS pending, COUNT(error) AS stalled FROM jobs').get() as {pending: number; stalled: number}
      Object.assign(report, row)
    }
    const count = report.localOnly + report.nativeOnly + report.unconfirmed
    // Avoid filling the journal with identical manual checks.
    const previous = log.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='delivery_events'").get()
      ? log.prepare("SELECT count, at FROM delivery_events WHERE stage='audit' ORDER BY id DESC LIMIT 1").get() as {count:number; at:number} | undefined
      : undefined
    if (previous?.count !== count || report.checkedAt - previous.at >= 3600000) {
      appendEvents(log, [{ at: report.checkedAt, stage: 'audit', count }])
    }
    log.prepare('DELETE FROM delivery_events WHERE at < ?').run(report.checkedAt - historyLifetime)
    if (details) report.events = log.prepare(`SELECT at, stage, localKey AS key, memoId, member, count
      FROM delivery_events ORDER BY id DESC`).all() as DeliveryEvent[]
    return report
  })
}
