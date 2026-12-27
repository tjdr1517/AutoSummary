import type { ReportUpload } from '../shared/upload-progress'
import type { SurveyAnswer, SurveyDraft } from '../shared/survey'
import { app, BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { AppConfig, AppSnapshot, CalendarEvent, EventInput, GoogleSyncResult, MarkReadResult, Message, MessageAnalysis, MessageDirection, MessageDownloadResult, MessagePage, MessagePageRequest, MessengerAccount, MessengerDirectory, MessengerLoginInput, OverlaySnapshot, RecallMessageInput, RecallMessageResult, SendMessageInput, SendMessageResult, TrashedEvent } from '../shared/types'
import { analyzeMessage, loadAnalyses, saveAnalysis } from './services/ai'
import { loadConfig, rendererConfig, saveConfig } from './services/config'
import { deleteForever, EventReader, loadTrash, moveEventToTrash, restoreEvent, saveEvent, setEventCompleted } from './services/events'
import { writeGoogleTokens } from './services/google-tokens'
import { connectGoogle, googleStatus, moveSyncMapping, moveSyncMappingToTrash, restoreSyncMapping, syncGoogle } from './services/google'
import { CoolMessengerSession, EMPTY_MESSENGER_DIRECTORY, messengerCredentials, readGentooHost, type MessengerCredentials } from './services/coolmessenger-protocol'
import { loadMessengerAccount, matchesMessengerUdb, messengerMailbox, protectMessengerPassword, readMessengerPassword, saveMessengerAccount, validateMessengerLogin, type MessengerAccountSettings } from './services/messenger-account'
import { initializeMessengerMailbox } from './services/messenger-db'
import { loadRecipientFavorites, recipientScope, saveRecipientFavorites } from './services/messenger-account'
import { AttachmentAutoSaver, AttachmentExpiredError, copyAttachmentToFolder, safeFilename } from './services/attachments'
import { buildEventDescription, readNewestReceivedMessageKey } from './services/messages'

import { MessageReader } from './services/message-reader'
import { InboxAlerts } from './services/inbox-alerts'
import { configureSharedInboxes } from './services/shared-inbox'
import { hasLegacyArchives, legacyArchiveImport, loadMessageArchives, messageFingerprint, portableCopy } from './services/message-archives'
import { schoolArchiveSession, schoolCalendarSession } from './services/school'
import { selectedSources, validSources } from './services/google-school'
import { messageArchiveScope, type MessageRichContent } from '../shared/types'
import type { ArchiveFolderChange, MessageArchiveFolder, MessageArchiveSelection } from '../shared/types'

const MESSAGE_PAGE_LIMIT = 100
const MESSAGE_KEY_CHUNK = 400

function messageStateDbId(dbPath: string): string {
  return dbPath ? createHash('sha256').update(resolve(dbPath).toLocaleLowerCase('en-US')).digest('hex').slice(0, 16) : ''
}

function reuseJsonValue<T>(next: T, previous: T): T {
  return JSON.stringify(next) === JSON.stringify(previous) ? previous : next
}

export class AppController {
  private config: AppConfig
  private snapshot: AppSnapshot
  private watchers: FSWatcher[] = []
  private refreshTimer?: NodeJS.Timeout
  private debounceTimer?: NodeJS.Timeout
  private autoAnalysisRunning = false
  private autoAnalysisRetryAt = 0
  private autoAnalysisRetryDelayMs = 5 * 60 * 1000
  private autoAnalysisCatchUpCeiling?: number
  private autoAnalysisErrorNotice = { message: '', at: 0 }
  private googlePolling?: NodeJS.Timeout
  private googleConnecting = false
  private googleSyncRunning = false
  private googleSyncQueued = false
  private googleSyncTimer?: NodeJS.Timeout
  private disposed = false
  private attachmentSaveRunning = false
  private readonly attachmentQueue = new Map<number, { message: Message; fresh: boolean }>()
  private attachmentHighKey = 0
  private mailToken?: number
  private mailRevision = 0
  private latestInboxKey = 0
  private attachmentErrorNotice = ''
  private readonly messageReader = new MessageReader()
  // A disconnected shared folder can delay attachment discovery without delaying SQLite reads.
  private readonly attachmentReader = new MessageReader()
  private readonly eventReader = new EventReader()
  private calendarRevision = 0
  private refreshPromise?: Promise<AppSnapshot>
  private refreshAgain = false
  private refreshNotify = false
  private readonly messageCache = new Map<string, Message>()
  private archiveImport?: { scope: string; done: Promise<void>; retryAfter: number }
  private readonly knownAttachmentPaths = new Set<string>()
  private readonly attachmentSaver = new AttachmentAutoSaver()
  private messenger: CoolMessengerSession
  private pendingMessenger?: CoolMessengerSession
  private messengerSettings?: MessengerAccountSettings
  private readonly fixtureMailbox: boolean
  private inboxAlerts = new InboxAlerts()

  constructor(
    private readonly windows: () => BrowserWindow[],
    private readonly overlayWindows: () => BrowserWindow[] = () => [],
    private readonly backgroundJobsEnabled = true,
    private readonly showInboxWindow: () => void = () => {},
    private readonly mailboxRoot = app.getPath('userData'),
    private readonly notifyComposer = (): void => {},
    private readonly onNewMemoAlerts: () => void = () => {},
    private readonly onUnreadMemos: (count: number) => void = () => {}
  ) {
    configureSharedInboxes(this.mailboxRoot)
    this.config = loadConfig()
    this.messengerSettings = loadMessengerAccount()
    this.fixtureMailbox = !app.isPackaged && !backgroundJobsEnabled && !this.messengerSettings
    const password = this.messengerSettings && this.messengerSettings.autoLogin !== false ? readMessengerPassword(this.messengerSettings) : ''
    let credentials = this.messengerSettings && password ? messengerCredentials(this.messengerSettings.account, password) : undefined
    let mailbox = { path: this.fixtureMailbox ? this.config.dbPath : '', managed: false }
    let mailboxError = ''
    try {
      if (credentials) mailbox = this.prepareMessengerMailbox(credentials)
    } catch (error) {
      mailbox = { path: '', managed: false }
      credentials = undefined
      mailboxError = error instanceof Error ? error.message : String(error)
    }
    this.config.dbPath = mailbox.path
    const currentDbId = messageStateDbId(this.config.dbPath)
    const previousDbId = this.config.messageStateDbId
    const dbChanged = Boolean(previousDbId && previousDbId !== currentDbId)
    const cursors = { ...this.config.aiProcessingCursors }
    const hasStoredCursor = Object.prototype.hasOwnProperty.call(cursors, currentDbId)
    if (currentDbId && !hasStoredCursor && this.config.aiLastProcessedMessageKey > 0 && (!previousDbId || previousDbId === currentDbId)) {
      cursors[currentDbId] = this.config.aiLastProcessedMessageKey
    } else if (currentDbId && !hasStoredCursor && this.autoAnalysisEnabled) {
      cursors[currentDbId] = readNewestReceivedMessageKey(this.config.dbPath)
    }
    const currentCursor = cursors[currentDbId] ?? 0
    this.config = saveConfig({
      ...this.config,
      messageStateDbId: currentDbId,
      aiProcessingCursors: cursors,
      aiLastProcessedMessageKey: currentCursor,
      attachmentAutoSaveLastMessageKey: dbChanged ? 0 : this.config.attachmentAutoSaveLastMessageKey,
      recalledMemoIds: dbChanged ? [] : this.config.recalledMemoIds
    })
    this.messenger = this.createMessenger(mailbox, credentials)
    const directory = this.messengerDirectory({ ...EMPTY_MESSENGER_DIRECTORY, error: mailboxError })
    this.snapshot = { config: rendererConfig(this.config), messages: [], events: [], analyses: {}, aiEventSuggestions: [], directory }
    if (credentials) {
      const messenger = this.messenger
      void this.messageReader.read('inboxHighKey', mailbox.path, !mailbox.managed).catch(() => undefined).then(highKey => {
        if (this.disposed || this.messenger !== messenger) return
        this.inboxAlerts = new InboxAlerts(highKey)
        messenger.start()
        void this.refresh()
      })
    } else void this.refresh()
    this.restartWatchers()
    if (this.backgroundJobsEnabled) {
      this.googlePolling = setInterval(() => this.queueGoogleSync(), 300_000)
      this.queueGoogleSync()
    }
    this.applyLoginSetting()
  }

  getConfig(): AppConfig { return this.config }

  getSnapshot(): AppSnapshot { return this.snapshot }
  readSchoolDirectory() { return this.messenger.readSchoolDirectory() }

  async getMessagePage(rawRequest: MessagePageRequest): Promise<MessagePage> {
    const sourceConfig = this.config
    if (!sourceConfig.dbPath && !rawRequest.archive) return { messages: [], counts: { unread: 0, read: 0, sent: 0 }, hasMore: false }
    const readFilter = ['inbox', 'unread', 'read', 'sent'].includes(rawRequest.readFilter) ? rawRequest.readFilter : 'inbox'
    let messageFilter = ['all', 'schedule', 'analyzed', 'attachment'].includes(rawRequest.messageFilter) ? rawRequest.messageFilter : 'all'
    if (readFilter === 'sent' && (messageFilter === 'schedule' || messageFilter === 'analyzed')) messageFilter = 'all'
    const limit = Math.max(20, Math.min(200, Math.floor(Number(rawRequest.limit) || MESSAGE_PAGE_LIMIT)))
    const beforeKey = Number(rawRequest.beforeKey)
    const request: MessagePageRequest = {
      readFilter,
      messageFilter,
      query: String(rawRequest.query || '').slice(0, 200),
      preview: rawRequest.preview === true && beforeKey > 0 && !rawRequest.archive && !rawRequest.query,
      beforeKey: Number.isInteger(beforeKey) && beforeKey > 0 ? beforeKey : undefined,
      beforeWhen: typeof rawRequest.beforeWhen === 'string' ? rawRequest.beforeWhen.slice(0, 64) : undefined,
      limit
    }

    let page
    const archive = rawRequest.archive
    if (archive) {
      const cloud = this.archiveConnection(archive.scope)
      if (cloud) {
        await this.importArchives(archive.scope, cloud)
        const params = new URLSearchParams({ limit:String(limit), q:request.query, files:messageFilter === 'attachment' ? '1':'0' })
        if (request.beforeKey) params.set('before',String(request.beforeKey))
        const result = await cloud.request<{messages:(Message & {originalKey?:number})[]; hasMore:boolean; nextBeforeKey?:number}>('/folders/'+encodeURIComponent(archive.id)+'?'+params)
        const originals = new Map((sourceConfig.dbPath ? [...this.messageCache.values()] : []).map(m => [m.archiveRef,m]))
        // An older local original might not have been opened in this session. Its key is only a hint.
        for (const direction of ['recv','send'] as const) {
          const keys = result.messages.flatMap(copy => copy.direction === direction && copy.originalKey && !originals.has(copy.archiveRef) ? [copy.originalKey] : [])
          if (!sourceConfig.dbPath || !keys.length) continue
          const local = await this.messageReader.read('page',sourceConfig.dbPath,{
            readFilter:direction === 'recv' ? 'inbox' : 'sent', messageFilter:'all', query:'', limit:keys.length
          },keys).catch(() => undefined)
          cloud.check()
          for (const message of this.rememberMessages((local?.messages ?? []).map(m => this.applyMessageState(m)))) originals.set(message.archiveRef,message)
        }
        const messages = result.messages.map(copy => {
          const original = originals.get(copy.archiveRef)
          return original ? { ...original, archivedBody:{key:copy.key,scope:archive.scope} } : { ...copy, archiveScope:archive.scope }
        })
        return { ...result,messages,counts:this.snapshot.messageCounts ?? {unread:0,read:0,sent:0} }
      }
      const folder = loadMessageArchives(sourceConfig.messageStateDbId).find(folder => folder.id === archive.id)
      if (!folder) throw new Error('보관함을 찾을 수 없습니다.')
      page = await this.getArchivePage(sourceConfig.dbPath, folder, request, limit)
    } else if (messageFilter === 'schedule' || messageFilter === 'analyzed') {
      const eligibleKeys = Object.values(this.snapshot.analyses)
        .filter((analysis) => messageFilter === 'analyzed' || analysis.shouldCreateEvent)
        .map((analysis) => analysis.messageKey)
      // A delayed memo may have a high key but an earlier date. Apply the
      // filter before paging, using the same time cursor as the normal inbox.
      page = await this.messageReader.read('page', sourceConfig.dbPath, { ...request, messageFilter: 'all' }, eligibleKeys)
    } else {
      page = await this.messageReader.read('page', sourceConfig.dbPath, request)
    }

    const counts = ('counts' in page ? page.counts : undefined) ?? await this.messageReader.read('counts', sourceConfig.dbPath)
    if (this.config.dbPath !== sourceConfig.dbPath) throw new Error('메시지 DB가 변경되었습니다. 다시 불러와 주세요.')
    // Clipped rows must never replace records used for forwarding or archiving.
    const rows = page.messages.map(message => this.applyMessageState(message))
    const messages = request.preview ? rows.map(row=>({...row, preview:true})) : this.rememberMessages(rows)
    return {
      messages,
      counts,
      hasMore: page.hasMore,
      nextBeforeKey: page.nextBeforeKey,
      nextBeforeWhen: !archive && readFilter !== 'sent' && page.hasMore ? messages.at(-1)?.whenText : undefined
    }
  }

  async getArchivedMailboxes(): Promise<{id:string; label:string}[]> {
    const session = schoolArchiveSession()
    if (!session) throw new Error('학교 계정으로 로그인해 주세요.')
    return session.request('','')
  }

  private archiveConnection(scope: string) {
    const session = schoolArchiveSession()
    const dbId = this.config.messageStateDbId
    const messenger = this.messenger
    // A school-only login can open its existing server folders without a local messenger DB.
    const remoteMailbox = !dbId && session ? /^\["cloud-([0-9a-f]{64})",/.exec(scope)?.[1] : undefined
    const source = remoteMailbox ? 'cloud-' + remoteMailbox : dbId
    const check = (): void => {
      if (!source || this.config.messageStateDbId !== dbId || this.messenger !== messenger ||
          scope !== messageArchiveScope(source,schoolArchiveSession()?.connection)) throw new Error('쪽지 계정이 변경되었습니다. 쪽지를 다시 열어 주세요.')
    }
    check()
    if (!session) return null
    const account = messenger.account
    if (!remoteMailbox && !account && !this.fixtureMailbox) throw new Error('쿨메신저에 로그인해 주세요.')
    const mailbox = remoteMailbox ?? createHash('sha256').update(JSON.stringify(account
      ? [account.host.toLowerCase(),account.officeId.toLowerCase()] : ['fixture'])).digest('hex')
    return { dbId, check, request: async <T>(path: string, input?: object): Promise<T> => {
      check()
      const payload = input && !remoteMailbox ? {...input,mailboxLabel:account ? account.officeId + ' · ' + account.host : '쪽지 계정'} : input
      const result = await session.request<T>(mailbox,path,payload)
      check()
      return result
    } }
  }

  private importArchives(scope: string, cloud: NonNullable<ReturnType<AppController['archiveConnection']>>): Promise<void> {
    if (this.archiveImport?.scope === scope && Date.now() < this.archiveImport.retryAfter) return this.archiveImport.done
    const run = async (): Promise<void> => {
      const dbPath = this.config.dbPath
      if (!cloud.dbId || !hasLegacyArchives(cloud.dbId)) return
      await cloud.request('')
      const legacy = legacyArchiveImport(cloud.dbId, scope)
      if (!legacy) return
      let missing = 0
      for (const folder of legacy.folders) {
        await cloud.request('/import',{folderName:folder.name,defaultFolder:folder.id === 'important',operation:legacy.operation(folder.id)})
        for (const item of folder.items) {
          const {messages} = await this.messageReader.read('page',dbPath,{readFilter:item.direction === 'recv'?'inbox':'sent',messageFilter:'all',query:''},[item.key])
          if (!messages.length) { missing++; continue }
          try {
            const rich = await this.messageReader.read('rich',dbPath,item.key,item.direction)
            await cloud.request('/import',{folderName:folder.name,defaultFolder:folder.id === 'important',operation:legacy.operation(folder.id,item.key,item.direction),...portableCopy(messages[0],rich)})
          } catch (error) {
            cloud.check()
            missing++
            // Stop on a disconnected server. Successfully imported entries can be safely retried.
            await cloud.request('')
          }
        }
      }
      cloud.check()
      if (!missing) legacy.finish()
      else {
        if (this.archiveImport?.scope === scope) this.archiveImport.retryAfter = Date.now() + 60_000
        this.broadcast('sync-status',{running:false,error:`서버에 옮기지 못한 보관 기록 ${missing}건은 이 PC에 남겨 두었습니다. 다음 동기화 때 다시 시도합니다.`})
      }
    }
    const done = run().catch(error => {
      if (this.archiveImport?.done === done) this.archiveImport.retryAfter = Date.now() + 60_000
      cloud.check()
      // A damaged legacy file must not prevent opening messages already on the server.
      const detail = error instanceof Error ? error.message : String(error)
      this.broadcast('sync-status',{running:false,error:'기존 보관함 이전을 마치지 못했습니다. 이 PC의 보관 기록을 유지합니다. '+detail})
    })
    this.archiveImport = {scope,done,retryAfter:Infinity}
    return done
  }

  async getMessageArchives(scope: string): Promise<MessageArchiveFolder[]> {
    const cloud = this.archiveConnection(scope)
    if (!cloud) return loadMessageArchives(this.config.messageStateDbId)
    await this.importArchives(scope,cloud)
    return cloud.request('')
  }

  async updateArchiveFolder(scope: string, change: ArchiveFolderChange): Promise<MessageArchiveFolder[]> {
    const cloud = this.archiveConnection(scope)
    if (!cloud) throw new Error('보관함을 관리하려면 학교 계정으로 로그인해 주세요.')
    await this.importArchives(scope,cloud)
    const routes = {create:'/create-folder',edit:'/rename-folder',delete:'/delete-folder',order:'/order-folders'}
    if (!Object.hasOwn(routes,change.action)) throw new Error('보관함 작업을 확인해 주세요.')
    return cloud.request(routes[change.action],change)
  }

  async saveMessageArchives(scope: string, key: number, direction: MessageDirection, selection: MessageArchiveSelection): Promise<MessageArchiveFolder[]> {
    const cloud = this.archiveConnection(scope)
    if (!cloud) throw new Error('보관함에 저장하려면 학교 계정으로 로그인해 주세요.')
    if (!Number.isSafeInteger(key) || !key || (!cloud.dbId && key > 0) || !['recv','send'].includes(direction)) throw new Error('보관할 쪽지를 다시 열어 주세요.')
    await this.importArchives(scope,cloud)
    if (key < 0) {
      const folders = await cloud.request<MessageArchiveFolder[]>('')
      const ref = folders.flatMap(f=>f.items).find(i=>i.key===key && i.direction===direction)?.ref
      if (!ref) throw new Error('이 쪽지가 보관함에서 제거되었습니다.')
      return cloud.request('/save',{...selection,previous:selection.previous ?? [],ref})
    }
    const message = this.findMessage(key,direction)
    if (!message) throw new Error('보관할 쪽지를 다시 열어 주세요.')
    if (selection.previous?.length) return cloud.request('/save',{...selection,ref:message.archiveRef ?? messageFingerprint(message)})
    const rich = await this.getMessageContent(key,direction)
    return cloud.request('/save',{...selection,previous:selection.previous ?? [],...portableCopy(message,rich)})
  }

  private async getArchivePage(dbPath: string, folder: MessageArchiveFolder, request: MessagePageRequest, limit: number) {
    // The archive cursor follows filing order across both mailboxes, which have independent message keys.
    const items = folder.items.filter(item => !request.beforeKey || item.sequence < request.beforeKey).reverse()
    const matches: { message: Message; sequence: number }[] = []
    for (let start = 0; start < items.length && matches.length <= limit; start += MESSAGE_KEY_CHUNK) {
      const chunk = items.slice(start, start + MESSAGE_KEY_CHUNK)
      const found = new Map<string, Message>()
      for (const direction of ['recv', 'send'] as const) {
        const keys = chunk.filter(item => item.direction === direction).map(item => item.key)
        if (!keys.length) continue
        const page = await this.messageReader.read('page', dbPath, {
          ...request, readFilter: direction === 'recv' ? 'inbox' : 'sent', beforeKey: undefined, limit: keys.length
        }, keys)
        for (const message of page.messages) found.set(`${direction}:${message.key}`, message)
      }
      for (const item of chunk) {
        const message = found.get(`${item.direction}:${item.key}`)
        if (message) matches.push({ message, sequence: item.sequence })
      }
    }
    const hasMore = matches.length > limit
    return { messages: matches.slice(0, limit).map(match => match.message), hasMore, nextBeforeKey: hasMore ? matches[limit - 1].sequence : undefined }
  }

  async resolveMessagePreview(scope: string, key: number, direction: MessageDirection, memoId: number): Promise<Message> {
    const {dbPath, messageStateDbId} = this.config
    if (!dbPath || !scope || scope !== messageStateDbId || !Number.isSafeInteger(key) || key <= 0 ||
        (direction !== 'recv' && direction !== 'send')) throw new Error('쪽지함을 다시 확인해 주세요.')
    const {messages} = await this.messageReader.read('page', dbPath, {
      readFilter: direction === 'send' ? 'sent' : 'inbox', messageFilter:'all', query:'', limit:1
    }, [key])
    const row = messages[0]
    if (dbPath !== this.config.dbPath || scope !== this.config.messageStateDbId ||
        !row || row.key !== key || row.memoId !== memoId) throw new Error('쪽지가 변경되었습니다. 목록을 새로고침해 주세요.')
    return this.rememberMessages([this.applyMessageState(row)])[0]
  }

  getLoadedMessage(messageKey: number, direction: MessageDirection): Message | undefined {
    return this.findMessage(messageKey, direction)
  }

  async getMessageAttachmentStatus(key: number, direction: MessageDirection) {
    const messenger = this.messenger
    const dbPath = this.config.dbPath
    const paths = await this.getMessageAttachmentPaths(key, direction)
    const message = this.findMessage(key, direction)
    const scope = messenger.usesManagedMailbox ? this.config.messageStateDbId : ''
    if (message && messenger.account) {
      const isCurrent = () => !this.disposed && messenger === this.messenger && dbPath === this.config.dbPath
      await this.attachmentSaver.checkAvailability(message, paths, messenger.account, scope, isCurrent)
      if (!isCurrent()) throw new Error('쪽지함이 변경되었습니다.')
    }
    return paths.map((path, index) => ({ path, expired: Boolean(message && direction === 'recv' && this.attachmentSaver.isExpired(message, index, scope)) }))
  }

  async getMessageAttachmentPaths(messageKey: number, direction: MessageDirection, verify = false): Promise<string[]> {
    const message = this.findMessage(messageKey, direction)
    if (!message) throw new Error('첨부파일이 있는 쪽지를 찾을 수 없습니다.')
    const { dbPath, messageStateDbId, attachmentSaveDir } = this.config
    const messenger = this.messenger
    const scope = messenger.usesManagedMailbox ? messageStateDbId : ''
    const savedFiles = message.attachments.map((_, index) => this.attachmentSaver.recordedFile(message, index, scope))
    // A same-name file, even of the same size, may belong to another message.
    // For server attachments use only this message's recorded download. A
    // forward can fetch the original below if it hasn't been downloaded yet.
    const searchDirectories = direction === 'recv' && (scope || message.fileSessionId) ? undefined : [attachmentSaveDir]
    const sent = direction === 'send' && message.fileSessionId ? { dbPath, session: message.fileSessionId, verify } : undefined
    const paths = await this.attachmentReader.read('attachmentPaths', message.attachments, direction, savedFiles, searchDirectories, sent)
    if (this.messenger !== messenger || this.config.dbPath !== dbPath || this.config.attachmentSaveDir !== attachmentSaveDir) {
      throw new Error('쪽지함 또는 첨부파일 폴더가 변경되었습니다.')
    }
    return paths.map(path => {
      if (!path || !isAbsolute(path)) return ''
      const absolutePath = resolve(path)
      this.knownAttachmentPaths.add(absolutePath)
      return absolutePath
    })
  }

  async getForwardSource(original: Message): Promise<MessageRichContent & { paths: string[] }> {
    const { key, direction, archiveScope, archivedBody } = original
    if (!Number.isSafeInteger(key) || !key || !['recv', 'send'].includes(direction)) throw new Error('전달할 쪽지를 찾을 수 없습니다.')
    const message = key > 0 ? this.findMessage(key, direction) : undefined
    if (key > 0 && (!message || (original.archiveRef && message.archiveRef !== original.archiveRef))) {
      throw new Error('전달할 쪽지를 다시 열어 주세요.')
    }
    const config = this.config, messenger = this.messenger
    const isCurrent = () => !this.disposed && this.messenger === messenger && this.config.dbPath === config.dbPath
    const rich = await this.getMessageContent(archivedBody?.key ?? key, direction, archivedBody?.scope ?? archiveScope)
    if (!isCurrent()) throw new Error('쪽지함이 변경되었습니다.')
    if (!message?.attachments.length) return { ...rich, paths: [] }
    const paths = await this.getMessageAttachmentPaths(key, direction, true)
    if (direction === 'recv' && message.fileSessionId && messenger.account) {
      const scope = messenger.usesManagedMailbox ? config.messageStateDbId : ''
      for (let index = 0; index < paths.length && isCurrent(); index++) {
        if (!paths[index]) paths[index] = await this.attachmentSaver.downloadOne(message, index, config, messenger.account.officeId, isCurrent, scope).catch(() => '')
      }
    }
    if (!isCurrent()) throw new Error('쪽지함이 변경되었습니다.')
    return { ...rich, paths }
  }

  async getMessageContent(messageKey: number, direction: MessageDirection = 'recv', scope?: string) {
    if (messageKey < 0) {
      const cloud = this.archiveConnection(scope ?? '')
      if (!cloud) throw new Error('학교 계정으로 로그인해 주세요.')
      return cloud.request<MessageRichContent>('/content/'+(-messageKey))
    }
    const dbPath = this.config.dbPath
    const content = await this.messageReader.read('rich', dbPath, messageKey, direction)
    if (dbPath !== this.config.dbPath) throw new Error('메시지 DB가 변경되었습니다.')
    return content
  }

  private surveyMessage(key:number,direction:MessageDirection):number {
    if(!Number.isInteger(key)||!['recv','send'].includes(direction))throw new Error('설문 쪽지가 올바르지 않습니다.')
    const id=this.findMessage(key,direction)?.surveyId
    if(!id)throw new Error('이 쪽지에 연결된 설문이 없습니다.')
    return id
  }
  async getSurveyMessages():Promise<Message[]> {
    const dbPath=this.config.dbPath
    if (!dbPath) return []
    const messages=await this.messageReader.read('surveys',dbPath)
    if(dbPath!==this.config.dbPath)throw new Error('메시지 DB가 변경되었습니다. 다시 불러와 주세요.')
    const unique=new Map<string,Message>()
    for(const source of messages){
      const message=this.applyMessageState(source)
      if(message.recalled||!message.surveyId)continue
      const key=`${message.direction}:${message.surveyId}`
      if(!unique.has(key)||unique.get(key)!.key<message.key)unique.set(key,message)
    }
    return this.rememberMessages([...unique.values()].sort((a,b)=>b.whenText.replaceAll('/','-').localeCompare(a.whenText.replaceAll('/','-'))||b.key-a.key))
  }
  async createSurvey(input:SurveyDraft) { const result=await this.messenger.createSurvey(input);await this.refresh();return result }
  getSurvey(key:number,direction:MessageDirection) { return this.messenger.getSurvey(this.surveyMessage(key,direction)) }
  replySurvey(key:number,answers:SurveyAnswer[]) { return this.messenger.replySurvey(this.surveyMessage(key,'recv'),answers) }
  cancelSurveyReply(key:number) { return this.messenger.cancelSurveyReply(this.surveyMessage(key,'recv')) }
  surveyStatistics(key:number,direction:MessageDirection) { return this.messenger.surveyStatistics(this.surveyMessage(key,direction)) }

  async downloadMessageAttachment(messageKey: number, index: number): Promise<string> {
    const message = this.findMessage(messageKey, 'recv')
    if (!Number.isInteger(messageKey) || !message || !Number.isInteger(index) || index < 0 || !message.attachments[index] || !message.fileSessionId) {
      throw new Error('다운로드할 첨부파일을 찾을 수 없습니다.')
    }
    const config = this.config
    const messenger = this.messenger
    if (!messenger.account) throw new Error('쿨메신저에 로그인해 주세요.')
    const scope = messenger.usesManagedMailbox ? config.messageStateDbId : ''
    const path = await this.attachmentSaver.downloadOne(message, index, config, messenger.account.officeId, () => this.messenger === messenger && this.config.dbPath === config.dbPath, scope)
    if (this.messenger !== messenger || this.config.dbPath !== config.dbPath) throw new Error('메시지 DB가 변경되었습니다.')
    this.knownAttachmentPaths.add(resolve(path))
    await this.refresh()
    return path
  }

  async downloadMessageAttachments(
    key: number, direction: MessageDirection, indices: number[] | undefined, chooseFolder?: () => Promise<string | undefined>,
    chooseFile?: (suggestedPath: string) => Promise<string | undefined>
  ): Promise<MessageDownloadResult | null> {
    if (!Number.isInteger(key) || !['recv', 'send'].includes(direction)) throw new Error('쪽지를 찾을 수 없습니다.')
    const message = this.findMessage(key, direction)
    if (!message?.attachments.length) throw new Error('저장할 첨부파일이 없습니다.')
    const selected = indices === undefined ? message.attachments.map((_, index) => index) : indices
    if (!Array.isArray(selected) || !selected.length || selected.some(index => !Number.isInteger(index) || !message.attachments[index])) {
      throw new Error('저장할 첨부파일을 확인해 주세요.')
    }
    const config = this.config
    const messenger = this.messenger
    const isCurrent = (): boolean => !this.disposed && this.messenger === messenger && this.config.dbPath === config.dbPath
    const checkMailbox = (): void => { if (!isCurrent()) throw new Error('쪽지함이 변경되어 다운로드를 중단했습니다.') }
    let target: string | undefined
    if (chooseFile) {
      if (selected.length !== 1) throw new Error('저장할 파일 하나를 선택해 주세요.')
      target = await chooseFile(join(config.attachmentSaveDir, safeFilename(message.attachments[selected[0]].name)))
      if (!target) return null
    }
    const folder = target ? dirname(target) : chooseFolder ? await chooseFolder() : config.attachmentSaveDir
    if (!folder) return null
    checkMailbox()
    const paths = await this.getMessageAttachmentPaths(key, direction)
    const scope = messenger.usesManagedMailbox ? config.messageStateDbId : ''
    const saveConfig = { ...config, attachmentSaveDir: folder }
    const result: MessageDownloadResult = { folder, saved: 0, failures: [] }
    for (const index of new Set(selected)) {
      checkMailbox()
      try {
        let source = paths[index]
        if (!source) {
          if (direction === 'send') throw new Error('보낸 파일의 원본을 찾을 수 없습니다.')
          if (!message.fileSessionId) throw new Error('파일을 받을 수 있는 다운로드 정보가 없습니다.')
          if (!messenger.account) throw new Error('쿨메신저에 로그인해 주세요.')
        }
        let savedPath: string
        if (target) {
          await this.attachmentSaver.saveAs(message, index, source, target, messenger.account?.officeId || '', scope, checkMailbox)
          savedPath = target
        } else {
          if (!source) {
            source = await this.attachmentSaver.downloadOne(message, index, saveConfig, messenger.account!.officeId, isCurrent, scope)
            checkMailbox()
            this.knownAttachmentPaths.add(resolve(source))
          }
          savedPath = await copyAttachmentToFolder(source, folder, message.attachments[index].name)
        }
        checkMailbox()
        this.knownAttachmentPaths.add(resolve(savedPath))
        result.savedPath ??= savedPath
        result.saved++
      } catch (error) {
        result.failures.push({ index, expired: error instanceof AttachmentExpiredError, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    checkMailbox()
    this.broadcast('attachment-paths-changed', undefined)
    return result
  }

  isKnownAttachmentPath(target: string): boolean {
    return this.knownAttachmentPaths.has(resolve(target))
  }

  getOverlaySnapshot(): OverlaySnapshot {
    return { config: this.snapshot.config, events: this.snapshot.events, eventError: this.snapshot.eventError }
  }

  refresh(notify = true): Promise<AppSnapshot> {
    this.refreshAgain = true
    this.refreshNotify ||= notify
    if (!this.refreshPromise) {
      this.refreshPromise = (async () => {
        do {
          this.refreshAgain = false
          await this.performRefresh(this.refreshNotify)
        } while (this.refreshAgain && !this.disposed)
        return this.snapshot
      })().finally(() => { this.refreshPromise = undefined; this.refreshNotify = false })
    }
    return this.refreshPromise
  }

  private async performRefresh(notify: boolean): Promise<AppSnapshot> {
    const sourceConfig = this.config
    const calendarRevision = this.calendarRevision
    const calendar = this.eventReader.read(sourceConfig.eventDir).then(
      events => {
        if (!this.disposed && this.config === sourceConfig && calendarRevision === this.calendarRevision) {
          const next = reuseJsonValue(events, this.snapshot.events)
          if (next !== this.snapshot.events || this.snapshot.eventError) {
            this.snapshot = { ...this.snapshot, events: next, eventError: undefined }
            if (notify) {
              this.broadcast('data-changed', this.snapshot)
              this.broadcastOverlay('calendar-changed', this.getOverlaySnapshot())
            }
          }
        }
        return { events, error: undefined as string | undefined }
      },
      reason => ({ events: [] as CalendarEvent[], error: reason instanceof Error ? reason.message : String(reason) })
    )
    let messages = sourceConfig.dbPath ? this.snapshot.messages : []
    let messageCounts = sourceConfig.dbPath ? this.snapshot.messageCounts : undefined
    let mailChange = this.snapshot.mailChange
    let update: ReturnType<typeof import('./services/messages').readMailboxUpdate>
    let dbError: string | undefined
    try {
      if (sourceConfig.dbPath) {
        update = await this.messageReader.read('update', sourceConfig.dbPath, {
          token: this.mailToken,
          afterKey: this.inboxAlerts.lastKey,
          autoSaveAfter: sourceConfig.autoSaveAttachments ? this.attachmentHighKey || sourceConfig.attachmentAutoSaveLastMessageKey : undefined,
          retryKeys: sourceConfig.autoSaveAttachments && !this.mailToken ? this.attachmentSaver.unfinishedKeys() : undefined,
          force: !!this.snapshot.dbError
        })
      }
    } catch (error) {
      // Keep the last good view and its cursor. A failed read must be retried.
      dbError = error instanceof Error ? error.message : String(error)
    }
    const calendarResult = await calendar
    if (this.disposed) return this.snapshot
    if (this.config !== sourceConfig) {
      this.refreshAgain = true
      this.refreshNotify ||= notify
      return this.snapshot
    }
    if (update) {
      this.mailToken = update.token
      this.latestInboxKey = update.highKey
      messageCounts = reuseJsonValue(update.counts, this.snapshot.messageCounts)
      this.autoAnalysisCatchUpCeiling ??= update.highKey
      const changed = this.rememberMessages(update.messages.map(message => this.applyMessageState(message)))
      if (sourceConfig.autoSaveAttachments) this.queueAttachments(changed, update.attachments, update.highKey)
      for (const id of update.removed) {
        this.messageCache.delete(id)
        if (id.startsWith('recv:')) this.attachmentQueue.delete(Number(id.slice(5)))
      }
      if (update.reset || changed.length || update.removed.length) {
        const keys = changed.map(message => this.messageCacheKey(message))
        const invalid = new Set([...keys, ...update.removed])
        // The previous page is only a warm preview. Never truncate a batch of
        // changes, including reads of messages outside that preview.
        const preview = update.reset ? [] : messages.filter(m => !invalid.has(this.messageCacheKey(m)))
        messages = [...preview.slice(-2 * MESSAGE_PAGE_LIMIT), ...changed]
        mailChange = { revision: ++this.mailRevision, reset: update.reset, changed: keys, removed: update.removed }
      }
    }
    const previous = this.snapshot
    const shortcuts = previous.directory.shortcuts
    const recentKeys = shortcuts && update ? reuseJsonValue(update.recentKeys, shortcuts.recentKeys) : undefined
    const events = calendarRevision === this.calendarRevision ? reuseJsonValue(calendarResult.events, previous.events) : previous.events
    const eventError = calendarRevision === this.calendarRevision ? calendarResult.error : previous.eventError
    const analyses = reuseJsonValue(dbError || !sourceConfig.dbPath || !this.config.messageAnalysisEnabled ? {} : loadAnalyses(this.config.dbPath), previous.analyses)
    const nextSuggestions = previous.aiEventSuggestions.filter((suggestion) => (
      this.messageCache.has('recv:' + suggestion.messageKey)
      && !suggestion.analysis.autoCreatedEventPath
    ))
    const aiEventSuggestions = nextSuggestions.length === previous.aiEventSuggestions.length
      ? previous.aiEventSuggestions
      : nextSuggestions
    const nextSnapshot: AppSnapshot = {
      config: rendererConfig(this.config),
      messages,
      messageCounts,
      mailChange,
      events,
      analyses,
      aiEventSuggestions,
      directory: shortcuts && recentKeys && recentKeys !== shortcuts.recentKeys
        ? { ...previous.directory, shortcuts: { ...shortcuts, recentKeys } } : previous.directory,
      dbError,
      eventError
    }
    const changed = nextSnapshot.config !== previous.config
      || nextSnapshot.messages !== previous.messages
      || nextSnapshot.messageCounts !== previous.messageCounts
      || nextSnapshot.events !== previous.events
      || nextSnapshot.analyses !== previous.analyses
      || nextSnapshot.aiEventSuggestions !== previous.aiEventSuggestions
      || nextSnapshot.directory !== previous.directory
      || nextSnapshot.dbError !== previous.dbError
      || nextSnapshot.eventError !== previous.eventError
    const calendarChanged = nextSnapshot.config !== previous.config
      || nextSnapshot.events !== previous.events
      || nextSnapshot.eventError !== previous.eventError
    if (changed) this.snapshot = nextSnapshot
    if (notify && changed) this.broadcast('data-changed', this.snapshot)
    if (!this.messenger.account || !sourceConfig.memoNotifications || !sourceConfig.dbPath) this.onUnreadMemos(0)
    else if (messageCounts && !dbError) this.onUnreadMemos(messageCounts.unread)
    if (!dbError && this.messenger.account && sourceConfig.dbPath) {
      const messenger = this.messenger
      this.inboxAlerts.update(update?.messages ?? [], sourceConfig, key => {
        if (this.disposed || this.messenger !== messenger || this.config.dbPath !== sourceConfig.dbPath) return
        if (this.config.mailWindowMode === 'popup') {
          const message = key ? this.findMessage(key, 'recv') : undefined
          this.broadcast('open-inbox', { sourceId: sourceConfig.messageStateDbId, message: message?.recalled ? undefined : message })
        } else {
          this.showInboxWindow()
          this.broadcast('open-inbox', sourceConfig.messageStateDbId)
        }
      }, messageCounts?.unread, this.onNewMemoAlerts)
    }
    if (notify && calendarChanged) this.broadcastOverlay('calendar-changed', this.getOverlaySnapshot())
    if (this.backgroundJobsEnabled && this.autoAnalysisEnabled && this.latestInboxKey > this.currentAiCursor()) void this.runAutoAnalysis()
    if (this.backgroundJobsEnabled && this.config.autoSaveAttachments) void this.runAutoAttachmentSave()
    return this.snapshot
  }

  updateConfig(patch: Partial<AppConfig>, changingAccount = false): AppConfig {
    if (patch.autoSaveAttachments !== undefined && patch.autoSaveAttachments !== this.config.autoSaveAttachments) this.resetMailReader()
    const previousPreview = this.config.notificationPreview
    const oldDb = this.config.dbPath
    const oldEventDir = this.config.eventDir
    if (patch.eventDir !== undefined && patch.eventDir !== oldEventDir && patch.googleCalendarEnabled === undefined &&
        (this.config.googleCalendarEnabled || this.googleConnecting || this.googleSyncRunning)) {
      throw new Error('Google 연결을 해제한 후 일정 폴더를 변경해 주세요.')
    }
    const oldLaunchAtLogin = this.config.launchAtLogin
    const nextDb = String(patch.dbPath ?? oldDb)
    if (!changingAccount && nextDb !== oldDb) {
      const account = this.messenger.account
      if (this.messengerDirectory().mailboxLocked || (account && !matchesMessengerUdb(nextDb, account.officeId))) {
        throw new Error('현재 쿨메신저 계정의 쪽지함만 연결할 수 있습니다.')
      }
    }
    const nextDbId = messageStateDbId(nextDb)
    const dbChanged = messageStateDbId(oldDb) !== nextDbId
    const nextAiEnabled = Boolean((patch.messageAnalysisEnabled ?? this.config.messageAnalysisEnabled) && (patch.aiAutoEnabled ?? this.config.aiAutoEnabled))
    const enablingAutoAnalysis = nextAiEnabled && !this.autoAnalysisEnabled
    const cursors = { ...this.config.aiProcessingCursors }
    let catchUpCeiling = this.autoAnalysisCatchUpCeiling
    if (dbChanged) {
      if (nextDbId && !Object.prototype.hasOwnProperty.call(cursors, nextDbId) && nextAiEnabled) {
        cursors[nextDbId] = readNewestReceivedMessageKey(nextDb)
      }
      const cursor = cursors[nextDbId] ?? 0
      patch = {
        ...patch,
        messageStateDbId: nextDbId,
        aiProcessingCursors: cursors,
        aiLastProcessedMessageKey: cursor,
        attachmentAutoSaveLastMessageKey: 0,
        recalledMemoIds: []
      }
      catchUpCeiling = undefined
    } else if (nextDbId && enablingAutoAnalysis) {
      const baseline = readNewestReceivedMessageKey(nextDb)
      cursors[nextDbId] = baseline
      patch = { ...patch, aiProcessingCursors: cursors, aiLastProcessedMessageKey: baseline }
      catchUpCeiling = baseline
    }
    this.config = saveConfig({ ...this.config, ...patch }, patch)
    if (!this.config.memoNotifications || (previousPreview && !this.config.notificationPreview)) this.inboxAlerts.close()
    this.autoAnalysisCatchUpCeiling = catchUpCeiling
    if (dbChanged) {
      this.messageCache.clear()
      this.resetMailReader()
      this.knownAttachmentPaths.clear()
      const { directory } = this.snapshot
      if (directory.shortcuts) this.snapshot = { ...this.snapshot, directory: { ...directory, shortcuts: { ...directory.shortcuts, recentKeys: [] } } }
      if (!changingAccount) {
        this.inboxAlerts.close()
        this.inboxAlerts = new InboxAlerts()
      }
      this.snapshot = { ...this.snapshot, config: rendererConfig(this.config), messages: [], mailChange: undefined, messageCounts: undefined, analyses: {}, aiEventSuggestions: [], dbError: undefined }
      if (!changingAccount) this.broadcast('data-changed', this.snapshot)
    }
    if (!this.config.messageAnalysisEnabled || patch.aiEventSuggestionPopup === false) this.snapshot.aiEventSuggestions = []
    if (dbChanged && !changingAccount) this.messenger.updateDbPath(this.config.dbPath)
    if (oldLaunchAtLogin !== this.config.launchAtLogin) this.applyLoginSetting()
    if (dbChanged || oldEventDir !== this.config.eventDir || patch.refreshSeconds || patch.memoReminderMinutes !== undefined || patch.memoNotifications !== undefined) this.restartWatchers()
    this.refresh()
    return this.config
  }

  saveWindowBounds(kind: 'main' | 'overlay' | 'inbox' | 'reader', bounds: Electron.Rectangle, maximized?: boolean): void {
    const key = `${kind}Bounds` as const
    this.config = saveConfig({ ...this.config, [key]: bounds, ...(kind === 'main' ? { mainMaximized: maximized } : {}) })
    this.snapshot.config = rendererConfig(this.config)
  }

  private publishEvents(events: CalendarEvent[]): void {
    this.calendarRevision++
    this.snapshot = { ...this.snapshot, events, eventError: undefined }
    this.broadcast('data-changed', this.snapshot)
    this.broadcastOverlay('calendar-changed', this.getOverlaySnapshot())
  }

  saveCalendarEvent(input: EventInput): CalendarEvent {
    if (input.filePath) this.assertPathInside(input.filePath, this.config.eventDir)
    const oldPath = input.filePath || ''
    const messageKey = Number(input.messageKey)
    if (Number.isInteger(messageKey) && messageKey > 0) {
      if (!oldPath) {
        const existing = this.snapshot.events.find((event) => (
          event.sourceMessageKey === messageKey
          && event.sourceMessageDbId === this.config.messageStateDbId
        ))
        if (existing) return existing
      }
      input = { ...input, messageKey, messageDbId: oldPath ? input.messageDbId : this.config.messageStateDbId }
    }
    if (input.messageKey && !input.description) {
      const message = this.findMessage(input.messageKey, 'recv')
      if (message) input = { ...input, description: buildEventDescription(message) }
    }
    const event = saveEvent(this.config.eventDir, input)
    if (oldPath && oldPath !== event.filePath) moveSyncMapping(oldPath, event.filePath)
    this.publishEvents([...this.snapshot.events.filter(item => item.filePath !== oldPath && item.filePath !== event.filePath), event])
    this.refresh()
    this.queueGoogleSync()
    return event
  }

  trashCalendarEvent(filePath: string): boolean {
    this.assertPathInside(filePath, this.config.eventDir)
    const trashed = moveEventToTrash(this.config.eventDir, filePath)
    if (!trashed) return false
    moveSyncMappingToTrash(filePath, trashed)
    this.publishEvents(this.snapshot.events.filter(event => event.filePath !== filePath))
    this.refresh()
    this.queueGoogleSync()
    return true
  }

  listTrash(): TrashedEvent[] { return loadTrash(this.config.eventDir) }

  restoreCalendarEvent(filePath: string): CalendarEvent | null {
    this.assertPathInside(filePath, join(this.config.eventDir, '.coolcalendar-trash'))
    const event = restoreEvent(this.config.eventDir, filePath)
    if (event) {
      restoreSyncMapping(filePath, event.filePath)
      this.publishEvents([...this.snapshot.events.filter(item => item.filePath !== event.filePath), event])
      this.refresh()
      this.queueGoogleSync()
    }
    return event
  }

  deleteForever(filePath: string): boolean {
    this.assertPathInside(filePath, join(this.config.eventDir, '.coolcalendar-trash'))
    return deleteForever(this.config.eventDir, filePath)
  }

  setCompleted(filePath: string, completed: boolean): void {
    this.assertPathInside(filePath, this.config.eventDir)
    setEventCompleted(filePath, completed)
    this.publishEvents(this.snapshot.events.map(event => event.filePath === filePath ? { ...event, completed } : event))
    this.refresh()
  }

  async markMessageRead(messageKey: number, scope?: string): Promise<MarkReadResult> {
    const messenger = this.messenger
    const dbId = this.config.messageStateDbId
    if (scope !== undefined && (!scope || scope !== dbId || !messenger.account)) throw new Error('읽음 처리할 쪽지함이 변경되었습니다.')
    const result = await messenger.markMessageRead(messageKey)
    if (result.marked && messenger === this.messenger && dbId === this.config.messageStateDbId) {
      const message = this.findMessage(messageKey, 'recv')
      if (message) this.messageCache.set(this.messageCacheKey(message), { ...message, unread: false })
      this.refresh()
    }
    return result
  }

  async sentCopies(scope: string, request: import('../shared/types').SentCopyRequest) {
    const messenger = this.messenger
    const valid = () => scope && scope === this.config.messageStateDbId && this.messenger === messenger && messenger.account
    if (!valid()) throw new Error('로그인한 쪽지 계정을 확인해 주세요.')
    const result = await messenger.sentCopies(request)
    if (!valid()) throw new Error('쪽지 계정이 변경되었습니다.')
    return result
  }

  async checkDelivery() {
    const messenger = this.messenger
    const report = await messenger.checkDelivery()
    if (this.messenger !== messenger) throw new Error('쪽지 계정이 변경되었습니다.')
    return report
  }

  async sendMessage(input: SendMessageInput, onProgress?: ReportUpload): Promise<SendMessageResult> {
    const result = await this.messenger.sendMessage(input, onProgress)
    setTimeout(() => this.refresh(), 350)
    return result
  }

  async recallMessage(input: RecallMessageInput): Promise<RecallMessageResult> {
    const message = this.findMessage(Number(input.messageKey), 'send')
    if (!message) throw new Error('회수할 보낸 쪽지를 찾을 수 없습니다.')
    if (message.receipts.some((receipt) => receipt.received)) throw new Error('받는 사람이 이미 수신한 쪽지는 회수할 수 없습니다.')
    if (this.config.recalledMemoIds.includes(message.memoId)) {
      return { recalled: false, alreadyRecalled: true, memoId: message.memoId, recalledAt: '' }
    }
    const messenger = this.messenger
    const sourceId = this.config.messageStateDbId
    const result = await messenger.recallMessage(input)
    if (this.messenger !== messenger || this.config.messageStateDbId !== sourceId) return result
    this.config = saveConfig({
      ...this.config,
      recalledMemoIds: [...new Set([...this.config.recalledMemoIds, result.memoId])].slice(-500)
    })
    this.mailToken = undefined
    this.refresh()
    return result
  }

  async loginCoolMessenger(input: MessengerLoginInput): Promise<void> {
    if (this.pendingMessenger) throw new Error('쿨메신저에 로그인하는 중입니다.')
    const saved = this.messengerSettings
    let secret = input.password
    if (!secret && input.useSavedPassword && saved && input.host?.trim().toLowerCase() === saved.account.host && input.officeId?.trim() === saved.account.officeId) {
      secret = readMessengerPassword(saved)
    }
    const { host, officeId, password, remember, rememberPassword } = validateMessengerLogin({ ...input, password: secret })
    const account = { host, officeId }
    const encryptedPassword = remember || rememberPassword ? protectMessengerPassword(password) : undefined
    const credentials = messengerCredentials(account, password)
    const mailbox = this.prepareMessengerMailbox(account)
    const candidate = this.createMessenger(mailbox, credentials)
    this.pendingMessenger = candidate
    try {
      this.replaceMessenger(this.createMessenger({ path: '', managed: false }), '')
      const highKey = await this.messageReader.read('inboxHighKey', mailbox.path, !mailbox.managed).catch(() => undefined)
      if (this.disposed) throw new Error('쿨메신저 연결이 종료되었습니다.')
      candidate.start()
      await candidate.login()
      if (this.disposed) throw new Error('쿨메신저 연결이 종료되었습니다.')
      this.storeMessengerSettings({ account, encryptedPassword, autoLogin: remember })
      this.replaceMessenger(candidate, mailbox.path, highKey)
    } finally {
      this.pendingMessenger = undefined
      if (this.messenger !== candidate) candidate.dispose()
    }
  }

  logoutCoolMessenger(): void {
    if (this.pendingMessenger) throw new Error('로그인이 끝난 뒤 로그아웃해 주세요.')
    const account = this.messenger.account ?? this.messengerSettings?.account ?? { host: '', officeId: '' }
    this.storeMessengerSettings({ ...this.messengerSettings, account, autoLogin: false })
    this.replaceMessenger(this.createMessenger({ path: '', managed: false }), '')
  }

  private storeMessengerSettings(settings: MessengerAccountSettings): void {
    saveMessengerAccount(settings)
    this.messengerSettings = settings
  }

  private prepareMessengerMailbox(account: MessengerAccount): { path: string; managed: boolean } {
    const mailbox = messengerMailbox(account, this.backgroundJobsEnabled ? readGentooHost() : '', this.config.dbPath, this.mailboxRoot)
    if (mailbox.managed) initializeMessengerMailbox(mailbox.path)
    return mailbox
  }

  private createMessenger(mailbox: { path: string; managed: boolean }, credentials?: MessengerCredentials): CoolMessengerSession {
    const messenger = new CoolMessengerSession(mailbox.path, (value) => {
      if (this.messenger !== messenger) return
      const directory = this.messengerDirectory(value)
      this.snapshot = { ...this.snapshot, directory }
      this.broadcast('directory-changed', directory)
    }, () => {
      if (this.messenger === messenger) void this.refresh()
    }, credentials, mailbox.managed)
    return messenger
  }

  setRecipientFavorite(scope: string, key: number, favorite: boolean): void {
    const { directory } = this.snapshot
    const shortcuts = directory.shortcuts
    if (!this.messenger.account || !shortcuts || scope !== shortcuts.scope) throw new Error('쪽지 계정이 변경되었습니다.')
    if (!Number.isSafeInteger(key) || key <= 0 || key === directory.currentUserKey || typeof favorite !== 'boolean' ||
        !directory.contacts.some(person => person.key === key)) throw new Error('교직원 정보를 확인해 주세요.')
    if (shortcuts.favoriteKeys.includes(key) === favorite) return
    const favoriteKeys = favorite ? [key, ...shortcuts.favoriteKeys] : shortcuts.favoriteKeys.filter(id => id !== key)
    saveRecipientFavorites(shortcuts.scope, favoriteKeys)
    const next = { ...directory, shortcuts: { ...shortcuts, favoriteKeys } }
    this.snapshot = { ...this.snapshot, directory: next }
    this.broadcast('directory-changed', next)
  }

  private messengerDirectory(value = this.messenger.getSnapshot()): MessengerDirectory {
    const active = this.messenger.account
    const scope = active && recipientScope(active)
    const current = this.snapshot?.directory.shortcuts
    return {
      ...value,
      shortcuts: scope ? current?.scope === scope ? current : { scope, favoriteKeys: loadRecipientFavorites(scope), recentKeys: [] } : undefined,
      account: active ?? this.messengerSettings?.account,
      hasSavedPassword: Boolean(this.messengerSettings?.encryptedPassword),
      accountActive: Boolean(active),
      mailboxLocked: this.messenger.usesManagedMailbox || (!active && (!this.fixtureMailbox || Boolean(this.messengerSettings)))
    }
  }

  private replaceMessenger(next: CoolMessengerSession, dbPath: string, highKey?: number): void {
    this.resetMailReader()
    this.inboxAlerts.close()
    this.inboxAlerts = new InboxAlerts(highKey)
    const config = this.updateConfig({ dbPath }, true)
    this.messenger.dispose()
    this.messenger = next
    this.snapshot = { ...this.snapshot, config: rendererConfig(config), directory: this.messengerDirectory() }
    this.broadcast('data-changed', this.snapshot)
  }

  async analyze(messageKey: number): Promise<MessageAnalysis> {
    if (!this.config.messageAnalysisEnabled) throw new Error('실험실에서 메시지 정리를 켜 주세요.')
    const message = this.findMessage(messageKey, 'recv')
    if (!message) throw new Error('정리할 메시지를 찾을 수 없습니다.')
    return this.analyzeRecord(message)
  }

  private async analyzeRecord(message: Message): Promise<MessageAnalysis> {
    const messageKey = message.key
    const sourceDb = this.config.dbPath
    let analysis: MessageAnalysis
    try {
      analysis = await analyzeMessage(message, this.config.openaiApiKey, this.config.openaiModel)
    } catch (error) {
      analysis = {
        messageKey, summary: '', hasActionItem: false, shouldCreateEvent: false,
        eventTitle: '', dueDate: '', dueTime: '', allDay: true, reason: '',
        autoCreatedEventPath: '', analyzedAt: new Date().toISOString(),
        model: this.config.openaiModel, error: error instanceof Error ? error.message : String(error)
      }
    }
    if (!this.config.messageAnalysisEnabled || this.config.dbPath !== sourceDb) return analysis
    saveAnalysis(sourceDb, analysis)
    this.refresh()
    return analysis
  }

  dismissAiEventSuggestion(messageKey: number): void {
    const suggestions = this.snapshot.aiEventSuggestions.filter((item) => item.messageKey !== messageKey)
    if (suggestions.length === this.snapshot.aiEventSuggestions.length) return
    this.snapshot = { ...this.snapshot, aiEventSuggestions: suggestions }
    this.broadcast('data-changed', this.snapshot)
  }

  googleStatus() {
    const schoolScope=schoolCalendarSession()?.scope ?? ''
    return {...googleStatus(this.config),schoolScope,sources:selectedSources(this.config,schoolScope)}
  }

  googleSources(selected:unknown,scope:unknown) {
    const status=this.googleStatus()
    if(!status.connected || scope!==status.schoolScope || !validSources(selected) ||
      (!status.schoolScope && selected.some(key=>key!=='personal'))) throw new Error('연결한 계정과 동기화 항목을 확인해 주세요.')
    this.checkGoogleIdle()
    this.updateConfig({googleSources:{scope:status.schoolScope,selected}})
    this.queueGoogleSync()
  }

  private checkGoogleIdle(): void {
    if (this.googleConnecting || this.googleSyncRunning) throw new Error('Google 연결 또는 동기화가 진행 중입니다.')
    if (this.googleSyncTimer) clearTimeout(this.googleSyncTimer)
    this.googleSyncTimer = undefined
  }

  async connectGoogle(copyLocal: boolean): Promise<void> {
    this.checkGoogleIdle()
    this.googleConnecting = true
    const previous = this.config
    try {
      const patch = await connectGoogle(previous, copyLocal)
      try { this.updateConfig({...patch,googleSources:undefined}) }
      catch (error) {
        if (this.config.googleTokenPath !== patch.googleTokenPath) writeGoogleTokens(patch.googleTokenPath, {})
        throw error
      }
      if (previous.googleCalendarEnabled && existsSync(previous.googleTokenPath)) writeGoogleTokens(previous.googleTokenPath, {})
    } finally {
      this.googleConnecting = false
      this.queueGoogleSync()
    }
  }

  disconnectGoogle(): void {
    this.checkGoogleIdle()
    const { googleTokenPath, googleLocalDir, eventDir } = this.config
    if (!this.config.googleCalendarEnabled) return
    if (existsSync(googleTokenPath)) writeGoogleTokens(googleTokenPath, {})
    this.updateConfig({ googleCalendarEnabled: false, googleSources:undefined, googleLastSync: undefined,
      eventDir: googleLocalDir || eventDir, googleLocalDir: undefined })
  }

  googleAuto(enabled: boolean): void {
    this.checkGoogleIdle()
    this.updateConfig({ googleAutoSync: enabled })
    this.queueGoogleSync()
  }

  async syncGoogle(): Promise<GoogleSyncResult> {
    if (this.googleConnecting || !this.config.googleCalendarEnabled) throw new Error('먼저 Google 계정을 연결해 주세요.')
    if (this.googleSyncRunning) throw new Error('Google Calendar 동기화가 이미 진행 중입니다.')
    if (this.googleSyncTimer) {
      clearTimeout(this.googleSyncTimer)
      this.googleSyncTimer = undefined
    }
    this.googleSyncQueued = false
    this.googleSyncRunning = true
    this.broadcast('sync-status', { running: true, message: 'Google Calendar 동기화 중…' })
    try {
      const session=schoolCalendarSession()
      const result = await syncGoogle(this.config, this.config.eventDir, session)
      this.config = saveConfig({ ...this.config, googleLastSync: Date.now() })
      this.refresh()
      const conflictText = result.conflicts > 0 ? ` · 충돌 ${result.conflicts} (두 버전 보존)` : ''
      this.broadcast('sync-status', { running: false, message: `가져오기 ${result.imported} · 보내기 ${result.pushed} · 삭제 ${result.deleted}${conflictText}` })
      return result
    } catch (error) {
      this.broadcast('sync-status', { running: false, error: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      this.googleSyncRunning = false
      if (this.googleSyncQueued && !this.disposed) {
        this.googleSyncQueued = false
        this.queueGoogleSync()
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.inboxAlerts.close()
    for (const watcher of this.watchers) watcher.close()
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    if (this.googlePolling) clearInterval(this.googlePolling)
    if (this.googleSyncTimer) clearTimeout(this.googleSyncTimer)
    this.messageReader.dispose()
    this.attachmentReader.dispose()
    this.pendingMessenger?.dispose()
    this.messenger.dispose()
  }

  private broadcast(channel: string, payload: unknown): void {
    if (channel === 'directory-changed' || channel === 'data-changed') this.notifyComposer()
    for (const window of this.windows()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload)
    }
  }

  private messageCacheKey(message: Pick<Message, 'direction' | 'key'>): string {
    return `${message.direction}:${message.key}`
  }

  private resetMailReader(): void {
    this.mailToken = undefined
    this.latestInboxKey = 0
    this.attachmentQueue.clear()
    this.attachmentHighKey = 0
  }

  private applyMessageState(message: Message): Message {
    const recalled = message.direction === 'send' && this.config.recalledMemoIds.includes(message.memoId)
    return message.recalled === recalled ? message : { ...message, recalled }
  }

  private rememberMessages(messages: Message[]): Message[] {
    for (const message of messages) {
      message.archiveRef ??= messageFingerprint(message)
      this.messageCache.set(this.messageCacheKey(message), message)
    }
    return messages
  }

  private findMessage(messageKey: number, direction: MessageDirection): Message | undefined {
    return this.messageCache.get(`${direction}:${messageKey}`)
      ?? this.snapshot.messages.find((message) => message.key === messageKey && message.direction === direction)
  }

  private broadcastOverlay(channel: string, payload: unknown): void {
    for (const window of this.overlayWindows()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload)
    }
  }

  private assertPathInside(candidate: string, parent: string): void {
    const result = relative(resolve(parent), resolve(candidate))
    if (!result || result.startsWith('..') || isAbsolute(result) || extname(candidate).toLowerCase() !== '.ics') {
      throw new Error('허용되지 않은 일정 파일 경로입니다.')
    }
  }

  private restartWatchers(): void {
    for (const watcher of this.watchers) watcher.close()
    this.watchers = []
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    const paths = [this.config.eventDir, this.config.dbPath ? dirname(this.config.dbPath) : '']
    for (const path of new Set(paths)) {
      if (!path || !existsSync(path)) continue
      try {
        const watchesEvents = resolve(path) === resolve(this.config.eventDir)
        const dbPath = this.config.dbPath
        const nativeName = basename(dbPath).toLowerCase()
        this.watchers.push(watch(path, (_event, filename) => {
          if (!watchesEvents && filename) {
            const name = filename.toLowerCase()
            if (name === nativeName + '-wal') {
              // The official client also opens empty WAL files on reads.
              // Checkpoints raise a separate event on the database itself.
              void stat(dbPath + '-wal').then(info => {
                if (info.size > 0 && !this.disposed && this.config.dbPath === dbPath) this.scheduleRefresh()
              }, () => {})
              return
            }
            if (name !== nativeName && name !== nativeName + '-journal') return
          }
          this.scheduleRefresh()
          if (watchesEvents) this.queueGoogleSync()
        }))
      } catch { /* The periodic refresh remains available. */ }
    }
    const reminderSeconds = this.config.memoNotifications && this.config.memoReminderMinutes ? this.config.memoReminderMinutes * 60 : Infinity
    this.refreshTimer = setInterval(() => this.refresh(), Math.min(this.config.refreshSeconds, reminderSeconds) * 1000)
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => this.refresh(), 400)
  }

  private applyLoginSetting(): void {
    if (!app.isPackaged || process.platform !== 'win32') return
    app.setLoginItemSettings({ name: 'kr.coolcalendar.desktop', openAtLogin: this.config.launchAtLogin, args: ['--hidden'] })
  }

  private queueGoogleSync(): void {
    if (this.disposed || this.googleConnecting || !this.config.googleCalendarEnabled || this.config.googleAutoSync === false) return
    if (this.googleSyncRunning) {
      this.googleSyncQueued = true
      return
    }
    if (this.googleSyncTimer) return
    this.googleSyncTimer = setTimeout(() => {
      this.googleSyncTimer = undefined
      void this.syncGoogle().catch(() => undefined)
    }, 250)
  }

  private currentAiCursor(): number {
    const sourceId = this.config.messageStateDbId
    return Math.max(0, Number(this.config.aiProcessingCursors[sourceId] ?? this.config.aiLastProcessedMessageKey) || 0)
  }

  private saveAiCursor(cursor: number): void {
    const sourceId = this.config.messageStateDbId
    if (!sourceId || !Number.isInteger(cursor) || cursor < 0) return
    const current = this.currentAiCursor()
    const next = Math.max(current, cursor)
    if (next === current && this.config.aiLastProcessedMessageKey === next) return
    this.config = saveConfig({
      ...this.config,
      aiLastProcessedMessageKey: next,
      aiProcessingCursors: { ...this.config.aiProcessingCursors, [sourceId]: next }
    })
    this.snapshot = { ...this.snapshot, config: rendererConfig(this.config) }
  }

  private pauseAutoAnalysis(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    const now = Date.now()
    this.autoAnalysisRetryAt = now + this.autoAnalysisRetryDelayMs
    this.autoAnalysisRetryDelayMs = Math.min(this.autoAnalysisRetryDelayMs * 2, 60 * 60 * 1000)
    if (this.autoAnalysisErrorNotice.message !== message || now - this.autoAnalysisErrorNotice.at > 6 * 60 * 60 * 1000) {
      this.autoAnalysisErrorNotice = { message, at: now }
      this.broadcast('sync-status', { running: false, error: `메시지 자동 정리를 잠시 멈췄습니다. ${message}` })
    }
  }

  private get autoAnalysisEnabled(): boolean {
    return Boolean(this.config.dbPath) && this.config.messageAnalysisEnabled && this.config.aiAutoEnabled
  }

  private async runAutoAnalysis(): Promise<void> {
    if (this.autoAnalysisRunning || !this.autoAnalysisEnabled || Date.now() < this.autoAnalysisRetryAt) return
    const initialCursor = this.currentAiCursor()
    const sourceDb = this.config.dbPath
    this.autoAnalysisRunning = true
    const catchUpCeiling = this.autoAnalysisCatchUpCeiling ?? 0
    let cursor = initialCursor
    let savedCursor = initialCursor
    let catchUpProcessed = 0
    let catchUpCandidates = 0
    try {
      const pending = await this.messageReader.read('after', sourceDb, initialCursor, 500)
      if (this.disposed || this.config.dbPath !== sourceDb) return
      if (!pending.length) return
      for (const message of pending) {
        if (!this.autoAnalysisEnabled || this.config.dbPath !== sourceDb) break
        const existing = this.snapshot.analyses[message.key]
        if (existing && !existing.error) {
          cursor = message.key
          continue
        }
        if (cursor > savedCursor) {
          this.saveAiCursor(cursor)
          savedCursor = cursor
        }
        const analysis = await this.analyzeRecord(message)
        if (!this.autoAnalysisEnabled || this.config.dbPath !== sourceDb) return
        if (analysis.error) {
          this.pauseAutoAnalysis(analysis.error)
          break
        }
        cursor = message.key
        this.saveAiCursor(cursor)
        savedCursor = cursor
        const isCatchUp = message.key <= catchUpCeiling
        if (isCatchUp) catchUpProcessed += 1
        if (analysis.shouldCreateEvent && analysis.dueDate) {
          if (isCatchUp) catchUpCandidates += 1
          else if (this.config.aiEventSuggestionPopup) this.enqueueAiEventSuggestion(message.key, analysis)
        }
        this.autoAnalysisRetryAt = 0
        this.autoAnalysisRetryDelayMs = 5 * 60 * 1000
        this.autoAnalysisErrorNotice = { message: '', at: 0 }
      }
      if (cursor > savedCursor) this.saveAiCursor(cursor)
      if (catchUpProcessed > 0) {
        const candidateText = this.config.aiEventSuggestionPopup && catchUpCandidates > 0
          ? ` 일정 후보 ${catchUpCandidates}개는 메시지 목록에서 확인할 수 있습니다.`
          : ''
        this.broadcast('sync-status', { running: false, message: `종료 중 받은 메시지 ${catchUpProcessed}개를 정리했습니다.${candidateText}` })
      }
      this.refresh()
    } catch (error) {
      this.pauseAutoAnalysis(error)
    } finally {
      this.autoAnalysisRunning = false
    }
  }

  private enqueueAiEventSuggestion(messageKey: number, analysis: MessageAnalysis): void {
    const next = this.snapshot.aiEventSuggestions.filter((item) => item.messageKey !== messageKey)
    next.push({ messageKey, analysis })
    this.snapshot = { ...this.snapshot, aiEventSuggestions: next.slice(-20) }
    this.broadcast('data-changed', this.snapshot)
  }

  private queueAttachments(changed: Message[], candidates: number[], highKey: number): void {
    const scope = this.messenger.usesManagedMailbox ? this.config.messageStateDbId : ''
    this.attachmentHighKey = Math.max(this.attachmentHighKey, highKey)
    const eligible = new Set(candidates)
    for (const message of changed) {
      if (message.direction !== 'recv') continue
      const fresh = eligible.has(message.key) || !!this.attachmentQueue.get(message.key)?.fresh
      if (message.attachments.length && message.fileSessionId && (fresh || this.attachmentSaver.hasUnfinished(message, scope))) {
        this.attachmentQueue.set(message.key, { message, fresh })
      } else this.attachmentQueue.delete(message.key)
    }
  }

  private async runAutoAttachmentSave(): Promise<void> {
    const messenger = this.messenger
    const account = messenger.account
    const config = this.config
    if (this.attachmentSaveRunning || !config.autoSaveAttachments || !account) return
    const scope = messenger.usesManagedMailbox ? config.messageStateDbId : ''
    const isEnabled = (): boolean => !this.disposed && this.messenger === messenger && this.config.dbPath === config.dbPath && this.config.autoSaveAttachments
    const newestKey = this.attachmentHighKey
    const pending = Array.from(this.attachmentQueue.values()).filter(entry =>
      entry.fresh || this.attachmentSaver.hasPending(entry.message, scope))
    const advance = () => {
      if (newestKey > this.config.attachmentAutoSaveLastMessageKey) {
        this.config = saveConfig({ ...this.config, attachmentAutoSaveLastMessageKey: newestKey })
        this.snapshot = { ...this.snapshot, config: rendererConfig(this.config) }
      }
    }
    if (!pending.length) {
      advance()
      return
    }
    this.attachmentSaveRunning = true
    try {
      const result = await this.attachmentSaver.saveMessages(
        pending.map(entry => entry.message), config, account.officeId, isEnabled, undefined, scope
      )
      if (!isEnabled()) return
      for (const entry of pending) {
        // A later delivery may have added files while this batch was saving.
        if (this.attachmentQueue.get(entry.message.key) !== entry) continue
        if (this.attachmentSaver.hasUnfinished(entry.message, scope)) entry.fresh = false
        else this.attachmentQueue.delete(entry.message.key)
      }
      advance()
      if (result.saved || result.newFailures) this.broadcast('attachment-paths-changed', undefined)
      if (result.saved > 0) {
        this.broadcast('sync-status', { running: false, message: `첨부파일 ${result.saved}개를 자동 저장했습니다.` })
        this.refresh()
      }
      if (result.newFailures > 0) {
        this.broadcast('sync-status', { running: false, error: `첨부파일 ${result.newFailures}개를 자동 저장하지 못했습니다. 쪽지에서 다시 다운로드할 수 있습니다.` })
      }
    } catch (error) {
      if (!isEnabled()) return
      const reason = error instanceof Error ? error.message : String(error)
      if (this.attachmentErrorNotice !== reason) {
        this.attachmentErrorNotice = reason
        this.broadcast('sync-status', { running: false, error: reason })
      }
    } finally {
      this.attachmentSaveRunning = false
    }
  }
}
