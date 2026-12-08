import { DraftList } from './MessageDrafts'
import type { ComposeRequest, DraftSummary } from '../../shared/message-drafts'
import { draftExpiresAt } from '../../shared/message-drafts'
import type { SendMessageResult } from '../../shared/types'
import brandIcon from '../../../build/icon.png'
import { SurveyInbox } from './SurveyInbox'
import { SurveyComposer } from './SurveyComposer'
import { MessageSurvey } from './MessageSurvey'
import { FormattedMessageBody } from './FormattedMessageBody'
import { createMessagePrintout } from './print-message'
import { MessagePrintPreview } from './MessagePrintPreview'
import { ReceivedMessageRecipients } from './ReceivedMessageRecipients'
import { MessageAttachments } from './MessageAttachments'
import { MessageArchivePicker } from './MessageArchivePicker'
import { IMPORTANT_ARCHIVE, messageArchiveScope, type MessageArchiveFolder, type MessageArchiveSelection } from '../../shared/types'
import { WorkIcon } from './work-icons'
import { MessengerAccountModal } from './MessengerAccountModal'
import { confirmAction } from './confirmation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AiEventSuggestion, AppConfig, CalendarEvent, Message, MessageAnalysis, MessageListFilter, MessagePage, MessageReadFilter, MessengerLoginInput } from '../../shared/types'
import { AppUpdates } from './AppUpdates'
import { DirectoryPanel } from './DirectoryPanel'
import { AiEventSuggestionModal, CalendarBoard, EmptyState, EventEditor, SettingsModal, Toast, TrashModal, WindowControls } from './components'
import { dateInMonth, eventEndDate, eventTime, monthStart, occursOn, shiftMonth, shortDate, todayIso } from './date-utils'
import { ResizableMail } from './ResizableMail'
import { useAppSnapshot } from './hooks'
import { SchoolWorkspace, type HubView } from './SchoolHub'
import { tasksAsEvents, useSchool } from './school-hooks'
import { useSchoolDesktopAlerts } from './useSchoolDesktopAlerts'

type ToastState = { message: string; kind: 'success' | 'error' | 'info' }

const EMPTY_MESSAGE_PAGE: MessagePage = {
  messages: [],
  counts: { unread: 0, read: 0, sent: 0 },
  hasMore: false
}

function messageIdentity(message: Pick<Message, 'direction' | 'key'>): string {
  return `${message.direction}:${message.key}`
}

function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const merged = new Map(current.map((message) => [messageIdentity(message), message]))
  for (const message of incoming) merged.set(messageIdentity(message), message)
  return [...merged.values()].sort((a, b) => b.key - a.key)
}

function matchesMessageView(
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
    ...message.attachments.map((attachment) => attachment.name)
  ].join(' ').toLocaleLowerCase('ko').includes(normalized)
}

function userErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  return message
    .replace(/^Error invoking remote method '[^']+': Error:\s*/i, '')
    .replace(/^Error:\s*/i, '')
}

function messagePeerLabel(message: Message): string {
  if (message.direction === 'send' && message.receipts.length > 1) {
    return `${message.receipts[0]?.recipient || '받는 사람'} 외 ${message.receipts.length - 1}명`
  }
  return message.peer.replace(/;\s*$/, '') || '알 수 없음'
}

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
}

export function MainApp(): React.JSX.Element {
  const { snapshot, loading, error, refresh } = useAppSnapshot()
  const school = useSchool()
  const schoolAlerts = useSchoolDesktopAlerts(school)
  const [view, setView] = useState<HubView>('home')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const allCalendarEvents = useMemo(() => [
    ...(snapshot?.events ?? []),
    ...tasksAsEvents(school.data?.tasks ?? [], school.data?.user.id ?? '')
  ], [snapshot?.events, school.data])
  const openSchoolTask = (event: CalendarEvent): boolean => {
    if (!event.filePath.startsWith('school-task:')) return false
    setSelectedTaskId(event.filePath.slice('school-task:'.length)); setView('tasks'); return true
  }
  const [selectedDate, setSelectedDate] = useState(todayIso())
  const [month, setMonth] = useState(monthStart(todayIso()))
  const [messageSearchTerm, setMessageSearchTerm] = useState('')
  const [selectedMessageKey, setSelectedMessageKey] = useState<number | null>(null)
  const [selectedMessageDirection, setSelectedMessageDirection] = useState<Message['direction'] | null>(null)
  const [selectedEventPath, setSelectedEventPath] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [readFilter, setReadFilter] = useState<MessageReadFilter>('inbox')
  const [archiveId, setArchiveId] = useState<string | null>(null)
  const inboxBeforeArchive = useRef<{ readFilter: MessageReadFilter; messageFilter: MessageListFilter; query: string } | null>(null)
  const [archiveCatalog, setArchiveCatalog] = useState<{ scope: string; folders: MessageArchiveFolder[] } | null>(null)
  const [archivePickerOpen, setArchivePickerOpen] = useState(false)
  const [archiveRevision, setArchiveRevision] = useState(0)
  useEffect(() => window.coolcalendar.on('mail-archives-changed', () => setArchiveRevision(value => value + 1)), [])
  const localSource = snapshot?.config.messageStateDbId ?? ''
  const schoolMailboxOwner = !localSource && school.connection?.authenticated ? messageArchiveScope('school',school.connection) : ''
  const [serverMailboxes, setServerMailboxes] = useState<{owner:string; boxes:{id:string; label:string}[]} | null>(null)
  const [mailboxChoice, setMailboxChoice] = useState('')
  const availableBoxes = serverMailboxes?.owner === schoolMailboxOwner ? serverMailboxes.boxes : []
  const serverBox = availableBoxes.find(box => box.id === mailboxChoice) ?? availableBoxes[0]
  const archiveScope = messageArchiveScope(localSource || (serverBox ? 'cloud-' + serverBox.id : ''), school.connection)
  const folders = archiveCatalog?.scope === archiveScope ? archiveCatalog.folders : undefined
  const filings = useMemo(() => {
    const byMessage = new Map<string, MessageArchiveFolder[]>()
    for (const folder of folders ?? []) {
      for (const item of folder.items) {
        const id = item.ref ?? messageIdentity(item)
        const existing = byMessage.get(id)
        if (existing) existing.push(folder)
        else byMessage.set(id, [folder])
      }
    }
    return byMessage
  }, [folders])
  const [messageFilter, setMessageFilter] = useState<MessageListFilter>('all')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [messagePage, setMessagePage] = useState<MessagePage>(EMPTY_MESSAGE_PAGE)
  const [messagePageLoading, setMessagePageLoading] = useState(false)
  const [messagePageError, setMessagePageError] = useState('')
  const [messagePageReloadKey, setMessagePageReloadKey] = useState(0)
  const [newMessageCount, setNewMessageCount] = useState(0)
  const [editor, setEditor] = useState<{ event?: CalendarEvent; message?: Message; suggestion?: MessageAnalysis; date?: string } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [surveyComposeOpen, setSurveyComposeOpen] = useState(false)
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [drafts, setDrafts] = useState<DraftSummary[]>([])
  const [toast, setToast] = useState<ToastState | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [messengerLoginMode, setMessengerLoginMode] = useState<'initial' | 'manual' | null>(null)
  const [messengerLoggingOut, setMessengerLoggingOut] = useState(false)
  const [mailboxOpened, setMailboxOpened] = useState(false)
  const [recallingMessageKey, setRecallingMessageKey] = useState<number | null>(null)
  const [overlayVisible, setOverlayVisible] = useState(false)
  const [eventDetailOpen, setEventDetailOpen] = useState(false)
  const [mailDetailOpen, setMailDetailOpen] = useState(false)
  const [manualSuggestion, setManualSuggestion] = useState<AiEventSuggestion | null>(null)
  const [dismissedQueuedMessageKey, setDismissedQueuedMessageKey] = useState<number | null>(null)
  const markingRead = useRef(new Set<number>())
  const searchInput = useRef<HTMLInputElement>(null)
  const messageList = useRef<HTMLDivElement>(null)
  const lastRowIndex = useRef(0)
  const pendingNextRow = useRef<{ focus: Element; index: number; generation: number } | null>(null)
  const agendaStrip = useRef<HTMLElement>(null)
  const messageListEnd = useRef<HTMLDivElement>(null)
  const messagePageGeneration = useRef(0)
  const messagePageLoadingRef = useRef(false)
  const loadedMessageCache = useRef(new Map<string, Message>())
  const messageSourceId = useRef('')
  const archiveScopeRef = useRef('')
  const visibleMessagesRef = useRef<Message[]>([])
  const lastNotification = useRef({ message: '', at: 0 })
  const offeredMessengerLogin = useRef('')
  const schoolUser = school.data?.user
  const schoolSession = school.connection?.authenticated && schoolUser && !schoolUser.mustChangePassword
    ? `${school.connection.serverUrl}\n${schoolUser.id}` : ''
  const messengerConnected = snapshot?.directory.connected === true
  const messengerNeedsLogin = Boolean(snapshot && !messengerConnected && (!snapshot.directory.accountActive || snapshot.directory.error))

  const notify = useCallback((message: string, kind: ToastState['kind'] = 'info'): void => {
    const now = Date.now()
    if (lastNotification.current.message === message && now - lastNotification.current.at < 800) return
    lastNotification.current = { message, at: now }
    setToast({ message, kind })
  }, [])

  useEffect(() => {
    if (!schoolMailboxOwner || !mailboxOpened) return
    let active = true
    void window.coolcalendar.getArchivedMailboxes().then(boxes => {
      if (active) setServerMailboxes({owner:schoolMailboxOwner, boxes})
    }).catch(reason => { if (active) notify(userErrorMessage(reason),'error') })
    return () => { active = false }
  }, [schoolMailboxOwner, mailboxOpened, archiveRevision, messagePageReloadKey, notify])

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 180)
    return () => window.clearTimeout(timer)
  }, [query])

  useEffect(() => {
    if (!schoolSession) {
      offeredMessengerLogin.current = ''
      setMessengerLoginMode((mode) => mode === 'initial' ? null : mode)
      return
    }
    if (messengerConnected) {
      offeredMessengerLogin.current = schoolSession
      setMessengerLoginMode((mode) => mode === 'initial' ? null : mode)
    } else if (school.online && messengerNeedsLogin && offeredMessengerLogin.current !== schoolSession) {
      offeredMessengerLogin.current = schoolSession
      setMessengerLoginMode((mode) => mode ?? 'initial')
    }
  }, [schoolSession, school.online, messengerConnected, messengerNeedsLogin])

  useEffect(() => {
    if (view === 'messages') setMailboxOpened(true)
  }, [view])

  const openMailbox = useCallback((filter: MessageReadFilter, folderId: string | null = null): void => {
    if (!folderId) inboxBeforeArchive.current = null
    setArchiveId(folderId); setArchivePickerOpen(false)
    setMailboxOpened(true); setView('messages'); setReadFilter(filter); setQuery(''); setDebouncedQuery(''); setMessageFilter('all')
    setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailDetailOpen(false)
  }, [])

  function switchInboxArchive(): void {
    if (!archiveId) {
      inboxBeforeArchive.current = { readFilter, messageFilter, query }
      openMailbox('inbox', IMPORTANT_ARCHIVE)
      return
    }
    const previous = inboxBeforeArchive.current
    openMailbox(previous?.readFilter ?? 'inbox')
    if (previous) {
      setQuery(previous.query)
      setDebouncedQuery(previous.query)
      if (previous.messageFilter === 'attachment' || snapshot?.config.messageAnalysisEnabled) setMessageFilter(previous.messageFilter)
    }
  }
  useEffect(() => window.coolcalendar.on('open-inbox', sourceId => {
    if (sourceId && sourceId === messageSourceId.current) openMailbox('inbox')
  }), [openMailbox])

  useLayoutEffect(() => {
    if (!snapshot) return
    const sourceId = snapshot.config.messageStateDbId
    if (messageSourceId.current === sourceId && archiveScopeRef.current === archiveScope) return
    archiveScopeRef.current = archiveScope
    messageSourceId.current = sourceId
    inboxBeforeArchive.current = null
    setArchiveId(null)
    setArchiveCatalog(null)
    setArchivePickerOpen(false)
    loadedMessageCache.current.clear()
    visibleMessagesRef.current = []
    markingRead.current.clear()
    setMessagePage(EMPTY_MESSAGE_PAGE)
    setSelectedMessageKey(null)
    setSelectedMessageDirection(null)
    setMailDetailOpen(false)
    setDraftsOpen(false)
    setSurveyComposeOpen(false)
    setManualSuggestion(null)
    setDismissedQueuedMessageKey(null)
    setEditor((current) => current?.message ? null : current)
  }, [snapshot?.config.messageStateDbId, archiveScope])

  useEffect(() => {
    if (!archiveScope || (!mailboxOpened && !school.connection?.authenticated)) return
    let active = true
    void window.coolcalendar.getMessageArchives(archiveScope).then(folders => {
      if (active) setArchiveCatalog({ scope: archiveScope, folders })
    }).catch(reason => { if (active) notify(userErrorMessage(reason), 'error') })
    return () => { active = false }
  }, [archiveScope, archiveId, archiveRevision, mailboxOpened, messagePageReloadKey, notify])

  useEffect(() => {
    const generation = ++messagePageGeneration.current
    if (!mailboxOpened || !snapshot || (!archiveId && (!snapshot.config.dbPath || snapshot.dbError))) {
      setMessagePage(EMPTY_MESSAGE_PAGE)
      messagePageLoadingRef.current = false
      setMessagePageLoading(false)
      return
    }
    messagePageLoadingRef.current = true
    setMessagePageLoading(true)
    setMessagePageError('')
    setNewMessageCount(0)
    const recentInbox = !archiveId && readFilter === 'inbox' && messageFilter === 'all' && !debouncedQuery
      ? snapshot.messages.filter(message => message.direction === 'recv').reverse()
      : []
    setMessagePage((current) => ({ ...EMPTY_MESSAGE_PAGE, counts: snapshot.messageCounts ?? current.counts, messages: recentInbox }))
    messageList.current?.scrollTo({ top: 0 })
    void window.coolcalendar.getMessagePage({
      archive: archiveId ? { scope: archiveScope, id: archiveId } : undefined,
      readFilter,
      messageFilter,
      query: debouncedQuery,
      limit: 100
    }).then((page) => {
      if (generation !== messagePageGeneration.current) return
      for (const message of page.messages) loadedMessageCache.current.set(messageIdentity(message), message)
      setMessagePage(page)
    }).catch((reason: unknown) => {
      if (generation === messagePageGeneration.current) setMessagePageError(userErrorMessage(reason))
    }).finally(() => {
      if (generation !== messagePageGeneration.current) return
      messagePageLoadingRef.current = false
      setMessagePageLoading(false)
    })
  }, [mailboxOpened, archiveScope, archiveId, archiveId ? archiveRevision : 0, snapshot?.dbError, readFilter, messageFilter, debouncedQuery, messagePageReloadKey, messageFilter === 'schedule' || messageFilter === 'analyzed' ? snapshot?.analyses : undefined])

  const loadMoreMessages = useCallback(async (): Promise<void> => {
    if (!snapshot || messagePageLoadingRef.current || !messagePage.hasMore || !messagePage.nextBeforeKey) return
    const generation = messagePageGeneration.current
    messagePageLoadingRef.current = true
    setMessagePageLoading(true)
    setMessagePageError('')
    try {
      const page = await window.coolcalendar.getMessagePage({
        archive: archiveId ? { scope: archiveScope, id: archiveId } : undefined,
        readFilter,
        messageFilter,
        query: debouncedQuery,
        beforeKey: messagePage.nextBeforeKey,
        limit: 100
      })
      if (generation !== messagePageGeneration.current) return
      for (const message of page.messages) loadedMessageCache.current.set(messageIdentity(message), message)
      setMessagePage((current) => ({
        ...page,
        messages: archiveId ? [...current.messages, ...page.messages] : mergeMessages(current.messages, page.messages)
      }))
    } catch (reason) {
      if (generation === messagePageGeneration.current) setMessagePageError(userErrorMessage(reason))
    } finally {
      if (generation !== messagePageGeneration.current) return
      messagePageLoadingRef.current = false
      setMessagePageLoading(false)
    }
  }, [snapshot, archiveId, archiveScope, readFilter, messageFilter, debouncedQuery, messagePage.hasMore, messagePage.nextBeforeKey])

  useLayoutEffect(() => {
    const pending = pendingNextRow.current
    if (!pending || messagePageLoading) return
    pendingNextRow.current = null
    if (pending.generation !== messagePageGeneration.current || document.activeElement !== pending.focus) return
    const row = messageList.current?.querySelectorAll<HTMLButtonElement>('.message-row')[pending.index]
    row?.focus()
    row?.click()
  }, [messagePage, messagePageLoading])

  const refreshAll = useCallback(async (): Promise<void> => {
    await refresh()
    setMessagePageReloadKey((current) => current + 1)
  }, [refresh])

  const showNewestMessages = useCallback((): void => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    messageList.current?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })
    setNewMessageCount(0)
  }, [])

  useEffect(() => {
    const root = messageList.current
    const target = messageListEnd.current
    if (!root || !target || !messagePage.hasMore) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMoreMessages()
    }, { root, rootMargin: '180px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [loadMoreMessages, messagePage.hasMore])

  useEffect(() => {
    visibleMessagesRef.current = messagePage.messages
  }, [messagePage.messages])

  useEffect(() => {
    if (archiveId || !mailboxOpened || !snapshot || messagePageLoadingRef.current) return
    const incoming = [...snapshot.messages].reverse().filter((message) => (
      matchesMessageView(message, readFilter, messageFilter, debouncedQuery, snapshot.analyses)
    ))
    if (incoming.length === 0) return
    for (const message of incoming) loadedMessageCache.current.set(messageIdentity(message), message)
    const currentMessages = visibleMessagesRef.current
    const known = new Set(currentMessages.map(messageIdentity))
    const newItems = currentMessages.length > 0 ? incoming.filter((message) => !known.has(messageIdentity(message)) && message.key > currentMessages[0].key) : []
    if (newItems.length > 0 && (messageList.current?.scrollTop ?? 0) > 80) {
      setNewMessageCount((current) => current + newItems.length)
    }
    const merged = mergeMessages(currentMessages, incoming)
    visibleMessagesRef.current = merged
    setMessagePage((current) => ({ ...current, messages: merged }))
  }, [archiveId, mailboxOpened, snapshot?.messages, snapshot?.analyses, readFilter, messageFilter, debouncedQuery])



  useEffect(() => window.coolcalendar.on('sync-status', (payload) => {
    const status = payload as { running?: boolean; message?: string; error?: string }
    setSyncing(Boolean(status.running))
    if (status.error) notify(status.error, 'error')
    else if (!status.running && status.message) notify(status.message, 'success')
  }), [notify])

  useEffect(() => window.coolcalendar.on('overlay-visibility', (payload) => setOverlayVisible(Boolean(payload))), [])

  const queuedSuggestion = snapshot?.aiEventSuggestions[0]
  const visibleQueuedSuggestion = queuedSuggestion?.messageKey === dismissedQueuedMessageKey ? undefined : queuedSuggestion
  useEffect(() => {
    if (!snapshot?.config.messageAnalysisEnabled) {
      setMessageFilter(current => current === 'schedule' || current === 'analyzed' ? 'all' : current)
      setManualSuggestion(null)
    }
  }, [snapshot?.config.messageAnalysisEnabled])
  const activeSuggestion = !snapshot?.config.messageAnalysisEnabled || editor ? undefined : manualSuggestion ?? visibleQueuedSuggestion
  const suggestionMessage = activeSuggestion
    ? snapshot?.messages.find((message) => message.direction === 'recv' && message.key === activeSuggestion.messageKey)
      ?? loadedMessageCache.current.get(`recv:${activeSuggestion.messageKey}`)
    : undefined

  useEffect(() => {
    if (queuedSuggestion?.messageKey !== dismissedQueuedMessageKey) setDismissedQueuedMessageKey(null)
  }, [queuedSuggestion?.messageKey, dismissedQueuedMessageKey])

  useEffect(() => {
    if (!activeSuggestion || !suggestionMessage) return
    void window.coolcalendar.showMain()
  }, [activeSuggestion?.messageKey, activeSuggestion?.analysis.analyzedAt, suggestionMessage?.key])

  useEffect(() => {
    document.documentElement.dataset.theme = snapshot?.config.uiTheme ?? 'light'
    document.documentElement.dataset.font = snapshot?.config.uiFontFamily ?? 'coolcalendar'
    document.documentElement.dataset.density = snapshot?.config.messageDensity ?? 'comfortable'
    window.coolcalendar.setUiZoom((snapshot?.config.uiFontScale ?? 110) / 100)
  }, [snapshot?.config.uiTheme, snapshot?.config.uiFontFamily, snapshot?.config.uiFontScale, snapshot?.config.messageDensity])

  const mailboxScope = snapshot?.config.messageStateDbId || ''
  const launchComposer = useCallback((request: ComposeRequest = {}) => {
    if (mailboxScope) void window.coolcalendar.drafts.open(mailboxScope, request).then(() => setDraftsOpen(false)).catch(reason => notify(String(reason), 'error'))
  }, [mailboxScope, notify])
  useEffect(() => {
    let live = true, version = 0
    setDrafts([])
    if (!mailboxScope) return
    let expiryTimer: number | undefined
    const refresh = (): void => {
      const call = ++version
      void window.coolcalendar.drafts.list(mailboxScope).then(items => {
        if (!live || version !== call) return
        setDrafts(items)
        window.clearTimeout(expiryTimer)
        let next = Infinity
        for (const item of items) {
          const expires = draftExpiresAt(item.updated)
          if (!item.open && Number.isFinite(expires)) next = Math.min(next, expires)
        }
        if (Number.isFinite(next)) {
          const delay = next - Date.now()
          expiryTimer = window.setTimeout(refresh, delay > 0 ? Math.min(delay, 2147483647) : 60000)
        }
      }).catch(reason => { if (live) notify(String(reason), 'error') })
    }
    refresh()
    const off = window.coolcalendar.on('composer-changed', refresh)
    const offSent = window.coolcalendar.on('composer-sent', payload => {
      const { scope, result } = payload as { scope: string; result: SendMessageResult }
      if (scope === mailboxScope) notify(result.scheduledFor ? '쪽지 발송을 예약했습니다.' : '쪽지를 보냈습니다.', 'success')
    })
    return () => { live = false; window.clearTimeout(expiryTimer); off(); offSent() }
  }, [mailboxScope, notify])

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      if (document.querySelector('[role="dialog"]') || (view !== 'messages' && view !== 'calendar')) return
      const command = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (command && key === 'f' && view === 'messages') {
        event.preventDefault()
        searchInput.current?.focus()
        searchInput.current?.select()
        return
      }
      if (command && key === 'r') { event.preventDefault(); void refreshAll(); return }
      if (command && event.shiftKey && key === 'n' && snapshot?.directory.connected) {
        event.preventDefault()
        launchComposer()
        return
      }
      if (command && key === 'n' && view === 'calendar' && !isEditableTarget(event.target)) { event.preventDefault(); setEditor({}); return }
      if (event.key === 'Escape' && view === 'calendar' && eventDetailOpen) {
        setEventDetailOpen(false)
        setSelectedEventPath(null)
      }
      if (event.key === 'Escape' && view === 'messages' && mailDetailOpen) {
        setMailDetailOpen(false)
        setSelectedMessageKey(null)
        setSelectedMessageDirection(null)
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [mailDetailOpen, eventDetailOpen, launchComposer, refreshAll, snapshot?.directory.connected, view])

  const currentMailbox = messageSourceId.current === snapshot?.config.messageStateDbId && archiveScopeRef.current === archiveScope
  const messages = currentMailbox ? messagePage.messages : []

  const linkedEventsByMessage = useMemo(() => {
    const result = new Map<number, CalendarEvent>()
    if (!snapshot?.config.messageStateDbId) return result
    for (const event of snapshot.events) {
      if (event.sourceMessageKey && event.sourceMessageDbId === snapshot.config.messageStateDbId) {
        result.set(event.sourceMessageKey, event)
      }
    }
    return result
  }, [snapshot])

  const candidateMessage = currentMailbox ? (messages.find((message) => message.key === selectedMessageKey && message.direction === selectedMessageDirection)
    ?? (selectedMessageKey && selectedMessageDirection ? loadedMessageCache.current.get(`${selectedMessageDirection}:${selectedMessageKey}`) : undefined)
    ?? snapshot?.messages.find((message) => message.key === selectedMessageKey && message.direction === selectedMessageDirection)) : undefined
  const selectedEvent = snapshot?.events.find((event) => event.filePath === selectedEventPath)
  const foldersFor = (message: Message) => filings.get(message.archiveRef ?? '') ?? filings.get(messageIdentity(message))
  const filedIn = candidateMessage ? foldersFor(candidateMessage) ?? [] : []
  const selectedMessage = archiveId && folders && !filedIn.some(folder => folder.id === archiveId) ? undefined : candidateMessage
  async function saveArchiveSelection(selection: MessageArchiveSelection): Promise<void> {
    if (!selectedMessage) throw new Error('보관할 쪽지를 다시 열어 주세요.')
    const updated = await window.coolcalendar.saveMessageArchives(archiveScope, selectedMessage.key, selectedMessage.direction, selection)
    if (archiveScope !== archiveScopeRef.current) return
    setArchiveCatalog({ scope: archiveScope, folders: updated })
    if (archiveId) {
      if (!selection.folderIds.includes(archiveId)) {
        setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailDetailOpen(false)
      }
      setMessagePageReloadKey(current => current + 1)
    }
    notify(selection.folderIds.length || selection.newFolderName ? '선택한 보관함에 저장했습니다.' : '쪽지 보관을 해제했습니다.', 'success')
  }
  const selectedAnalysis = selectedMessage?.direction === 'recv' ? snapshot?.analyses[selectedMessage.key] : undefined
  const selectedLinkedEvent = selectedMessage?.direction === 'recv' ? linkedEventsByMessage.get(selectedMessage.key) : undefined
  const selectedEventSourceMessage = selectedEvent?.sourceMessageKey && selectedEvent.sourceMessageDbId === snapshot?.config.messageStateDbId
    ? snapshot?.messages.find((message) => message.direction === 'recv' && message.key === selectedEvent.sourceMessageKey)
      ?? loadedMessageCache.current.get(`recv:${selectedEvent.sourceMessageKey}`)
    : undefined
  const dayEvents = allCalendarEvents.filter((event) => occursOn(event, selectedDate))
  const { unread: unreadCount, read: readCount, sent: sentCount } = snapshot?.messageCounts ?? (currentMailbox ? messagePage.counts : EMPTY_MESSAGE_PAGE.counts)
  const selectedMessageVisible = selectedMessage ? messages.some((message) => message.key === selectedMessage.key && message.direction === selectedMessage.direction) : true

  const selectDate = (date: string): void => {
    setSelectedDate(date)
    setMonth(monthStart(date))
    setSelectedEventPath(null)
    setEventDetailOpen(false)
  }

  function navigateMessageList(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const list = event.currentTarget
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('.message-row'))
    const focus = document.activeElement
    const index = rows.findIndex(row => row === focus)
    if (!focus || (index < 0 && focus !== list)) return
    event.preventDefault()
    pendingNextRow.current = null
    const step = event.key === 'ArrowDown' ? 1 : -1
    // In the unread filter the selected row disappears as soon as it is marked read.
    const selected = index >= 0 ? index : messages.findIndex(item => item.key === selectedMessageKey && item.direction === selectedMessageDirection)
    const next = selected >= 0 ? selected + step : lastRowIndex.current + (step < 0 ? -1 : 0)
    if (rows[next]) {
      rows[next].focus()
      rows[next].click()
    } else if (next === rows.length && step > 0 && messagePage.hasMore) {
      pendingNextRow.current = { focus, index: next, generation: messagePageGeneration.current }
      void loadMoreMessages()
    }
  }

  const selectMessage = (message: Message, searchTerm = ''): void => {
    setMessageSearchTerm(searchTerm)
    loadedMessageCache.current.set(messageIdentity(message), message)
    setSelectedMessageKey(message.key)
    setSelectedMessageDirection(message.direction)
    setMailDetailOpen(true)
    if (!snapshot?.directory.connected || message.direction !== 'recv' || !message.unread || markingRead.current.has(message.key)) return
    markingRead.current.add(message.key)
    void window.coolcalendar.markMessageRead(message.key)
      .then((result) => {
        if (!result.marked) return
        const updated = { ...message, unread: false }
        loadedMessageCache.current.set(messageIdentity(updated), updated)
        setMessagePage((current) => ({
          ...current,
          messages: current.messages.map((item) => messageIdentity(item) === messageIdentity(updated) ? updated : item)
            .filter((item) => readFilter !== 'unread' || item.unread),
          counts: {
            ...current.counts,
            unread: Math.max(0, current.counts.unread - 1),
            read: current.counts.read + 1
          }
        }))
      })
      .catch((reason) => notify(reason instanceof Error ? reason.message : String(reason), 'error'))
      .finally(() => markingRead.current.delete(message.key))
  }

  const openEvent = (event: CalendarEvent): void => {
    setView('calendar')
    setSelectedDate(event.date)
    setMonth(monthStart(event.date))
    setSelectedEventPath(event.filePath)
    setEventDetailOpen(true)
  }

  const openSourceMessage = (message: Message, searchTerm = ''): void => {
    setArchiveId(null)
    setView('messages')
    setQuery('')
    setMessageFilter('all')
    setReadFilter(message.direction === 'send' ? 'sent' : 'inbox')
    selectMessage(message, searchTerm)
  }

  const analyze = async (): Promise<void> => {
    if (!selectedMessage) return
    setAnalyzing(true)
    try {
      const result = await window.coolcalendar.analyzeMessage(selectedMessage.key)
      if (result.error) notify(result.error, 'error')
      else {
        notify('메시지를 정리했습니다.', 'success')
        if (snapshot?.config.aiEventSuggestionPopup && result.shouldCreateEvent && result.dueDate) {
          setManualSuggestion({ messageKey: selectedMessage.key, analysis: result })
        }
      }
    } catch (reason) { notify(reason instanceof Error ? reason.message : String(reason), 'error') }
    finally { setAnalyzing(false) }
  }

  const dismissSuggestion = (suggestion: AiEventSuggestion): void => {
    const queuedMatch = snapshot?.aiEventSuggestions.some((item) => item.messageKey === suggestion.messageKey) ?? false
    if (manualSuggestion?.messageKey === suggestion.messageKey && manualSuggestion.analysis.analyzedAt === suggestion.analysis.analyzedAt) {
      setManualSuggestion(null)
      if (!queuedMatch) return
    }
    setDismissedQueuedMessageKey(suggestion.messageKey)
    void window.coolcalendar.dismissAiEventSuggestion(suggestion.messageKey)
      .catch((reason) => notify(userErrorMessage(reason), 'error'))
  }

  const reviewSuggestion = (suggestion: AiEventSuggestion, message: Message): void => {
    dismissSuggestion(suggestion)
    setSelectedMessageKey(message.key)
    setSelectedMessageDirection('recv')
    setEditor({ message, suggestion: suggestion.analysis })
  }

  const recallMessage = async (message: Message): Promise<void> => {
    if (message.direction !== 'send' || message.recalled || message.receipts.some((receipt) => receipt.received) || recallingMessageKey !== null) return
    if (!await confirmAction({ title: '쪽지를 회수할까요?', description: '받는 사람의 쿨메신저에서도 본문이 회수 처리됩니다.', subject: message.title || '(제목 없음)', confirmLabel: '쪽지 회수', cancelLabel: '유지하기', destructive: true })) return
    setRecallingMessageKey(message.key)
    try {
      const result = await window.coolcalendar.recallMessage({
        messageKey: message.key,
        clientRecallId: crypto.randomUUID()
      })
      const updated = { ...message, recalled: true }
      loadedMessageCache.current.set(messageIdentity(updated), updated)
      setMessagePage((current) => ({
        ...current,
        messages: current.messages.map((item) => messageIdentity(item) === messageIdentity(updated) ? updated : item)
      }))
      notify(result.alreadyRecalled ? '이미 회수를 요청한 쪽지입니다.' : '쪽지 회수를 요청했습니다.', 'success')
      await refresh()
    } catch (reason) {
      notify(userErrorMessage(reason), 'error')
    } finally {
      setRecallingMessageKey(null)
    }
  }

  const sync = async (): Promise<void> => {
    setSyncing(true)
    try {
      await window.coolcalendar.syncGoogle()
    } catch (reason) { notify(userErrorMessage(reason), 'error') }
    finally { setSyncing(false) }
  }

  const moveMonth = (amount: number): void => {
    setMonth((current) => {
      const next = shiftMonth(current, amount)
      setSelectedDate((date) => dateInMonth(next, date))
      return next
    })
    setSelectedEventPath(null)
    setEventDetailOpen(false)
  }

  const resetMessageFilters = (): void => {
    setQuery('')
    setMessageFilter('all')
    setReadFilter(readFilter === 'sent' ? 'sent' : 'inbox')
  }

  const revealSelectedMessage = (): void => {
    if (!selectedMessage) return
    setArchiveId(null)
    setQuery('')
    setMessageFilter('all')
    setReadFilter(selectedMessage.direction === 'send' ? 'sent' : selectedMessage.unread ? 'unread' : 'read')
  }

  const trashEvent = async (event: CalendarEvent): Promise<void> => {
    if (!await confirmAction({ title: '일정을 휴지통으로 이동할까요?', description: '휴지통에서 다시 복원할 수 있습니다.', subject: event.title, confirmLabel: '휴지통으로 이동', destructive: true })) return
    try { await window.coolcalendar.trashEvent(event.filePath); setSelectedEventPath(null); notify('일정을 휴지통으로 이동했습니다.', 'success') }
    catch (reason) { notify(String(reason), 'error') }
  }

  const setCompleted = async (event: CalendarEvent, completed: boolean): Promise<void> => {
    try { await window.coolcalendar.setCompleted(event.filePath, completed) }
    catch (reason) { notify(String(reason), 'error') }
  }

  const loginCoolMessenger = async (input: MessengerLoginInput): Promise<void> => {
    await window.coolcalendar.loginCoolMessenger(input)
    notify('쿨메신저에 로그인했습니다.', 'success')
  }

  const logoutCoolMessenger = async (): Promise<void> => {
    setMessengerLoggingOut(true)
    try {
      await window.coolcalendar.logoutCoolMessenger()
      notify('쿨메신저에서 로그아웃했습니다.', 'success')
    } catch (reason) {
      notify(userErrorMessage(reason), 'error')
    } finally {
      setMessengerLoggingOut(false)
    }
  }

  if (!snapshot) return <div className="startup-screen" role={error ? 'alert' : 'status'} aria-live="polite"><img className="startup-mark" src={brandIcon} alt=""/><p>{error ? userErrorMessage(error) : '교무.zip을 준비하고 있습니다…'}</p>{error && <button className="button secondary" disabled={loading} onClick={() => void refresh()}>{loading ? '다시 연결 중…' : '다시 시도'}</button>}</div>

  const composeMessage = (): void => launchComposer()
  const replyToMessage = (message: Message): void => {
    const sender = snapshot.directory.contacts.find(contact => contact.key === message.senderKey)
    launchComposer({ original: message, recipientKey: sender?.key })
  }
  const openMessengerAccount = (): void => setMessengerLoginMode('manual')
  const archiveButton = <button type="button" aria-haspopup="dialog" disabled={!folders}
    className={`button secondary message-archive-trigger${filedIn.length ? ' filed' : ''}`}
    title={filedIn.length ? filedIn.map(folder => folder.name).join(', ') : '보관함 선택'} onClick={() => setArchivePickerOpen(true)}>
    <WorkIcon name="archive" size={15}/>{filedIn.length ? '보관됨' : '보관'}
  </button>
  const messageContent = !snapshot.config.dbPath && !(archiveId && serverBox) ? <div className="work-empty">
    <h2>{serverBox ? '받은 쪽지' : '쿨메신저에 로그인하세요'}</h2>
    <p>{serverBox ? '보관한 쪽지는 바로 열 수 있습니다. 새 쪽지를 주고받으려면 쿨메신저에 로그인하세요.' : snapshot.directory.error || '로그인하면 계정의 쪽지를 확인하고 보낼 수 있습니다.'}</p>
    {serverBox && <>
      {availableBoxes.length > 1 && <select aria-label="보관한 쪽지 계정" value={serverBox.id} onChange={event => setMailboxChoice(event.target.value)}>
        {availableBoxes.map(box => <option key={box.id} value={box.id}>{box.label}</option>)}
      </select>}
      <button className="button primary mailbox-shortcut" onClick={() => openMailbox('inbox',IMPORTANT_ARCHIVE)}><WorkIcon name="archive" size={15}/>쪽지 보관함 열기</button>
    </>}
    <button className={serverBox ? 'button secondary' : 'button primary'} onClick={openMessengerAccount}>쿨메신저 로그인</button>
  </div> : <ResizableMail reading={Boolean(selectedMessage && mailDetailOpen)}>
<aside className="message-panel panel">
        <header className="panel-head">
          <h1>{archiveId ? '쪽지 보관함' : readFilter === 'sent' ? '보낸 쪽지' : '받은 쪽지'}</h1>
          <div className="mailbox-heading-actions">
            {readFilter !== 'sent' && <button type="button" className="button secondary small mailbox-shortcut" onClick={switchInboxArchive}
              title={archiveId ? '받은 쪽지로 돌아가기' : '쪽지 보관함 열기'}>
              <WorkIcon name={archiveId ? 'chevronLeft' : 'archive'} size={15}/>{archiveId ? '받은 쪽지' : '보관함'}
            </button>}
            <button className="icon-button refresh-button" disabled={loading || messagePageLoading} aria-busy={loading || messagePageLoading} onClick={() => void refreshAll()} title="새로고침"><span className={loading || messagePageLoading ? 'spinning' : ''} aria-hidden="true">↻</span></button>
          </div>
        </header>
        {!archiveId && readFilter !== 'sent' && snapshot.directory.incomingMemoError && <div className="directory-alert" role="status">{snapshot.directory.incomingMemoError}</div>}
        <label className="search-box" htmlFor="message-search"><span aria-hidden="true">⌕</span><input ref={searchInput} id="message-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="사람, 제목, 내용, 첨부 검색" /><kbd aria-label="단축키 Control F">Ctrl F</kbd></label>
        {archiveId ? <label className="mailbox-filter-row mail-folder-select">
          <WorkIcon name={archiveId === IMPORTANT_ARCHIVE ? 'star' : 'archive'} size={17}/>
          <select aria-label="쪽지 보관함 선택" value={archiveId} onChange={event => openMailbox('inbox', event.target.value)}>
            {folders?.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        </label> : readFilter !== 'sent' && <div className="mailbox-filter-row read-filter" aria-label="읽음 상태 필터">
          <button aria-pressed={readFilter === 'unread'} className={readFilter === 'unread' ? 'active' : ''} onClick={() => setReadFilter('unread')}>안 읽음 <span>{unreadCount}</span></button>
          <button aria-pressed={readFilter === 'read'} className={readFilter === 'read' ? 'active' : ''} onClick={() => setReadFilter('read')}>읽음 <span>{readCount}</span></button>
          <button aria-pressed={readFilter === 'inbox'} className={readFilter === 'inbox' ? 'active' : ''} onClick={() => setReadFilter('inbox')}>전체 <span>{unreadCount + readCount}</span></button>
        </div>}
        <div className="segmented" aria-label="메시지 종류 필터">
          <button aria-pressed={messageFilter === 'all'} className={messageFilter === 'all' ? 'active' : ''} onClick={() => setMessageFilter('all')}>전체</button>
          {!archiveId && snapshot.config.messageAnalysisEnabled && <><button aria-pressed={messageFilter === 'schedule'} disabled={readFilter === 'sent'} className={messageFilter === 'schedule' ? 'active' : ''} onClick={() => setMessageFilter('schedule')}>일정 후보</button>
          <button aria-pressed={messageFilter === 'analyzed'} disabled={readFilter === 'sent'} className={messageFilter === 'analyzed' ? 'active' : ''} onClick={() => setMessageFilter('analyzed')}>정리됨</button></>}
          <button aria-pressed={messageFilter === 'attachment'} className={messageFilter === 'attachment' ? 'active' : ''} onClick={() => setMessageFilter('attachment')}>첨부</button>
        </div>
        {!archiveId && snapshot.dbError && <div className="inline-alert"><b>DB를 읽지 못했습니다</b><span>{snapshot.dbError}</span><button onClick={() => setSettingsOpen(true)}>경로 설정</button></div>}
        {error && <div className="inline-alert error-alert" role="alert"><b>새로고침하지 못했습니다</b><span>{userErrorMessage(error)}</span><button onClick={() => void refreshAll()}>다시 시도</button></div>}
        <div className="message-list-meta"><span aria-live="polite">{messages.length.toLocaleString('ko-KR')}개 {messagePage.hasMore ? '불러옴' : '표시'}</span>{(query || messageFilter !== 'all') && <button onClick={resetMessageFilters}>필터 초기화</button>}</div>
        <div className="message-list" ref={messageList} tabIndex={-1} onKeyDown={navigateMessageList} aria-busy={messagePageLoading} onScroll={(event) => { if (event.currentTarget.scrollTop < 24 && newMessageCount > 0) setNewMessageCount(0) }}>
          {newMessageCount > 0 && <div className="new-message-notice-wrap"><button className="new-message-notice" onClick={showNewestMessages}>새 메시지 {newMessageCount}개 <span aria-hidden="true">↑</span></button></div>}
          {messages.length === 0 && messagePageLoading
            ? <div className="message-page-status"><span className="spinner" />메시지를 불러오는 중…</div>
            : messages.length === 0 ? <div className="message-empty">{archiveId && !query && messageFilter === 'all' && !messagePageError
              ? <EmptyState title="아직 보관한 쪽지가 없습니다" detail="쪽지를 열고 ‘보관’을 눌러 이 보관함에 추가하세요." />
              : <EmptyState title="표시할 메시지가 없습니다" detail={messagePageError || '검색어나 필터를 바꿔 보세요.'} />}{(query || messageFilter !== 'all') && <button className="button secondary small" onClick={resetMessageFilters}>모든 메시지 보기</button>}</div> : messages.map((message, index) => {
            const analysis = message.direction === 'recv' ? snapshot.analyses[message.key] : undefined
            const linkedEvent = message.direction === 'recv' ? linkedEventsByMessage.get(message.key) : undefined
            const rowFolders = archiveId ? undefined : foldersFor(message)
            const filingLabel = rowFolders?.length ? '보관됨 · ' + rowFolders.map(folder => folder.name).join(', ') : ''
            return <button key={`${message.direction}-${message.key}`} draggable={!message.archiveScope && message.direction === 'recv'} className={`message-row ${message.unread ? 'unread' : ''} ${message.key === selectedMessageKey && message.direction === selectedMessageDirection ? 'selected' : ''}`} onDragStart={(event) => { event.dataTransfer.setData('application/x-coolcalendar-message', String(message.key)); event.dataTransfer.effectAllowed = 'copy' }} onClick={() => {
              pendingNextRow.current = null
              lastRowIndex.current = index
              if (readFilter === 'unread') messageList.current?.focus({ preventScroll: true })
              selectMessage(message)
            }}>
              <span className="avatar">{message.direction === 'send' ? '→' : (message.peer || '?').slice(0, 1)}</span>
              <span className="message-copy">
                <span className="message-meta">
                  <b>{messagePeerLabel(message)}</b>
                  <span className="mail-row-stamp">
                    {filingLabel && <span className="mail-filing-mark" role="img" title={filingLabel} aria-label={filingLabel}>
                      <WorkIcon name={rowFolders?.some(folder => folder.id === IMPORTANT_ARCHIVE) ? 'star' : 'bookmark'} size={14}/>
                    </span>}
                    <time>{formatMessageTime(message.whenText)}</time>
                  </span>
                </span>
                <strong>{message.title || '(제목 없음)'}</strong>
                <small>{analysis?.summary || message.body || '내용 없음'}</small>
                <span className="message-badges">{message.scheduledFor && <i title={new Date(message.scheduledFor).toLocaleString('ko-KR')}>예약 발송</i>}{analysis?.hasActionItem && <i>할 일</i>}{linkedEvent ? <i className="accent">일정 등록됨</i> : analysis?.shouldCreateEvent && <i className="accent">일정 후보</i>}{message.attachments.length > 0 && <i>첨부 {message.attachments.length}</i>}</span>
              </span>
              {message.direction === 'send' && <span className={`message-direction-badge ${message.recalled ? 'recalled' : ''}`}>{message.recalled ? '회수됨' : `수신 ${message.receipts.filter((receipt) => receipt.received).length}/${message.receipts.length}`}</span>}
            </button>
          })}
          <div ref={messageListEnd} className="message-page-status" aria-live="polite">
            {messages.length > 0 && messagePageLoading && <><span className="spinner" />이전 메시지를 불러오는 중…</>}
            {!messagePageLoading && messagePageError && <button onClick={() => messages.length > 0 ? void loadMoreMessages() : setMessagePageReloadKey((current) => current + 1)}>다시 불러오기</button>}
          </div>
        </div>
      </aside>
<aside key={selectedMessage ? messageIdentity(selectedMessage) : 'empty'} className="unified-message-detail" aria-label="쪽지 내용"><button className="mail-back button secondary small" onClick={() => setMailDetailOpen(false)}>← 쪽지 목록</button>{selectedMessage && !selectedMessageVisible && <button className="detail-context-note" onClick={revealSelectedMessage}>현재 필터에 없는 쪽지입니다. 목록에서 보기</button>}{selectedMessage ? <MessageDetail searchTerm={messageSearchTerm} key={messageIdentity(selectedMessage)} archiveButton={archiveButton} analysisEnabled={snapshot.config.messageAnalysisEnabled} message={selectedMessage} analysis={selectedAnalysis} linkedEvent={selectedLinkedEvent} analyzing={analyzing} recalling={recallingMessageKey === selectedMessage.key} connected={snapshot.directory.connected} onReply={() => replyToMessage(selectedMessage)} onForward={() => launchComposer({ original: selectedMessage, forward: true })} onRecall={() => void recallMessage(selectedMessage)} onAnalyze={() => void analyze()} onReviewSuggested={() => selectedAnalysis && setManualSuggestion({ messageKey: selectedMessage.key, analysis: selectedAnalysis })} onOpenLinkedEvent={() => selectedLinkedEvent && openEvent(selectedLinkedEvent)} onSchedule={() => setEditor({ message: selectedMessage })} /> : <EmptyState title="동료의 쪽지를 열어 보세요" detail="쪽지 내용을 확인하고 답장하거나 일정으로 등록할 수 있어요." />}</aside></ResizableMail>
  const calendarContent = <div className="unified-calendar"><section className="calendar-column">
        {snapshot.eventError && <div className="calendar-inline-alert inline-alert error-alert" role="alert"><b>일정 폴더를 읽지 못했습니다</b><span>{snapshot.eventError}</span><button onClick={() => setSettingsOpen(true)}>경로 설정</button></div>}
        <CalendarBoard
          month={month} selectedDate={selectedDate} events={allCalendarEvents}
          onSelectDate={selectDate}
          onShowDay={date=>{selectDate(date);requestAnimationFrame(()=>agendaStrip.current?.scrollIntoView({block:'nearest'}))}}
          onEditEvent={(event) => { if (openSchoolTask(event)) return; setSelectedEventPath(event.filePath); setEditor({ event }) }}
          onPrev={() => moveMonth(-1)}
          onNext={() => moveMonth(1)}
          onMessageDrop={(date, messageKey) => {
            const message = loadedMessageCache.current.get(`recv:${messageKey}`)
              ?? snapshot.messages.find((item) => item.key === messageKey && item.direction === 'recv')
            if (message) { setSelectedDate(date); setMonth(monthStart(date)); setEditor({ message, date }) }
          }}
        />
        <section className="agenda-strip panel" ref={agendaStrip}>
          <header><div><span className="eyebrow">선택한 날짜</span><h3>{shortDate(selectedDate)}</h3></div><button className="button secondary small" onClick={() => setEditor({})}>＋ 일정 추가</button></header>
          <div className="agenda-list">{dayEvents.length === 0 ? <p className="agenda-empty">이 날에는 등록된 일정이 없습니다.</p> : dayEvents.map((event) => <button key={event.filePath} className={`agenda-item ${event.completed ? 'completed' : ''}`} onClick={() => { if (openSchoolTask(event)) return; setSelectedEventPath(event.filePath); setEventDetailOpen(true) }} onDoubleClick={() => { if (!openSchoolTask(event)) setEditor({ event }) }}>
            <span className={`agenda-time ${event.allDay ? 'all-day' : ''}`}>{eventTime(event)}</span><span><b>{event.title}</b><small>{event.description.split('\n').find(Boolean) || '메모 없음'}</small></span><i>›</i>
          </button>)}</div>
        </section>
      </section>{selectedEvent && eventDetailOpen && <aside className="unified-event-detail"><button className="button secondary small" onClick={() => setEventDetailOpen(false)}>상세 닫기</button><EventDetail event={selectedEvent} sourceMessage={selectedEventSourceMessage} onOpenSource={() => selectedEventSourceMessage && openSourceMessage(selectedEventSourceMessage)} onEdit={() => setEditor({ event: selectedEvent })} onTrash={() => void trashEvent(selectedEvent)} onComplete={(done) => void setCompleted(selectedEvent, done)} /></aside>}</div>

  return <div className="app-shell">
    <header className="titlebar drag-region">
      <div className="brand"><img className="brand-mark" src={brandIcon} alt=""/><b>교무.zip</b></div>
      <div className="title-actions no-drag">
        {(school.data?.capabilities?.collaboration || (localSource && !snapshot.directory.mailboxLocked)) && <button type="button" className="title-search" aria-label="통합검색" title="통합검색" onClick={() => { setView('search') }}>
          <WorkIcon name="search" size={15}/><span>통합검색</span>
        </button>}
        <AppUpdates compact />
        {view === 'calendar' && snapshot.config.googleCalendarEnabled && <button className="top-action sync-top-action" disabled={syncing} aria-busy={syncing} onClick={() => void sync()}>{syncing ? '동기화 중' : '동기화'}</button>}
        {snapshot.config.overlayEnabled && <button className={`top-action ${overlayVisible ? 'active' : ''}`} aria-pressed={overlayVisible} onClick={() => void window.coolcalendar.showOverlay(!overlayVisible)}>바탕화면</button>}
        {view === 'calendar' && <button className="top-action" onClick={() => setTrashOpen(true)}>휴지통</button>}
        <WindowControls />
      </div>
    </header>

    <SchoolWorkspace onSuccess={message => notify(message, 'success')} channelModes={schoolAlerts.preferences.channels ?? {}} onChannelMode={(id, mode) => schoolAlerts.setPreferences({ ...schoolAlerts.preferences, channels: { ...schoolAlerts.preferences.channels, [id]: mode } })} desktopAlerts={schoolAlerts.preferences.enabled} onToggleAlerts={() => schoolAlerts.setPreferences({ ...schoolAlerts.preferences, enabled: !schoolAlerts.preferences.enabled })} onSettings={() => setSettingsOpen(true)} school={school} view={view} onView={setView}
      mail={{ searchScope: snapshot.directory.mailboxLocked ? '' : localSource, connected: snapshot.directory.connected, accountId: snapshot.directory.accountActive ? snapshot.directory.account?.officeId : undefined, unread: unreadCount, sent: sentCount, filter: readFilter, archiveId, onSelect: openMailbox, onOpen: openSourceMessage, directoryContent: currentMailbox && snapshot.directory.accountActive ? <DirectoryPanel key={mailboxScope} directory={snapshot.directory} onMessage={keys => launchComposer(keys.length === 1 ? { recipientKey: keys[0] } : { recipientKeys: keys, fresh: true })}/> : <><h1>조직도</h1><div className="work-empty"><p>조직도를 보려면 쿨메신저에 로그인해 주세요.</p><button className="button primary" onClick={() => openMessengerAccount()}>쿨메신저 로그인</button></div></>, onCompose: composeMessage, onNewMessage: () => mailboxScope ? launchComposer({ fresh: true }) : openMessengerAccount(), hasComposer: drafts.some(item => item.open), draftCount: drafts.length, onDrafts: mailboxScope ? () => setDraftsOpen(true) : undefined, onConnect: openMessengerAccount, onLogout: () => void logoutCoolMessenger(), loggingOut: messengerLoggingOut }}
      messageContent={messageContent} surveyContent={<SurveyInbox key={snapshot.config.messageStateDbId} connected={snapshot.directory.connected} refreshKey={messagePageReloadKey} onCompose={()=>setSurveyComposeOpen(true)} onConnect={openMessengerAccount}/>} calendarContent={calendarContent} selectedId={selectedTaskId} onSelect={setSelectedTaskId} />

    {archivePickerOpen && selectedMessage && folders && <MessageArchivePicker key={archiveScope + messageIdentity(selectedMessage)} folders={folders}
      selectedIds={filedIn.map(folder => folder.id)} onClose={() => setArchivePickerOpen(false)} onSave={saveArchiveSelection}/>}
    {messengerLoginMode && <MessengerAccountModal hasSavedPassword={snapshot.directory.hasSavedPassword} account={snapshot.directory.account} initial={messengerLoginMode === 'initial'} onClose={() => setMessengerLoginMode(null)} onLogin={loginCoolMessenger} />}
    {editor && (currentMailbox || !editor.message) && <EventEditor event={editor.event} message={editor.message} suggestion={editor.suggestion} date={editor.date || (editor.message ? undefined : selectedDate)} onClose={() => setEditor(null)} onSaved={(event) => { setView('calendar'); setSelectedDate(event.date); setMonth(monthStart(event.date)); setSelectedEventPath(event.filePath); setEventDetailOpen(true); notify('일정을 저장했습니다.', 'success') }} />}
    {activeSuggestion && suggestionMessage && <AiEventSuggestionModal
      message={suggestionMessage}
      analysis={activeSuggestion.analysis}
      remaining={Math.max(0, (snapshot?.aiEventSuggestions.length ?? 0) - (manualSuggestion ? 0 : visibleQueuedSuggestion ? 1 : 0))}
      onClose={() => dismissSuggestion(activeSuggestion)}
      onReview={() => reviewSuggestion(activeSuggestion, suggestionMessage)}
    />}
    {currentMailbox && surveyComposeOpen && <SurveyComposer directory={snapshot.directory} onClose={()=>setSurveyComposeOpen(false)} onSent={()=>{void refreshAll();setView('surveys')}}/>}
    {currentMailbox && draftsOpen && <DraftList items={drafts} onOpen={id => launchComposer({ id })} onNew={() => launchComposer({ fresh: true })} onClose={() => setDraftsOpen(false)} onRemove={id => void window.coolcalendar.drafts.remove(mailboxScope, id).catch(reason => notify(String(reason), 'error'))}/>}
    {settingsOpen && <SettingsModal key={schoolAlerts.scope} schoolAlerts={schoolSession ? schoolAlerts.preferences : undefined} onSaveSchoolAlerts={schoolAlerts.setPreferences} config={snapshot.config} mailboxLocked={snapshot.directory.mailboxLocked} onClose={() => setSettingsOpen(false)} onSaved={(config: AppConfig) => {
      document.documentElement.dataset.theme = config.uiTheme
      document.documentElement.dataset.font = config.uiFontFamily
      document.documentElement.dataset.density = config.messageDensity
      window.coolcalendar.setUiZoom(config.uiFontScale / 100)
      void refreshAll()
    }} notify={notify} />}
    {trashOpen && <TrashModal onClose={() => setTrashOpen(false)} onChanged={() => void refresh()} notify={notify} />}
    {toast && <Toast {...toast} onClose={() => setToast(null)} />}
  </div>
}

function MessageDetail({ searchTerm, message, archiveButton, analysisEnabled, analysis, linkedEvent, analyzing, recalling, onRecall, onAnalyze, onReviewSuggested, onOpenLinkedEvent, onSchedule, connected, onReply, onForward }: {
  searchTerm: string; archiveButton: React.ReactNode
  message: Message; analysisEnabled: boolean; analysis?: MessageAnalysis; linkedEvent?: CalendarEvent; analyzing: boolean; recalling: boolean; onRecall: () => void; onAnalyze: () => void; onReviewSuggested: () => void; onOpenLinkedEvent: () => void; onSchedule: () => void; connected: boolean; onReply: () => void; onForward: () => void
}): React.JSX.Element {
  const hasReceivedRecipient = message.receipts.some((receipt) => receipt.received)
  const singleRecipient = message.direction === 'recv' && message.recipients?.length === 1 && !message.ccRecipients?.length
    ? message.recipients[0] : undefined
  const [printBody, setPrintBody] = useState<HTMLDivElement | null>(null)
  const [printout, setPrintout] = useState<HTMLElement | null>(null)
  return <div className="detail-content message-detail-content">
    <header className="message-detail-header"><div className="message-sender"><span className="avatar" aria-hidden="true">{messagePeerLabel(message).slice(0, 1)}</span><div><h2>{messagePeerLabel(message)}</h2><small className="mail-sender-meta"><span>{message.whenText}</span>{singleRecipient && <span className="mail-single-recipient">{message.whenText && <span aria-hidden="true">· </span>}받는 사람 {singleRecipient.name}</span>}</small>{message.scheduledFor && <small className="mail-schedule-time">예약 발송 · {new Date(message.scheduledFor).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}</small>}</div></div>
    <div className="mail-action-bar" role="group" aria-label="쪽지 작업">
      <div className="mail-action-group">
        {message.direction === 'recv' && <button type="button" className="button primary" disabled={!connected} title={connected ? '보낸 사람에게 답장' : '쪽지 로그인 후 답장할 수 있습니다'} onClick={onReply}><WorkIcon name="reply" size={15}/>답장</button>}
        <button type="button" className="button secondary message-forward" disabled={!connected} title={connected ? '다른 사람에게 쪽지 전달' : '쪽지 로그인 후 전달할 수 있습니다'} onClick={onForward}><WorkIcon name="forward" size={15}/>전달</button>
        {archiveButton}
      </div>
      {!linkedEvent && <button type="button" className="button secondary" onClick={onSchedule}><WorkIcon name="calendar" size={15}/>일정 등록</button>}
      <button type="button" className="button message-print" aria-haspopup="dialog" disabled={!printBody} onClick={() => printBody && setPrintout(createMessagePrintout(message, messagePeerLabel(message), printBody))}><WorkIcon name="printer" size={15}/>인쇄</button>
    </div></header>
    {printout && <MessagePrintPreview printout={printout} title={message.title || '(제목 없음)'} onClose={() => setPrintout(null)} />}
    <div className="message-reading-scroll">
      {message.direction === 'recv' && !singleRecipient && <ReceivedMessageRecipients key={`recipients:${message.key}`} recipients={message.recipients} ccRecipients={message.ccRecipients} />}
      <section className="detail-section message-detail-body"><h3>{message.title || '(제목 없음)'}</h3><FormattedMessageBody key={`${message.direction}:${message.key}`} message={message} searchTerm={searchTerm} onBodyReady={setPrintBody}/></section>
      {message.surveyId && <MessageSurvey key={`survey:${message.direction}:${message.key}`} message={message}/>}
      {(message.attachments.length > 0 || message.linkUrl) && <MessageAttachments key={`${message.direction}:${message.key}`} message={message} />}
      {analysisEnabled && !message.archiveScope && message.direction === 'recv' && <details key={`summary:${message.key}`} className={`ai-card message-summary ${analysis?.error ? 'has-error' : ''}`}>
        <summary className="message-summary-toggle"><span className="message-summary-label"><span className="summary-mark">요약</span><b>메시지 정리</b></span><span className="message-summary-meta">{analyzing ? '정리 중…' : analysis?.error ? '정리 실패' : analysis ? '요약 있음' : ''}<span className="summary-expand">펼치기</span><span className="summary-collapse">접기</span><span className="summary-chevron" aria-hidden="true">⌄</span></span></summary>
        {analysis ? <>{analysis.error ? <p className="form-error">{analysis.error}</p> : <><p>{analysis.summary || '요약 내용이 없습니다.'}</p><div className="analysis-grid"><span><small>할 일</small><b>{analysis.hasActionItem ? '있음' : '없음'}</b></span><span><small>날짜 후보</small><b>{analysis.dueDate || '없음'} {analysis.dueTime}</b></span></div>{analysis.reason && <details><summary>정리 기준</summary><p>{analysis.reason}</p></details>}</>}</> : <p>핵심 내용과 일정 후보를 간단히 정리할 수 있습니다.</p>}
        <button className="button ai-button" disabled={analyzing} onClick={onAnalyze}>{analyzing ? <><span className="spinner" /> 정리 중…</> : analysis ? '다시 정리' : '메시지 정리'}</button>
      </details>}
      {message.direction === 'send' && <MessageReceiptCard message={message} />}
      {!message.archiveScope && <footer className="detail-actions">{message.direction === 'recv' ? <>{linkedEvent ? <button className="button primary" onClick={onOpenLinkedEvent}>등록된 일정 보기</button> : <>{analysis?.shouldCreateEvent && !analysis.autoCreatedEventPath && <button className="button secondary" disabled={analyzing} onClick={onReviewSuggested}>일정 후보 확인</button>}</>}</> : <button className="button recall-button" disabled={recalling || message.recalled || hasReceivedRecipient} title={hasReceivedRecipient ? '받는 사람이 쪽지를 수신하여 회수할 수 없습니다.' : undefined} onClick={onRecall}>{message.recalled ? '회수됨' : hasReceivedRecipient ? '수신 완료 · 회수 불가' : recalling ? '회수 중…' : '쪽지 회수'}</button>}</footer>}
    </div>
  </div>
}

function MessageReceiptCard({ message }: { message: Message }): React.JSX.Element {
  const receivedCount = message.receipts.filter((receipt) => receipt.received).length
  return <section className={`sent-message-card receipt-card ${message.recalled ? 'recalled' : ''}`}>
    <header><div><b>{message.recalled ? '회수된 쪽지' : '수신 확인'}</b><span>{message.recalled ? '쿨메신저에 쪽지 회수 요청을 전송했습니다.' : `${receivedCount}명 수신 · ${message.receipts.length - receivedCount}명 미수신`}</span></div><strong>{receivedCount}/{message.receipts.length}</strong></header>
    {message.receipts.length > 0 ? <div className="receipt-table">
      <div className="receipt-table-head"><span>받는 사람</span><span>수신 날짜</span></div>
      {message.receipts.map((receipt) => <div className={`receipt-row ${receipt.received ? 'received' : ''}`} key={receipt.memberKey}>
        <span className="receipt-person" title={receipt.recipient}><i aria-label={receipt.received ? '수신함' : '미수신'}>{receipt.received ? '✓' : ''}</i><b>{receipt.recipient}</b></span>
        <time title={receipt.receivedAt}>{receipt.receivedAt ? receipt.receivedAt.replace(/\s*\([A-Za-z]{3}\)\s*$/, '') : '미수신'}</time>
      </div>)}
    </div> : <p className="receipt-empty">수신자 정보를 확인할 수 없습니다.</p>}
  </section>
}

function EventDetail({ event, sourceMessage, onOpenSource, onEdit, onTrash, onComplete }: { event: CalendarEvent; sourceMessage?: Message; onOpenSource: () => void; onEdit: () => void; onTrash: () => void; onComplete: (done: boolean) => void }): React.JSX.Element {
  return <div className="detail-content">
    <header className="event-detail-head"><span className={`event-date-badge ${event.completed ? 'done' : ''}`}><b>{Number(event.date.slice(-2))}</b><small>{new Intl.DateTimeFormat('ko-KR', { month: 'short' }).format(new Date(`${event.date}T12:00:00`))}</small></span><div><span className="eyebrow">일정</span><h2>{event.title}</h2><small>{event.date} · {eventTime(event)}</small></div></header>
    <button className={`complete-row ${event.completed ? 'completed' : ''}`} onClick={() => onComplete(!event.completed)}><span>{event.completed ? '✓' : ''}</span><div><b>{event.completed ? '완료된 일정' : '할 일로 표시'}</b></div></button>
    {event.sourceMessageKey && <section className="event-source-card"><div><small>원본 메시지</small><b>{sourceMessage ? messagePeerLabel(sourceMessage) : '현재 목록에 없음'}</b><span>{sourceMessage ? sourceMessage.title || '(제목 없음)' : '불러올 메시지 수를 늘리면 다시 찾을 수 있습니다.'}</span></div>{sourceMessage && <button className="button secondary small" onClick={onOpenSource}>메시지 보기</button>}</section>}
    <section className="detail-section"><label>메모</label><div className="message-body event-description">{event.description || '메모가 없습니다.'}</div></section>
    <section className="event-meta"><span><small>시작</small><b>{event.date} {eventTime(event)}</b></span>{event.endDate && <span><small>종료</small><b>{eventEndDate(event)} {!event.allDay && event.endTimeText}</b></span>}</section>
    <footer className="detail-actions"><button className="button primary" onClick={onEdit}>일정 편집</button><button className="button danger" onClick={onTrash}>휴지통으로 이동</button></footer>
  </div>
}

function formatMessageTime(value: string): string {
  const match = value.match(/(\d{2}:\d{2})/)
  return match?.[1] || value.slice(-8) || ''
}
