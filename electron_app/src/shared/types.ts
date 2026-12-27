import type { ReportUpload } from './upload-progress'
import type { SurveyAnswer, SurveyView, SurveyStatistics, SurveyDraft, SurveyCreated } from './survey'
import type { NotificationExample, NotificationStyle } from './notification-style'
export type MessageDirection = 'recv' | 'send'

export interface MessageDownloadResult {
  folder: string
  saved: number
  savedPath?: string
  failures: { index: number; reason: string; expired?: boolean }[]
}

export interface MessageAttachment {
  backup?: { mailbox:string; digest:string; size:number }
  name: string
  size: number
  sourcePath: string
  localPath: string
  kind: 'image' | 'file'
}

export interface MessageRichContent {
  html: string
  images: string[]
}

export interface MessageReceipt {
  cc?: boolean
  memberKey: number
  recipient: string
  received: boolean
  receivedAt: string
}

export interface MessageRecipient {
  memberKey?: number
  name: string
}

export interface Message {
  /** Older popup rows are expanded through resolveMessagePreview before opening. */
  preview?: boolean
  archiveMailbox?: string
  archiveRef?: string
  archiveScope?: string
  archivedBody?: { key: number; scope: string }
  key: number
  inOfficialInbox?: boolean
  memoId: number
  surveyId?: number
  direction: MessageDirection
  unread: boolean
  recalled: boolean
  peer: string
  senderKey?: number
  title: string
  whenText: string
  scheduledFor?: string
  body: string
  filePath: string
  fileSessionId: string
  attachments: MessageAttachment[]
  linkUrl: string
  receipts: MessageReceipt[]
  incompleteRecipients?: boolean
  recipients?: MessageRecipient[]
  ccRecipients?: MessageRecipient[]
}

export type MessageReadFilter = 'inbox' | 'unread' | 'read' | 'sent'
export type MessageListFilter = 'all' | 'schedule' | 'analyzed' | 'attachment'

export interface MessageCounts {
  unread: number
  read: number
  sent: number
}

export interface MessagePageRequest {
  preview?: boolean
  archive?: { scope: string; id: string }
  readFilter: MessageReadFilter
  messageFilter: MessageListFilter
  query: string
  beforeKey?: number
  beforeWhen?: string
  limit?: number
}

export const IMPORTANT_ARCHIVE = 'important'
export function messageArchiveScope(dbId: string, connection?: { authenticated: boolean; serverUrl: string; username: string } | null): string {
  if (!dbId || !connection?.authenticated) return dbId
  return JSON.stringify([dbId, connection.serverUrl, connection.username.trim().toLowerCase()])
}
export type ArchiveIcon = 'star' | 'archive' | 'bookmark' | 'calendar' | 'tasks' | 'mail'
export type ArchiveColor = 'blue' | 'purple' | 'green' | 'orange' | 'red' | 'gray'
export type ArchiveFolderChange =
  | { action: 'create'; name: string; icon: ArchiveIcon; color: ArchiveColor }
  | { action: 'edit'; id: string; previousName: string; previousIcon: ArchiveIcon | null; previousColor: ArchiveColor | null; name: string; icon: ArchiveIcon; color: ArchiveColor }
  | { action: 'delete'; id: string; previousName: string }
  | { action: 'order'; previous: string[]; ids: string[] }
export interface MessageArchiveFolder {
  icon?: ArchiveIcon
  color?: ArchiveColor
  id: string
  name: string
  items: { key: number; direction: MessageDirection; sequence: number; ref?: string }[]
}
export interface MessageArchiveSelection {
  folderIds: string[]
  previous?: string[]
  newFolderName?: string
}

export interface MessagePage {
  messages: Message[]
  counts: MessageCounts
  hasMore: boolean
  nextBeforeKey?: number
  nextBeforeWhen?: string
}

export interface CalendarEvent {
  calendarName?: string
  localUid?: string
  schoolEvent?: import('./school').SchoolEvent
  filePath: string
  date: string
  title: string
  description: string
  timeText: string
  allDay: boolean
  endDate: string
  endTimeText: string
  completed: boolean
  sourceMessageKey?: number
  sourceMessageDbId?: string
}

export interface TrashedEvent {
  event: CalendarEvent
  originalPath: string
  deletedAt: string
}

export interface MessageAnalysis {
  messageKey: number
  summary: string
  hasActionItem: boolean
  shouldCreateEvent: boolean
  eventTitle: string
  dueDate: string
  dueTime: string
  allDay: boolean
  reason: string
  autoCreatedEventPath: string
  analyzedAt: string
  model: string
  error: string
}

export interface AiEventSuggestion {
  messageKey: number
  analysis: MessageAnalysis
}

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
}

export const WORK_LINK_DESCRIPTION_LIMIT = 500

export interface WorkLinkInput {
  id?: string
  title: string
  url: string
  description?: string
  icon?: import('./work-links').WorkLinkIcon
  color?: import('./work-links').WorkLinkColor
}

export interface WorkLink extends WorkLinkInput {
  id: string
  ownerId: string
  ownerName: string
  version: number
}

export interface WorkLinksCollection {
  links: WorkLink[]
  revision: number
  layout: import('./work-links').WorkLinksLayout
}

export type WorkLinkChange =
  | (WorkLinkInput & { action: 'create'; requestId: string })
  | (WorkLinkInput & { action: 'edit'; id: string; version: number })
  | { action: 'remove'; id: string; version: number }
  | { action: 'arrange'; layout: WorkLinksCollection['layout']; revision: number; moves: {id:string; before:string | null}[] }

export interface AppConfig extends NotificationStyle {
  dbPath: string
  eventDir: string
  refreshSeconds: number
  autoSaveAttachments: boolean
  attachmentSaveDir: string
  attachmentAutoSaveLastMessageKey: number
  messageStateDbId: string
  recallProtocolVersion: number
  recalledMemoIds: number[]
  uiTheme: 'light' | 'dark'
  uiFontFamily: 'coolcalendar' | 'malgun' | 'system'
  uiFontScale: number
  messageDensity: 'comfortable' | 'compact'
  mailWindowMode: 'integrated' | 'popup'
  popupReaderMode: 'window' | 'right'
  inboxBounds?: WindowBounds
  readerBounds?: WindowBounds
  memoReminderMinutes: number
  memoNotifications: boolean
  mainBounds?: WindowBounds
  mainMaximized?: boolean
  overlayEnabled: boolean
  messageAnalysisEnabled: boolean
  overlayBounds?: WindowBounds
  overlayTheme: 'navy' | 'black' | 'glass'
  overlayOpacity: number
  overlayFontScale: number
  openaiApiKey: string
  openaiModel: string
  aiAutoEnabled: boolean
  aiEventSuggestionPopup: boolean
  aiLastProcessedMessageKey: number
  aiProcessingCursors: Record<string, number>
  googleCalendarEnabled: boolean
  googleLocalDir?: string
  googleAutoSync?: boolean
  googleSources?: { scope: string; selected: GoogleSource[] }
  googleLastSync?: number
  googleCalendarId: string
  googleCredentialsPath: string
  googleOauthClientId: string
  googleOauthClientSecret: string
  googleTokenPath: string
  googleTimezone: string
  launchAtLogin: boolean
}

export type ContactPresence = 'online' | 'away' | 'offline' | 'unknown'

export interface MessengerContact {
  key: number
  name: string
  displayName: string
  role: string
  extension: string
  status: ContactPresence
}

export interface MessengerGroup {
  key: number
  name: string
  memberKeys: number[]
}

export interface MessengerAccount {
  host: string
  officeId: string
}

export interface MessengerLoginInput extends MessengerAccount {
  rememberPassword?: boolean
  useSavedPassword?: boolean
  password: string
  remember: boolean
}

export interface SentCopy {
  id: number
  key: number
  memoId: number | null
  title: string
  sentAt: string
  scheduledFor: string
  recalled: boolean
  recipient: string
  total: number
  read: number
}

export interface SentCopyDetail extends SentCopy {
  body: string
  rich: MessageRichContent
  files: { name: string; size: number }[]
  members: { name: string; readAt: string | null }[]
}

export type SentCopyRequest =
  | { action: 'list'; before?: number; memoId?: number }
  | { action: 'open' | 'remove'; id: number }

export interface SentCopyResult { items: SentCopy[]; more: boolean; detail?: SentCopyDetail }

export interface DeliverySummary {
  checkedAt: number
  managed: boolean
  localOnly: number
  nativeOnly: number
  unconfirmed: number
  pending: number
  stalled: number
}

export type DeliveryStage = 'received' | 'local' | 'official' | 'read' | 'wait' | 'error'
  | 'prepare' | 'reserved' | 'submitted' | 'failed' | 'unknown' | 'accepted' | 'sent'
  | 'receipt' | 'confirmed' | 'duplicate' | 'unmatched' | 'invalidReceipt' | 'early' | 'readWritten'
  | 'invalidMemo' | 'invalidAck' | 'ackError' | 'audit' | 'copyError'

export interface DeliveryEvent {
  at: number
  stage: DeliveryStage
  key?: number
  memoId?: number
  member?: number
  count?: number
}

export interface DeliveryReport extends DeliverySummary {
  events: DeliveryEvent[]
  discrepancies: { side: 'local' | 'official' | 'sent'; key: number; memoId: number }[]
}

export interface MessengerDirectory {
  shortcuts?: { scope: string; favoriteKeys: number[]; recentKeys: number[] }
  delivery?: DeliverySummary
  deliveryCheckFailed?: boolean
  incomingMemoError?: string
  hasSavedPassword?: boolean
  account?: MessengerAccount
  accountActive?: boolean
  mailboxLocked?: boolean
  currentUserKey?: number
  connected: boolean
  syncing: boolean
  groups: MessengerGroup[]
  contacts: MessengerContact[]
  error: string
  updatedAt: string
}

export interface AppSnapshot {
  config: RendererConfig
  messages: Message[]
  mailChange?: { revision: number; reset: boolean; changed: string[]; removed: string[] }
  messageCounts?: MessageCounts
  events: CalendarEvent[]
  analyses: Record<number, MessageAnalysis>
  aiEventSuggestions: AiEventSuggestion[]
  directory: MessengerDirectory
  dbError?: string
  eventError?: string
}

export interface OverlaySnapshot {
  config: RendererConfig
  events: CalendarEvent[]
  eventError?: string
}

export type ConfigSecret = 'openaiApiKey' | 'googleOauthClientSecret'

export interface RendererConfig extends AppConfig {
  openaiApiKey: ''
  googleOauthClientSecret: ''
  hasOpenaiApiKey: boolean
  hasGoogleOauthClientSecret: boolean
}

export interface EventInput {
  filePath?: string
  date: string
  title: string
  description: string
  allDay: boolean
  timeText: string
  endDate?: string
  endTimeText?: string
  messageKey?: number
  messageDbId?: string
}

export type GoogleSource = 'personal' | import('./school').CalendarKind | 'task'
export interface GoogleStatus {
  sources: GoogleSource[]
  schoolScope: string
  unreadable: boolean
  configured: boolean
  connected: boolean
  email: string
  auto: boolean
  lastSync?: number
}

export interface GoogleSyncResult {
  imported: number
  pushed: number
  deleted: number
  conflicts: number
}

export interface MarkReadResult {
  marked: boolean
  alreadyRead: boolean
}

export interface MessageComposeAsset { id: string; name: string; size: number; dataUrl?: string }
export interface MessageEmoticonPack { id: string; label: string; cover: string }
export interface MessageEmoticon { id: string; label: string; dataUrl: string }

export interface SendMessageInput {
  acknowledgeMissingFiles?: boolean
  acknowledgeIncompleteRecipients?: boolean
  scheduledFor?: string
  richBody?: import('./school').RichNode
  attachmentIds?: string[]
  attachmentNames?: Record<string, string>
  recipientKeys: number[]
  ccKeys?: number[]
  title: string
  body: string
  clientSendId: string
}

export interface SendMessageResult {
  scheduledFor?: string
  sent: boolean
  memoId: number
  recipientCount: number
  sentAt: string
}

export interface RecallMessageInput {
  messageKey: number
  clientRecallId: string
}

export interface RecallMessageResult {
  recalled: boolean
  alreadyRecalled: boolean
  memoId: number
  recalledAt: string
}

export type AppEventName = 'composer-activate' | 'composer-changed' | 'composer-close-request' | 'composer-directory' | 'composer-sent' | 'data-changed' | 'directory-changed' | 'calendar-changed' | 'sync-status' | 'overlay-visibility' | 'open-inbox' | 'attachment-paths-changed' | 'mail-archives-changed'

export interface AppUpdateState {
  phase: 'development' | 'unconfigured' | 'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'installing' | 'error'
  installed: string
  version?: string
  message?: string
  progress?: number
  remindAt?: number
}

export interface CoolCalendarApi {
  drafts: import('./message-drafts').MessageDraftApi
  testNotification: (kind: NotificationExample, style: NotificationStyle) => Promise<void>
  updateNotificationTest: (kind: NotificationExample | null, style?: NotificationStyle) => Promise<void>
  updates: {
    status(): Promise<AppUpdateState>
    check(): Promise<void>
    remindLater(version: string): Promise<void>
    install(): Promise<void>
    onChange(callback: (state: AppUpdateState) => void): () => void
  }
  school: import('./school').SchoolApi
  workLinks: {
    localLinks: () => Promise<WorkLinkInput[]>
    getCollection: (scope:string) => Promise<WorkLinksCollection>
    change: (scope:string, change:WorkLinkChange) => Promise<WorkLinksCollection>
  }
  getSnapshot: () => Promise<AppSnapshot>
  getOverlaySnapshot: () => Promise<OverlaySnapshot>
  refresh: () => Promise<AppSnapshot>
  getMessagePage: (request: MessagePageRequest) => Promise<MessagePage>
  resolveMessagePreview: (scope: string, key: number, direction: MessageDirection, memoId: number) => Promise<Message>
  checkDelivery: () => Promise<DeliveryReport>
  sentCopies: (scope: string, request: SentCopyRequest) => Promise<SentCopyResult>
  getMessageArchives: (scope: string) => Promise<MessageArchiveFolder[]>
  getArchivedMailboxes: () => Promise<{id:string; label:string}[]>
  updateArchiveFolder: (scope: string, change: ArchiveFolderChange) => Promise<MessageArchiveFolder[]>
  saveMessageArchives: (scope: string, key: number, direction: MessageDirection, selection: MessageArchiveSelection) => Promise<MessageArchiveFolder[]>
  getSurveyMessages: () => Promise<Message[]>
  saveConfig: (patch: Partial<AppConfig>) => Promise<RendererConfig>
  choosePath: (kind: 'db' | 'eventDir' | 'attachmentDir' | 'credentials') => Promise<string>
  saveEvent: (input: EventInput) => Promise<CalendarEvent>
  trashEvent: (filePath: string) => Promise<boolean>
  listTrash: () => Promise<TrashedEvent[]>
  restoreEvent: (filePath: string) => Promise<CalendarEvent | null>
  deleteForever: (filePath: string) => Promise<boolean>
  setCompleted: (filePath: string, completed: boolean) => Promise<void>
  readSchoolDirectory: () => Promise<import('./cool-directory').CoolImport>
  setRecipientFavorite: (scope: string, key: number, favorite: boolean) => Promise<void>
  loginCoolMessenger: (input: MessengerLoginInput) => Promise<void>
  logoutCoolMessenger: () => Promise<void>
  downloadMessageAttachment: (messageKey: number, index: number) => Promise<string>
  downloadMessageAttachments: (messageKey: number, direction: MessageDirection, indices?: number[], destination?: 'default' | 'choose' | 'save-as') => Promise<MessageDownloadResult | null>
  getMessageAttachmentStatus: (messageKey: number, direction: MessageDirection) => Promise<{ path: string; expired: boolean }[]>
  getMessageAttachmentPaths: (messageKey: number, direction: MessageDirection) => Promise<string[]>
  markMessageRead: (messageKey: number, scope?: string) => Promise<MarkReadResult>
  chooseMessageAssets: (kind: 'image' | 'file', dropped?: File[]) => Promise<MessageComposeAsset[]>
  listMessageEmoticonPacks: () => Promise<MessageEmoticonPack[]>
  getMessageEmoticons: (pack: string) => Promise<MessageEmoticon[]>
  getRecentMessageEmoticons: (ids: string[]) => Promise<MessageEmoticon[]>
  prepareMessageEmoticon: (id: string) => Promise<MessageComposeAsset>
  discardMessageAssets: (ids: string[]) => Promise<void>
  sendMessage: (input: SendMessageInput, onProgress?: ReportUpload) => Promise<SendMessageResult>
  recallMessage: (input: RecallMessageInput) => Promise<RecallMessageResult>
  analyzeMessage: (messageKey: number) => Promise<MessageAnalysis>
  dismissAiEventSuggestion: (messageKey: number) => Promise<void>
  syncGoogle: () => Promise<GoogleSyncResult>
  googleStatus: () => Promise<GoogleStatus>
  connectGoogle: (copyLocal: boolean) => Promise<void>
  disconnectGoogle: () => Promise<void>
  googleSources: (selected: GoogleSource[], scope: string) => Promise<void>
  googleAuto: (enabled: boolean) => Promise<void>
  showOverlay: (visible: boolean) => Promise<boolean>
  showMain: () => Promise<void>
  openExternal: (target: string) => Promise<void>
  showItemInFolder: (target: string) => Promise<void>
  createSurvey: (input:SurveyDraft) => Promise<SurveyCreated>
  getSurvey: (messageKey:number,direction:MessageDirection) => Promise<SurveyView>
  replySurvey: (messageKey:number,answers:SurveyAnswer[]) => Promise<SurveyView>
  cancelSurveyReply: (messageKey:number) => Promise<SurveyView>
  surveyStatistics: (messageKey:number,direction:MessageDirection) => Promise<SurveyStatistics>
  getMessageContent: (messageKey: number, direction?: MessageDirection, archiveScope?: string) => Promise<MessageRichContent>
  previewReceivedMessage: () => Promise<Uint8Array>
  listMessagePrinters: () => Promise<{ name: string; label: string }[]>
  printReceivedMessage: (printer: string | null) => Promise<boolean>
  saveMessagePrintPdf: (title: string, pdf: Uint8Array) => Promise<boolean>
  setUiZoom: (scale: number) => void
  mailWindows: {
    prepare: (kind: 'inbox' | 'reader') => Promise<string>
    control: (id: string, action: 'focus' | 'toggle-pin' | 'show-directory' | 'hide-directory' | 'show-reader' | 'hide-reader', motion?: 'slide' | 'reveal') => Promise<boolean>
    onClosed: (callback: (id: string) => void) => () => void
  }
  windowAction: (action: 'minimize' | 'maximize' | 'close') => Promise<void>
  on: (event: AppEventName, callback: (payload: unknown) => void) => () => void
}
