import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { getEnvironmentData, setEnvironmentData } from 'node:worker_threads'
import { storedRecipientKeys } from './received-recipients'
import { receivedFiles } from './received-attachments'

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

// Never put local originals in a memo, in Gentoo's schema or in diagnostics.
export function sentSourcesPath(source: string, session: string): string {
  const id = createHash('sha256').update(session).digest('hex')
  return join(sharedInboxPath(source) + '.sent-files', id + '.json')
}

// The same signed-in account can move from a managed mailbox to an official UDB.
export function sentCopyPath(owner: string): string {
  const root = getEnvironmentData(rootKey) as string | undefined
  if (!root || !/^[a-f0-9]{64}$/.test(owner)) throw new Error('발신 기록 계정을 확인해 주세요.')
  return join(root, owner + '.sent.sqlite')
}

export function canonicalSender(value: unknown): string | null {
  const raw = String(value ?? '').trim()
  const match = /^(?:\|?1\||\|)?(\d+)\|?$/.exec(raw)
  const key = Number(match?.[1])
  return Number.isSafeInteger(key) && key > 0 ? `|1|${key}|` : null
}

// Native rows keep their original keys on first import. Subsequent deliveries
// from either client share the same app-owned sequence, including pagination,
// AI cursors and read receipts. Message bodies in Gentoo stay in its own DB.
function syncNativeKeys(db: Database.Database, snapshot: boolean, verifyKeys: boolean): void {
  type Tail = { key: number; memo: number | null; sender: string | null; rows: number }
  const last = db.prepare('SELECT MessageKey AS key, MemoID AS memo, SenderKey AS sender FROM gentoo.tbl_recv ORDER BY MessageKey DESC LIMIT 1')
  const count = db.prepare('SELECT COUNT(*) FROM gentoo.tbl_recv').pluck()
  const cursor = db.prepare('SELECT nativeKey AS key, memo, sender, nativeCount AS rows FROM inbox_cursor')
  const tail = (): Tail => ({
    ...((last.get() as Tail | undefined) ?? { key: 0, memo: null, sender: null }),
    rows: Number(count.get())
  })
  const matches = (a: Tail | undefined, b: Tail) => a?.key === b.key && a.memo === b.memo && a.sender === b.sender && a.rows === b.rows
  // A restored mailbox can replace rows in place without changing its tail
  // or count. Rebuild the links at login, retaining logical keys by identity.
  // An older fallback snapshot must never invalidate live links.
  const reconcile = verifyKeys && !snapshot
  if (!reconcile && matches(cursor.get() as Tail | undefined, tail())) return
  db.transaction(() => {
    const previous = cursor.get() as Tail | undefined
    const newest = tail()
    if (!reconcile && matches(previous, newest)) return
    let after = previous?.key ?? 0
    // The last row can survive a deletion in the middle. Even when the count
    // stays constant a deletion followed by an append is not an append-only update.
    const appending = !reconcile && previous && previous.rows != null &&
      newest.rows === previous.rows + Number(db.prepare('SELECT COUNT(*) FROM gentoo.tbl_recv WHERE MessageKey > ?').pluck().get(after)) &&
      (!after || db.prepare('SELECT 1 FROM gentoo.tbl_recv WHERE MessageKey = ? AND MemoID IS ? AND SenderKey IS ?').get(after, previous.memo, previous.sender))
    if (previous && !appending) {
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
      DO UPDATE SET NativeKey = excluded.NativeKey
        WHERE tbl_recv.NativeKey IS NULL OR tbl_recv.NativeKey < 0
    `).run(previous === undefined ? 1 : 0, after)
    db.prepare('INSERT OR REPLACE INTO inbox_cursor (id, nativeKey, memo, sender, nativeCount) VALUES (1, ?, ?, ?, ?)').run(newest.key, newest.memo, newest.sender, newest.rows)
  }).immediate()
}

// Only installed in app-owned mailboxes. Do not extend Gentoo's UDB schema.
export function ensureRecoveryColumns(db: Database.Database): void {
  const fields = new Set((db.pragma('main.table_info(tbl_recv)') as {name:string}[]).map(c => c.name))
  if (!fields.has('FallbackDate')) db.exec('ALTER TABLE main.tbl_recv ADD COLUMN FallbackDate TEXT')
  if (!fields.has('DeferredRead')) db.exec('ALTER TABLE main.tbl_recv ADD COLUMN DeferredRead TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS main.inbox_deferred ON tbl_recv (DeferredRead,MessageKey) WHERE DeferredRead IS NOT NULL')
}

function ensureSharedInboxSchema(db: Database.Database): void {
  if (Number(db.pragma('main.user_version', { simple: true })) >= 4) return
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
    ensureRecoveryColumns(db)
    const cursorColumns = columns('inbox_cursor')
    if (!cursorColumns.has('memo')) db.exec('ALTER TABLE inbox_cursor ADD COLUMN memo INTEGER')
    if (!cursorColumns.has('sender')) db.exec('ALTER TABLE inbox_cursor ADD COLUMN sender TEXT')
    if (!cursorColumns.has('nativecount')) db.exec('ALTER TABLE inbox_cursor ADD COLUMN nativeCount INTEGER')
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS inbox_identity ON tbl_recv (MemoID, SenderKey)
        WHERE MemoID > 0 AND SenderKey IS NOT NULL;
      CREATE INDEX IF NOT EXISTS pending_native_reads ON tbl_recv (NativeKey) WHERE PendingRead = 1;
      CREATE INDEX IF NOT EXISTS inbox_unobserved_reads ON tbl_recv (NativeKey)
        WHERE NativeKey > 0 AND PendingRead IS NULL AND SenderKey IS NOT NULL AND MemoID > 0;
      PRAGMA main.user_version = 4;
    `)
  }).immediate()
}

export function openSharedInbox(source: string, options: { view?: boolean; snapshot?: string; delivery?: boolean; timeout?: number; verifyKeys?: boolean } = {}): Database.Database {
  const nativePath = options.snapshot ?? source
  if (!existsSync(nativePath)) throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  const path = sharedInboxPath(source)
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { timeout: options.timeout ?? 5000 })
  try {
    // Only the app-owned local index. Keep Gentoo's own journal settings.
    // A long-running mailbox reader must not block an incoming commit.
    if (!path.startsWith('\\\\') && db.pragma('main.journal_mode', { simple: true }) !== 'wal') {
      try { db.pragma('main.journal_mode = WAL') }
      catch (error) {
        // Another connection may be active during the first upgrade. Keep
        // the existing journal for now and retry on the next open.
        if (!/locked|busy/i.test(String(error))) throw error
      }
    }
    db.pragma('main.synchronous = FULL')
    ensureSharedInboxSchema(db)
    // Once historical keys have been reserved a packet can be committed even
    // while Gentoo holds an exclusive lock. The next reader links both copies.
    if (options.delivery && db.prepare('SELECT 1 FROM inbox_cursor').get()) return db
    db.prepare('ATTACH DATABASE ? AS gentoo').run(nativePath)
    db.function('canonical_sender', { deterministic: true }, canonicalSender)
    syncNativeKeys(db, Boolean(options.snapshot), Boolean(options.verifyKeys))
    if (options.delivery) {
      db.exec('DETACH DATABASE gentoo')
      return db
    }
    if (!options.snapshot) {
      // Read is monotonic for a given sender and server memo. A late duplicate
      // may have a different local receipt number. Never send a second receipt.
      const needsRead = `g.IsUnRead > 0 AND g.MemoID > 0 AND canonical_sender(g.SenderKey) IS NOT NULL AND (
        EXISTS (SELECT 1 FROM main.tbl_recv p WHERE p.MemoID > 0 AND p.MemoID = g.MemoID
          AND p.SenderKey = canonical_sender(g.SenderKey) AND p.PendingRead IS NOT NULL AND p.IsUnRead = 0)
        OR EXISTS (SELECT 1 FROM gentoo.tbl_recv r WHERE r.MemoID = g.MemoID
          AND r.IsUnRead = 0 AND canonical_sender(r.SenderKey) = canonical_sender(g.SenderKey)))`
      const pending = db.prepare('SELECT 1 FROM main.tbl_recv WHERE PendingRead = 1 AND NativeKey > 0 LIMIT 1').get()
      // Remember a read observed in the live native DB before its row can be
      // replaced by a later unread copy. Never enqueue a receipt for this.
      // The partial index shrinks as reads are observed, including on upgrade.
      const nativeRead = `p.NativeKey > 0 AND p.PendingRead IS NULL AND p.SenderKey IS NOT NULL AND p.MemoID > 0
        AND EXISTS (SELECT 1 FROM gentoo.tbl_recv g WHERE g.MessageKey = p.NativeKey
          AND g.MemoID = p.MemoID AND g.IsUnRead = 0 AND canonical_sender(g.SenderKey) = p.SenderKey)`
      const propagate = pending || db.prepare(`SELECT 1 FROM gentoo.tbl_recv g WHERE ${needsRead} LIMIT 1`).get()
      if (propagate || db.prepare(`SELECT 1 FROM main.tbl_recv p INDEXED BY inbox_unobserved_reads WHERE ${nativeRead} LIMIT 1`).get()) {
        db.transaction(() => {
          if (propagate) db.exec(`UPDATE gentoo.tbl_recv AS g SET IsUnRead = 0 WHERE ${needsRead};
            UPDATE main.tbl_recv AS p SET PendingRead = 0 WHERE PendingRead = 1 AND NativeKey > 0
            AND EXISTS (SELECT 1 FROM gentoo.tbl_recv g WHERE g.MessageKey=p.NativeKey
              AND g.MemoID=p.MemoID AND canonical_sender(g.SenderKey)=p.SenderKey AND g.IsUnRead=0)`)
          db.exec(`UPDATE main.tbl_recv AS p INDEXED BY inbox_unobserved_reads
            SET IsUnRead = 0, PendingRead = 0 WHERE ${nativeRead}`)
        }).immediate()
      }
    }
    if (options.view) {
      const native = new Set((db.pragma('gentoo.table_info(tbl_recv)') as { name: string }[]).map(row => row.name))
      const fields = ['Title', 'Sender', 'ReceiveDate', 'MessageBody', 'MessageText', 'FilePath', 'CoolFile2SessionID', 'LinkURL', 'ReferenceList', 'CCList']
      db.function('recipient_count', { deterministic: true }, (list: unknown) => storedRecipientKeys(String(list ?? '')).length)
      const columns = fields.map(field => {
        if (!native.has(field)) return `p.${field}`
        if ((field === 'FilePath' || field === 'CoolFile2SessionID') && native.has('FilePath') && native.has('CoolFile2SessionID')) {
          // Before the delayed mirror runs, display the richer compatible
          // pair. Avoid invoking JS on the common path of identical copies.
          const fn = 'combined_' + field
          db.function(fn, { deterministic: true }, (path, session, appPath, appSession) => receivedFiles(
            { FilePath: String(path ?? ''), CoolFile2SessionID: String(session ?? '') },
            { FilePath: String(appPath ?? ''), CoolFile2SessionID: String(appSession ?? '') }
          )[field])
          return `CASE WHEN g.MessageKey IS NULL THEN p.${field}
            WHEN p.FilePath IS g.FilePath AND p.CoolFile2SessionID IS g.CoolFile2SessionID THEN g.${field}
            WHEN p.FilePath IS NULL AND p.CoolFile2SessionID IS NULL THEN g.${field}
            ELSE ${fn}(g.FilePath, g.CoolFile2SessionID, p.FilePath, p.CoolFile2SessionID) END AS ${field}`
        }
        if (field === 'ReferenceList' || field === 'CCList') return `CASE WHEN recipient_count(p.${field}) > recipient_count(g.${field}) THEN p.${field} ELSE g.${field} END AS ${field}`
        return `COALESCE(NULLIF(g.${field}, ''), p.${field}, g.${field}) AS ${field}`
      })
      // octet_length on raw columns uses SQLite's record header. Calling it
      // on the COALESCE view would read every compressed HTML body first.
      const sizes = ['MessageBody', 'MessageText', 'ReferenceList', 'CCList'].map(field => {
        const local = `octet_length(p.${field})`
        return native.has(field) ? `${local},octet_length(g.${field})` : local
      })
      db.exec(`CREATE TEMP VIEW tbl_recv AS
        SELECT p.MessageKey, p.MemoID, COALESCE(p.SenderKey, g.SenderKey) AS SenderKey, g.MessageKey AS NativeKey,
          CASE WHEN p.PendingRead IS NOT NULL AND p.IsUnRead = 0 THEN 0 ELSE COALESCE(g.IsUnRead, p.IsUnRead) END AS IsUnRead,
          p.DeferredRead, ${columns.join(', ')}, json_array(${sizes.join(',')}) AS MailFieldSizes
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
