import Database from 'better-sqlite3'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { sentCopyPath } from './shared-inbox'
import { decodeMessageRichContent, parseMessageAttachments } from './messages'
import { parseAnswerBack, type reserveOutgoingMessage } from './messenger-db'
import type { SentCopy, SentCopyRequest, SentCopyResult } from '../../shared/types'

type Reservation = {
  kind: 'reserve'; token: string; key: number; title: string; body: string; compressed: string
  sentAt: string; scheduledFor: string; session: string; members: { key: number; name: string }[]
  files: { name: string; size: number; sha256?: string }[]
}
export type CopyChange = Reservation
  | { kind: 'accept'; token: string; memoId: number }
  | { kind: 'reject'; token: string }
  | { kind: 'read'; memoId: number; member: number; at: string }
  | { kind: 'recall'; memoId: number }

export function sentReservation(token: string, key: number, args: Parameters<typeof reserveOutgoingMessage>): Reservation {
  const [, recipients, title, body, compressed, sentAt, attachment, scheduledFor, ccKeys] = args
  const files = parseMessageAttachments(attachment?.filePath ?? '').map(({ name, size }, i) => ({
    name, size, sha256: attachment?.sources?.[i]?.sha256
  }))
  return {
    kind: 'reserve', token, key, title, body, compressed, sentAt, scheduledFor: scheduledFor ?? '',
    session: attachment?.sessionId ?? '', files,
    members: recipients.map(m => ({ key: m.K_MemberID, name: (ccKeys?.includes(m.K_MemberID) ? '참조 · ' : '') + (m.MemberName || m.MemberID) }))
  }
}

let writer: Database.Database | undefined
export function closeSentCopies(): void {
  writer?.close()
  writer = undefined
}

// Only the DB worker opens this store. No attachment bytes, desktop paths,
// socket operations, edits to the official mailbox or scans of old messages.
export function writeSentCopies(owner: string, changes: CopyChange[]): void {
  if (!changes.length) return
  const file = sentCopyPath(owner)
  if (writer?.name !== file) closeSentCopies()
  if (!writer && !existsSync(file) && !changes.some(c => c.kind === 'reserve')) return
  if (!writer) mkdirSync(dirname(file), { recursive: true })
  const db = writer ?? new Database(file, { timeout: 80 })
  try {
    if (!db.pragma('user_version', { simple: true })) {
      db.pragma('journal_mode = WAL')
      db.exec(`CREATE TABLE IF NOT EXISTS copies (
        id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE NOT NULL, localKey INTEGER NOT NULL,
        memoId INTEGER, title TEXT NOT NULL, sentAt TEXT NOT NULL, scheduledFor TEXT NOT NULL,
        body TEXT NOT NULL, rich BLOB NOT NULL, files TEXT NOT NULL, session TEXT NOT NULL,
        recalled INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS copy_memo ON copies(memoId);
      CREATE TABLE IF NOT EXISTS readers (
        copyId INTEGER NOT NULL REFERENCES copies(id) ON DELETE CASCADE, member INTEGER NOT NULL,
        name TEXT NOT NULL, readAt TEXT, PRIMARY KEY(copyId, member)
      );
      PRAGMA user_version=1;`)
    }
    if (!writer) {
      db.pragma('synchronous = FULL')
      db.pragma('cache_size = -1024')
      db.pragma('secure_delete = ON')
      writer = db
    }
    // A server may reuse numbers after a restore. Do not guess which copy was read.
    const read = db.prepare(`UPDATE readers SET readAt=? WHERE copyId=(SELECT MIN(id) FROM copies WHERE memoId=? HAVING COUNT(*)=1)
      AND member=? AND readAt IS NULL`)
    db.transaction(() => {
      for (const change of changes) {
        switch (change.kind) {
          case 'reserve': {
            const row = db.prepare(`INSERT INTO copies(token,localKey,title,sentAt,scheduledFor,body,rich,files,session)
              VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(token) DO NOTHING`).run(change.token, change.key, change.title,
              change.sentAt, change.scheduledFor, change.body, Buffer.from(change.compressed, 'base64'), JSON.stringify(change.files), change.session)
            if (!row.changes) break
            const add = db.prepare('INSERT INTO readers(copyId,member,name) VALUES (?,?,?) ON CONFLICT(copyId, member) DO NOTHING')
            for (const m of change.members) add.run(row.lastInsertRowid, m.key, m.name)
            break
          }
          case 'accept':
            // PC keys can be reused after a failed send, deletion or DB restore.
            if (Number.isSafeInteger(change.memoId) && change.memoId > 0) {
              db.prepare('UPDATE copies SET memoId=? WHERE token=? AND memoId IS NULL').run(change.memoId, change.token)
            }
            break
          case 'reject':
            db.prepare('DELETE FROM copies WHERE token=? AND memoId IS NULL').run(change.token)
            break
          case 'read':
            if (change.at) read.run(change.at, change.memoId, change.member)
            break
          case 'recall':
            db.prepare('UPDATE copies SET recalled=1 WHERE id=(SELECT MIN(id) FROM copies WHERE memoId=? HAVING COUNT(*)=1)').run(change.memoId)
            break
        }
      }
    }).immediate()
  } catch (error) {
    if (db.open) db.close()
    writer = undefined
    throw error
  }
}

const summary = `SELECT c.id, localKey AS key, memoId, title, sentAt, scheduledFor, recalled,
  (SELECT name FROM readers WHERE copyId=c.id LIMIT 1) AS recipient,
  (SELECT count(*) FROM readers WHERE copyId=c.id) AS total,
  (SELECT count(readAt) FROM readers WHERE copyId=c.id) AS read FROM copies c`
const pageSize = 30
const positive = (n: number) => Number.isSafeInteger(n) && n > 0

// The official app can receive receipts while this app is closed. Check only
// the visible page, never search the whole mailbox or infer reads by title.
function syncVisibleReads(owner: string, path: string | undefined, rows: SentCopy[]): boolean {
  if (!path || !rows.some(row => row.memoId && row.read < row.total)) return false
  const changes: CopyChange[] = []
  try {
    const native = new Database(path, { readonly: true, fileMustExist: true, timeout: 60 })
    try {
      const sql = 'SELECT AnswerBack FROM tbl_send WHERE MessageKey=? AND MemoID=? AND SendDate=?'
      const plan = native.prepare('EXPLAIN QUERY PLAN ' + sql).get(1, 1, '') as { detail: string }
      if (!plan.detail.includes('SEARCH')) return false
      const query = native.prepare(sql).pluck()
      for (const row of rows) {
        if (!row.memoId || row.read === row.total) continue
        const value = query.get(row.key, row.memoId, row.sentAt)
        if (typeof value !== 'string' || !value) continue
        const receipts = parseAnswerBack(value)
        for (const receipt of receipts) {
          changes.push({ kind: 'read', memoId: row.memoId, member: receipt.memberKey, at: receipt.receivedAt })
        }
      }
    } finally { native.close() }
    if (changes.length) writeSentCopies(owner, changes)
    return changes.length > 0
  } catch {
    // The copy remains readable during a lock, deletion or repair of the UDB.
    return false
  }
}

export function sentCopies(owner: string, request: SentCopyRequest, path?: string): SentCopyResult {
  const file = sentCopyPath(owner)
  const empty = { items: [], more: false }
  if (!existsSync(file)) return empty
  const db = new Database(file, { readonly: request.action !== 'remove', fileMustExist: true, timeout: 150 })
  try {
    if (request.action === 'list') {
      const { before, memoId } = request
      if ((before !== undefined && !positive(before)) || (memoId !== undefined && !positive(memoId))) {
        throw new Error('발신 기록 번호를 확인해 주세요.')
      }
      const page = () => db.prepare(summary + ' WHERE c.id < ?' + (memoId ? ' AND c.memoId=?' : '') +
        ' ORDER BY c.id DESC LIMIT ?').all(before ?? Number.MAX_SAFE_INTEGER, ...(memoId ? [memoId] : []), pageSize + 1) as SentCopy[]
      let rows = page()
      if (syncVisibleReads(owner, path, rows.slice(0, pageSize))) rows = page()
      return { items: rows.slice(0, pageSize).map(r => ({ ...r, recalled: Boolean(r.recalled) })), more: rows.length > pageSize }
    }
    const id = request.id
    if (!positive(id)) throw new Error('발신 기록 번호를 확인해 주세요.')
    if (request.action === 'remove') {
      db.pragma('foreign_keys = ON')
      db.pragma('secure_delete = ON')
      db.prepare('DELETE FROM copies WHERE id=?').run(id)
      return empty
    }
    if (request.action !== 'open') throw new Error('잘못된 발신 기록 요청입니다.')
    const lookup = () => db.prepare(summary + ' WHERE c.id=?').get(id) as SentCopy | undefined
    const current = lookup()
    if (current) syncVisibleReads(owner, path, [current])
    return db.transaction(() => {
      const item = lookup()
      if (!item) throw new Error('이미 삭제된 발신 기록입니다.')
      const data = db.prepare('SELECT body,rich,files FROM copies WHERE id=?').get(id) as { body: string; rich: Buffer; files: string }
      const files = (JSON.parse(data.files) as Reservation['files']).map(({ name, size }) => ({ name, size }))
      const members = db.prepare('SELECT name,readAt FROM readers WHERE copyId=? ORDER BY rowid').all(id) as { name: string; readAt: string | null }[]
      const rich = decodeMessageRichContent('{COMP}' + data.rich.toString('base64'), 'send')
      return { ...empty, detail: { ...item, recalled: Boolean(item.recalled), body: data.body, rich, files, members } }
    })()
  } finally { db.close() }
}
