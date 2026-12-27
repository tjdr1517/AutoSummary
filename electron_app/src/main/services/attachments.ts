import { KISA_SEED_CBC } from 'kisa-seed'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { access, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { Socket } from 'node:net'
import type { AppConfig, Message, MessageAttachment } from '../../shared/types'
import { dataPath } from './config'

const SEED_KEY = Buffer.from('      1197667669', 'ascii')
const SEED_IV = Buffer.from('0123456789012345', 'ascii')
const HISTORY_FILE = 'attachment-downloads.json'
const MAX_ATTACHMENT_BYTES = 0xffffffff
const MAX_HISTORY_RECORDS = 5_000
const FILE_SESSION_UNAVAILABLE = 0xf006
const MISSING_SERVER_FILE = '서버에 첨부파일이 없습니다. 보관 기한이 지났거나 삭제된 파일은 보낸 사람에게 다시 요청해 주세요.'

export class AttachmentExpiredError extends Error {
  constructor() { super(MISSING_SERVER_FILE) }
}

interface DownloadRecord {
  messageKey: number
  attachmentIndex: number
  sessionId: string
  name: string
  size: number
  destination: string
  status: 'pending' | 'complete' | 'failed' | 'expired'
  actualSize?: number
  attempts?: number
  notifiedError?: string
  downloaded?: boolean
  updatedAt: string
  error: string
}

interface DownloadHistory {
  records: Record<string, DownloadRecord>
}

export interface AttachmentSaveResult {
  saved: number
  skipped: number
  failed: number
  newFailures: number
}

function int32(value: number): Buffer {
  const result = Buffer.alloc(4)
  result.writeInt32BE(value)
  return result
}

function wideString(value: string): Buffer {
  return Buffer.concat([Buffer.from(value, 'utf16le'), Buffer.alloc(2)])
}

function encryptedFrame(command: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const plain = Buffer.concat([int32(command), Buffer.alloc(12), payload])
  const encrypted = Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(SEED_KEY, SEED_IV, plain, 0, plain.length))
  return Buffer.concat([int32(encrypted.length), encrypted])
}

function decryptFrame(ciphertext: Buffer): Buffer {
  return Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(SEED_KEY, SEED_IV, ciphertext, 0, ciphertext.length))
}

function sessionParts(value: string): { sessionId: string; host: string; port: number } {
  const match = value.match(/^(.+)@([^@:]+):(\d+)$/)
  if (!match) throw new Error('첨부파일 서버 세션 정보가 올바르지 않습니다.')
  const port = Number(match[3])
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('첨부파일 서버 포트가 올바르지 않습니다.')
  return { sessionId: match[1], host: match[2], port }
}

function recordKey(message: Message, attachment: MessageAttachment, index: number, scope: string): string {
  return `${scope ? `${scope}:` : ''}${message.key}:${index}:${message.fileSessionId}:${attachment.size}:${attachment.name}`
}

export function safeFilename(value: string): string {
  const cleaned = basename(value).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim()
  return cleaned || '첨부파일'
}

function sameSize(path: string, expected: number): boolean {
  if (!path || !existsSync(path) || expected < 0) return false
  try { return statSync(path).isFile() && statSync(path).size === expected } catch { return false }
}

function* attachmentDestinations(directory: string, name: string): Generator<string> {
  const safeName = safeFilename(name)
  yield join(directory, safeName)
  const extension = extname(safeName)
  const stem = safeName.slice(0, safeName.length - extension.length)
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    yield join(directory, `${stem} (${suffix})${extension}`)
  }
}

function availableDestination(directory: string, name: string): string {
  for (const path of attachmentDestinations(directory, name)) {
    if (!existsSync(path)) return path
  }
  throw new Error('첨부파일을 저장할 빈 파일명을 만들 수 없습니다.')
}

export async function copyAttachmentToFolder(source: string, directory: string, name: string): Promise<string> {
  if (relative(directory, dirname(source)) === '') {
    await access(source, constants.R_OK)
    return source
  }
  await mkdir(directory, { recursive: true })
  for (const destination of attachmentDestinations(directory, name)) {
    try {
      await copyFile(source, destination, constants.COPYFILE_EXCL)
      return destination
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('첨부파일을 저장할 빈 파일명을 만들 수 없습니다.')
}

interface DownloadTarget {
  index: number
  size: number
  path: string
  name: string
}

function requestAttachments(sessionValue: string, userId: string): Promise<string[]>
function requestAttachments(sessionValue: string, userId: string, target: DownloadTarget): Promise<number>
async function requestAttachments(sessionValue: string, userId: string, target?: DownloadTarget): Promise<number | string[]> {
  if (target && (!Number.isSafeInteger(target.size) || target.size < 0 || target.size > MAX_ATTACHMENT_BYTES)) {
    throw new Error('첨부파일 크기가 안전한 저장 범위를 벗어났습니다.')
  }
  const { sessionId, host, port } = sessionParts(sessionValue)
  const partialPath = target ? target.path + '.' + randomUUID() + '.coolcalendar-part' : undefined
  if (target) mkdirSync(dirname(target.path), { recursive: true })
  const handle = partialPath ? openSync(partialPath, 'wx') : undefined

  return new Promise((resolve, reject) => {
    const socket = new Socket()
    let incoming = Buffer.alloc(0)
    let written = 0
    let selectedFileId = 0
    let transferSize = target?.size ?? 0
    const files: Array<{id:number;size:number;name:string}> = []
    let settled = false
    let timeout: NodeJS.Timeout

    // Only a completed handshake step or actual file data extends the deadline.
    let lastStep = 0
    const resetTimeout = (): void => {
      clearTimeout(timeout)
      const waitMs = lastStep < 0x20d ? 8_000 : 20_000
      timeout = setTimeout(() => finish(new Error('파일 서버가 응답하지 않아 만료 여부를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.')), waitMs)
    }
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      socket.destroy()
      try {
        if (handle !== undefined) closeSync(handle)
        if (error) throw error
        if (target && partialPath) {
          if (written !== transferSize) throw new Error(`첨부파일 크기가 올바르지 않습니다. (${written}/${transferSize}바이트)`)
          copyFileSync(partialPath, target.path, constants.COPYFILE_EXCL)
          resolve(written)
        } else {
          resolve(files.map(file => file.name))
        }
      } catch (reason) {
        reject(reason)
      } finally {
        if (partialPath) rmSync(partialPath, { force: true })
      }
    }
    const send = (command: number, payload: Buffer = Buffer.alloc(0)): void => {
      socket.write(encryptedFrame(command, payload))
    }
    const handlePacket = (command: number, status: number, payload: Buffer): void => {
      if (command > lastStep && (command === 1 || command === 0x200 || (command >= 0x209 && command <= 0x20e))) {
        lastStep = command
        resetTimeout()
      }
      if (!target && status !== 0 && command !== 0x209) throw new Error('첨부파일 서버가 요청을 처리하지 못했습니다.')
      if (command === 1) {
        send(0x200, Buffer.concat([wideString(userId), wideString(userId), wideString('dummyPassword'), int32(2)]))
      } else if (command === 0x200) {
        send(0x209, wideString(sessionId))
      } else if (command === 0x209) {
        if (status === FILE_SESSION_UNAVAILABLE) throw new AttachmentExpiredError()
        if (status !== 0) throw new Error('파일 서버에서 첨부파일 조회를 거절했습니다. (오류 ' + status + ')')
        send(0x20a)
      } else if (command === 0x20a) {
        let offset = 0
        while (offset < payload.length) {
          if (offset + 8 > payload.length) throw new Error('첨부파일 목록이 올바르지 않습니다.')
          const id = payload.readUInt32BE(offset), size = payload.readUInt32BE(offset + 4)
          offset += 8
          const start = offset
          while (offset + 2 <= payload.length && payload.readUInt16LE(offset)) offset += 2
          if (offset + 12 > payload.length || size > MAX_ATTACHMENT_BYTES) throw new Error('첨부파일 목록이 올바르지 않습니다.')
          const name = payload.subarray(start, offset).toString('utf16le')
          offset += 12 // UTF-16 terminator, 8 bytes of metadata and 2 flags.
          files.push({id,size,name})
        }
        if (!files.length) throw new AttachmentExpiredError()
        send(0x20b)
      } else if (command === 0x20c) {
        if (!target) { finish(); return }
        const file = files[target.index]
        if (!files.some(entry => entry.name === target.name)) throw new AttachmentExpiredError()
        if (!file || file.name !== target.name) throw new Error('서버의 첨부파일 목록이 쪽지와 일치하지 않습니다.')
        selectedFileId = file.id
        transferSize = file.size
        send(0x20d, Buffer.concat([int32(selectedFileId), Buffer.alloc(8)]))
      } else if (command === 0x20d) {
        if (!target) throw new Error('첨부파일 목록 응답이 올바르지 않습니다.')
        send(0x20e, Buffer.alloc(12))
      } else if (command === 0x20e) {
        if (handle === undefined) throw new Error('첨부파일 목록 응답이 올바르지 않습니다.')
        if (payload.length === 0) {
          if (written === transferSize) finish()
          else finish(new Error('첨부파일 전송이 예상보다 일찍 끝났습니다.'))
          return
        }
        if (payload.length < 4) throw new Error('첨부파일 조각이 올바르지 않습니다.')
        const length = payload.readUInt32BE(0)
        if (length === 0 && written < transferSize) throw new Error('서버에서 파일 내용을 받지 못했습니다. 다시 시도한 뒤에도 같으면 보낸 사람에게 파일을 다시 요청해 주세요.')
        if (length > payload.length - 4) throw new Error('첨부파일 조각 길이가 올바르지 않습니다.')
        if (written + length > MAX_ATTACHMENT_BYTES || written + length > transferSize) throw new Error('첨부파일 데이터가 허용된 크기를 초과했습니다.')
        const bytesWritten = writeSync(handle, payload, 4, length)
        if (bytesWritten !== length) throw new Error('첨부파일을 디스크에 모두 기록하지 못했습니다.')
        written += length
        resetTimeout()
        if (written === transferSize) finish()
        else send(0x20e, Buffer.alloc(12))
      }
    }

    resetTimeout()
    socket.setNoDelay(true)
    socket.on('data', (chunk) => {
      if (settled) return
      incoming = Buffer.concat([incoming, chunk])
      try {
        while (incoming.length >= 4) {
          const length = incoming.readUInt32BE(0)
          if (length < 16 || length > 32 * 1024 * 1024) throw new Error('첨부파일 서버 패킷이 올바르지 않습니다.')
          if (incoming.length < length + 4) return
          const plain = decryptFrame(incoming.subarray(4, length + 4))
          incoming = incoming.subarray(length + 4)
          if (plain.length < 16) throw new Error('첨부파일 서버 응답이 너무 짧습니다.')
          handlePacket(plain.readInt32BE(0), plain.readUInt32BE(4), plain.subarray(16))
          if (settled) return
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
    socket.on('error', (error) => finish(error))
    socket.on('close', () => {
      if (!settled) finish(new Error('첨부파일 서버 연결이 종료되었습니다.'))
    })
    socket.connect(port, host)
  })
}

function emptyHistory(): DownloadHistory { return { records: {} } }

function loadHistory(): DownloadHistory {
  try {
    const parsed = JSON.parse(readFileSync(dataPath(HISTORY_FILE), 'utf8')) as DownloadHistory
    return parsed && parsed.records && typeof parsed.records === 'object' ? parsed : emptyHistory()
  } catch {
    return emptyHistory()
  }
}

export class AttachmentAutoSaver {
  private history = loadHistory()
  private queue: Promise<unknown> = Promise.resolve()

  private listRequests = new Map<string, Promise<string[]>>()

  async checkAvailability(message: Message, paths: string[], account: { host: string; officeId: string }, scope: string, isCurrent: () => boolean): Promise<void> {
    const pending = message.attachments.map((_, index) => index)
      .filter(index => !paths[index])
    if (!pending.length || !message.fileSessionId || message.direction !== 'recv') return
    let names: Set<string>
    try {
      // Opening a message must not initiate a connection to an arbitrary host supplied in its contents.
      if (sessionParts(message.fileSessionId).host.toLowerCase() !== account.host.toLowerCase()) return
      const key = JSON.stringify([scope, account.officeId, message.fileSessionId])
      let listing = this.listRequests.get(key)
      if (!listing) {
        listing = requestAttachments(message.fileSessionId, account.officeId).finally(() => this.listRequests.delete(key))
        this.listRequests.set(key, listing)
      }
      names = new Set(await listing)
    } catch (error) {
      if (!(error instanceof AttachmentExpiredError)) return
      names = new Set()
    }
    if (!isCurrent()) return
    for (const index of pending) {
      const file = message.attachments[index]
      if (names.has(file.name) && this.isExpired(message, index, scope)) {
        this.update(recordKey(message, file, index, scope), message, file, index, '', 'pending', '')
      }
      if (!names.has(file.name) && !this.isExpired(message, index, scope) && !this.localPath(message, index, scope)) {
        this.update(recordKey(message, file, index, scope), message, file, index, '', 'expired', MISSING_SERVER_FILE)
      }
    }
  }

  isExpired(message: Message, index: number, scope = ''): boolean {
    const record = this.history.records[recordKey(message, message.attachments[index], index, scope)]
    return record?.status === 'expired' || (record?.status === 'failed' && record.error === MISSING_SERVER_FILE)
  }

  recordedFile(message: Message, index: number, scope = ''): { path: string; size: number } | undefined {
    const attachment = message.attachments[index]
    const record = attachment && this.history.records[recordKey(message, attachment, index, scope)]
    if (record?.status === 'complete' && record.downloaded) return { path: record.destination, size: record.actualSize ?? record.size }
  }

  localPath(message: Message, index: number, scope = ''): string {
    const saved = this.recordedFile(message, index, scope)
    return saved && sameSize(saved.path, saved.size) ? saved.path : ''
  }

  async downloadOne(message: Message, index: number, config: AppConfig, userId: string, isEnabled = () => true, scope = ''): Promise<string> {
    await this.saveMessages([message], config, userId, isEnabled, index, scope)
    const path = this.localPath(message, index, scope)
    if (!path && this.isExpired(message, index, scope)) throw new AttachmentExpiredError()
    if (!path) throw new Error(this.history.records[recordKey(message, message.attachments[index], index, scope)]?.error || '첨부파일을 저장하지 못했습니다.')
    return path
  }

  async saveAs(message: Message, index: number, source: string, target: string, userId: string, scope: string, checkMailbox: () => void): Promise<void> {
    const file = message.attachments[index]
    checkMailbox()
    if (source && relative(source, target) === '') {
      await access(source, constants.R_OK)
      return
    }
    const staging = join(dirname(target), randomUUID() + '.coolcalendar-part')
    try {
      let downloadedSize: number | undefined
      if (source) await copyFile(source, staging, constants.COPYFILE_EXCL)
      else downloadedSize = await requestAttachments(message.fileSessionId, userId, { index, size: file.size, path: staging, name: file.name })
      checkMailbox()
      await rename(staging, target)
      if (downloadedSize !== undefined) {
        this.update(recordKey(message, file, index, scope), message, file, index, target, 'complete', '', downloadedSize)
      }
    } catch (error) {
      if (error instanceof AttachmentExpiredError) this.update(recordKey(message, file, index, scope), message, file, index, '', 'expired', error.message)
      throw error
    } finally {
      await rm(staging, { force: true })
    }
  }

  private retryDue(record: DownloadRecord): boolean {
    const delay = Math.min(24 * 60 * 60 * 1000, 5 * 60 * 1000 * 2 ** Math.min(9, Math.max(0, (record.attempts || 1) - 1)))
    return Date.now() - Date.parse(record.updatedAt) >= delay
  }

  unfinishedKeys(): number[] {
    return [...new Set(Object.values(this.history.records).filter(row => row.status !== 'complete').map(row => row.messageKey))]
  }

  hasPending(message: Message, scope = ''): boolean {
    return message.attachments.some((attachment, index) => {
      const record = this.history.records[recordKey(message, attachment, index, scope)]
      if (record?.status === 'pending') return true
      return (record?.status === 'failed' || record?.status === 'expired') && this.retryDue(record)
    })
  }

  hasUnfinished(message: Message, scope = ''): boolean {
    return message.attachments.some((attachment, index) => {
      const record = this.history.records[recordKey(message, attachment, index, scope)]
      return record && record.status !== 'complete'
    })
  }

  saveMessages(messages: Message[], config: AppConfig, userId: string, isEnabled: () => boolean, onlyIndex?: number, scope = ''): Promise<AttachmentSaveResult> {
    const task = this.queue.then(() => this.performSave(messages, config, userId, isEnabled, onlyIndex, scope))
    this.queue = task.catch(() => {})
    return task
  }

  private async performSave(messages: Message[], config: AppConfig, userId: string, isEnabled: () => boolean, onlyIndex: number | undefined, scope: string): Promise<AttachmentSaveResult> {
    const result: AttachmentSaveResult = { saved: 0, skipped: 0, failed: 0, newFailures: 0 }
    for (const message of messages) {
      if (!isEnabled()) break
      if (message.direction !== 'recv' || !message.fileSessionId) continue
      for (let index = 0; index < message.attachments.length; index += 1) {
        if (!isEnabled()) break
        if (onlyIndex !== undefined && index !== onlyIndex) continue
        const attachment = message.attachments[index]
        const key = recordKey(message, attachment, index, scope)
        const previous = this.history.records[key]
        if (previous?.status === 'complete' && previous.downloaded && sameSize(previous.destination, previous.actualSize ?? attachment.size)) {
          result.skipped += 1
          continue
        }
        // A basename/size match (including inferred localPath) is not proof of
        // attachment identity. Only this message/session's completed record is.
        if (onlyIndex === undefined && (previous?.status === 'failed' || previous?.status === 'expired') && !this.retryDue(previous)) { result.skipped += 1; continue }
        let destination = ''
        try {
          mkdirSync(config.attachmentSaveDir, { recursive: true })
          destination = availableDestination(config.attachmentSaveDir, attachment.name)
          this.update(key, message, attachment, index, destination, 'pending', '')
          const actualSize = await requestAttachments(message.fileSessionId, userId, { index, size: attachment.size, path: destination, name: attachment.name })
          this.update(key, message, attachment, index, destination, 'complete', '', actualSize)
          result.saved += 1
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (previous?.notifiedError !== reason && !(previous?.status === 'failed' && previous.error === reason)) result.newFailures += 1
          this.update(key, message, attachment, index, destination, error instanceof AttachmentExpiredError ? 'expired' : 'failed', reason)
          result.failed += 1
        }
      }
    }
    return result
  }

  private update(
    key: string,
    message: Message,
    attachment: MessageAttachment,
    attachmentIndex: number,
    destination: string,
    status: DownloadRecord['status'],
    error: string,
    actualSize?: number
  ): void {
    const previous = this.history.records[key]
    this.history.records[key] = {
      actualSize,
      attempts: status === 'failed' || status === 'expired' ? (previous?.attempts || 0) + 1 : status === 'complete' ? 0 : previous?.attempts,
      notifiedError: status === 'failed' || status === 'expired' ? error : status === 'complete' ? undefined : previous?.notifiedError,
      messageKey: message.key,
      attachmentIndex,
      sessionId: message.fileSessionId,
      name: attachment.name,
      size: attachment.size,
      destination,
      status,
      downloaded: status === 'complete',
      updatedAt: new Date().toISOString(),
      error
    }
    const recordEntries = Object.entries(this.history.records)
    if (recordEntries.length > MAX_HISTORY_RECORDS) {
      recordEntries.sort((left, right) => String(right[1].updatedAt).localeCompare(String(left[1].updatedAt)))
      this.history.records = Object.fromEntries(recordEntries.slice(0, MAX_HISTORY_RECORDS))
    }
    mkdirSync(dataPath(), { recursive: true })
    const destinationPath = dataPath(HISTORY_FILE)
    const tempPath = `${destinationPath}.${randomUUID()}.tmp`
    try {
      writeFileSync(tempPath, JSON.stringify(this.history, null, 2), 'utf8')
      renameSync(tempPath, destinationPath)
    } finally {
      if (existsSync(tempPath)) rmSync(tempPath, { force: true })
    }
  }
}
