import type { ReportUpload } from '../../shared/upload-progress'
import { constants as bufferLimits } from 'node:buffer'
import { scheduleDelay } from '../../shared/message-schedule'
import type { SurveyAnswer, SurveyView, SurveyStatistics, SurveyDraft, SurveyCreated } from '../../shared/survey'
import { parseSurvey, parseSurveyReply, parseSurveyStatistics, parseSurveyParticipation, parseSurveyResponses, statisticsFromResponses, SurveyCountError, encodeSurveyReply, encodeSurveyDraft, surveyInt } from './surveys'
import { escapeMessageText, messageDocumentHtml } from '../../shared/message-rich'
import { messageAttachments, messageImage } from './message-compose-assets'
import { uploadMessageFiles } from './message-upload'
import { MessengerDatabase } from './messenger-database'
import { InboxSync } from './messenger-sync'
import type { IncomingMemo, IncomingReceipt, MemberRow, ReceiptRow } from './messenger-db'
import { parseJsonMemos } from './messenger-incoming-json'
import iconv from 'iconv-lite'
import { KISA_SEED_CBC } from 'kisa-seed'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { Socket } from 'node:net'
import { deflateSync } from 'node:zlib'
import { powerMonitor } from 'electron'
import type {
  ContactPresence,
  DeliveryEvent,
  DeliveryReport,
  SentCopyRequest,
  MarkReadResult,
  MessengerAccount,
  MessengerContact,
  MessengerDirectory,
  MessengerGroup,
  RecallMessageInput,
  RecallMessageResult,
  SendMessageInput,
  SendMessageResult
} from '../../shared/types'

const CONNECT_REGISTRY = 'HKCU\\Software\\Jiransoft\\CoolMsg50\\Option\\Connect'
const INFORMATION_REGISTRY = 'HKCU\\Software\\Jiransoft\\CoolMsg50\\Information'
const AWAY_REGISTRY = 'HKCU\\Software\\Jiransoft\\CoolMsg50\\Option\\OffMsg'
const MAIN_SERVER_PORT = 55051
const DIRECTORY_SERVER_PORT = 55052
const SUPPORTED_MESSENGER_VERSION = '5.75.80.2'
const SEED_KEY = Buffer.from('      1197667669', 'ascii')
const SEED_IV = Buffer.from('0123456789012345', 'ascii')

interface RegistryValues {
  ServerAddress?: string
  MessengerVersion?: string
  AutoMsgOff?: string
  AutoMsgOffTimer?: string
}

export interface MessengerCredentials extends MessengerAccount {
  version: string
  password: string
  passwordHash: string
}

interface PendingSend {
  resolve: (memoId: number) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface PendingRecall {
  resolve: () => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

class AcceptedButNotSaved extends Error {}
class DefiniteSendFailure extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DefiniteSendFailure'
  }
}

interface DirectoryData {
  groups: Array<{ key: number; name: string; memberKeys: number[] }>
  contacts: Array<{ key: number; name: string; displayName: string; extension: string }>
}

export const EMPTY_MESSENGER_DIRECTORY: MessengerDirectory = {
  connected: false,
  syncing: false,
  groups: [],
  contacts: [],
  error: '',
  updatedAt: ''
}

function queryRegistry(path: string, name?: string): RegistryValues {
  const rawOutput = execFileSync('reg.exe', ['query', path, ...(name ? ['/v', name] : [])], { windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'] })
  let output: string
  try {
    output = new TextDecoder('utf-8', { fatal: true }).decode(rawOutput)
  } catch {
    output = iconv.decode(rawOutput, 'cp949')
  }
  const values: Record<string, string> = {}
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s+(\S+)\s+REG_\w+\s+(.*)$/)
    if (match) values[match[1]] = match[2].trim()
  }
  return values
}

export function messengerCredentials(account: MessengerAccount, password: string): MessengerCredentials {
  let version = SUPPORTED_MESSENGER_VERSION
  try { version = queryRegistry(INFORMATION_REGISTRY).MessengerVersion || version } catch { /* Gentoo is optional. */ }
  return {
    ...account,
    version,
    password,
    passwordHash: createHash('sha256').update(iconv.encode(password, 'cp949')).digest('base64')
  }
}

export function readGentooHost(): string {
  try { return String(queryRegistry(CONNECT_REGISTRY, 'ServerAddress').ServerAddress || '').trim() }
  catch { return '' }
}

function loadAwaySettings(): { enabled: boolean; idleSeconds: number } {
  try {
    const values = queryRegistry(AWAY_REGISTRY)
    const minutes = Number(values.AutoMsgOffTimer || 5)
    return {
      enabled: Number(values.AutoMsgOff || 0) !== 0,
      idleSeconds: Math.max(1, Number.isFinite(minutes) ? minutes : 5) * 60
    }
  } catch {
    return { enabled: true, idleSeconds: 5 * 60 }
  }
}

function seedEncrypt(plain: Buffer): Buffer {
  return Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(SEED_KEY, SEED_IV, plain, 0, plain.length))
}

function seedDecrypt(ciphertext: Buffer): Buffer {
  return Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(SEED_KEY, SEED_IV, ciphertext, 0, ciphertext.length))
}

function int32(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeInt32BE(value)
  return buffer
}

function uint32(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value)
  return buffer
}

function wideString(value: string): Buffer {
  return Buffer.concat([Buffer.from(value, 'utf16le'), Buffer.alloc(2)])
}

function narrowString(value: string): Buffer {
  return Buffer.concat([Buffer.from(value, 'ascii'), Buffer.alloc(1)])
}

function encryptedFrame(command: number, payload: Buffer = Buffer.alloc(0), count = 0): Buffer {
  const encrypted = seedEncrypt(Buffer.concat([int32(command), int32(0), int32(count), int32(0), payload]))
  return Buffer.concat([uint32(encrypted.length), encrypted])
}

function plainFrame(command: number, payload = Buffer.alloc(0)): Buffer {
  const body = Buffer.concat([int32(command), Buffer.alloc(12), payload])
  return Buffer.concat([uint32(body.length), body])
}

function senderKey(value: string): number {
  const match = value.match(/(\d+)\|?$/)
  const parsed = Number(match?.[1])
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('보낸 사람의 서버 식별 번호를 확인할 수 없습니다.')
  return parsed
}

function escapeMessageHtml(value: string): string {
  return escapeMessageText(value).replace(/\r?\n/g, '<br>')
}

function compressedMessageBody(body: string, richHtml?: string): string {
  const html = richHtml || `<div style="line-height: 1.35;"><code>${escapeMessageHtml(body)}</code></div>`
  return deflateSync(Buffer.from(html, 'utf16le')).toString('base64')
}

function outgoingDate(now = new Date()): string {
  const weekday = '일월화수목금토'[now.getDay()]
  return `${protocolDate(now)} (${weekday})`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function protocolDate(date: Date): string {
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`
}

function receiptTimestamp(): string {
  const now = new Date()
  const weekday = '일월화수목금토'[now.getDay()]
  return `${protocolDate(now)} (${weekday})`
}

function ipv4(address: string | undefined): string {
  const value = String(address || '').replace(/^::ffff:/, '')
  const parts = value.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    throw new Error('쿨메신저 서버에 사용할 로컬 IP 주소를 확인할 수 없습니다.')
  }
  return value
}

function ipv4Bytes(address: string | undefined): Buffer {
  return Buffer.from(ipv4(address).split('.').map(Number))
}

class BufferReader {
  private offset = 0

  constructor(private readonly buffer: Buffer) {}

  remaining(): number { return this.buffer.length - this.offset }

  u8(): number {
    this.ensure(1)
    return this.buffer[this.offset++]
  }

  u32(): number {
    this.ensure(4)
    const result = this.buffer.readUInt32BE(this.offset)
    this.offset += 4
    return result
  }

  i32(): number {
    this.ensure(4)
    const result = this.buffer.readInt32BE(this.offset)
    this.offset += 4
    return result
  }

  peekU32(): number {
    this.ensure(4)
    return this.buffer.readUInt32BE(this.offset)
  }

  memberKeys(): number[] {
    const count = this.u32()
    if (count > Math.floor(this.remaining() / 4)) throw new Error('수신자 목록이 잘렸습니다.')
    return Array.from({ length: count }, () => this.u32())
  }

  unixTime(): number {
    this.ensure(4)
    const seconds = this.buffer.readUInt32LE(this.offset)
    this.offset += 4
    return seconds
  }

  // A queued read report uses a UTF-16 sender-local key where an ordinary
  // memo has a zero-terminated compressed byte string. Only consume a full
  // numeric key with its empty title and the report type marker.
  queuedReceiptKey(): number | undefined {
    let end = this.offset
    while (end + 1 < this.buffer.length && end - this.offset < 20) {
      const digit = this.buffer.readUInt16LE(end)
      if (digit < 48 || digit > 57) break
      end += 2
    }
    if (end === this.offset || end + 5 > this.buffer.length ||
        this.buffer.readUInt32LE(end) !== 0 || this.buffer[end + 4] !== 0xe4) return
    return Number(this.wide())
  }

  narrow(): string {
    const end = this.buffer.indexOf(0, this.offset)
    if (end < 0) throw new Error('수신 쪽지 본문이 잘렸습니다.')
    const result = this.buffer.toString('latin1', this.offset, end)
    this.offset = end + 1
    return result
  }

  wide(): string {
    let end = this.offset
    while (end + 1 < this.buffer.length && (this.buffer[end] !== 0 || this.buffer[end + 1] !== 0)) end += 2
    if (end + 1 >= this.buffer.length) throw new Error('수신 문자열의 끝을 찾을 수 없습니다.')
    const result = this.buffer.subarray(this.offset, end).toString('utf16le')
    this.offset = end + 2
    return result
  }

  private ensure(length: number): void {
    if (this.offset + length > this.buffer.length) throw new Error('수신 데이터가 예상보다 짧습니다.')
  }
}

function validReceiptDate(value: string): boolean {
  return /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}(?: \((?:[A-Za-z]{3}|[일월화수목금토])\))?$/.test(value)
}

type DeliveryBatch = { memos: IncomingMemo[]; receipts: IncomingReceipt[]; invalidReceipts: number }

export function parseIncomingMemos(frame: Buffer, userKey: number): IncomingMemo[] {
  return parseIncomingDelivery(frame, userKey).memos
}

export function parseIncomingDelivery(frame: Buffer, userKey: number): DeliveryBatch {
  const batch: DeliveryBatch = { memos: [], receipts: [], invalidReceipts: 0 }
  if (frame.length < 20 || userKey <= 0) return batch
  const command = frame.readInt32BE(0)
  const payload = frame.subarray(16)
  // A single-recipient binary frame starts with the recipient key.
  const liveJson = command === 9 || (command === 8 && payload.readUInt32BE(0) !== userKey)
  if (liveJson || command === 62 || (command === 10 && payload.readUInt32BE(0) !== userKey)) {
    const memos = parseJsonMemos(command, payload, userKey, outgoingDate())
    if (memos) return { ...batch, memos }
  }
  const reader = new BufferReader(payload)
  if (command === 8 || command === 9) {
    if (frame.length <= 48) return batch // A routing notification can arrive without a memo body.
    const recipientKeys = command === 9 ? reader.memberKeys() : [reader.u32()]
    const ccKeys = command === 9 ? reader.memberKeys() : []
    if (!recipientKeys.includes(userKey) && !ccKeys.includes(userKey)) return batch
    const senderKey = reader.u32()
    const senderId = reader.wide()
    const senderName = reader.wide()
    const sentAt = reader.unixTime()
    reader.u32()
    const compressed = frame.readUInt32BE(8) === 1
    const body = compressed ? reader.narrow() : reader.wide()
    const title = reader.wide()
    const fields = [reader.wide(), reader.wide()]
    // Some deliveries also include the plain-text copy before the two file fields.
    if (reader.remaining() > 20) fields.push(reader.wide())
    if (reader.remaining() !== 20) throw new Error('수신 쪽지의 길이가 올바르지 않습니다.')
    const unread = reader.i32() // The sender's local key is required for the read receipt.
    reader.u32()
    const deliveredAt = reader.unixTime()
    reader.u32()
    const memoId = reader.i32()
    const seconds = deliveredAt || sentAt
    const date = seconds > 946684800 && seconds <= Date.now() / 1000 + 86400 ? new Date(seconds * 1000) : new Date()
    batch.memos.push({
      senderKey, senderId, senderName, memoId, unread, receivedAt: outgoingDate(date),
      title, recipientKeys, ccKeys, richBody: compressed && !body.startsWith('{COMP}') ? `{COMP}${body}` : body,
      text: fields.length === 3 ? fields[0] : '', fileSessionId: fields.at(-2)!, filePath: fields.at(-1)!
    })
    return batch
  }
  if (command !== 10 || reader.u32() !== userKey) return batch
  const count = reader.u32()
  if (count === 0) return batch
  if (count > Math.floor(reader.remaining() / 32)) throw new Error('대기 쪽지 개수가 올바르지 않습니다.')
  reader.u32()
  for (let index = 0; index < count; index++) {
    const senderKey = reader.u32()
    const fileSessionId = reader.wide()
    const filePath = reader.wide()
    const receivedAt = reader.wide()
    const queuedKey = reader.queuedReceiptKey()
    const richBody = queuedKey === undefined ? reader.narrow() : ''
    const title = reader.wide()
    reader.u8()
    const unread = reader.i32()
    // Gentoo queues To and CC together, with the last ccCount keys belonging to CC.
    const recipientList = reader.wide().trim()
    const ccCount = reader.u32()
    const keys = recipientList.replace(/;$/, '').split(';').map(key => key.trim())
    const valid = keys.every(key => /^\d+$/.test(key) && Number.isSafeInteger(Number(key)) && Number(key) > 0)
    const allKeys = valid && ccCount <= keys.length ? keys.map(Number) : []
    const directCount = Math.max(0, allKeys.length - ccCount)
    const memoId = reader.i32()
    reader.u32()
    if (queuedKey !== undefined) {
      if (senderKey > 0 && queuedKey > 0 && queuedKey <= 0x7fffffff && memoId > 0 &&
          !fileSessionId && !filePath && !title && unread === 0 && validReceiptDate(receivedAt) &&
          ccCount === 0 && allKeys.length === 1 && allKeys[0] === userKey) {
        batch.receipts.push({ memberKey: senderKey, memberId: '', memberName: '', localKey: queuedKey, queueId: memoId, receivedAt })
      } else batch.invalidReceipts++
      continue
    }
    batch.memos.push({ senderKey, senderId: '', senderName: '', fileSessionId, filePath, receivedAt,
      richBody, title, unread, memoId, text: '', recipientKeys: allKeys.slice(0, directCount), ccKeys: allKeys.slice(directCount) })
  }

  if (reader.remaining() !== 0) throw new Error('대기 쪽지의 길이가 올바르지 않습니다.')
  return batch
}

function parseIncomingReceipt(payload: Buffer, userKey: number): IncomingReceipt | undefined {
  if (payload.length <= 16 || userKey <= 0) return
  // A forwarded packet begins with our own routing key. Starting at byte
  // four unconditionally also parses bare packets, mistaking the first two
  // UTF-16 characters of a user ID for a perfectly valid numeric member key.
  const offset = payload.readUInt32BE(0) === userKey ? 4 : 0
  try {
    const reader = new BufferReader(payload.subarray(offset))
    const memberKey = reader.u32()
    const memberId = reader.wide().trim()
    const memberName = reader.wide().trim()
    const memoId = reader.i32()
    const unreadValue = reader.wide().trim()
    const receivedAt = reader.wide().trim()
    if (
      Number.isInteger(memberKey) && memberKey > 0 &&
      memberId.length <= 200 && memberName.length <= 200 &&
      Number.isInteger(memoId) && memoId > 0 &&
      /^\d+$/.test(unreadValue) && Number.isSafeInteger(Number(unreadValue)) &&
      validReceiptDate(receivedAt)
    ) return { memberKey, memberId, memberName, memoId, receivedAt, localKey: Number(unreadValue) || undefined }
  } catch { return undefined }
  return undefined
}

function parseDirectory(payload: Buffer): DirectoryData {
  const reader = new BufferReader(payload)
  reader.u32()
  reader.u32()
  reader.u32()
  reader.wide()
  const groupCount = reader.u32()
  reader.i32()
  reader.i32()
  reader.wide()
  reader.u32()

  const groups: DirectoryData['groups'] = []
  for (let index = 0; index < groupCount; index += 1) {
    reader.u32()
    const key = reader.u32()
    reader.u32()
    if (index === groupCount - 1 && reader.peekU32() === 1) reader.u32()
    const name = reader.wide()
    reader.u32()
    groups.push({ key, name, memberKeys: [] })
  }

  reader.u32()
  const userCount = reader.u32()
  const contacts: DirectoryData['contacts'] = []
  for (let index = 0; index < userCount; index += 1) {
    const key = reader.u32()
    const name = reader.wide()
    const displayName = reader.wide()
    reader.u8()
    reader.u32()
    reader.u32()
    contacts.push({ key, name, displayName, extension: '' })
  }

  const relationCount = reader.u32()
  const groupMap = new Map(groups.map((group) => [group.key, group]))
  for (let index = 0; index < relationCount; index += 1) {
    const userKey = reader.u32()
    const groupKey = reader.u32()
    reader.u32()
    reader.u32()
    reader.u8()
    const group = groupMap.get(groupKey)
    if (group && !group.memberKeys.includes(userKey)) group.memberKeys.push(userKey)
  }
  return { groups, contacts }
}

function parseExtensions(payload: Buffer): Map<number, string> {
  const reader = new BufferReader(payload)
  const count = reader.u32()
  const extensions = new Map<number, string>()
  for (let index = 0; index < count && reader.remaining() >= 8; index += 1) {
    const key = reader.u32()
    const primary = reader.wide()
    const secondary = reader.wide()
    extensions.set(key, primary || secondary)
  }
  return extensions
}

function presence(code: number | undefined, statusLoaded: boolean, connected: boolean): ContactPresence {
  if (!connected || !statusLoaded) return 'unknown'
  if (code === 1) return 'online'
  if (code === 3) return 'away'
  return 'offline'
}

// Collect only bytes actually received. TCP may split a header or combine several memos.
export class MemoFrameReader {
  private header = Buffer.alloc(4)
  private headerBytes = 0
  private length = 0
  private received = 0
  private parts: Buffer[] = [];

  *frames(chunk: Buffer, loggedIn: () => boolean): Generator<Buffer> {
    let offset = 0
    while (offset < chunk.length) {
      if (this.headerBytes < 4) {
        const copied = chunk.copy(this.header, this.headerBytes, offset, offset + 4 - this.headerBytes)
        this.headerBytes += copied
        offset += copied
        if (this.headerBytes < 4) return
        this.length = this.header.readUInt32BE()
        const limit = loggedIn() ? bufferLimits.MAX_STRING_LENGTH : 8 * 1024 * 1024
        if (!this.length || this.length % 16 || this.length > limit) throw new Error('쪽지 패킷 길이가 올바르지 않습니다.')
      }
      const take = Math.min(this.length - this.received, chunk.length - offset)
      if (take) this.parts.push(chunk.subarray(offset, offset + take))
      offset += take
      this.received += take
      if (this.received < this.length) return
      const frame = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.length)
      this.parts = []
      this.headerBytes = 0
      this.received = 0
      yield frame
    }
  }
}

export class CoolMessengerSession {
  private readonly surveyCreates = new Map<string, Promise<SurveyCreated>>()
  private readonly surveyMutations = new Map<number, Promise<SurveyView>>()
  private surveyQueue: Promise<unknown> = Promise.resolve()
  private surveyPending?: { command:number; resolve:(data:Buffer)=>void; reject:(error:Error)=>void; timer:NodeJS.Timeout }
  private readonly database: MessengerDatabase
  private dbGeneration = 0
  private readonly readRequests = new Map<string, Promise<MarkReadResult>>()
  private readonly sentReadsAwaitingSave = new Map<number, ReceiptRow>()
  private readonly receiptOwner: string
  private checkDeferred = true
  private drainingReads = false
  private mainSocket?: Socket
  private directorySocket?: Socket
  private currentUserKey = 0
  private loggedIn = false
  private loginRejected = false
  private initialFrames = 0
  private loginSent = false
  private statusLoaded = false
  private stopped = false
  private reconnectTimer?: NodeJS.Timeout
  private lastInboundAt = 0
  private heartbeatTimer?: NodeJS.Timeout
  private statusTimer?: NodeJS.Timeout
  private inboxSync?: InboxSync
  private directoryTimer?: NodeJS.Timeout
  private lastSenderRefresh = 0
  private idleTimer?: NodeJS.Timeout
  private resumeTimer?: NodeJS.Timeout
  private awaySettings = { enabled: true, idleSeconds: 5 * 60 }
  private desiredPresence: 1 | 3 = 1
  private directoryData: DirectoryData = { groups: [], contacts: [] }
  private statuses = new Map<number, number>()
  private directory: MessengerDirectory = { ...EMPTY_MESSENGER_DIRECTORY }
  private readonly pendingSends = new Map<number, PendingSend>()
  private readonly pendingRecalls = new Map<number, PendingRecall>()
  private readonly sendRequests = new Map<string, { recipients: string; request: Promise<SendMessageResult> }>()
  private readonly confirmedSendIds: string[] = []
  private rememberConfirmation(id: string): void {
    this.confirmedSendIds.push(id)
    if (this.confirmedSendIds.length > 100) this.sendRequests.delete(this.confirmedSendIds.shift()!)
  }
  private readonly recallRequests = new Map<string, Promise<RecallMessageResult>>()
  private readonly handleSuspend = (): void => {
    this.mainSocket?.destroy()
  }
  private readonly handleResume = (): void => {
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = undefined
      this.reconnectImmediately()
      setTimeout(() => this.updateIdlePresence(), 1000)
    }, 400)
  }
  private readonly handleUserActive = (): void => {
    this.setPresence(1)
  }

  constructor(
    private dbPath: string,
    private readonly onUpdate: (directory: MessengerDirectory) => void,
    private readonly onReceipt: () => void,
    private readonly credentials?: MessengerCredentials,
    private readonly managedMailbox = false
  ) {
    const account = this.account
    const owner = account && createHash('sha256')
      .update(JSON.stringify([account.host.toLowerCase(), account.officeId.toLowerCase()])).digest('hex')
    this.receiptOwner = owner ?? ''
    this.database = new MessengerDatabase(true, owner)
  }

  private replaying = false
  private retryTimer?: NodeJS.Timeout
  // A short lock or a receipt arriving before the ACK should not cost the
  // full idle polling interval. Coalesce retries across a burst of packets.
  private retryLocalWrites(): void {
    if (this.retryTimer || this.stopped) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.replayDelivery()
    }, 1150)
  }
  private checking?: Promise<DeliveryReport>

  private trace(path: string, event: Omit<DeliveryEvent, 'at'>): void {
    if (!path || this.stopped) return
    void this.database.run('logDelivery', path, { ...event, at: Date.now() }).catch(() => {
      if (!this.stopped && path === this.dbPath) this.setIncomingMemoError('쪽지 진단 기록을 저장하지 못했습니다.')
    })
  }

  async sentCopies(request: SentCopyRequest) {
    if (!this.account || this.stopped) throw new Error('쪽지함에 먼저 로그인해 주세요.')
    const generation = this.dbGeneration
    const result = await this.database.run('sentCopies', request, this.dbPath)
    this.assertDatabase(generation)
    return result
  }

  async checkDelivery(): Promise<DeliveryReport> {
    if (!this.dbPath || !this.credentials || this.stopped) throw new Error('쪽지함에 먼저 로그인해 주세요.')
    const generation = this.dbGeneration
    if (this.checking) {
      const report = await this.checking
      this.assertDatabase(generation)
      return report
    }
    const request = this.database.run('checkDelivery', this.dbPath, this.managedMailbox, true)
    this.checking = request
    try {
      const report = await request
      this.assertDatabase(generation)
      const { events, discrepancies, ...delivery } = report
      this.directory = { ...this.directory, delivery, deliveryCheckFailed: false }
      this.publish()
      return report
    } catch {
      if (generation === this.dbGeneration && !this.stopped) {
        this.directory = { ...this.directory, deliveryCheckFailed: true }
        this.publish()
      }
      throw new Error('쪽지함 대조에 실패했습니다. 잠시 후 다시 확인해 주세요.')
    } finally {
      if (this.checking === request) this.checking = undefined
    }
  }

  // Startup and idle retries process pending writes only. A full mailbox
  // comparison is requested explicitly from the diagnostics dialog.
  private async replayDelivery(): Promise<void> {
    if (!this.dbPath || this.stopped || this.replaying) return
    this.replaying = true
    const generation = this.dbGeneration
    try {
      if (await this.database.run('replayDelivery', this.dbPath) && generation === this.dbGeneration && !this.stopped) this.onReceipt()
    } catch { if (!this.stopped) this.setIncomingMemoError('쪽지 저장 대기열을 확인하지 못했습니다. 자동으로 다시 시도합니다.') }
    finally { this.replaying = false }
    if (this.checkDeferred) await this.drainDeferredReads()
  }

  start(): void {
    if (!this.credentials) return
    this.stopped = false
    this.awaySettings = loadAwaySettings()
    this.updateIdlePresence()
    this.connectMain()
    this.directoryTimer = setInterval(() => void this.syncDirectory(), 30 * 60 * 1000)
    void this.replayDelivery()
    this.idleTimer = setInterval(() => { this.updateIdlePresence(); void this.replayDelivery() }, 5000)
    powerMonitor.on('suspend', this.handleSuspend)
    powerMonitor.on('resume', this.handleResume)
    powerMonitor.on('unlock-screen', this.handleResume)
    powerMonitor.on('user-did-become-active', this.handleUserActive)
  }

  dispose(): void {
    this.stopped = true
    this.dbGeneration++
    this.database.dispose()
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.statusTimer) clearInterval(this.statusTimer)
    if (this.directoryTimer) clearInterval(this.directoryTimer)
    if (this.idleTimer) clearInterval(this.idleTimer)
    if (this.resumeTimer) clearTimeout(this.resumeTimer)
    powerMonitor.off('suspend', this.handleSuspend)
    powerMonitor.off('resume', this.handleResume)
    powerMonitor.off('unlock-screen', this.handleResume)
    powerMonitor.off('user-did-become-active', this.handleUserActive)
    const socket = this.mainSocket
    this.mainSocket = undefined
    this.loggedIn = false
    socket?.destroy()
    this.directorySocket?.destroy()
    this.rejectPendingSends(new Error('쿨메신저 연결이 종료되었습니다.'))
  }

  updateDbPath(dbPath: string): void {
    if (this.dbPath === dbPath) return
    this.checkDeferred = true
    this.inboxSync = undefined
    this.dbGeneration++
    this.dbPath = dbPath
    this.checking = undefined
    this.sentReadsAwaitingSave.clear()
    this.directory = { ...this.directory, delivery: undefined, deliveryCheckFailed: false }
    this.sendRequests.clear()
    this.confirmedSendIds.length = 0
    this.setIncomingMemoError('')
    this.publish()
  }

  getSnapshot(): MessengerDirectory {
    return this.directory
  }

  async login(): Promise<void> {
    await this.waitForLogin()
  }

  get account(): MessengerAccount | undefined {
    const { host, officeId } = this.credentials ?? {}
    return host && officeId ? { host, officeId } : undefined
  }

  get usesManagedMailbox(): boolean { return this.managedMailbox }

  private readCurrentMember(dbPath: string, key: number): Promise<MemberRow> {
    if (this.managedMailbox && this.credentials) {
      const contact = this.directoryData.contacts.find((entry) => entry.key === key)
      return Promise.resolve({ K_MemberID: key, MemberID: this.credentials.officeId, MemberName: contact?.name || this.credentials.officeId })
    }
    return this.database.run('readMember', dbPath, key)
  }

  createSurvey(input:SurveyDraft):Promise<SurveyCreated> {
    if(!input||typeof input.requestId!=='string'||!/^[a-z0-9-]{16,80}$/i.test(input.requestId))return Promise.reject(new Error('설문 요청이 올바르지 않습니다.'))
    const prior=this.surveyCreates.get(input.requestId);if(prior)return prior
    const request=this.performCreateSurvey(input)
    this.surveyCreates.set(input.requestId,request)
    return request
  }

  private async performCreateSurvey(input:SurveyDraft):Promise<SurveyCreated> {
    await this.waitForLogin()
    const generation=this.dbGeneration,userId=this.currentUserKey,dbPath=this.dbPath
    if(!Array.isArray(input.recipientKeys)||!input.recipientKeys.length||input.recipientKeys.length>500||input.recipientKeys.some(k=>!Number.isInteger(k)||k<=0||k===userId))throw new Error('설문 대상자를 확인해 주세요. 본인은 제외해 주세요.')
    const recipients=await Promise.all([...new Set(input.recipientKeys)].map(k=>this.database.run('readMember',dbPath,k,this.managedMailbox)))
    const member=await this.readCurrentMember(dbPath,userId)
    this.assertDatabase(generation)
    const payload=encodeSurveyDraft(input,{key:userId,name:member.MemberName},recipients.map(r=>({key:r.K_MemberID,name:r.MemberName})),receiptTimestamp().replaceAll('/','-'),input.requestId)
    const response=await this.surveyRequest(78,payload)
    if(response.length!==8||response.readInt32BE(0)!==1||response.readInt32BE(4)<=0)throw new Error('서버가 설문 등록을 확인하지 못했습니다. 재등록 전에 발신 설문을 확인해 주세요.')
    const id=response.readInt32BE(4)
    this.assertDatabase(generation)
    try {
      await this.performSendMessage({clientSendId:input.requestId,recipientKeys:recipients.map(r=>r.K_MemberID),title:`[설문] ${input.title}`.slice(0,200),body:`[설문] ${input.title}\n\n설문 열기 버튼으로 참여해 주세요.`,attachmentIds:[]},id)
      return {id,messageSent:true}
    }catch(error){return {id,messageSent:false,warning:`설문은 등록되었지만 안내 쪽지 발송을 확인하지 못했습니다. 쿨메신저의 발신 설문에서 확인해 주세요. ${error instanceof Error?error.message:String(error)}`}}
  }

  private surveyRequest(command:number, payload:Buffer):Promise<Buffer> {
    const generation=this.dbGeneration
    const task=this.surveyQueue.then(async()=>{
      await this.waitForLogin()
      this.assertDatabase(generation)
      return new Promise<Buffer>((resolve,reject)=>{
        const timer=setTimeout(()=>{this.surveyPending=undefined;this.mainSocket?.destroy();reject(new Error('설문 서버 응답이 지연되었습니다. 제출한 경우 다시 열어 응답 여부를 확인해 주세요.'))},15000)
        this.surveyPending={command:command+1,resolve,reject,timer}
        try{this.writeMain(command,payload)}catch(error){clearTimeout(timer);this.surveyPending=undefined;reject(error)}
      })
    })
    this.surveyQueue=task.catch(()=>{})
    return task
  }

  async getSurvey(id:number):Promise<SurveyView> {
    if(!Number.isSafeInteger(id)||id<=0)throw new Error('설문 번호가 올바르지 않습니다.')
    await this.waitForLogin()
    const userId=this.currentUserKey,generation=this.dbGeneration
    const payload=Buffer.concat([surveyInt(userId),surveyInt(id)])
    const survey=parseSurvey(await this.surveyRequest(84,payload),id)
    this.assertDatabase(generation)
    if(survey.authorId!==userId&&!survey.recipients.some(r=>r.memberId===userId))throw new Error('이 설문의 대상자가 아닙니다.')
    const reply=parseSurveyReply(await this.surveyRequest(94,payload),id,userId)
    this.assertDatabase(generation)
    return {survey,reply,userId}
  }

  private mutateSurvey(id:number,operation:()=>Promise<SurveyView>):Promise<SurveyView> {
    if(this.surveyMutations.has(id))return Promise.reject(new Error('이 설문의 응답을 처리 중입니다. 잠시 기다려 주세요.'))
    const request=operation().finally(()=>this.surveyMutations.delete(id))
    this.surveyMutations.set(id,request)
    return request
  }

  replySurvey(id:number,answers:SurveyAnswer[]):Promise<SurveyView> {
    return this.mutateSurvey(id,()=>this.performReplySurvey(id,answers))
  }

  private async performReplySurvey(id:number,answers:SurveyAnswer[]):Promise<SurveyView> {
    const generation=this.dbGeneration
    const view=await this.getSurvey(id)
    if(!view.survey.recipients.some(r=>r.memberId===view.userId))throw new Error('이 설문의 대상자가 아닙니다.')
    if(view.reply)throw new Error('이미 응답한 설문입니다. 응답 내용을 확인해 주세요.')
    const member=await this.readCurrentMember(this.dbPath,view.userId)
    this.assertDatabase(generation)
    const userName = member.MemberID ? `${member.MemberName}(${member.MemberID})` : member.MemberName
    const submittedAt = protocolDate(new Date()).replaceAll('/', '-')
    await this.surveyRequest(86, encodeSurveyReply(view.survey, answers, view.userId, userName, submittedAt))
    // Server versions use different acknowledgement fields; read back the saved response.
    const updated=await this.getSurvey(id)
    if(!updated.reply)throw new Error('서버에 응답이 반영되지 않았습니다. 설문을 다시 확인해 주세요.')
    return updated
  }

  cancelSurveyReply(id:number):Promise<SurveyView> {
    return this.mutateSurvey(id,()=>this.performCancelSurveyReply(id))
  }

  private async performCancelSurveyReply(id:number):Promise<SurveyView> {
    const generation=this.dbGeneration
    const view=await this.getSurvey(id)
    this.assertDatabase(generation)
    if(!view.reply)throw new Error('취소할 응답이 없습니다.')
    // Use the same deadline validation as submission before changing the response.
    encodeSurveyReply(view.survey,view.reply.answers,view.userId,view.reply.name,view.reply.date)
    await this.surveyRequest(88,Buffer.concat([surveyInt(view.userId),surveyInt(id)]))
    const updated=await this.getSurvey(id)
    if(updated.reply)throw new Error('응답 취소가 반영되지 않았습니다.')
    return updated
  }

  async surveyStatistics(id:number):Promise<SurveyStatistics> {
    const generation=this.dbGeneration
    const view=await this.getSurvey(id)
    this.assertDatabase(generation)
    if((view.survey.type<0||view.survey.type>3||(view.survey.type&2)!==0)&&view.survey.authorId!==view.userId)throw new Error('설문 작성자만 결과를 조회할 수 있습니다.')
    const payload=Buffer.concat([surveyInt(view.userId),surveyInt(id)])
    const aggregate=await this.surveyRequest(90,payload)
    this.assertDatabase(generation)
    let statistics:SurveyStatistics, details:Buffer|undefined
    try {
      statistics=parseSurveyStatistics(aggregate,id)
    } catch(error) {
      if(!(error instanceof SurveyCountError))throw error
      details=await this.surveyRequest(92,payload)
      this.assertDatabase(generation)
      statistics=statisticsFromResponses(details,view.survey)
    }
    try {
      const response=details??await this.surveyRequest(92,payload)
      statistics.participation=parseSurveyParticipation(response,view.survey,statistics)
      try {
        statistics.responses=parseSurveyResponses(response,view.survey,statistics)
      } catch {
        statistics.responses={available:false,reason:'답변 내용을 확인할 수 없습니다. 현황을 새로고침해 주세요.'}
      }
    } catch {
      statistics.participation={available:false,reason:'참여자 명단을 불러오지 못했습니다. 현황을 새로고침해 주세요.'}
      statistics.responses={available:false,reason:'답변 내용을 불러오지 못했습니다. 현황을 새로고침해 주세요.'}
    }
    this.assertDatabase(generation)
    return statistics
  }

  private async drainDeferredReads(): Promise<void> {
    if (this.stopped || !this.loggedIn || !this.receiptOwner || this.drainingReads || !this.dbPath) return
    this.drainingReads = true
    const generation = this.dbGeneration
    try {
      this.checkDeferred = false
      const rows = await this.database.run('deferredReads', this.dbPath, this.receiptOwner)
      this.assertDatabase(generation)
      this.checkDeferred ||= rows.length > 0
      for (const row of rows) {
        if (row.IsUnRead <= 0) continue
        this.assertDatabase(generation)
        if (!this.loggedIn) return
        try {
          await this.markMessageRead(row.MessageKey, row)
        } catch {
          // An individual stale row must not block other pending receipts.
          if (this.stopped || generation !== this.dbGeneration) return
          this.setIncomingMemoError('일부 읽음 회신을 처리하지 못했습니다. 잠시 후 다시 확인합니다.')
        }
      }
    } catch {
      if (!this.stopped && generation === this.dbGeneration) this.checkDeferred = true
    } finally { this.drainingReads = false }
  }

  markMessageRead(messageKey: number, expected?: ReceiptRow): Promise<MarkReadResult> {
    const id = `${this.dbGeneration}:${messageKey}`
    const existing = this.readRequests.get(id)
    if (existing) return existing
    const request = this.performMarkMessageRead(messageKey, expected).finally(() => {
      if (this.readRequests.get(id) === request) this.readRequests.delete(id)
    })
    this.readRequests.set(id, request)
    return request
  }

  private assertDatabase(generation: number): void {
    if (this.stopped || generation !== this.dbGeneration) throw new Error('메시지 DB 또는 연결이 변경되었습니다. 다시 시도해 주세요.')
  }

  private async performMarkMessageRead(messageKey: number, expected?: ReceiptRow): Promise<MarkReadResult> {
    const dbPath = this.dbPath
    const generation = this.dbGeneration
    const row = await this.database.run('readReceiptRow', dbPath, messageKey)
    this.assertDatabase(generation)
    const sent = this.sentReadsAwaitingSave.get(messageKey)
    if (sent && (row.IsUnRead === 0 || sent.MemoID !== row.MemoID || sent.SenderKey !== row.SenderKey)) {
      this.sentReadsAwaitingSave.delete(messageKey)
    }
    if (expected && (row.MemoID !== expected.MemoID || row.SenderKey !== expected.SenderKey)) {
      throw new Error('읽음 회신 대상 쪽지가 변경되었습니다.')
    }
    if (row.IsUnRead === 0) return { marked: false, alreadyRead: true }
    if (row.MemoID <= 0) throw new Error('이 메시지에는 서버 읽음 번호가 없습니다.')
    // A successful wire write followed by a lock must retry only the DB.
    if (this.sentReadsAwaitingSave.has(messageKey)) return this.persistWrittenReceipt(dbPath, generation, row)
    // The user actually opened this memo. Keep that fact in the app inbox
    // even if the socket drops before the write or the token arrives later.
    const queueOpen = async (): Promise<MarkReadResult> => {
      this.assertDatabase(generation)
      if (!this.receiptOwner || this.loginRejected) throw new Error('쿨메신저에 로그인해 주세요.')
      if (!expected && !await this.database.run('deferRead', dbPath, row, this.receiptOwner, this.managedMailbox)) {
        const latest = await this.database.run('readReceiptRow', dbPath, messageKey)
        this.assertDatabase(generation)
        if (row.MemoID === latest.MemoID && row.SenderKey === latest.SenderKey && latest.IsUnRead === 0) {
          return { marked: false, alreadyRead: true }
        }
        throw new Error('읽음 처리를 저장하지 못했습니다. 쪽지함을 확인해 주세요.')
      }
      this.assertDatabase(generation)
      this.checkDeferred = true
      if (this.loggedIn) this.retryLocalWrites()
      return { marked: true, alreadyRead: false }
    }
    const socket = this.mainSocket
    const userKey = this.currentUserKey
    if (row.IsUnRead === -1 || !this.loggedIn || !socket || socket.destroyed || !userKey) return queueOpen()
    const member = await this.readCurrentMember(dbPath, userKey)
    this.assertDatabase(generation)
    // The native client can read the message while login or directory lookup
    // is pending. Revalidate the receipt token immediately before writing.
    const current = await this.database.run('readReceiptRow', dbPath, messageKey)
    this.assertDatabase(generation)
    if (current.MemoID !== row.MemoID || current.SenderKey !== row.SenderKey) throw new Error('쪽지가 변경되었습니다. 목록을 새로고침해 주세요.')
    if (current.IsUnRead === 0) return { marked: false, alreadyRead: true }
    if (current.IsUnRead < 0) throw new Error('읽음 확인 번호를 기다리고 있습니다.')
    if (this.mainSocket !== socket || socket.destroyed || this.currentUserKey !== userKey || !this.loggedIn) return queueOpen()
    const payload = Buffer.concat([
      uint32(senderKey(row.SenderKey)),
      int32(userKey),
      wideString(member.MemberID),
      wideString(member.MemberName),
      int32(row.MemoID),
      wideString(String(current.IsUnRead)),
      wideString(receiptTimestamp())
    ])
    const frame = encryptedFrame(11, payload)
    try {
      await new Promise<void>((resolve, reject) => {
        socket.write(frame, (error) => error ? reject(error) : resolve())
      })
    } catch (error) {
      if (expected) throw error // already queued, keep retry/backoff and diagnostics
      return queueOpen()
    }
    // Persist to the source DB even if the selected DB changes after the receipt
    // has been sent; never mark a same-numbered message in the new DB as read.
    if (generation === this.dbGeneration) this.sentReadsAwaitingSave.set(messageKey, current)
    return this.persistWrittenReceipt(dbPath, generation, current)
  }

  private async persistWrittenReceipt(dbPath: string, generation: number, current: ReceiptRow): Promise<MarkReadResult> {
    const applied = await this.database.run('setLocallyRead', dbPath, current)
    this.assertDatabase(generation)
    if (applied !== false) this.sentReadsAwaitingSave.delete(current.MessageKey)
    else this.retryLocalWrites()
    return { marked: true, alreadyRead: false }
  }

  sendMessage(input: SendMessageInput, onProgress?: ReportUpload): Promise<SendMessageResult> {
    const clientSendId = String(input.clientSendId || '').trim()
    if (!/^[0-9a-z-]{8,128}$/i.test(clientSendId)) {
      return Promise.reject(new Error('쪽지 발송 식별자가 올바르지 않습니다.'))
    }
    // An old ACK only covers the original To/CC sets, even if a draft ID is reused.
    const to = new Set(input.recipientKeys)
    const cc = new Set(input.ccKeys)
    const recipients = JSON.stringify([[...to].sort(), [...cc].sort()])
    const existing = this.sendRequests.get(clientSendId)
    if (existing) {
      if (existing.recipients !== recipients) {
        return Promise.reject(new Error('같은 발송 요청의 수신자가 변경되어 전송하지 않았습니다. 보낸 쪽지를 확인한 뒤 새 쪽지로 작성해 주세요.'))
      }
      return existing.request
    }
    const path = this.dbPath
    const generation = this.dbGeneration
    this.trace(path, { stage: 'prepare', count: to.size + cc.size })
    const request = this.performSendMessage(input, undefined, onProgress).then(result => {
      // Never evict an in-flight or uncertain request just because 100 newer
      // drafts have been submitted. Only confirmed sends enter the rolling cache.
      if (generation !== this.dbGeneration) return result
      this.rememberConfirmation(clientSendId)
      return result
    }, error => {
      if (!String(error?.message || error).includes('발송 결과 확인 필요:') && this.sendRequests.get(clientSendId)?.request === request) {
        this.sendRequests.delete(clientSendId)
        if (!(error instanceof DefiniteSendFailure)) this.trace(path, { stage: 'failed' })
      }
      throw error
    })
    this.sendRequests.set(clientSendId, { recipients, request })
    return request
  }

  recallMessage(input: RecallMessageInput): Promise<RecallMessageResult> {
    const clientRecallId = String(input.clientRecallId || '').trim()
    if (!/^[0-9a-z-]{8,128}$/i.test(clientRecallId)) {
      return Promise.reject(new Error('쪽지 회수 식별자가 올바르지 않습니다.'))
    }
    const existing = this.recallRequests.get(clientRecallId)
    if (existing) return existing
    const request = this.performRecallMessage(input)
    this.recallRequests.set(clientRecallId, request)
    if (this.recallRequests.size > 100) {
      const oldest = this.recallRequests.keys().next().value
      if (oldest && oldest !== clientRecallId) this.recallRequests.delete(oldest)
    }
    return request
  }

  private async performRecallMessage(input: RecallMessageInput): Promise<RecallMessageResult> {
    const messageKey = Number(input.messageKey)
    if (!Number.isInteger(messageKey) || messageKey <= 0) throw new Error('회수할 쪽지 번호가 올바르지 않습니다.')
    const dbPath = this.dbPath
    const generation = this.dbGeneration
    const row = await this.database.run('readOutgoingRow', dbPath, messageKey)
    this.assertDatabase(generation)
    await this.waitForLogin()
    const socket = this.mainSocket
    if (!socket || socket.destroyed) throw new Error('쿨메신저 서버에 연결되어 있지 않습니다.')
    this.assertDatabase(generation)
    await this.sendRecall(socket, row.MemoID, row.receiverKeys)
    await this.database.run('recallCopy', dbPath, row.MemoID).catch(() => this.trace(dbPath, { stage: 'copyError', memoId: row.MemoID }))
    return { recalled: true, alreadyRecalled: false, memoId: row.MemoID, recalledAt: new Date().toISOString() }
  }

  private sendRecall(socket: Socket, memoId: number, recipientKeys: number[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingRecalls.get(memoId)
        if (!pending) return
        this.pendingRecalls.delete(memoId)
        pending.reject(new Error('쿨메신저 서버에서 회수 결과를 확인하지 못했습니다. 로그인 연결을 새로 고친 뒤 다시 시도해 주세요.'))
        if (this.mainSocket === socket) socket.destroy()
      }, 12_000)
      this.pendingRecalls.set(memoId, { resolve, reject, timer })
      const payload = Buffer.concat([
        int32(memoId),
        int32(recipientKeys.length),
        ...recipientKeys.map(int32)
      ])
      socket.write(encryptedFrame(106, payload), (error) => {
        if (!error) return
        const pending = this.pendingRecalls.get(memoId)
        if (!pending) return
        clearTimeout(pending.timer)
        this.pendingRecalls.delete(memoId)
        pending.reject(error)
      })
    })
  }

  private async performSendMessage(input: SendMessageInput, surveyId?:number, onProgress?: ReportUpload): Promise<SendMessageResult> {
    const dbPath = this.dbPath
    const generation = this.dbGeneration
    const recipientKeys = [...new Set(input.recipientKeys.map(Number))]
    const ccKeys = [...new Set((input.ccKeys ?? []).map(Number))]
    if (ccKeys.some(key => recipientKeys.includes(key))) throw new Error('받는 사람과 참조에 같은 사람이 있습니다.')
    const deliveryKeys = [...recipientKeys, ...ccKeys]
    scheduleDelay(input.scheduledFor)
    const title = String(input.title || '').trim()
    const body = String(input.body || '').trim()
    if (recipientKeys.length === 0 || deliveryKeys.some((key) => !Number.isInteger(key) || key <= 0 || key > 0x7fffffff)) {
      throw new Error('받는 사람을 한 명 이상 선택해 주세요.')
    }
    if (!title || title.length > 200) throw new Error('제목은 1자 이상 200자 이하로 입력해 주세요.')
    if (!body || body.length > 20_000) throw new Error('본문은 1자 이상 20,000자 이하로 입력해 주세요.')
    await this.waitForLogin()
    this.assertDatabase(generation)
    const socket = this.mainSocket
    if (!socket || socket.destroyed || !this.currentUserKey) throw new Error('쿨메신저 서버에 연결되어 있지 않습니다.')
    if (deliveryKeys.includes(this.currentUserKey)) {
      throw new Error('본인에게 보내기는 쿨메신저의 5분 예약 발송 방식이 필요합니다. 현재는 다른 사람에게 보내기를 이용해 주세요.')
    }

    const userKey = this.currentUserKey
    const sender = await this.readCurrentMember(dbPath, userKey)
    const names = new Map(this.directoryData.contacts.map(contact => [contact.key, contact.name]))
    const recipients = await Promise.all(deliveryKeys.map(key =>
      this.database.run('readMember', dbPath, key, this.managedMailbox, names.get(key))))
    this.assertDatabase(generation)
    const richHtml = surveyId ? `<div>${escapeMessageHtml(body)}</div><div id="CoolMessengerSurveyID" style="display:none" class="${surveyId}"></div>` : input.richBody ? messageDocumentHtml(input.richBody, messageImage, body) : undefined
    const files = await messageAttachments(input.attachmentIds, input.attachmentNames)
    const compressedBody = compressedMessageBody(body, richHtml)
    const assertActive = (): void => {
      this.assertDatabase(generation)
      if (this.mainSocket !== socket || socket.destroyed || this.currentUserKey !== userKey) throw new Error('쿨메신저 연결이 변경되었습니다. 다시 시도해 주세요.')
    }
    assertActive()
    if (files.length && recipients.some((recipient) => !recipient.MemberID)) {
      throw new Error('첨부파일을 보내려면 받는 사람의 쿨메신저 아이디가 필요합니다. 해당 사용자가 보낸 쪽지를 받은 뒤 다시 시도해 주세요.')
    }
    const attachment = files.length ? await uploadMessageFiles(this.credentials!.host, sender, recipients, files, assertActive, onProgress) : { sessionId: '', filePath: '' }
    assertActive()
    const copyToken = randomUUID()
    const messageKey = await this.database.run('reserveOutgoingMessage', dbPath, recipients, title, body, compressedBody, outgoingDate(), { ...attachment, copyToken }, input.scheduledFor ? outgoingDate(new Date(input.scheduledFor)) : '', ccKeys)
    this.trace(dbPath, { stage: 'reserved', key: messageKey, count: deliveryKeys.length })
    let frame: Buffer
    try {
      this.assertDatabase(generation)
      if (this.mainSocket !== socket || socket.destroyed || this.currentUserKey !== userKey) throw new Error('쿨메신저 연결이 변경되었습니다. 다시 시도해 주세요.')
      // Command 8 routes to a single key. Command 9 prefixes one shared memo
      // with the counted recipient and CC lists. Both headers count one memo.
      const group = deliveryKeys.length > 1
      const routing = group
        ? Buffer.concat([int32(recipientKeys.length), ...recipientKeys.map(int32), int32(ccKeys.length), ...ccKeys.map(int32)])
        : int32(recipientKeys[0])
      const timestamp = Buffer.alloc(8)
      const now = new Date()
      timestamp.writeBigInt64LE(BigInt(Math.floor(now.getTime() / 1000)))
      // Both native memo commands end with a signed little-endian delay in seconds.
      const delay = Buffer.alloc(8)
      delay.writeBigInt64LE(BigInt(scheduleDelay(input.scheduledFor, now)))
      frame = encryptedFrame(group ? 9 : 8, Buffer.concat([
        routing,
        int32(userKey),
        wideString(sender.MemberID),
        wideString(sender.MemberName),
        timestamp,
        narrowString(compressedBody),
        wideString(title),
        wideString(`\r\n${body}`),
        wideString(attachment.sessionId),
        wideString(attachment.filePath),
        int32(messageKey),
        int32(0),
        delay
      ]), 1)
    } catch (error) {
      await this.discardDefinitelyFailedOutgoing(dbPath, messageKey, copyToken)
      throw error
    }

    const confirmed = (memoId: number): SendMessageResult => ({
      sent: true, memoId, recipientCount: deliveryKeys.length, sentAt: new Date().toISOString(),
      ...(input.scheduledFor && { scheduledFor: input.scheduledFor })
    })
    try {
      return confirmed(await this.sendPacketAndWaitForAck(socket, dbPath, messageKey, copyToken, frame, memoId => {
        if (generation !== this.dbGeneration || this.stopped) return
        // A timeout already rejected the caller's promise. Future checks of
        // the same request must see the eventual result without sending again.
        const id = input.clientSendId.trim()
        const cached = this.sendRequests.get(id)
        if (!surveyId && cached) {
          cached.request = Promise.resolve(confirmed(memoId))
          this.rememberConfirmation(id)
        }
        this.onReceipt()
      }))
    } catch (error) {
      if (error instanceof DefiniteSendFailure) {
        this.trace(dbPath, { stage: 'failed', key: messageKey })
        await this.discardDefinitelyFailedOutgoing(dbPath, messageKey, copyToken)
        throw error
      }
      if (!(error instanceof AcceptedButNotSaved)) this.trace(dbPath, { stage: 'unknown', key: messageKey })
      if (generation === this.dbGeneration && !this.stopped) this.onReceipt()
      throw new Error(`발송 결과 확인 필요: PC 기록 #${messageKey} · ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async saveSendAck(dbPath: string, messageKey: number, memoId: number, copyToken: string): Promise<void> {
    // Only retry persistence after worker interruption. The server already
    // accepted the message and the outgoing packet must never be replayed.
    const save = () => this.database.run('setOutgoingMemoId', dbPath, messageKey, memoId, copyToken)
    const saved = await save().catch(async error => {
      if (this.stopped || !/locked|busy|작업이 중단/.test(String(error))) return false
      return save().catch(() => false)
    })
    if (!saved) {
      this.trace(dbPath, { stage: 'ackError', key: messageKey, memoId })
      throw new AcceptedButNotSaved(`서버 접수 번호 #${memoId}를 이 PC에 반영하지 못했습니다. 다시 보내지 마세요.`)
    }
  }

  private async discardDefinitelyFailedOutgoing(dbPath: string, messageKey: number, copyToken: string): Promise<void> {
    try {
      if (!await this.database.run('deleteReservedOutgoingMessage', dbPath, messageKey, copyToken)) {
        console.warn(`[CoolMessenger] 확정 실패한 발송 예약 행을 정리하지 못했습니다. messageKey=${messageKey}`)
      }
    } catch (error) {
      console.warn(`[CoolMessenger] 확정 실패한 발송 예약 행 정리 중 오류가 발생했습니다. messageKey=${messageKey}`, error)
    }
  }

  private sendPacketAndWaitForAck(socket: Socket, dbPath: string, messageKey: number, copyToken: string, frame: Buffer, late: (memoId: number) => void): Promise<number> {
    if (socket.destroyed || this.mainSocket !== socket) {
      throw new DefiniteSendFailure('쪽지 패킷을 보내기 전에 쿨메신저 연결이 종료되었습니다.')
    }
    if (this.pendingSends.has(messageKey)) {
      throw new DefiniteSendFailure('같은 번호의 발송 확인을 기다리고 있습니다.')
    }
    return new Promise((resolve, reject) => {
      let timedOut = false
      const timer = setTimeout(() => {
        // Keep the reservation on this connection so a late ACK still updates the outbox.
        timedOut = true
        reject(new Error('서버의 쪽지 발송 확인이 지연되고 있습니다. 중복 발송을 막기 위해 자동 재시도하지 않았습니다.'))
      }, 12_000)
      const pending: PendingSend = {
        timer,
        resolve: memoId => {
          void this.saveSendAck(dbPath, messageKey, memoId, copyToken).then(() => {
            resolve(memoId)
            if (timedOut) late(memoId)
          }, reject)
        },
        reject: error => {
          if (timedOut && error instanceof DefiniteSendFailure) {
            this.trace(dbPath, { stage: 'failed', key: messageKey })
            void this.discardDefinitelyFailedOutgoing(dbPath, messageKey, copyToken).then(() => {
              if (!this.stopped && this.dbPath === dbPath) this.onReceipt()
            })
          }
          reject(error)
        }
      }
      this.pendingSends.set(messageKey, pending)
      try {
        this.trace(dbPath, { stage: 'submitted', key: messageKey })
        socket.write(frame, (error) => {
          if (!error) return
          if (this.pendingSends.get(messageKey) !== pending) return
          clearTimeout(pending.timer)
          this.pendingSends.delete(messageKey)
          pending.reject(error)
        })
      } catch {
        if (this.pendingSends.get(messageKey) !== pending) return
        clearTimeout(pending.timer)
        this.pendingSends.delete(messageKey)
        pending.reject(new DefiniteSendFailure('쪽지 패킷을 서버에 전달하지 못했습니다.'))
      }
    })
  }

  private rejectPendingSends(error: Error): void {
    if(this.surveyPending){clearTimeout(this.surveyPending.timer);this.surveyPending.reject(error);this.surveyPending=undefined}
    for (const pending of this.pendingSends.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingSends.clear()
    for (const pending of this.pendingRecalls.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pendingRecalls.clear()
  }

  private connectMain(): void {
    const credentials = this.credentials
    if (!credentials || this.stopped || this.loginRejected || (this.mainSocket && !this.mainSocket.destroyed)) return

    const socket = new Socket()
    if (this.mainSocket) this.rejectPendingSends(new Error('쪽지를 보내는 중 쿨메신저 연결이 변경되었습니다.'))
    this.mainSocket = socket
    const incoming = new MemoFrameReader()
    this.loggedIn = false
    this.initialFrames = 0
    this.loginSent = false
    this.statusLoaded = false
    let loginFallback: NodeJS.Timeout | undefined
    const loginDeadline = setTimeout(() => {
      if (this.mainSocket !== socket || this.loggedIn) return
      this.setConnectionError(new Error('쿨메신저 서버에 연결하지 못했습니다. 서버 주소와 네트워크를 확인해 주세요.'))
      socket.destroy()
    }, 12_000)

    const sendLogin = (): void => {
      if (this.loginSent || socket.destroyed) return
      try {
        this.loginSent = true
        const tail = Buffer.alloc(9)
        ipv4Bytes(socket.localAddress).copy(tail)
        tail.writeInt32BE(0, 4)
        tail[8] = 1
        socket.write(encryptedFrame(3, Buffer.concat([
          wideString(credentials.version),
          wideString(credentials.officeId),
          wideString(credentials.passwordHash),
          tail
        ])))
      } catch (error) {
        this.setConnectionError(error)
        socket.destroy()
      }
    }

    socket.setNoDelay(true)
    socket.setKeepAlive(true, 2000)
    socket.on('connect', () => {
      socket.write(encryptedFrame(1))
      loginFallback = setTimeout(sendLogin, 800)
    })
    socket.on('data', (chunk) => {
      if (this.mainSocket !== socket) return
      this.lastInboundAt = Date.now()
      try {
        for (const encrypted of incoming.frames(chunk, () => this.loggedIn)) {
          const plain = seedDecrypt(encrypted)
          if (plain.length < 16) continue
          if (!this.loginSent && ++this.initialFrames >= 3) sendLogin()
          this.handleMainPacket(plain, credentials)
          if (this.loggedIn) clearTimeout(loginDeadline)
          if (socket.destroyed) return
        }
      } catch {
        this.setConnectionError(new Error('쿨메신저 서버가 올바르지 않은 패킷을 반환했습니다.'))
        socket.destroy()
      }
    })
    socket.on('error', (error) => {
      if (this.mainSocket === socket) this.setConnectionError(error)
    })
    socket.on('close', () => {
      clearTimeout(loginDeadline)
      if (loginFallback) clearTimeout(loginFallback)
      if (this.mainSocket !== socket) return
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
      if (this.statusTimer) clearInterval(this.statusTimer)
      this.mainSocket = undefined
      this.loggedIn = false
      this.currentUserKey = 0
      this.statusLoaded = false
      this.statuses.clear()
      this.directorySocket?.destroy()
      this.directory = { ...this.directory, syncing: false }
      this.rejectPendingSends(new Error('쪽지를 보내는 중 쿨메신저 연결이 끊어졌습니다.'))
      this.publish()
      this.scheduleReconnect()
    })
    socket.connect(MAIN_SERVER_PORT, credentials.host)
  }

  private saveReceipt(dbPath: string, receipt: IncomingReceipt | IncomingReceipt[]): Promise<boolean> {
    const generation = this.dbGeneration
    return this.database.run('saveOutgoingReceipt', dbPath, receipt).then(changed => {
      if (this.stopped || generation !== this.dbGeneration) return false
      if (changed) this.onReceipt()
      else this.retryLocalWrites()
      return true
    }).catch(() => {
      if (!this.stopped && generation === this.dbGeneration) this.setIncomingMemoError('읽음 회신을 저장하지 못했습니다. 쪽지함 저장 상태를 확인해 주세요.')
      return false
    })
  }

  private handleMainPacket(plain: Buffer, credentials: MessengerCredentials): void {
    const command = plain.readInt32BE(0)
    const payload = plain.subarray(16)
    if(this.surveyPending?.command===command){const pending=this.surveyPending;this.surveyPending=undefined;clearTimeout(pending.timer);pending.resolve(payload);return}
    if (command === 10 || command === 62 || ((command === 8 || command === 9) && payload.length > 32)) {
      const dbPath = this.dbPath
      if (!this.loggedIn || !dbPath) return
      const sync = this.inboxSync
      const socket = this.mainSocket
      const poll = command === 10 && payload.length >= 8 && payload.readUInt32BE(0) === this.currentUserKey
        ? sync?.take() : undefined
      try {
        const { memos, receipts, invalidReceipts } = parseIncomingDelivery(plain, this.currentUserKey)
        const writes: Promise<boolean>[] = []
        if (invalidReceipts) this.trace(dbPath, { stage: 'invalidReceipt', count: invalidReceipts })
        if (memos.length) {
          if (!this.directory.syncing && Date.now() - this.lastSenderRefresh > 60_000 &&
              memos.some(memo => !this.directoryData.contacts.some(contact => contact.key === memo.senderKey))) {
            this.lastSenderRefresh = Date.now()
            void this.syncDirectory()
          }
          const generation = this.dbGeneration
          const save = () => this.database.run('saveIncomingMemos', dbPath, memos, this.managedMailbox)
          writes.push(save().catch(async error => {
            if (!/database (?:table )?is (?:locked|busy)/i.test(String(error))) throw error
            // Only retry the idempotent local insert, never the network send.
            await new Promise(resolve => setTimeout(resolve, 1000))
            if (this.stopped || generation !== this.dbGeneration) throw error
            return save()
          }).then(changed => {
            if (this.stopped || generation !== this.dbGeneration) return false
            if (changed) this.onReceipt()
            else this.retryLocalWrites()
            if (this.checkDeferred) this.retryLocalWrites()
            return true
          }).catch(() => {
            if (!this.stopped && generation === this.dbGeneration) {
              this.onReceipt()
              this.setIncomingMemoError('받은 쪽지 중 일부를 이 PC에 저장하지 못했습니다.')
            }
            return false
          }))
        }
        if (receipts.length) writes.push(this.saveReceipt(dbPath, receipts))
        if (sync && poll) {
          void Promise.all(writes).then(results => {
            if (this.stopped || sync !== this.inboxSync || socket !== this.mainSocket || socket?.destroyed) return
            return sync.finish(poll, !invalidReceipts && results.every(Boolean), async through => {
              await this.database.run('inboxCheckpoint', dbPath, through)
            })
          }).catch(() => {
            if (sync === this.inboxSync && !this.stopped) this.setIncomingMemoError('쪽지 동기화 시각을 저장하지 못했습니다. 다음 조회 때 다시 확인합니다.')
          })
        }
      } catch (reason) {
        if (poll && sync) void sync.finish(poll, false, async () => {})
        const detail = reason instanceof Error ? reason.message : '수신 형식을 확인할 수 없습니다.'
        this.trace(dbPath, { stage: 'invalidMemo' })
        this.setIncomingMemoError(`받은 쪽지 형식을 읽지 못했습니다. ${detail} (수신 코드 ${command}, ${payload.length}바이트)`)
      }
      return
    }
    if (command === 11) {
      if (!this.loggedIn || !this.dbPath) return
      const receipt = parseIncomingReceipt(payload, this.currentUserKey)
      if (receipt) void this.saveReceipt(this.dbPath, receipt)
      else this.trace(this.dbPath, { stage: 'invalidReceipt' })
      return
    }
    if (command === 107 && payload.length >= 8) {
      const memoId = payload.readInt32BE(0)
      const resultCode = payload.readInt32BE(4)
      const pending = this.pendingRecalls.get(memoId)
      if (pending) {
        clearTimeout(pending.timer)
        this.pendingRecalls.delete(memoId)
        if (resultCode === 0) pending.resolve()
        else if (resultCode === 3) {
          pending.reject(new Error('상대방이 이미 읽은 쪽지라 회수할 수 없습니다. 쿨메신저는 읽지 않은 메시지만 회수할 수 있습니다.'))
        } else {
          pending.reject(new Error(`쿨메신저 서버가 쪽지 회수를 거절했습니다. (결과 코드 ${resultCode})`))
        }
      }
      return
    }
    if (command === 149) return
    if (command === 56 && payload.length < 8) {
      this.trace(this.dbPath, { stage: 'invalidAck' })
      return
    }
    if (command === 56 && payload.length >= 8) {
      const messageKey = payload.readInt32BE(0)
      const memoId = payload.readInt32BE(4)
      const pending = this.pendingSends.get(messageKey)
      if (pending) {
        clearTimeout(pending.timer)
        this.pendingSends.delete(messageKey)
        if (memoId > 0) pending.resolve(memoId)
        else pending.reject(new DefiniteSendFailure('쿨메신저 서버가 쪽지 발송을 거부했습니다.'))
      }
      return
    }
    if (command === 3) {
      if (this.loggedIn) return
      if (payload.length < 4 || payload.readInt32BE(0) <= 0) {
        this.loginRejected = true
        this.setConnectionError(new Error('쿨메신저 로그인이 거부되었습니다. 아이디와 비밀번호를 확인해 주세요.'))
        this.mainSocket?.destroy()
        return
      }
      this.currentUserKey = payload.readInt32BE(0)
      this.loggedIn = true
      if (this.checkDeferred) this.retryLocalWrites()
      this.inboxSync = undefined
      this.directory = { ...this.directory, error: '' }
      this.requestInitialStatus(credentials.officeId)
      const sessionSocket = this.mainSocket
      this.heartbeatTimer = setInterval(() => {
        if (!sessionSocket || sessionSocket !== this.mainSocket || sessionSocket.destroyed) return
        // Writes can succeed indefinitely on a half-open connection. Allow two
        // missed one-minute status replies plus a grace period for slow networks.
        if (Date.now() - this.lastInboundAt >= 150_000) {
          this.setConnectionError(new Error('쿨메신저 서버 응답이 없어 다시 연결합니다.'))
          sessionSocket.destroy()
          return
        }
        this.writeMain(1)
      }, 10_000)
      this.statusTimer = setInterval(() => this.requestStatus(), 60_000)
      this.updateIdlePresence(true)
      this.publish()
      void this.syncDirectory()
      return
    }
    if (command === 6 && payload.length >= 4) {
      this.inboxSync?.status()
      const count = payload.readUInt32BE(0)
      const statuses = new Map<number, number>()
      for (let index = 0, offset = 4; index < count && offset + 5 <= payload.length; index += 1, offset += 5) {
        statuses.set(payload.readUInt32BE(offset), payload[offset + 4])
      }
      this.statuses = statuses
      this.statusLoaded = true
      this.publish()
      return
    }
    if (command === 7 && payload.length >= 5) {
      this.statuses.set(payload.readUInt32BE(0), payload[4])
      this.statusLoaded = true
      this.publish()
      return
    }
    if (command === 8 && payload.length >= 4) {
      this.statuses.delete(payload.readUInt32BE(0))
      this.publish()
    }
  }

  private requestInitialStatus(officeId: string): void {
    this.writeMain(25, int32(this.currentUserKey))
    this.writeMain(34, Buffer.concat([int32(this.currentUserKey), wideString(officeId), int32(0), int32(0)]))
    void this.requestStatus()
  }

  private async requestStatus(now = Date.now()): Promise<void> {
    const socket = this.mainSocket, generation = this.dbGeneration
    if (!socket || socket.destroyed || !this.loggedIn || this.stopped) return
    if (!this.inboxSync) {
      const checkpoint = await this.database.run('inboxCheckpoint', this.dbPath).catch(() => undefined)
      if (this.stopped || socket !== this.mainSocket || socket.destroyed || generation !== this.dbGeneration || this.inboxSync) return
      this.inboxSync = new InboxSync(checkpoint)
    }
    const poll = this.inboxSync.start(now)
    if (!poll) return
    this.writeMain(5, Buffer.concat([
      wideString(protocolDate(new Date(poll.from)) + ' '),
      wideString(protocolDate(new Date(poll.through)))
    ]))
  }

  private writeMain(command: number, payload: Buffer = Buffer.alloc(0)): void {
    const socket = this.mainSocket
    if (!socket || socket.destroyed) return
    socket.write(encryptedFrame(command, payload))
  }

  private updateIdlePresence(force = false): void {
    const nextPresence: 1 | 3 = this.awaySettings.enabled && powerMonitor.getSystemIdleTime() >= this.awaySettings.idleSeconds ? 3 : 1
    if (!force && nextPresence === this.desiredPresence) return
    this.setPresence(nextPresence, force)
  }

  private setPresence(nextPresence: 1 | 3, force = false): void {
    if (!force && nextPresence === this.desiredPresence) return
    this.desiredPresence = nextPresence
    if (!this.loggedIn || !this.currentUserKey) return
    this.writeMain(7, Buffer.concat([
      int32(this.currentUserKey),
      Buffer.from([nextPresence]),
      int32(0)
    ]))
    if (this.statusLoaded) {
      this.statuses.set(this.currentUserKey, nextPresence)
      this.publish()
    }
  }

  private waitForLogin(timeout = 12_000): Promise<void> {
    if (this.stopped || !this.credentials) return Promise.reject(new Error('쿨메신저에 로그인해 주세요.'))
    if (this.loginRejected) return Promise.reject(new Error(this.directory.error))
    if (this.loggedIn) return Promise.resolve()
    if (!this.mainSocket || this.mainSocket.destroyed) this.connectMain()
    return new Promise((resolve, reject) => {
      const startedAt = Date.now()
      const timer = setInterval(() => {
        if (this.loggedIn || this.stopped || this.loginRejected) {
          clearInterval(timer)
          clearTimeout(deadline)
          if (this.loggedIn) resolve()
          else reject(new Error(this.stopped ? '쿨메신저 연결이 종료되었습니다.' : this.directory.error))
        } else if (Date.now() - startedAt >= timeout) {
          clearInterval(timer)
          clearTimeout(deadline)
          reject(new Error('쿨메신저 서버에 연결하지 못했습니다. 서버 주소와 네트워크를 확인해 주세요.'))
        }
      }, 100)
      const deadline = setTimeout(() => {
        clearInterval(timer)
        reject(new Error('쿨메신저 서버에 연결하지 못했습니다. 서버 주소와 네트워크를 확인해 주세요.'))
      }, timeout + 100)
    })
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.loginRejected || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.connectMain()
    }, 2500)
  }

  private reconnectImmediately(): void {
    if (this.stopped || this.loginRejected) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    const socket = this.mainSocket
    if (socket) this.rejectPendingSends(new Error('쪽지를 보내는 중 쿨메신저 연결이 변경되었습니다.'))
    this.mainSocket = undefined
    this.loggedIn = false
    this.currentUserKey = 0
    this.statuses.clear()
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.statusTimer) clearInterval(this.statusTimer)
    this.directorySocket?.destroy()
    this.directory = { ...this.directory, syncing: false }
    if (socket && !socket.destroyed) socket.destroy()
    this.publish()
    this.connectMain()
  }

  // Admin preview is read-only. Do not run the mailbox synchronization path.
  async readSchoolDirectory() {
    const socket = this.mainSocket, credentials = this.credentials
    if (!credentials || !socket || !this.loggedIn || this.stopped) throw new Error('이 PC에서 쿨메신저에 먼저 로그인해 주세요.')
    if (this.directorySocket) throw new Error('조직도 갱신 중입니다. 잠시 후 다시 시도해 주세요.')
    const { groups, contacts } = await this.fetchDirectory(credentials)
    if (this.stopped || !this.loggedIn || socket !== this.mainSocket) throw new Error('쿨메신저 연결이 변경되었습니다. 다시 시도해 주세요.')
    if (!contacts.length) throw new Error('쿨메신저에서 빈 명단을 받았습니다. 기존 명단을 유지합니다.')
    return {
      source: credentials.host.trim().toLowerCase(), groups,
      contacts: contacts.map(({ key, name, displayName }) => ({ key, name: name.trim(), displayName: displayName.trim() }))
    }
  }

  private async syncDirectory(): Promise<void> {
    const credentials = this.credentials
    const socket = this.mainSocket
    if (!credentials || !this.loggedIn || this.stopped || this.directory.syncing || this.directorySocket) return
    this.directory = { ...this.directory, syncing: true, error: '' }
    this.publish()
    try {
      const data = await this.fetchDirectory(credentials)
      if (this.stopped || this.mainSocket !== socket) return
      if (this.managedMailbox) {
        await this.database.run('syncMessengerMembers', this.dbPath, data.contacts.map((contact) => ({
          K_MemberID: contact.key, MemberID: '', MemberName: contact.name
        })))
      }
      if (this.stopped || this.mainSocket !== socket) return
      this.directoryData = data
      this.directory = { ...this.directory, syncing: false, error: '', updatedAt: new Date().toISOString() }
    } catch (error) {
      if (this.stopped || this.mainSocket !== socket) return
      this.directory = {
        ...this.directory,
        syncing: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
    this.publish()
  }

  private fetchDirectory(credentials: MessengerCredentials): Promise<DirectoryData> {
    return new Promise((resolve, reject) => {
      const socket = new Socket()
      this.directorySocket = socket
      let incoming = Buffer.alloc(0)
      let data: DirectoryData | undefined
      let settled = false
      const timeout = setTimeout(() => finish(new Error('쿨메신저 조직도를 불러오는 시간이 초과되었습니다.')), 12_000)

      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        if (this.directorySocket === socket) this.directorySocket = undefined
        socket.destroy()
        if (error) reject(error)
        else if (data) resolve(data)
        else reject(new Error('쿨메신저 조직도 데이터가 비어 있습니다.'))
      }

      socket.setNoDelay(true)
      socket.on('connect', () => {
        try {
          socket.write(plainFrame(3000, Buffer.concat([
            int32(0),
            wideString(ipv4(socket.localAddress)),
            wideString(credentials.officeId),
            wideString(credentials.password),
            int32(-1),
            int32(0)
          ])))
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
        }
      })
      socket.on('data', (chunk) => {
        incoming = Buffer.concat([incoming, chunk])
        while (incoming.length >= 4) {
          const length = incoming.readUInt32BE(0)
          if (length < 16 || length > 16 * 1024 * 1024) {
            finish(new Error('쿨메신저 조직도 패킷이 올바르지 않습니다.'))
            return
          }
          if (incoming.length < length + 4) return
          const body = incoming.subarray(4, length + 4)
          incoming = incoming.subarray(length + 4)
          const command = body.readInt32BE(0)
          const payload = body.subarray(16)
          try {
            if (command === 3002) {
              data = parseDirectory(payload)
              socket.write(plainFrame(3003))
              setTimeout(() => finish(), 700)
            } else if (command === 3003 && data) {
              const extensions = parseExtensions(payload)
              data.contacts = data.contacts.map((contact) => ({
                ...contact,
                extension: extensions.get(contact.key) || ''
              }))
              finish()
            }
          } catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)))
          }
        }
      })
      socket.on('error', (error) => finish(error))
      socket.on('close', () => {
        if (!settled) finish(data ? undefined : new Error('쿨메신저 조직도 연결이 종료되었습니다.'))
      })
      socket.connect(DIRECTORY_SERVER_PORT, credentials.host)
    })
  }

  private setIncomingMemoError(message: string): void {
    if ((this.directory.incomingMemoError || '') === message) return
    this.directory = { ...this.directory, incomingMemoError: message }
    this.publish()
  }

  private setConnectionError(error: unknown): void {
    this.directory = {
      ...this.directory,
      error: error instanceof Error ? error.message : String(error)
    }
    this.publish()
  }

  private publish(): void {
    const contacts: MessengerContact[] = this.directoryData.contacts.map((contact) => ({
      ...contact,
      role: contact.displayName.startsWith(contact.name) ? contact.displayName.slice(contact.name.length).trim() : contact.displayName,
      status: presence(this.statuses.get(contact.key), this.statusLoaded, this.loggedIn)
    }))
    const groups: MessengerGroup[] = this.directoryData.groups.map((group) => ({ ...group }))
    this.directory = {
      ...this.directory,
      connected: this.loggedIn,
      currentUserKey: this.currentUserKey || undefined,
      groups,
      contacts
    }
    this.onUpdate(this.directory)
  }
}
