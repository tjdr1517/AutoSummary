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
    const name = win32.basename(text(file?.name))
    return name && !/[|\x00-\x1f]/.test(name) ? [{ name, size: number(file?.size) }] : []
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
  if (!memoId || !senderKey || typeof row.message !== 'string') return

  const recipient = object(row.recipient)
  const recipientKeys = memberKeys(recipient?.re)
  const ccKeys = memberKeys(recipient?.cc)
  if (recipientKeys.length || ccKeys.length) {
    if (!recipientKeys.includes(userKey) && !ccKeys.includes(userKey)) return
  } else if (senderKey === userKey && number(row.recipientType)) {
    return
  }
  const date = text(row.sendDate)
  return {
    memoId, senderKey, recipientKeys, ccKeys,
    senderId: text(row.senderId), senderName: text(row.senderName),
    title: text(row.title), text: '', richBody: row.message,
    receivedAt: date || fallbackDate, unread: number(row.isRead),
    fileSessionId: text(row.fileSessionId), filePath: attachmentList(row.filePath),
    linkUrl: text(row.linkURL)
  }
}

export function parseJsonMemos(command: number, payload: Buffer, userKey: number, fallbackDate: string): IncomingMemo[] | undefined {
  // Gentoo sends a JSON string for live memos and zlib-compressed JSON for memo downloads.
  const firstByte = payload[0]
  const compressed = firstByte === 0x78 && (((firstByte << 8) | payload[1]) % 31 === 0)
  if (!compressed && firstByte !== 0x7b && !(command === 62 && firstByte === 0x5b)) return undefined
  const json = compressed ? inflateSync(payload, { maxOutputLength: Math.min(0x1fffffe8, Math.max(8 * 1024 * 1024, payload.length * 16)) }) : payload
  const value: unknown = JSON.parse(json.toString('utf8').replace(/\0+$/, ''))
  const rows = command === 8 || command === 9 ? [value] : command === 10 ? object(value)?.msg : value
  if (!Array.isArray(rows)) return []
  const memos: IncomingMemo[] = []
  for (const row of rows) {
    const incoming = memo(row, userKey, fallbackDate)
    if (incoming) memos.push(incoming)
  }
  return memos
}
