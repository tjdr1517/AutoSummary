import type { Message, MessageAnalysis, MessageListFilter, MessageReadFilter } from '../../shared/types'
import { compareMailRows } from '../../shared/message-order'

export function messageIdentity(message: Pick<Message, 'direction' | 'key'>): string {
  return `${message.direction}:${message.key}`
}

export function messageReaderKey(message: Message): string {
  return message.archiveScope ? JSON.stringify([message.archiveScope, message.archiveRef ?? messageIdentity(message)]) : messageIdentity(message)
}

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  // Cursor pages already follow the database order. Live updates can overlap
  // the loaded range, so keep the deduplicating path for them.
  if (!incoming.length) return current
  const last = current.at(-1)
  if (last && compareMailRows(last, incoming[0]) < 0 &&
    incoming.every((row, i) => !i || compareMailRows(incoming[i - 1], row) < 0)) {
    const ids = new Set(incoming.map(messageIdentity))
    if (!current.some(row => ids.has(messageIdentity(row)))) return current.concat(incoming)
  }
  const merged = new Map(current.map((message) => [messageIdentity(message), message]))
  for (const message of incoming) merged.set(messageIdentity(message), message)
  return [...merged.values()].sort(compareMailRows)
}

export function matchesMessageView(
  message: Message,
  readFilter: MessageReadFilter,
  messageFilter: MessageListFilter,
  query: string,
  analyses: Record<number, MessageAnalysis>
): boolean {
  const analysis = message.direction === 'recv' ? analyses[message.key] : undefined
  if (readFilter === 'inbox' && message.direction !== 'recv') return false
  if (readFilter === 'unread' && (message.direction !== 'recv' || !message.unread)) return false
  if (readFilter === 'read' && (message.direction !== 'recv' || message.unread)) return false
  if (readFilter === 'sent' && message.direction !== 'send') return false
  if (messageFilter === 'schedule' && !analysis?.shouldCreateEvent) return false
  if (messageFilter === 'analyzed' && !analysis) return false
  if (messageFilter === 'attachment' && message.attachments.length === 0) return false
  const normalized = query.trim().toLocaleLowerCase('ko')
  if (!normalized) return true
  return [
    message.peer,
    message.title,
    message.body,
    ...message.receipts.map((receipt) => receipt.recipient),
    message.filePath,
    ...message.attachments.map((attachment) => attachment.name)
  ].join(' ').toLocaleLowerCase('ko').includes(normalized)
}
