import { BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataPath } from './config'
import { discardMessageAssets, messageImagePreview, registerForwardedFile, registerMessageImage, restoreDraftAsset, stageDraftAsset } from './message-compose-assets'
import { messageImageIds } from '../../shared/message-rich'
import type { ComposeRequest, DraftContext, DraftSummary, ForwardContent, MessageDraft } from '../../shared/message-drafts'
import { draftExpiresAt } from '../../shared/message-drafts'
import type { AppSnapshot, Message, MessageComposeAsset, MessageRichContent, SendMessageInput, SendMessageResult } from '../../shared/types'

interface SavedDraft {
  id: string
  original?: ComposeRequest['original']
  forward?: boolean
  resend?: boolean
  forwardMissingFiles?: string[]
  recipientKey?: number
  recipientKeys?: number[]
  draft?: MessageDraft
  updated: number
  uncertain?: boolean
}
interface Session {
  window: BrowserWindow
  scope: string
  saved: SavedDraft
  assets: Set<string>
  focused: number
  ready: boolean
  sending: boolean
  finished: boolean
}
const validId = (id: string): boolean => /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
function directory(scope: string): string {
  if (!/^[a-f\d]{16}$/i.test(scope)) throw new Error('쪽지 계정을 확인해 주세요.')
  return dataPath('message-drafts', scope)
}
function folder(scope: string, id: string): string {
  if (!validId(id)) throw new Error('초안을 찾을 수 없습니다.')
  return join(directory(scope), id)
}
function readDraft(scope: string, id: string): SavedDraft {
  const saved: SavedDraft = JSON.parse(readFileSync(join(folder(scope, id), 'draft.json'), 'utf8'))
  if (saved.id !== id || !saved.draft) throw new Error('저장된 초안을 확인할 수 없습니다.')
  return saved
}
function writeDraft(s: Session): void {
  const dir = folder(s.scope, s.saved.id)
  mkdirSync(dir, { recursive: true })
  const temp = join(dir, 'draft.tmp')
  writeFileSync(temp, JSON.stringify(s.saved), { mode: 0o600 })
  renameSync(temp, join(dir, 'draft.json'))
}
function ids(draft: Pick<MessageDraft, 'attachmentIds' | 'richBody'>): string[] {
  return [...new Set([...draft.attachmentIds, ...messageImageIds(draft.richBody)])]
}

export class MessageDraftWindows {
  private sessions = new Map<WebContents, Session>()
  private observers = new Set<() => void>()
  constructor(private snapshot: () => AppSnapshot, private create: (title: string) => BrowserWindow,
    private changed: () => void, private sent: (scope: string, result: SendMessageResult) => void) {}

  current(scope: string): void {
    if (!scope || this.snapshot().config.messageStateDbId !== scope) throw new Error('쪽지 계정이 변경되었습니다.')
  }
  has(sender: WebContents): boolean { return this.sessions.has(sender) }
  session(sender: WebContents): Session {
    const s = this.sessions.get(sender)
    if (!s) throw new Error('작성창을 다시 열어 주세요.')
    return s
  }
  check(sender: WebContents): void { this.current(this.session(sender).scope) }
  list(scope: string): DraftSummary[] {
    this.current(scope)
    const root = directory(scope)
    const records = new Map<string, SavedDraft>()
    const unreadable = new Set<string>()
    const open = new Set<string>()
    for (const s of this.sessions.values()) if (s.scope === scope && !s.finished) {
      open.add(s.saved.id)
      records.set(s.saved.id, s.saved)
    }
    const now = Date.now()
    if (existsSync(root)) for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (open.has(entry.name)) continue
      if (!entry.isDirectory() || !validId(entry.name) || !existsSync(join(root, entry.name, 'draft.json'))) continue
      let saved: SavedDraft
      try { saved = readDraft(scope, entry.name) }
      catch { unreadable.add(entry.name); records.set(entry.name, { id: entry.name, updated: 0 }); continue }
      if (draftExpiresAt(saved.updated) <= now) {
        try { rmSync(folder(scope, entry.name), { recursive: true, force: true }); continue }
        catch (error) { console.warn('만료된 쪽지 정리 실패', error) }
      }
      records.set(entry.name, saved)
    }
    return [...records.values()].map(r => ({ id: r.id, updated: r.updated, open: open.has(r.id), uncertain: r.uncertain,
      title: unreadable.has(r.id) ? '읽을 수 없는 초안' : (r.draft?.title.trim() || r.original?.title || '제목 없는 쪽지').slice(0, 200),
      preview: (r.draft?.body || '').trim().slice(0, 200).replace(/\s+/g, ' ') })).sort((a, b) => b.updated - a.updated)
  }
  open(scope: string, request: ComposeRequest): void {
    this.current(scope)
    directory(scope)
    if (request.resend && request.original?.direction !== 'send') throw new Error('재전송할 보낸 쪽지를 열어 주세요.')
    if (request.forward && !request.original) throw new Error('전달할 쪽지를 다시 열어 주세요.')
    const live = [...this.sessions.values()].filter(s => s.scope === scope && !s.finished).sort((a, b) => a.focused - b.focused)
    const original = request.original
    const existing = request.id ? live.find(s => s.saved.id === request.id)
      : request.fresh ? undefined : original ? live.find(({ saved }) => saved.original?.key === original.key &&
        saved.original.direction === original.direction && saved.original.archiveScope === original.archiveScope && Boolean(saved.forward) === Boolean(request.forward) && Boolean(saved.resend) === Boolean(request.resend))
      : request.recipientKey ? live.find(s => !s.saved.original && s.saved.recipientKey === request.recipientKey) : live.at(-1)
    if (existing) {
      if (existing.window.isMinimized()) existing.window.restore()
      existing.window.show(); existing.window.focus()
      return
    }
    const saved: SavedDraft = request.id ? readDraft(scope, request.id) : {
      id: randomUUID(), original, resend: request.resend, forward: request.forward, recipientKey: request.forward ? undefined : request.recipientKey,
      recipientKeys: request.resend && original ? [...new Set(original.receipts.filter(receipt => !receipt.cc).map(receipt => receipt.memberKey))] : !original && request.recipientKeys ? [...new Set(request.recipientKeys)] : undefined, updated: Date.now()
    }
    const window = this.create(saved.resend ? '쪽지 재전송' : saved.forward ? '쪽지 전달' : saved.original ? '쪽지 답장' : '새 쪽지')
    const sender = window.webContents
    const s: Session = { window, scope, saved, assets: new Set(), focused: Date.now(), ready: false, sending: false, finished: false }
    this.sessions.set(sender, s)
    window.on('focus', () => { s.focused = Date.now() })
    window.on('close', e => {
      if (!s.finished && s.ready && !sender.isCrashed()) { e.preventDefault(); sender.send('composer-close-request') }
    })
    window.on('closed', () => {
      this.sessions.delete(sender)
      discardMessageAssets([...s.assets])
      // The last committed document owns its assets. Removed files and undone insertions
      // stay available while editing and can be released once this window closes.
      const dir = folder(scope, saved.id)
      try {
        if (!saved.draft || s.finished) rmSync(dir, { recursive: true, force: true })
        else {
          const used = new Set(ids(saved.draft))
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory() && validId(entry.name) && !used.has(entry.name)) rmSync(join(dir, entry.name), { recursive: true, force: true })
          }
        }
      } catch (error) { console.warn('초안 첨부파일 정리 실패', error) }
      // Logout closes all old composers before the renderer receives its new scope.
      if (scope === this.snapshot().config.messageStateDbId) this.changed()
      if (!this.sessions.size) for (const fn of this.observers) fn()
    })
    this.changed()
  }
  closeForQuit(done: () => void): boolean {
    if (!this.sessions.size) return false
    this.observers.clear()
    this.observers.add(() => { this.observers.clear(); setImmediate(done) })
    for (const s of this.sessions.values()) s.window.close()
    return true
  }
  sync(): void {
    if (!this.sessions.size) return
    const snapshot = this.snapshot()
    for (const s of this.sessions.values()) {
      if (s.scope !== snapshot.config.messageStateDbId) { s.window.hide(); s.window.close() }
      else if (s.ready) s.window.webContents.send('composer-directory', snapshot.directory)
    }
  }
  async load(sender: WebContents, getForwardSource: (original: Message) => Promise<MessageRichContent & { paths: string[] }>): Promise<DraftContext> {
    const s = this.session(sender)
    this.check(sender)
    const restored: MessageComposeAsset[] = []
    for (const id of s.saved.draft ? ids(s.saved.draft) : []) {
      restored.push(await restoreDraftAsset(folder(s.scope, s.saved.id), id))
      s.assets.add(id)
    }
    let forwardContent: ForwardContent | undefined
    if ((s.saved.forward || s.saved.resend) && s.saved.original && !s.saved.draft) {
      const original = s.saved.original
      const { html, images, paths } = await getForwardSource(original)
      this.check(sender)
      const forwardedImages = images.map(source => {
        try {
          const image = messageImagePreview(source, 1600, 1600)
          return image ? registerMessageImage('원문 사진.png', image.toPNG()) : null
        } catch { return null }
      })
      restored.push(...await this.stage(sender, forwardedImages.filter(item => item !== null)))
      forwardContent = { html, images: forwardedImages }
      const missing: string[] = []
      for (const [index, file] of original.attachments.entries()) {
        this.check(sender)
        try {
          if (!paths[index]) throw new Error('원본 파일 없음')
          const asset = await registerForwardedFile(paths[index], file.name)
          restored.push(...await this.stage(sender, [asset]))
        } catch { missing.push(file.name) }
      }
      s.saved.forwardMissingFiles = missing
    }
    this.check(sender)
    const { config, directory } = this.snapshot()
    s.ready = true
    return { id: s.saved.id, mailboxId: s.scope, directory, appearance: { uiTheme: config.uiTheme, uiFontFamily: config.uiFontFamily, uiFontScale: config.uiFontScale },
      recipientKey: s.saved.recipientKey, recipientKeys: s.saved.recipientKeys, original: s.saved.original, forward: s.saved.forward, resend: s.saved.resend, forwardContent, forwardMissingFiles: s.saved.forwardMissingFiles,
      draft: s.saved.draft, assets: restored, uncertain: Boolean(s.saved.uncertain), pinned: s.window.isAlwaysOnTop() }
  }
  async stage(sender: WebContents, items: MessageComposeAsset[]): Promise<MessageComposeAsset[]> {
    const s = this.sessions.get(sender)
    try {
      if (!s) throw new Error('작성창을 다시 열어 주세요.')
      for (const item of items) {
        this.check(sender)
        await stageDraftAsset(folder(s.scope, s.saved.id), item)
        s.assets.add(item.id)
      }
      this.check(sender)
    } catch (error) {
      discardMessageAssets(items.map(item => item.id))
      if (s) for (const item of items) {
        s.assets.delete(item.id)
        rmSync(join(folder(s.scope, s.saved.id), item.id), { recursive: true, force: true })
      }
      if (s && !this.sessions.has(sender) && !s.saved.draft) rmSync(folder(s.scope, s.saved.id), { recursive: true, force: true })
      throw error
    }
    return items
  }
  save(sender: WebContents, draft: MessageDraft): void {
    const s = this.session(sender)
    if (s.finished || s.sending || s.saved.uncertain) return
    if (ids(draft).some(id => !s.assets.has(id))) throw new Error('첨부파일 준비가 끝난 뒤 다시 저장해 주세요.')
    const previous = s.saved.draft
    s.saved.draft = draft
    s.saved.updated = Date.now()
    try { writeDraft(s) } catch (error) { s.saved.draft = previous; throw error }
    if (s.scope === this.snapshot().config.messageStateDbId) this.changed()
  }
  remove(scope: string, id: string): void {
    this.current(scope)
    if ([...this.sessions.values()].some(s => s.scope === scope && s.saved.id === id)) throw new Error('작성창을 닫은 뒤 삭제해 주세요.')
    rmSync(folder(scope, id), { recursive: true, force: true })
    this.changed()
  }
  close(sender: WebContents): void {
    const s = this.session(sender)
    if (s.sending) throw new Error('전송 결과를 기다려 주세요.')
    s.window.destroy()
  }
  async send(sender: WebContents, input: SendMessageInput, transmit: () => Promise<SendMessageResult>): Promise<SendMessageResult> {
    const s = this.session(sender)
    this.check(sender)
    if (s.sending || s.finished || s.saved.uncertain || input.clientSendId !== s.saved.id || !s.saved.draft ||
      [...(input.attachmentIds || []), ...(input.richBody ? messageImageIds(input.richBody) : [])].some(id => !s.assets.has(id))) throw new Error('이 초안의 전송 상태를 확인해 주세요.')
    if (s.saved.forwardMissingFiles?.length && input.acknowledgeMissingFiles !== true) {
      throw new Error('불러오지 못한 원본 첨부파일을 확인해 주세요.')
    }
    if (s.saved.resend && s.saved.original?.incompleteRecipients && input.acknowledgeIncompleteRecipients !== true) {
      throw new Error('원본 수신자 명단이 불완전합니다. 받는 사람과 참조를 확인해 주세요.')
    }
    s.saved.uncertain = true
    try { writeDraft(s) } catch (error) { s.saved.uncertain = false; throw error }
    s.sending = true
    let result: SendMessageResult
    try { result = await transmit() } catch (error) {
      if (!String(error).includes('발송 결과 확인 필요:')) { s.saved.uncertain = false; writeDraft(s) }
      throw error
    } finally { s.sending = false }
    s.finished = true
    this.sent(s.scope, result)
    // Once acknowledged, even a local cleanup error must never turn delivery into a retry.
    try { rmSync(folder(s.scope, s.saved.id), { recursive: true, force: true }) }
    catch (error) { console.warn('발송된 초안 정리 실패', error) }
    this.changed()
    return result
  }
}
