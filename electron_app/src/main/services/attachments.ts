import { KISA_SEED_CBC } from 'kisa-seed'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { access, copyFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { Socket } from 'node:net'
import type { AppConfig, Message, MessageAttachment } from '../../shared/types'
import { dataPath } from './config'

const SEED_KEY = Buffer.from('      1197667669', 'ascii')
const SEED_IV = Buffer.from('0123456789012345', 'ascii')
const HISTORY_FILE = 'attachment-downloads.json'
const MAX_ATTACHMENT_BYTES = 0xffffffff
const MAX_HISTORY_RECORDS = 5_000

interface DownloadRecord {
  messageKey: number
  attachmentIndex: number
  sessionId: string
  name: string
  size: number
  destination: string
  status: 'pending' | 'complete' | 'failed'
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

function safeFilename(value: string): string {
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

export async function copyAttachmentToFolder(source: string, directory: string, name: string): Promise<void> {
  if (relative(directory, dirname(source)) === '') {
    await access(source, constants.R_OK)
    return
  }
  for (const destination of attachmentDestinations(directory, name)) {
    try {
      await copyFile(source, destination, constants.COPYFILE_EXCL)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('첨부파일을 저장할 빈 파일명을 만들 수 없습니다.')
}

function downloadAttachment(
  sessionValue: string,
  userId: string,
  fileIndex: number,
  expectedSize: number,
  targetPath: string,
  expectedName: string
): Promise<number> {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || expectedSize > MAX_ATTACHMENT_BYTES) {
    return Promise.reject(new Error('첨부파일 크기가 안전한 저장 범위를 벗어났습니다.'))
  }
  const { sessionId, host, port } = sessionParts(sessionValue)
  mkdirSync(dirname(targetPath), { recursive: true })
  const partialPath = `${targetPath}.${randomUUID()}.coolcalendar-part`
  const handle = openSync(partialPath, 'wx')

  return new Promise((resolve, reject) => {
    const socket = new Socket()
    let incoming = Buffer.alloc(0)
    let written = 0
    let selectedFileId = 0
    let transferSize = expectedSize
    const files: Array<{id:number;size:number;name:string}> = []
    let settled = false
    let timeout: NodeJS.Timeout

    const resetTimeout = (): void => {
      clearTimeout(timeout)
      timeout = setTimeout(() => finish(new Error('첨부파일 서버 응답 시간이 초과되었습니다.')), 20_000)
    }
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      socket.destroy()
      try { closeSync(handle) } catch { /* already closed */ }
      if (error) {
        rmSync(partialPath, { force: true })
        reject(error)
        return
      }
      try {
        if (written !== transferSize) throw new Error(`첨부파일 크기가 올바르지 않습니다. (${written}/${transferSize}바이트)`)
        copyFileSync(partialPath, targetPath, constants.COPYFILE_EXCL)
        rmSync(partialPath, { force: true })
        resolve(written)
      } catch (reason) {
        rmSync(partialPath, { force: true })
        reject(reason)
      }
    }
    const send = (command: number, payload: Buffer = Buffer.alloc(0)): void => {
      socket.write(encryptedFrame(command, payload))
    }
    const handlePacket = (command: number, payload: Buffer): void => {
      if (command === 1) {
        send(0x200, Buffer.concat([wideString(userId), wideString(userId), wideString('dummyPassword'), int32(2)]))
      } else if (command === 0x200) {
        send(0x209, wideString(sessionId))
      } else if (command === 0x209) {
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
        send(0x20b)
      } else if (command === 0x20c) {
        const file = files[fileIndex]
        if (!file || file.name !== expectedName) throw new Error('서버의 첨부파일 목록이 쪽지와 일치하지 않습니다.')
        selectedFileId = file.id
        transferSize = file.size
        send(0x20d, Buffer.concat([int32(selectedFileId), Buffer.alloc(8)]))
      } else if (command === 0x20d) {
        send(0x20e, Buffer.alloc(12))
      } else if (command === 0x20e) {
        if (payload.length === 0) {
          if (written === transferSize) finish()
          else finish(new Error('첨부파일 전송이 예상보다 일찍 끝났습니다.'))
          return
        }
        if (payload.length < 4) throw new Error('첨부파일 조각이 올바르지 않습니다.')
        const length = payload.readUInt32BE(0)
        if (length > payload.length - 4) throw new Error('첨부파일 조각 길이가 올바르지 않습니다.')
        if (written + length > MAX_ATTACHMENT_BYTES || written + length > transferSize) throw new Error('첨부파일 데이터가 허용된 크기를 초과했습니다.')
        const bytesWritten = writeSync(handle, payload, 4, length)
        if (bytesWritten !== length) throw new Error('첨부파일을 디스크에 모두 기록하지 못했습니다.')
        written += length
        if (written === transferSize) finish()
        else send(0x20e, Buffer.alloc(12))
      }
    }

    resetTimeout()
    socket.setNoDelay(true)
    socket.on('data', (chunk) => {
      if (settled) return
      resetTimeout()
      incoming = Buffer.concat([incoming, chunk])
      try {
        while (incoming.length >= 4) {
          const length = incoming.readUInt32BE(0)
          if (length < 16 || length > 32 * 1024 * 1024) throw new Error('첨부파일 서버 패킷이 올바르지 않습니다.')
          if (incoming.length < length + 4) return
          const plain = decryptFrame(incoming.subarray(4, length + 4))
          incoming = incoming.subarray(length + 4)
          if (plain.length < 16) throw new Error('첨부파일 서버 응답이 너무 짧습니다.')
          handlePacket(plain.readInt32BE(0), plain.subarray(16))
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
    if (!path) throw new Error(this.history.records[recordKey(message, message.attachments[index], index, scope)]?.error || '첨부파일을 저장하지 못했습니다.')
    return path
  }

  private retryDue(record: DownloadRecord): boolean {
    const delay = Math.min(24 * 60 * 60 * 1000, 5 * 60 * 1000 * 2 ** Math.min(9, Math.max(0, (record.attempts || 1) - 1)))
    return Date.now() - Date.parse(record.updatedAt) >= delay
  }

  hasPending(message: Message, scope = ''): boolean {
    return message.attachments.some((attachment, index) => {
      const record = this.history.records[recordKey(message, attachment, index, scope)]
      if (record?.status === 'pending') return true
      return record?.status === 'failed' && this.retryDue(record)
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
        if (onlyIndex === undefined && previous?.status === 'failed' && !this.retryDue(previous)) { result.skipped += 1; continue }
        let destination = ''
        try {
          mkdirSync(config.attachmentSaveDir, { recursive: true })
          destination = availableDestination(config.attachmentSaveDir, attachment.name)
          this.update(key, message, attachment, index, destination, 'pending', '')
          const actualSize = await downloadAttachment(message.fileSessionId, userId, index, attachment.size, destination, attachment.name)
          this.update(key, message, attachment, index, destination, 'complete', '', actualSize)
          result.saved += 1
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (previous?.notifiedError !== reason && !(previous?.status === 'failed' && previous.error === reason)) result.newFailures += 1
          this.update(key, message, attachment, index, destination, 'failed', reason)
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
      attempts: status === 'failed' ? (previous?.attempts || 0) + 1 : status === 'complete' ? 0 : previous?.attempts,
      notifiedError: status === 'failed' ? error : status === 'complete' ? undefined : previous?.notifiedError,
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
