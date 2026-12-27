import { win32 } from 'node:path'
import { inflateSync } from 'node:zlib'
import type { IncomingMemo } from './messenger-db'

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function number(value: unknown): number {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value)
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function memberKeys(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.map(member => number(object(member)?.k)).filter(key => key > 0)
}

function attachmentList(value: unknown): string {
  if (!Array.isArray(value)) return ''
  const files = value.flatMap(item => {
    const file = object(item)
    const name = win32.basename(text(file?.name)).trim()
    return name && name !== '.' && name !== '..' && !/[|\x00-\x1f]/.test(name) ? [{ name, size: number(file?.size) }] : []
  })
  return files.length
    ? `|${files.length}|${files.reduce((sum, file) => sum + file.size, 0)};${files.map(file => file.size).join(';')}|${files.map(file => `|${file.name}||`).join('')}`
    : ''
}

function memo(value: unknown, userKey: number, fallbackDate: string): IncomingMemo | undefined {
  const row = object(value)
  if (!row) return
  const memoId = number(row.msgIdentity)
  const senderKey = number(row.senderIdentity)
  if (!memoId || !senderKey) return

  const recipient = object(row.recipient)
  const recipientKeys = memberKeys(recipient?.re)
  const ccKeys = memberKeys(recipient?.cc)
  if (recipientKeys.length || ccKeys.length) {
    if (!recipientKeys.includes(userKey) && !ccKeys.includes(userKey)) return
  } else if (senderKey === userKey && number(row.recipientType)) {
    return
  }
  // File-only deliveries may omit the body. A routing notification with
  // no usable content must still be ignored.
  const filePath = attachmentList(row.filePath)
  if (typeof row.message !== 'string' && !(row.message == null && filePath)) return
  const date = text(row.sendDate).trim()
  // A real zero means read. An absent, malformed or negative value is not
  // a receipt number and must never be sent to Gentoo.
  const token = typeof row.isRead === 'string' && /^\d+$/.test(row.isRead) ? Number(row.isRead) : row.isRead
  const known = typeof token === 'number' && Number.isSafeInteger(token) && token >= 0 && token <= 0x7fffffff
  return {
    memoId, senderKey, recipientKeys, ccKeys,
    senderId: text(row.senderId), senderName: text(row.senderName),
    title: text(row.title), text: '', richBody: text(row.message),
    receivedAt: date || fallbackDate, ...(!date && { fallbackDate: true }),
    unread: known ? token : -1, ...(!known && { missingReceipt: true }),
    fileSessionId: text(row.fileSessionId), filePath,
    linkUrl: text(row.linkURL)
  }
}

export function parseJsonMemos(command: number, payload: Buffer, userKey: number, fallbackDate: string): IncomingMemo[] | undefined {
  // Gentoo sends a JSON string for live memos and zlib-compressed JSON for memo downloads.
  const firstByte = payload[0]
  const compressed = firstByte === 0x78 && (((firstByte << 8) | payload[1]) % 31 === 0)
  let json = payload
  if (compressed) {
    try { json = inflateSync(payload, { maxOutputLength: Math.min(0x1fffffe8, Math.max(8 * 1024 * 1024, payload.length * 16)) }) }
    catch { throw new Error('압축된 쪽지 데이터를 풀 수 없습니다.') }
  }
  const hasWideBom = json[0] === 0xff && json[1] === 0xfe
  const hasUtf8Bom = json[0] === 0xef && json[1] === 0xbb && json[2] === 0xbf
  const wide = hasWideBom || (json[1] === 0 && [123, 91, 32, 9, 10, 13].includes(json[0]))
  let start = hasWideBom ? 2 : hasUtf8Bom ? 3 : 0
  const stride = wide ? 2 : 1
  while ([32, 9, 10, 13].includes(json[start]) && (!wide || json[start + 1] === 0)) start += stride
  if (json[start] !== 123 && json[start] !== 91) {
    if (!compressed) return undefined
    throw new Error('압축을 푼 쪽지의 문서 형식을 확인할 수 없습니다.')
  }
  let value: unknown
  try { value = JSON.parse(json.toString(wide ? 'utf16le' : 'utf8', start).replace(/[\0\s]+$/, '')) }
  catch { throw new Error('쪽지 목록의 JSON 문서를 읽을 수 없습니다.') }
  // Live and queued deliveries can carry the same record. Normalize the
  // envelope before applying the per-message recipient check in memo().
  const wrapped = object(value)?.msg
  const rows = Array.isArray(value) ? value : Array.isArray(wrapped) ? wrapped : [object(wrapped) ?? value]
  const memos: IncomingMemo[] = []
  for (const row of rows) {
    const incoming = memo(row, userKey, fallbackDate)
    if (incoming) memos.push(incoming)
  }
  return memos
}
