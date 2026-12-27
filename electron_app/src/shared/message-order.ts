import type { Message } from './types'

type Row = Pick<Message, 'key' | 'direction' | 'whenText'>

// Gentoo uses local calendar time and sometimes appends a weekday. Only the
// first 19 characters are significant for the inbox order and its page cursor.
export function messageTime(value: string): string {
  return value.trim().slice(0, 19).replaceAll('/', '-').replace('T', ' ')
}

export function compareMailRows(a: Row, b: Row): number {
  if (a.direction === 'recv' && b.direction === 'recv') {
    const left = messageTime(a.whenText), right = messageTime(b.whenText)
    if (left !== right) return left > right ? -1 : 1
  }
  return b.key - a.key
}
