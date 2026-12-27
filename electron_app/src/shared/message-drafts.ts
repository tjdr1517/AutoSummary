import type { RichNode } from './school'
import type { Message, MessageComposeAsset, MessengerDirectory, RendererConfig } from './types'

// Keep the local save time and clamp month-end dates to the next month's last day.
export function draftExpiresAt(updated: number): number {
  if (!Number.isFinite(updated) || updated <= 0) return NaN
  const date = new Date(updated)
  const day = date.getDate()
  date.setMonth(date.getMonth() + 2, 0)
  date.setDate(Math.min(day, date.getDate()))
  return date.getTime()
}

export interface MessageDraft {
  recipientKeys: number[]
  ccKeys?: number[]
  title: string
  body: string
  richBody: RichNode
  attachmentIds: string[]
  attachmentNames?: Record<string, string>
  scheduled: boolean
  reservation: string
  includeOriginal: boolean
}
export interface ComposeRequest { id?: string; original?: Message; forward?: boolean; resend?: boolean; recipientKey?: number; recipientKeys?: number[]; fresh?: boolean }
export interface ForwardContent {
  html: string
  images: (MessageComposeAsset | null)[]
}
export interface DraftSummary { id: string; title: string; preview: string; updated: number; open: boolean; uncertain?: boolean }
export interface DraftContext {
  id: string
  mailboxId: string
  directory: MessengerDirectory
  appearance: Pick<RendererConfig, 'uiTheme' | 'uiFontFamily' | 'uiFontScale'>
  original?: Message
  forward?: boolean
  resend?: boolean
  forwardContent?: ForwardContent
  forwardMissingFiles?: string[]
  recipientKey?: number
  recipientKeys?: number[]
  draft?: MessageDraft
  assets: MessageComposeAsset[]
  pinned: boolean
  uncertain: boolean
}
export interface MessageDraftApi {
  prepare: (enabled: boolean) => Promise<void>
  open: (mailboxId: string, request: ComposeRequest) => Promise<void>
  list: (mailboxId: string) => Promise<DraftSummary[]>
  remove: (mailboxId: string, id: string) => Promise<void>
  load: () => Promise<DraftContext>
  save: (draft: MessageDraft) => Promise<void>
  close: () => Promise<void>
  pin: (value: boolean) => Promise<boolean>
}
