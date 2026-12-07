import type Database from 'better-sqlite3'

export function receivedColumns(db: Database.Database): Set<string> {
  const columns = db.pragma('table_info(tbl_recv)') as { name: string }[]
  return new Set(columns.map(column => column.name))
}

export function storedRecipientKeys(value: string | null): number[] {
  if (!value) return []
  const parts = value.split('|')
  if (parts.shift() !== '' || parts.pop() !== '') return []
  const count = parts.shift()
  if (count !== String(parts.length)) return []
  if (!parts.every(key => /^\d+$/.test(key) && Number.isSafeInteger(Number(key)) && Number(key) > 0)) return []
  return [...new Set(parts.map(Number))]
}

export function storedRecipientList(keys: number[]): string | null {
  return keys.length ? `|${keys.length}|${keys.join('|')}|` : null
}
