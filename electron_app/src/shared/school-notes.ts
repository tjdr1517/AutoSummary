import type { PendingTaskFile } from './school'

// Keep a readable reference in the plain-text body for older clients and exports.
export function schoolPhotoName(id: string): string {
  return '사진-' + id.slice(0, 8) + '.png'
}

export interface NoteSummary {
  id: string; seq: number; title: string; peer: string; files: number; sentAt: string; readAt: string | null
}
export interface NotePage { rows: NoteSummary[]; more: boolean }
export interface SchoolNote {
  id: string; title: string; sender: string; senderName: string; message: string; sentAt: string
  addresses?: {name: string; cc: number}[]
  recipients: {id: string; name: string; cc?: number; readAt: string | null}[]
  files: PendingTaskFile[]
}
