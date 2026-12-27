import Database from 'better-sqlite3'
import { safeStorage } from 'electron'
import { createHash } from 'node:crypto'
import { dataPath } from './config'
import type { ChannelHistory, ChannelMessage, SchoolSnapshot, ThreadHistory } from '../../shared/school'

let db: Database.Database | undefined
let activeKey = ''
let snapshot: SchoolSnapshot | null = null

export function openSchoolCache(token: string): void {
  const key = createHash('sha256').update(token).digest('hex')
  if (activeKey === key) return
  db ??= new Database(dataPath('school-offline.sqlite'))
  db.exec(`CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, channel TEXT, parent TEXT, seq INTEGER, version INTEGER, value BLOB);
    CREATE INDEX IF NOT EXISTS conversation ON messages(channel,parent,seq)`)
  if (!db.prepare("SELECT 1 FROM state WHERE key=?").get(key)) {
    db.transaction(() => {
      db!.exec('DELETE FROM state; DELETE FROM messages')
      db!.prepare('INSERT INTO state VALUES(?,?)').run(key, '')
    })()
  }
  snapshot = readSchoolCacheValue<SchoolSnapshot>('snapshot')
  activeKey = key
}

export function readSchoolCacheValue<T>(key: string): T | null {
  const row = db!.prepare('SELECT value FROM state WHERE key=?').get(key) as { value: Buffer } | undefined
  return row ? JSON.parse(safeStorage.decryptString(row.value)) : null
}

export function saveSchoolCacheValue(key: string, value: unknown): void {
  db!.prepare('INSERT OR REPLACE INTO state VALUES(?,?)').run(key, safeStorage.encryptString(JSON.stringify(value)))
}

export function saveSchoolSnapshot(data: SchoolSnapshot): void {
  const next: SchoolSnapshot = {
    user: data.user, users: data.directoryUnchanged ? snapshot?.users ?? [] : data.users,
    organization: data.directoryUnchanged ? snapshot?.organization : data.organization,
    channels: data.channels, myTimetable: data.myTimetable, capabilities: data.capabilities,
    calendar: data.calendarUnchanged ? snapshot?.calendar : data.calendar,
    tasks: [], notifications: [], serverTime: data.serverTime
  }
  if (snapshot && JSON.stringify({...next,serverTime:snapshot.serverTime}) === JSON.stringify(snapshot)) return
  db!.transaction(() => {
    if (JSON.stringify(snapshot?.myTimetable) !== JSON.stringify(next.myTimetable)) db!.exec("DELETE FROM state WHERE key LIKE 'week:%'")
    const allowed = new Set(next.channels?.filter(c => !c.announcements && c.joined !== false).map(c => c.id))
    for (const row of db!.prepare('SELECT DISTINCT channel FROM messages').all() as {channel:string}[]) {
      if (!allowed.has(row.channel)) {
        db!.prepare('DELETE FROM messages WHERE channel=?').run(row.channel)
        db!.prepare('DELETE FROM state WHERE key=?').run('history:' + row.channel)
      }
    }
    saveSchoolCacheValue('snapshot', next)
  })()
  snapshot = next
}

export function cachedSchoolSnapshot(): SchoolSnapshot | null { return snapshot }

export function saveConversation(channel: string, history: Partial<ThreadHistory>): void {
  const messages = history.root ? [history.root, ...(history.messages ?? [])] : history.messages ?? []
  if (!messages.length || !snapshot?.channels?.some(c => c.id === channel && !c.announcements && c.joined !== false)) return
  const insert = db!.prepare(`INSERT INTO messages VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    value=excluded.value, version=excluded.version WHERE excluded.version >= messages.version`)
  db!.transaction(() => {
    for (const m of messages) {
      if (!m.id || !Number.isSafeInteger(m.seq)) continue
      insert.run(m.id, channel, m.parentId || '', m.seq, m.version ?? 0, safeStorage.encryptString(JSON.stringify(m)))
    }
  })()
}

export function cachedConversation(channel: string, parent: string, before?: number): ChannelHistory | ThreadHistory {
  if (!snapshot?.channels?.some(c => c.id === channel && !c.announcements && c.joined !== false)) throw new Error('저장된 채널이 없습니다.')
  const decode = (row: {value:Buffer}): ChannelMessage => JSON.parse(safeStorage.decryptString(row.value))
  const rows = db!.prepare('SELECT value FROM messages WHERE channel=? AND parent=? AND seq<? ORDER BY seq DESC LIMIT 101')
    .all(channel, parent, before ?? Number.MAX_SAFE_INTEGER) as {value:Buffer}[]
  const history = { messages: rows.slice(0,100).reverse().map(decode), hasMore: rows.length > 100 }
  if (!parent) return history
  const root = db!.prepare('SELECT value FROM messages WHERE channel=? AND id=?').get(channel,parent) as {value:Buffer} | undefined
  if (!root) throw new Error('이 PC에 저장된 답글이 없습니다.')
  return { ...history, root: decode(root), followed: false }
}
