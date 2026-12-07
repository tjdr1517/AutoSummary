import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { getEnvironmentData, setEnvironmentData } from 'node:worker_threads'
import { storedRecipientKeys } from './received-recipients'

const rootKey = 'coolcalendar.sharedInboxRoot'

export function configureSharedInboxes(userData: string): void {
  setEnvironmentData(rootKey, join(userData, 'shared-inboxes'))
}

export function sharedInboxPath(source: string): string {
  const root = getEnvironmentData(rootKey) as string | undefined
  const path = resolve(source)
  const digest = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
  return join(root ?? dirname(path), digest + '.sqlite')
}

function canonicalSender(value: unknown): string | null {
  const raw = String(value ?? '').trim()
  const match = /^(?:\|?1\||\|)?(\d+)\|?$/.exec(raw)
  const key = Number(match?.[1])
  return Number.isSafeInteger(key) && key > 0 ? `|1|${key}|` : null
}

// Native rows keep their original keys on first import. Subsequent deliveries
// from either client share the same app-owned sequence, including pagination,
// AI cursors and read receipts. Message bodies in Gentoo stay in its own DB.
function syncNativeKeys(db: Database.Database, snapshot: boolean): void {
  type Tail = { key: number; memo: number | null; sender: string | null }
  const last = db.prepare('SELECT MessageKey AS key, MemoID AS memo, SenderKey AS sender FROM gentoo.tbl_recv ORDER BY MessageKey DESC LIMIT 1')
  const cursor = db.prepare('SELECT nativeKey AS key, memo, sender FROM inbox_cursor')
  const tail = () => (last.get() as Tail | undefined) ?? { key: 0, memo: null, sender: null }
  const matches = (a: Tail | undefined, b: Tail) => a?.key === b.key && a.memo === b.memo && a.sender === b.sender
  if (matches(cursor.get() as Tail | undefined, tail())) return
  db.transaction(() => {
    const previous = cursor.get() as Tail | undefined
    const newest = tail()
    if (matches(previous, newest)) return
    let after = previous?.key ?? 0
    if (previous && after && !db.prepare('SELECT 1 FROM gentoo.tbl_recv WHERE MessageKey = ? AND MemoID IS ? AND SenderKey IS ?').get(after, previous.memo, previous.sender)) {
      if (snapshot) return
      // Gentoo can prune history or replace a mailbox. Keep logical keys for
      // known identities while allowing native row numbers to be reused.
      db.exec(`UPDATE main.tbl_recv AS p SET NativeKey = -MessageKey WHERE NativeKey > 0 AND NOT EXISTS (
        SELECT 1 FROM gentoo.tbl_recv g WHERE g.MessageKey = p.NativeKey AND g.MemoID IS p.MemoID
        AND canonical_sender(g.SenderKey) IS p.SenderKey)`)
      after = 0
    }
    db.prepare(`
      INSERT INTO main.tbl_recv (MessageKey, NativeKey, SenderKey, MemoID)
      SELECT CASE WHEN ? THEN g.MessageKey END, g.MessageKey, canonical_sender(g.SenderKey), g.MemoID
      FROM gentoo.tbl_recv g WHERE g.MessageKey > ? AND NOT EXISTS (
        SELECT 1 FROM main.tbl_recv p WHERE p.NativeKey = g.MessageKey)
      ORDER BY g.MessageKey
      ON CONFLICT (MemoID, SenderKey) WHERE MemoID > 0 AND SenderKey IS NOT NULL
      DO UPDATE SET NativeKey = CASE WHEN tbl_recv.NativeKey > 0 THEN tbl_recv.NativeKey ELSE excluded.NativeKey END
    `).run(previous === undefined ? 1 : 0, after)
    db.prepare('INSERT OR REPLACE INTO inbox_cursor (id, nativeKey, memo, sender) VALUES (1, ?, ?, ?)').run(newest.key, newest.memo, newest.sender)
  }).immediate()
}

function ensureSharedInboxSchema(db: Database.Database): void {
  if (Number(db.pragma('main.user_version', { simple: true })) >= 1) return
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tbl_recv (
        MessageKey INTEGER PRIMARY KEY AUTOINCREMENT, NativeKey INTEGER UNIQUE,
        SenderKey TEXT, MemoID INTEGER, IsUnRead INTEGER, Sender TEXT, Title TEXT,
        MessageText TEXT, MessageBody TEXT, MessageType INTEGER, ReceiveDate TEXT,
        FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, IsChecked INTEGER,
        ReferenceList TEXT, CCList TEXT, PendingRead INTEGER
      );
      CREATE TABLE IF NOT EXISTS inbox_cursor (id INTEGER PRIMARY KEY, nativeKey INTEGER, memo INTEGER, sender TEXT);
    `)
    const columns = (table: 'tbl_recv' | 'inbox_cursor') =>
      new Set((db.pragma(`main.table_info(${table})`) as { name: string }[]).map(column => column.name.toLowerCase()))
    if (!columns('tbl_recv').has('pendingread')) {
      db.exec(`ALTER TABLE tbl_recv ADD COLUMN PendingRead INTEGER;
        UPDATE tbl_recv SET PendingRead = 1 WHERE NativeKey IS NULL AND IsUnRead = 0 AND MemoID > 0 AND SenderKey IS NOT NULL`)
    }
    const cursorColumns = columns('inbox_cursor')
    if (!cursorColumns.has('memo')) db.exec('ALTER TABLE inbox_cursor ADD COLUMN memo INTEGER')
    if (!cursorColumns.has('sender')) db.exec('ALTER TABLE inbox_cursor ADD COLUMN sender TEXT')
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS inbox_identity ON tbl_recv (MemoID, SenderKey)
        WHERE MemoID > 0 AND SenderKey IS NOT NULL;
      CREATE INDEX IF NOT EXISTS pending_native_reads ON tbl_recv (NativeKey) WHERE PendingRead = 1;
      PRAGMA main.user_version = 1;
    `)
  }).immediate()
}

export function openSharedInbox(source: string, options: { view?: boolean; snapshot?: string; delivery?: boolean } = {}): Database.Database {
  const nativePath = options.snapshot ?? source
  if (!existsSync(nativePath)) throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  const path = sharedInboxPath(source)
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  try {
    ensureSharedInboxSchema(db)
    // Once historical keys have been reserved a packet can be committed even
    // while Gentoo holds an exclusive lock. The next reader links both copies.
    if (options.delivery && db.prepare('SELECT 1 FROM inbox_cursor').get()) return db
    db.prepare('ATTACH DATABASE ? AS gentoo').run(nativePath)
    db.function('canonical_sender', { deterministic: true }, canonicalSender)
    syncNativeKeys(db, Boolean(options.snapshot))
    if (options.delivery) {
      db.exec('DETACH DATABASE gentoo')
      return db
    }
    if (!options.snapshot && db.prepare('SELECT 1 FROM main.tbl_recv WHERE PendingRead = 1 AND NativeKey > 0 LIMIT 1').get()) {
      // Finish the user's earlier read after Gentoo stores its own copy.
      db.transaction(() => {
        db.exec(`UPDATE gentoo.tbl_recv AS g SET IsUnRead = 0 FROM main.tbl_recv p
          WHERE p.PendingRead = 1 AND g.MessageKey = p.NativeKey AND g.MemoID = p.MemoID
          AND canonical_sender(g.SenderKey) = p.SenderKey;
          UPDATE main.tbl_recv SET PendingRead = NULL WHERE PendingRead = 1 AND NativeKey > 0`)
      }).immediate()
    }
    if (options.view) {
      const native = new Set((db.pragma('gentoo.table_info(tbl_recv)') as { name: string }[]).map(row => row.name))
      const fields = ['Title', 'Sender', 'SenderKey', 'ReceiveDate', 'MessageBody', 'MessageText', 'FilePath', 'CoolFile2SessionID', 'LinkURL', 'ReferenceList', 'CCList']
      db.function('recipient_count', { deterministic: true }, (list: unknown) => storedRecipientKeys(String(list ?? '')).length)
      const columns = fields.map(field => {
        if (!native.has(field)) return `p.${field}`
        if (field === 'ReferenceList' || field === 'CCList') return `CASE WHEN recipient_count(p.${field}) > recipient_count(g.${field}) THEN p.${field} ELSE g.${field} END AS ${field}`
        return `COALESCE(NULLIF(g.${field}, ''), p.${field}, g.${field}) AS ${field}`
      })
      db.exec(`CREATE TEMP VIEW tbl_recv AS
        SELECT p.MessageKey, p.MemoID, g.MessageKey AS NativeKey,
          CASE WHEN p.PendingRead = 1 THEN 0 ELSE COALESCE(g.IsUnRead, p.IsUnRead) END AS IsUnRead,
          ${columns.join(', ')}
        FROM main.tbl_recv p LEFT JOIN gentoo.tbl_recv g ON g.MessageKey = p.NativeKey AND g.MemoID IS p.MemoID AND canonical_sender(g.SenderKey) IS p.SenderKey
        WHERE p.NativeKey IS NULL OR g.MessageKey IS NOT NULL`)
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function hasSharedInbox(path: string): boolean { return existsSync(sharedInboxPath(path)) }
