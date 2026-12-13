import type { ReportUpload } from '../../shared/upload-progress'
import { Socket } from 'node:net'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { KISA_SEED_CBC } from 'kisa-seed'
import type { MemberRow } from './messenger-db'

const KEY = Buffer.from('      1197667669'), IV = Buffer.from('0123456789012345')
const i32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const i64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b }
const wide = (s: string): Buffer => Buffer.from(s + '\0', 'utf16le')
interface UploadFile { sourcePath?: string; originalPath?: string; path: string; name: string; size: number; modified: number }
export type SentSource = { path: string; name: string; sha256: string }

class FileConnection {
  private socket = new Socket()
  private incoming = Buffer.alloc(0)
  private queued: Array<{ command: number; payload: Buffer }> = []
  private failure?: Error
  private waiting?: { command: number; resolve: (data: Buffer) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
  constructor(host: string, port: number) {
    this.socket.setNoDelay(true)
    this.socket.on('data', chunk => {
      this.incoming = Buffer.concat([this.incoming, chunk])
      try {
        while (this.incoming.length >= 4) {
          const size = this.incoming.readUInt32BE(0)
          if (size < 16 || size > 32 * 1024 * 1024) throw new Error('파일 서버 응답이 올바르지 않습니다.')
          if (this.incoming.length < size + 4) break
          const bytes = this.incoming.subarray(4, size + 4)
          const plain = Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(KEY, IV, bytes, 0, bytes.length))
          this.incoming = this.incoming.subarray(size + 4)
          if (plain.length < 16) throw new Error('파일 서버 응답이 너무 짧습니다.')
          const packet = { command: plain.readUInt32BE(0), payload: plain.subarray(16) }
          if (this.waiting) {
            const request = this.waiting; this.waiting = undefined; clearTimeout(request.timer)
            if (packet.command !== request.command) {
              const error = new Error(`파일 서버가 전송 요청을 거부했습니다. (${packet.command})`)
              request.reject(error); this.fail(error); return
            }
            request.resolve(packet.payload)
          } else this.queued.push(packet)
          if (this.queued.length > 8) throw new Error('파일 서버 응답 순서가 올바르지 않습니다.')
        }
      } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))) }
    })
    this.socket.on('error', error => this.fail(error))
    this.socket.on('close', () => this.fail(new Error('첨부파일 전송 연결이 종료되었습니다.')))
    this.socket.connect(port, host)
  }
  private fail(error: Error): void {
    this.failure = error
    if (this.waiting) { clearTimeout(this.waiting.timer); this.waiting.reject(error); this.waiting = undefined }
    this.socket.destroy()
  }
  private receive(command: number): Promise<Buffer> {
    if (this.failure) return Promise.reject(this.failure)
    const packet = this.queued.shift()
    if (packet) return packet.command === command ? Promise.resolve(packet.payload) : Promise.reject(new Error('파일 서버 응답 순서가 올바르지 않습니다.'))
    return new Promise((resolve, reject) => {
      this.waiting = { command, resolve, reject, timer: setTimeout(() => this.fail(new Error('첨부파일 서버 응답 시간이 초과되었습니다.')), 20000) }
    })
  }
  greeting(): Promise<Buffer> { return this.receive(1) }
  request(command: number, payload: Buffer = Buffer.alloc(0)): Promise<Buffer> {
    const response = this.receive(command)
    if (this.failure) return response
    const plain = Buffer.concat([i32(command), Buffer.alloc(12), payload])
    try {
      const encrypted = Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(KEY, IV, plain, 0, plain.length))
      this.socket.write(Buffer.concat([i32(encrypted.length), encrypted]), error => { if (error) this.fail(error) })
    } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))) }
    return response
  }
  close(): void { this.socket.destroy() }
}
function sessionInfo(payload: Buffer): { host: string; port: number; session: string } {
  let offset = 0
  const readWide = (): string => {
    const start = offset
    while (offset + 2 <= payload.length && payload.readUInt16LE(offset)) offset += 2
    if (offset + 2 > payload.length) throw new Error('파일 서버 세션 응답이 올바르지 않습니다.')
    const value = payload.subarray(start, offset).toString('utf16le'); offset += 2; return value
  }
  const host = readWide()
  if (offset + 4 > payload.length) throw new Error('파일 서버 포트가 없습니다.')
  const port = payload.readUInt32BE(offset); offset += 4
  const session = readWide()
  if (!/^[a-z0-9.-]+$/i.test(host) || port < 1 || port > 65535 || !/^[a-z0-9_-]+$/i.test(session)) throw new Error('파일 서버 세션이 올바르지 않습니다.')
  return { host, port, session }
}
export async function uploadMessageFiles(host: string, sender: MemberRow, recipients: MemberRow[], files: UploadFile[], assertActive: () => void, onProgress?: ReportUpload): Promise<{ sessionId: string; filePath: string; sources: SentSource[] }> {
  const total = files.reduce((sum, file) => sum + file.size, 0)
  // The server reserves storage using an unsigned 32-bit byte count.
  if (!Number.isSafeInteger(total) || total > 0xffffffff) throw new Error('쿨메신저 파일 서버는 한 쪽지에 4GiB 미만의 첨부파일을 전송할 수 있습니다. 파일을 나누어 보내 주세요.')
  const auth = Buffer.concat([wide(sender.MemberID), wide(sender.MemberName), wide('dummy'), i32(2)])
  const directory = new FileConnection(host, 55055)
  let target: ReturnType<typeof sessionInfo>
  try {
    await directory.greeting(); await directory.request(0x100, auth)
    target = sessionInfo(await directory.request(0x101, Buffer.concat([i32(total), Buffer.alloc(8)])))
  } finally { directory.close() }
  assertActive()
  const connection = new FileConnection(target.host, target.port)
  try {
    await connection.greeting(); await connection.request(0x200, auth)
    await connection.request(0x201, Buffer.concat([wide(target.session), wide(sender.MemberID), wide(sender.MemberName), i32(recipients.length), ...recipients.map(person => wide(person.MemberID)), i64(total), i32(0), wide(files.map(file => file.sourcePath || file.path).join('|') + '|')]))
    await connection.request(0x202, Buffer.concat(files.map((file, index) => Buffer.concat([i32(index), i32(file.size), wide(file.name), Buffer.alloc(8), Buffer.from([0, index === files.length - 1 ? 1 : 0])]))))
    let sent = 0
    const sources: SentSource[] = []
    for (let index = 0; index < files.length; index++) {
      assertActive()
      const file = files[index], handle = await open(file.path, 'r')
      try {
        onProgress?.({ name: file.name, sent, total })
        const stat = await handle.stat()
        if (stat.size !== file.size || stat.mtimeMs !== file.modified) throw new Error(`${file.name}: 파일이 변경되었습니다. 다시 선택해 주세요.`)
        await connection.request(0x203, i32(index))
        const buffer = Buffer.alloc(32 * 1024)
        const digest = createHash('sha256')
        let offset = 0
        while (offset < file.size) {
          assertActive()
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, file.size - offset), offset)
          if (!bytesRead) throw new Error('첨부파일을 끝까지 읽지 못했습니다.')
          digest.update(buffer.subarray(0, bytesRead))
          await connection.request(0x204, Buffer.concat([i32(bytesRead), buffer.subarray(0, bytesRead)]))
          offset += bytesRead
          sent += bytesRead
          onProgress?.({ name: file.name, sent, total })
        }
        await connection.request(0x205)
        sources.push({ path: file.originalPath || file.path, name: file.name, sha256: digest.digest('hex') })
      } finally { await handle.close() }
    }
    return { sources, sessionId: `${target.session}@${target.host}:${target.port}`, filePath: `|${files.length}|${total};${files.map(file => file.size).join(';')}|${files.map(file => `${dirname(file.sourcePath || file.path)}|${file.name}|119|`).join('')}` }
  } finally { connection.close() }
}
