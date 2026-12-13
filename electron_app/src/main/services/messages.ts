import { photoWidth } from '../../shared/message-rich'
import Database from 'better-sqlite3'
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import type { SentSource } from './message-upload'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { receivedColumns, storedRecipientKeys } from './received-recipients'
import { hasSharedInbox, openSharedInbox, sharedInboxPath, sentSourcesPath } from './shared-inbox'
import type { Message, MessageAttachment, MessageCounts, MessageDirection, MessagePageRequest, MessageReceipt, MessageRichContent } from '../../shared/types'

interface MessageRow {
  MessageKey: number
  MemoID: number
  IsUnRead: number
  Peer: string | null
  SenderKey: string | null
  Title: string | null
  ScheduledDate?: string | null
  MessageDate: string | null
  RichBody?: string | null
  MessageText: string | null
  FilePath: string | null
  CoolFile2SessionID: string | null
  LinkURL: string | null
  ReceiverKey: string | null
  ReferenceList: string | null
  CCList: string | null
  AnswerBack: string | null
  NativeKey?: number | null
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif'])
const RECEIVED_FILES = join(homedir(), 'Documents', 'CoolMessenger Files', 'Received Files')
const MAX_RICH_BODY_BYTES = 8 * 1024 * 1024
const MAX_SENT_RICH_BODY_BYTES = 32 * 1024 * 1024
interface ReceivedFileIndex {
  expiresAt: number
  files: Map<string, string[]>
}

interface DatabaseSnapshot {
  sourcePath: string
  sourceSignature: string
  directory: string
  path: string
}

interface RecentMessageCache {
  sourceSignature: string
  messages: Message[]
}

const receivedFileIndexes = new Map<string, ReceivedFileIndex>()
const recentMessageCaches = new Map<string, RecentMessageCache>()
let databaseSnapshot: DatabaseSnapshot | undefined

function fileSignature(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return '-'
  }
}

function databaseSourceSignature(dbPath: string): string {
  return ['', '-wal'].map((suffix) => `${suffix}:${fileSignature(dbPath + suffix)}`).join('|')
}

function cleanupDatabaseSnapshot(snapshot: DatabaseSnapshot | undefined): void {
  if (!snapshot) return
  try { rmSync(snapshot.directory, { recursive: true, force: true }) } catch { /* Best-effort temporary cleanup. */ }
  if (snapshot === databaseSnapshot) databaseSnapshot = undefined
}

function ensureDatabaseSnapshot(dbPath: string): DatabaseSnapshot {
  const sourcePath = resolve(dbPath)
  const sourceSignature = databaseSourceSignature(sourcePath)
  if (databaseSnapshot?.sourcePath === sourcePath && databaseSnapshot.sourceSignature === sourceSignature && existsSync(databaseSnapshot.path)) {
    return databaseSnapshot
  }

  const directory = mkdtempSync(join(tmpdir(), 'coolcalendar-udb-'))
  const path = join(directory, basename(sourcePath))
  try {
    copyFileSync(sourcePath, path)
    for (const suffix of ['-wal']) {
      if (existsSync(sourcePath + suffix)) copyFileSync(sourcePath + suffix, path + suffix)
    }
  } catch (error) {
    cleanupDatabaseSnapshot({ sourcePath, sourceSignature, directory, path })
    throw error
  }

  const previous = databaseSnapshot
  databaseSnapshot = { sourcePath, sourceSignature, directory, path }
  recentMessageCaches.clear()
  cleanupDatabaseSnapshot(previous)
  return databaseSnapshot
}

function readDatabase<T>(dbPath: string, reader: (db: Database.Database) => T, initializeShared = false): T {
  const shared = initializeShared || hasSharedInbox(dbPath)
  const sourcePath = resolve(dbPath)
  let directError: unknown
  try {
    const db = shared ? openSharedInbox(sourcePath, { view: true, verifyKeys: initializeShared }) : new Database(sourcePath, { readonly: true, fileMustExist: true, timeout: 750 })
    try {
      return reader(db)
    } finally {
      db.close()
    }
  } catch (error) {
    directError = error
  }

  try {
    const snapshot = ensureDatabaseSnapshot(sourcePath)
    const db = shared ? openSharedInbox(sourcePath, { snapshot: snapshot.path, view: true }) : new Database(snapshot.path, { readonly: true, fileMustExist: true })
    try {
      return reader(db)
    } finally {
      db.close()
    }
  } catch {
    throw directError
  }
}

process.once('exit', () => cleanupDatabaseSnapshot(databaseSnapshot))

function refreshReceivedFileIndex(root: string): Map<string, string[]> {
  const cached = receivedFileIndexes.get(root)
  if (cached && Date.now() < cached.expiresAt) return cached.files
  const next = new Map<string, string[]>()
  const pending = [root]
  let visited = 0
  while (pending.length > 0 && visited < 20_000) {
    const directory = pending.pop()!
    let entries
    try { entries = readdirSync(directory, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const target = join(directory, entry.name)
      if (entry.isDirectory()) pending.push(target)
      else if (entry.isFile()) {
        const key = entry.name.toLocaleLowerCase('ko')
        next.set(key, [...(next.get(key) ?? []), target])
      }
      visited += 1
      if (visited >= 20_000) break
    }
  }
  receivedFileIndexes.set(root, { files: next, expiresAt: Date.now() + 60_000 })
  return next
}

function matchingFile(path: string, expectedSize: number): boolean {
  if (!path) return false
  try {
    const info = statSync(path)
    return info.isFile() && (expectedSize <= 0 || info.size === expectedSize)
  } catch { return false }
}

function localAttachmentPath(sourcePath: string, name: string, size: number, direction: MessageDirection, searchDirectories: string[]): string {
  if (direction === 'send') return matchingFile(sourcePath, size) ? sourcePath : ''
  // A received path describes the sender's computer, even on a shared PC.
  // Legacy Gentoo downloads have no local record. Only infer a unique match.
  if (!name || /[\\/:]/.test(name) || name === '.' || name === '..' || !(size > 0)) return ''
  const roots = new Set([...searchDirectories, RECEIVED_FILES].filter(Boolean).map(directory => resolve(directory)))
  const normalizedName = name.toLocaleLowerCase('ko')
  let candidate = ''
  for (const root of roots) {
    const direct = join(root, name)
    const paths = refreshReceivedFileIndex(root).get(normalizedName) ?? []
    for (const path of [direct, ...paths]) {
      if (!matchingFile(path, size)) continue
      const same = process.platform === 'win32' ? candidate.toLowerCase() === path.toLowerCase() : candidate === path
      if (candidate && !same) return ''
      candidate = path
    }
  }
  return candidate
}

// Called by the attachment worker. Stream only when preparing a new forward,
// not on every render of the sent folder.
function sourceDigest(path: string): string {
  const hash = createHash('sha256'), buffer = Buffer.alloc(256 * 1024)
  const fd = openSync(path, 'r')
  try {
    let bytes
    while ((bytes = readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, bytes))
    return hash.digest('hex')
  } finally { closeSync(fd) }
}

export function resolveMessageAttachmentPaths(
  attachments: MessageAttachment[],
  direction: MessageDirection,
  savedFiles: Array<{ path: string; size: number } | undefined>,
  searchDirectories?: string[],
  sent?: { dbPath: string; session: string; verify: boolean }
): string[] {
  if (direction === 'send' && sent?.session) {
    const path = sentSourcesPath(sent.dbPath, sent.session)
    try {
      const sources: SentSource[] = JSON.parse(readFileSync(path, 'utf8'))
      return attachments.map((file, index) => {
        const source = sources[index]
        if (!source || source.name !== file.name) return ''
        try {
          const info = statSync(source.path)
          if (!info.isFile() || info.size !== file.size || (sent.verify && sourceDigest(source.path) !== source.sha256)) return ''
          return source.path
        } catch { return '' }
      })
    } catch (error) {
      // Only legacy/native messages lack this record. Corrupt records must
      // not silently fall back to an unrelated file with the displayed name.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return attachments.map(() => '')
    }
  }
  return attachments.map((attachment, index) => {
    const saved = savedFiles[index]
    if (saved) {
      try {
        const info = statSync(saved.path)
        if (info.isFile() && info.size === saved.size) return saved.path
      } catch { /* The downloaded file may have been moved or deleted. */ }
    }
    return searchDirectories ? localAttachmentPath(attachment.sourcePath, attachment.name, attachment.size, direction, searchDirectories) : ''
  })
}

export function parseMessageAttachments(rawValue: string): MessageAttachment[] {
  const raw = String(rawValue || '').trim()
  if (!raw) return []
  if (!raw.startsWith('|')) {
    const name = basename(raw)
    return [{ name, size: 0, sourcePath: raw, localPath: '', kind: IMAGE_EXTENSIONS.has(extname(name).toLowerCase()) ? 'image' : 'file' }]
  }
  const parts = raw.split('|')
  const count = Math.min(Number(parts[1]) || 0, Math.floor((parts.length - 2) / 3))
  const sizes = String(parts[2] || '').split(';').slice(1).map((value) => Number(value) || 0)
  const attachments: MessageAttachment[] = []
  for (let index = 0; index < count; index += 1) {
    const directory = String(parts[3 + index * 3] || '').trim()
    const name = String(parts[4 + index * 3] || '').trim()
    if (!name) continue
    const sourcePath = directory ? join(directory, name) : name
    attachments.push({
      name,
      size: sizes[index] || 0,
      sourcePath,
      localPath: '',
      kind: IMAGE_EXTENSIONS.has(extname(name).toLowerCase()) ? 'image' : 'file'
    })
  }
  return attachments
}

function encodedKeys(value: string): number[] {
  const parts = String(value || '').split('|').filter(Boolean)
  const count = Math.max(0, Number(parts[0]) || 0)
  return parts.slice(1, count + 1).map(Number).filter((key) => Number.isInteger(key) && key > 0)
}

function answerBackDates(value: string): Map<number, string> {
  const parts = String(value || '').split('|').filter(Boolean)
  const count = Math.max(0, Number(parts[0]) || 0)
  const dates = new Map<number, string>()
  for (let index = 0; index < count && 2 + index * 2 < parts.length; index += 1) {
    const key = Number(parts[1 + index * 2])
    const receivedAt = String(parts[2 + index * 2] || '').trim()
    if (Number.isInteger(key) && key > 0 && receivedAt) dates.set(key, receivedAt)
  }
  return dates
}

function sentMessageReceipts(row: MessageRow, memberNames: Map<number, string>): MessageReceipt[] {
  const keys = encodedKeys(String(row.ReceiverKey || ''))
  const everyone = [...new Set([...keys, ...storedRecipientKeys(row.CCList)])]
  const receivedDates = answerBackDates(String(row.AnswerBack || ''))
  const displayNames = String(row.Peer || '').split(';').map((name) => name.trim()).filter(Boolean)
  return everyone.map((memberKey, index) => ({
    memberKey,
    ...(index >= keys.length && { cc: true }),
    recipient: (index < keys.length && displayNames[index]) || memberNames.get(memberKey) || `수신자 ${memberKey}`,
    received: receivedDates.has(memberKey),
    receivedAt: receivedDates.get(memberKey) || ''
  }))
}

function messageFromRow(row: MessageRow, incoming: boolean, memberNames: Map<number, string>): Message {
  const direction: MessageDirection = incoming ? 'recv' : 'send'
  const scheduledMs = row.ScheduledDate ? Date.parse(row.ScheduledDate.replace(/\s*\([^)]*\)$/, '').replaceAll('/', '-').replace(' ', 'T')) : NaN
  const filePath = String(row.FilePath ?? '').trim()
  return {
    key: Number(row.MessageKey),
    memoId: Number(row.MemoID),
    surveyId: messageSurveyId(richMessageHtml(row.RichBody)),
    direction,
    ...(row.NativeKey !== undefined && { inOfficialInbox: row.NativeKey !== null }),
    unread: incoming && Number(row.IsUnRead) !== 0,
    recalled: false,
    peer: String(row.Peer ?? '').trim(),
    senderKey: incoming ? Number(String(row.SenderKey || '').match(/(\d+)\|?$/)?.[1]) || undefined : undefined,
    title: String(row.Title ?? '').trim(),
    ...(!incoming && Number.isFinite(scheduledMs) && scheduledMs > 0 && { scheduledFor: new Date(scheduledMs).toISOString() }),
    whenText: String(row.MessageDate ?? '').trim(),
    body: String(row.MessageText ?? ''),
    filePath,
    fileSessionId: String(row.CoolFile2SessionID ?? '').trim(),
    attachments: parseMessageAttachments(filePath),
    linkUrl: String(row.LinkURL ?? '').trim(),
    ...(incoming && {
      recipients: receivedPeople(row.ReferenceList, memberNames),
      ccRecipients: receivedPeople(row.CCList, memberNames)
    }),
    receipts: incoming ? [] : sentMessageReceipts(row, memberNames)
  }
}

function receivedPeople(list: string | null, memberNames: Map<number, string>) {
  return storedRecipientKeys(list).map(memberKey => ({ memberKey, name: memberNames.get(memberKey) || `수신자 ${memberKey}` }))
}

function messageColumns(db: Database.Database, incoming: boolean): string {
  const personColumn = incoming ? 'Sender' : 'Receiver'
  const dateColumn = incoming ? 'ReceiveDate' : 'SendDate'
  const columns = incoming ? receivedColumns(db) : undefined
  const sentColumns = new Set(incoming ? [] : (db.pragma('table_info(tbl_send)') as { name: string }[]).map(column => column.name))
  const hasSchedule = sentColumns.has('ScheduledDate')
  return `MessageKey,
      ${hasSchedule ? 'ScheduledDate' : 'NULL AS ScheduledDate'},
      ${columns?.has('NativeKey') ? 'NativeKey,' : ''}
      COALESCE(MemoID, 0) AS MemoID,
      ${incoming ? 'COALESCE(IsUnRead, 0)' : '0'} AS IsUnRead,
      COALESCE(${personColumn}, '') AS Peer,
      ${incoming ? "COALESCE(SenderKey, '')" : "''"} AS SenderKey,
      COALESCE(Title, '') AS Title,
      COALESCE(${dateColumn}, '') AS MessageDate,
      COALESCE(MessageBody, '') AS RichBody,
      COALESCE(MessageText, '') AS MessageText,
      COALESCE(FilePath, '') AS FilePath,
      ${incoming || sentColumns.has('CoolFile2SessionID') ? "COALESCE(CoolFile2SessionID, '')" : "''"} AS CoolFile2SessionID,
      COALESCE(LinkURL, '') AS LinkURL,
      ${columns?.has('ReferenceList') ? 'ReferenceList' : 'NULL AS ReferenceList'},
      ${columns?.has('CCList') || sentColumns.has('CCList') ? 'CCList' : 'NULL AS CCList'},
      ${incoming ? "''" : "COALESCE(ReceiverKey, '')"} AS ReceiverKey,
      ${incoming ? "''" : "COALESCE(AnswerBack, '')"} AS AnswerBack`
}

function readTable(db: Database.Database, table: 'tbl_recv' | 'tbl_send', limit: number, memberNames: Map<number, string>): Message[] {
  const incoming = table === 'tbl_recv'
  const rows = db.prepare(`
    SELECT ${messageColumns(db, incoming)}
    FROM ${table}
    ORDER BY MessageKey DESC
    LIMIT ?
  `).all(limit) as MessageRow[]

  return rows.reverse().map((row) => messageFromRow(row, incoming, memberNames))
}

export function readReceivedMessagesAfter(dbPath: string, afterKey: number, limit = 500): Message[] {
  if (!dbPath || !existsSync(dbPath)) throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  const safeAfterKey = Number.isInteger(afterKey) && afterKey > 0 ? afterKey : 0
  const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)))
  return readDatabase(resolve(dbPath), (db) => {
    const memberNames = new Map((db.prepare(`
      SELECT K_MemberID, COALESCE(MemberName, '') AS MemberName FROM tbl_member
    `).all() as Array<{ K_MemberID: number; MemberName: string }>).map((row) => [Number(row.K_MemberID), String(row.MemberName || '').trim()]))
    const rows = db.prepare(`
      SELECT ${messageColumns(db, true)}
      FROM tbl_recv
      WHERE MessageKey > ?
      ORDER BY MessageKey ASC
      LIMIT ?
    `).all(safeAfterKey, safeLimit) as MessageRow[]
    return rows.map((row) => messageFromRow(row, true, memberNames))
  })
}

export interface MessagePageSlice {
  messages: Message[]
  hasMore: boolean
  nextBeforeKey?: number
}

function likePattern(value: string): string {
  return `%${value.replace(/[!%_]/g, (character) => `!${character}`)}%`
}

export function readMessagePage(
  dbPath: string,
  request: MessagePageRequest,
  allowedMessageKeys?: number[]
): MessagePageSlice {
  if (!dbPath || !existsSync(dbPath)) throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  const incoming = request.readFilter !== 'sent'
  const table = incoming ? 'tbl_recv' : 'tbl_send'
  const personColumn = incoming ? 'Sender' : 'Receiver'
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(request.limit) || 100)))
  const beforeKey = Number(request.beforeKey)
  const conditions: string[] = []
  const parameters: Array<number | string> = []

  if (Number.isInteger(beforeKey) && beforeKey > 0) {
    conditions.push('MessageKey < ?')
    parameters.push(beforeKey)
  }
  if (request.readFilter === 'unread') conditions.push('COALESCE(IsUnRead, 0) <> 0')
  else if (request.readFilter === 'read') conditions.push('COALESCE(IsUnRead, 0) = 0')
  if (request.messageFilter === 'attachment') conditions.push("TRIM(COALESCE(FilePath, '')) <> ''")

  const normalizedQuery = String(request.query || '').trim()
  if (normalizedQuery) {
    const pattern = likePattern(normalizedQuery)
    conditions.push(`(
      COALESCE(${personColumn}, '') LIKE ? ESCAPE '!'
      OR COALESCE(Title, '') LIKE ? ESCAPE '!'
      OR COALESCE(MessageText, '') LIKE ? ESCAPE '!'
      OR COALESCE(FilePath, '') LIKE ? ESCAPE '!'
    )`)
    parameters.push(pattern, pattern, pattern, pattern)
  }

  if (allowedMessageKeys) {
    const keys = [...new Set(allowedMessageKeys.map(Number).filter((key) => Number.isInteger(key) && key > 0))].slice(0, 500)
    if (keys.length === 0) return { messages: [], hasMore: false }
    conditions.push(`MessageKey IN (${keys.map(() => '?').join(', ')})`)
    parameters.push(...keys)
  }

  parameters.push(safeLimit + 1)
  return readDatabase(resolve(dbPath), (db) => {
    const memberNames = new Map((db.prepare(`
      SELECT K_MemberID, COALESCE(MemberName, '') AS MemberName FROM tbl_member
    `).all() as Array<{ K_MemberID: number; MemberName: string }>).map((row) => [Number(row.K_MemberID), String(row.MemberName || '').trim()]))
    const rows = db.prepare(`
      SELECT ${messageColumns(db, incoming)}
      FROM ${table}
      ${conditions.length > 0 ? `WHERE ${conditions.join('\n        AND ')}` : ''}
      ORDER BY MessageKey DESC
      LIMIT ?
    `).all(...parameters) as MessageRow[]
    const hasMore = rows.length > safeLimit
    const messages = rows.slice(0, safeLimit).map((row) => messageFromRow(row, incoming, memberNames))
    return {
      messages,
      hasMore,
      nextBeforeKey: hasMore ? messages.at(-1)?.key : undefined
    }
  })
}

export function readMessageCounts(dbPath: string): MessageCounts {
  if (!dbPath || !existsSync(dbPath)) throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  return readDatabase(resolve(dbPath), (db) => {
    const received = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN COALESCE(IsUnRead, 0) <> 0 THEN 1 ELSE 0 END), 0) AS UnreadCount,
        COALESCE(SUM(CASE WHEN COALESCE(IsUnRead, 0) = 0 THEN 1 ELSE 0 END), 0) AS ReadCount
      FROM tbl_recv
    `).get() as { UnreadCount: number; ReadCount: number }
    const sent = db.prepare('SELECT COUNT(*) AS SentCount FROM tbl_send').get() as { SentCount: number }
    return {
      unread: Number(received.UnreadCount) || 0,
      read: Number(received.ReadCount) || 0,
      sent: Number(sent.SentCount) || 0
    }
  })
}

// Survey markers live in compressed HTML, so a SQL title/LIKE filter would miss
// valid surveys. Scan on the message worker, then load only matching messages.
export function readSurveyMessages(dbPath:string):Message[] {
  if(!dbPath||!existsSync(dbPath))throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  const matches=readDatabase(resolve(dbPath),db=>{
    const result:{recv:number[];send:number[]}={recv:[],send:[]}
    for(const direction of ['recv','send'] as const){
      const rows=db.prepare(`SELECT MessageKey, MessageBody FROM tbl_${direction} WHERE COALESCE(MessageBody,'') <> '' ORDER BY MessageKey DESC`).iterate() as Iterable<{MessageKey:number;MessageBody:string}>
      for(const row of rows)if(messageSurveyId(richMessageHtml(row.MessageBody)))result[direction].push(row.MessageKey)
    }
    return result
  })
  const messages:Message[]=[]
  for(const direction of ['recv','send'] as const){
    const keys=matches[direction]
    for(let offset=0;offset<keys.length;offset+=500){
      messages.push(...readMessagePage(dbPath,{readFilter:direction==='recv'?'inbox':'sent',messageFilter:'all',query:'',limit:500},keys.slice(offset,offset+500)).messages)
    }
  }
  return messages.filter(message=>message.surveyId)
}

export function readInboxHighKey(dbPath: string, initializeShared = false): number {
  return readDatabase(resolve(dbPath), db => Number(db.prepare('SELECT COALESCE(MAX(MessageKey), 0) FROM tbl_recv').pluck().get()), initializeShared)
}

export function readNewestReceivedMessageKey(dbPath: string): number {
  if (!dbPath || !existsSync(dbPath)) return 0
  try { return readInboxHighKey(dbPath) } catch { return 0 }
}

export function readRecentMessages(dbPath: string, limit = 250, includeSent = false): Message[] {
  if (!dbPath || !existsSync(dbPath)) throw new Error('CoolMessenger UDB 파일을 찾을 수 없습니다.')
  const sourcePath = resolve(dbPath)
  const sourceSignature = databaseSourceSignature(sourcePath) + databaseSourceSignature(sharedInboxPath(sourcePath))
  const cacheKey = `${sourcePath}|${limit}|${includeSent ? 1 : 0}`
  const cached = recentMessageCaches.get(cacheKey)
  if (cached?.sourceSignature === sourceSignature) return cached.messages

  const messages = readDatabase(sourcePath, (db) => {
    const memberNames = new Map((db.prepare(`
      SELECT K_MemberID, COALESCE(MemberName, '') AS MemberName FROM tbl_member
    `).all() as Array<{ K_MemberID: number; MemberName: string }>).map((row) => [Number(row.K_MemberID), String(row.MemberName || '').trim()]))
    const messages = readTable(db, 'tbl_recv', limit, memberNames)
    if (includeSent) messages.push(...readTable(db, 'tbl_send', limit, memberNames))
    return messages.sort((a, b) => a.key - b.key)
  })
  recentMessageCaches.set(cacheKey, { sourceSignature, messages })
  if (recentMessageCaches.size > 8) recentMessageCaches.delete(recentMessageCaches.keys().next().value!)
  return messages
}

function richMessageHtml(value: unknown, maxOutputLength = MAX_RICH_BODY_BYTES): string {
  const body = String(value || '')
  try {
    if (body.startsWith('{COMP}')) {
      const compressed = Buffer.from(body.slice(6), 'base64')
      // Bound expansion of untrusted input while allowing photo-heavy messages.
      const budget = Math.min(0x3ffffffe, Math.max(maxOutputLength, compressed.length * 16))
      return inflateSync(compressed, { maxOutputLength: budget }).toString('utf16le')
    }
    if (body.includes('\0')) return Buffer.from(body, 'binary').toString('utf16le')
    return body
  } catch {
    return ''
  }
}

export function messageSurveyId(html:string):number|undefined {
  const tags=html.match(/<div\b[^>]{0,2000}>/gi)||[]
  for(const tag of tags){
    const id=tag.match(/\bid\s*=\s*(?:["']CoolMessengerSurveyID["']|CoolMessengerSurveyID(?=\s|>))/i)
    if(!id)continue
    const value=tag.match(/\bclass\s*=\s*(?:["'](\d+)["']|(\d+)(?=\s|>))/i)
    const number=Number(value?.[1]||value?.[2]);if(Number.isSafeInteger(number)&&number>0&&number<=2147483647)return number
  }
  return undefined
}

function decodeHtmlEntities(value: string): string {
  const character = (code: number): string => code <= 0x10ffff ? String.fromCodePoint(code) : '�'
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => character(Number.parseInt(code, 16)))
    .replace(/&#([0-9]+);/g, (_match, code: string) => character(Number(code)))
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')
}

function htmlText(value: string): string {
  const withBreaks = value
    .replace(/<img\b[^>]*>/gi, tag => tag.includes(' data-cool-emoticon="1"') ? '[이모티콘]' : '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/(div|p|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(withBreaks)
    .replaceAll('\r', '')
    .replace(/[\t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function receivedMessageText(richBody: string): string {
  return htmlText(richMessageHtml(richBody))
}

function imageSource(tag: string): string {
  const match = tag.match(/\bsrc\s*=\s*(["'])(.*?)\1/is)
  if (!match) return ''
  let source = decodeHtmlEntities(String(match[2] || '').trim())
  const dataMatch = source.match(/^data:(image\/[a-z0-9.+-]+);base64,\s*([\s\S]+)$/i)
  if (dataMatch) source = `data:${dataMatch[1]};base64,${dataMatch[2].replace(/\s/g, '')}`
  if (!source.startsWith('data:image/')) return ''
  return source
}

export function decodeMessageRichContent(value: unknown, direction: MessageDirection): MessageRichContent {
  const images: string[] = []
  const maxBodyBytes = direction === 'send' ? MAX_SENT_RICH_BODY_BYTES : MAX_RICH_BODY_BYTES
  const html = richMessageHtml(value, maxBodyBytes).replace(/<img\b[^>]*>/gi, tag => {
    const source = imageSource(tag)
    if (!source) return ''
    const index = images.push(source) - 1
    const width = photoWidth(tag.match(/\swidth\s*=\s*["']?(\d+)(?=["'\s/>])/i)?.[1])
    return `<img${width ? ` width="${width}"` : ''} data-message-image="${index}"${tag.includes(' data-cool-emoticon="1"') ? ' data-cool-emoticon="1"' : ''}>`
  })
  return { html, images }
}

export function readMessageRichContent(dbPath: string, messageKey: number, direction: MessageDirection = 'recv'): MessageRichContent {
  const images: string[] = []
  if (!dbPath || !existsSync(dbPath)) return { html: '', images }
  return readDatabase(dbPath, (db) => {
    const table = direction === 'send' ? 'tbl_send' : 'tbl_recv'
    const row = db.prepare(`SELECT MessageBody FROM ${table} WHERE MessageKey = ?`).get(messageKey) as { MessageBody?: unknown } | undefined
    return decodeMessageRichContent(row?.MessageBody, direction)
  })
}

export function normalizeText(value: string): string {
  return (value || '')
    .replaceAll('\0', '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n')
}

export function messageBaseDate(message: Message): string {
  const match = message.whenText.match(/(\d{4})\/(\d{2})\/(\d{2})/)
  if (match) return `${match[1]}-${match[2]}-${match[3]}`
  return new Date().toLocaleDateString('sv-SE')
}

export function summarizeMessage(message: Message): string {
  const body = normalizeText(message.body)
  const core = (body || message.title || '(내용 없음)').slice(0, 120)
  const source = `${message.title}\n${body}`
  const tags = [
    ['긴급', '긴급'], ['마감', '마감'], ['까지', '기한'], ['공지', '공지'],
    ['안내', '안내'], ['요청', '요청'], ['회의', '회의'], ['첨부', '첨부']
  ].filter(([keyword]) => source.includes(keyword)).map(([, tag]) => tag)
  return `[${[...new Set(tags)].join(', ') || '일반'}] ${core}${core.length >= 120 ? '…' : ''}`
}

export function buildEventDescription(message: Message): string {
  const parts = [
    `상대: ${message.peer}`,
    `원본 일시: ${message.whenText}`,
    '',
    summarizeMessage(message),
    '',
    normalizeText(message.body)
  ]
  if (message.attachments.length > 0) parts.push('', `첨부: ${message.attachments.map((attachment) => attachment.name).join(', ')}`)
  if (message.linkUrl) parts.push('', `링크: ${message.linkUrl}`)
  return parts.join('\n').trim()
}
