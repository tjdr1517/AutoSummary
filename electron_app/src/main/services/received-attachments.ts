import { basename, extname, join } from 'node:path'
import type { MessageAttachment } from '../../shared/types'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif'])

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

export type ReceivedFiles = { FilePath: string | null; CoolFile2SessionID: string | null }

// An attachment's position belongs to a particular transfer. Never splice
// lists or deduplicate equal names. Use a complete replacement only when
// every original entry (including repeated names and sizes) is accounted for.
function expands(previous: string, next: string): boolean {
  const oldFiles = parseMessageAttachments(previous)
  const files = parseMessageAttachments(next)
  if (files.length <= oldFiles.length || (next.startsWith('|') && files.length !== Number(next.split('|', 2)[1]))) return false
  const counts = new Map<string, number>()
  const id = (file: MessageAttachment) => JSON.stringify([file.name, file.size])
  for (const file of files) counts.set(id(file), (counts.get(id(file)) ?? 0) + 1)
  return oldFiles.every(file => {
    const key = id(file)
    const count = counts.get(key) ?? 0
    counts.set(key, count - 1)
    return count > 0
  })
}

export function receivedFiles(existing: ReceivedFiles, incoming: ReceivedFiles): ReceivedFiles {
  const before = existing.FilePath
  const after = incoming.FilePath
  const session = existing.CoolFile2SessionID
  const nextSession = incoming.CoolFile2SessionID
  if (before && session && nextSession && session !== nextSession) return existing
  if (!before && after) return { FilePath: after, CoolFile2SessionID: nextSession || session }
  if (before && after && before !== after) {
    if (!expands(before, after)) return existing
    return { FilePath: after, CoolFile2SessionID: session || nextSession }
  }
  if (!session && nextSession) return { FilePath: before, CoolFile2SessionID: nextSession }
  return existing
}
