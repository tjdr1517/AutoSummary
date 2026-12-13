import { DeliveryDiagnostics } from './DeliveryDiagnostics'
import { SentCopies } from './SentCopies'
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
import { MessageArchivePicker, ArchiveManager, FolderMark } from './MessageArchivePicker'
import { IMPORTANT_ARCHIVE, messageArchiveScope, type MessageArchiveFolder, type MessageArchiveSelection } from '../../shared/types'
import { WorkIcon } from './work-icons'
import { MessengerAccountModal } from './MessengerAccountModal'
import { confirmAction } from './confirmation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AiEventSuggestion, AppConfig, CalendarEvent, Message, MessageAnalysis, MessageListFilter, MessagePage, MessageReadFilter, MessengerLoginInput } from '../../shared/types'
import { AppUpdates } from './AppUpdates'
import { DirectoryPanel } from './DirectoryPanel'
import { AiEventSuggestionModal, CalendarBoard, EventEditor, SettingsModal, Toast, TrashModal, WindowControls } from './components'
import { dateInMonth, eventEndDate, eventTime, monthStart, occursOn, shiftMonth, shortDate, todayIso } from './date-utils'
import { ResizableMail } from './ResizableMail'
import { MessageListRow } from './MessageListRow'
import { searchTermPattern } from './mail-search-highlight'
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
  const today = todayIso()
  const [selectedDate, setSelectedDate] = useState(today)
  const [month, setMonth] = useState(monthStart(today))
  const [messageSearchTerm, setMessageSearchTerm] = useState('')
  const [selectedMessageKey, setSelectedMessageKey] = useState<number | null>(null)
  const [selectedMessageDirection, setSelectedMessageDirection] = useState<Message['direction'] | null>(null)
  const [selectedEventPath, setSelectedEventPath] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [readFilter, setReadFilter] = useState<MessageReadFilter>('inbox')
  const [archiveId, setArchiveId] = useState<string | null>(null)
  const inboxBeforeArchive = useRef<{ readFilter: MessageReadFilter; messageFilter: MessageListFilter; query: string } | null>(null)
  const [archiveCatalog, setArchiveCatalog] = useState<{ scope: string; folders: MessageArchiveFolder[] } | null>(null)
  const [managingFolders, setManagingFolders] = useState(false)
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
  const searchTerm = debouncedQuery.trim()
  const listPattern = useMemo(() => searchTerm ? searchTermPattern(searchTerm) : undefined, [searchTerm])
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
  const [mailMode, setMailMode] = useState<'list' | 'reading' | 'wide'>('list')
  const [manualSuggestion, setManualSuggestion] = useState<AiEventSuggestion | null>(null)
  const [dismissedQueuedMessageKey, setDismissedQueuedMessageKey] = useState<number | null>(null)
  const markingRead = useRef(new Set<number>())
  const searchInput = useRef<HTMLInputElement>(null)
  const messageList = useRef<HTMLDivElement>(null)
  const selectedPageGeneration = useRef(-1)
  const readerFocus = useRef<HTMLButtonElement | 'previous' | 'next' | null>(null)
  const pendingNextRow = useRef<{ focus: Element; index: number; generation: number } | null>(null)
  const agendaStrip = useRef<HTMLElement>(null)
  const messageListEnd = useRef<HTMLDivElement>(null)
  const messagePageGeneration = useRef(0)
  const messagePageLoadingRef = useRef(false)
  const messagesAtPageRequest = useRef<Message[] | undefined>(undefined)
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
    setManagingFolders(false)
    setArchiveId(folderId); setArchivePickerOpen(false)
    setMailboxOpened(true); setView('messages'); setReadFilter(filter); setQuery(''); setDebouncedQuery(''); setMessageFilter('all')
    setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailMode('list')
  }, [])

  function switchInboxArchive(): void {
    if (!archiveId) {
      inboxBeforeArchive.current = { readFilter, messageFilter, query }
      openMailbox('inbox', folders?.[0]?.id ?? IMPORTANT_ARCHIVE)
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
    if (sourceId && sourceId === messageSourceId.current) {
      openMailbox('inbox')
      setMessagePageReloadKey(current => current + 1)
    }
  }), [openMailbox])

  useLayoutEffect(() => {
    if (!snapshot) return
    const sourceId = snapshot.config.messageStateDbId
    if (messageSourceId.current === sourceId && archiveScopeRef.current === archiveScope) return
    setManagingFolders(false)
    archiveScopeRef.current = archiveScope
    messageSourceId.current = sourceId
    inboxBeforeArchive.current = null
    setArchiveId(null)
    setArchiveCatalog(null)
    setArchivePickerOpen(false)
    loadedMessageCache.current.clear()
    visibleMessagesRef.current = []
    markingRead.current = new Set()
    setMessagePage(EMPTY_MESSAGE_PAGE)
    setSelectedMessageKey(null)
    setSelectedMessageDirection(null)
    setMailMode('list')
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
      if (active) {
        setArchiveCatalog({ scope: archiveScope, folders })
        if (archiveId && !folders.some(folder => folder.id === archiveId)) openMailbox('inbox', folders?.[0]?.id ?? IMPORTANT_ARCHIVE)
      }
    }).catch(reason => { if (active) notify(userErrorMessage(reason), 'error') })
    return () => { active = false }
  }, [archiveScope, archiveId, archiveRevision, mailboxOpened, messagePageReloadKey, notify])

  useEffect(() => {
    const generation = ++messagePageGeneration.current
    if (!mailboxOpened || !snapshot || (!archiveId && !snapshot.config.dbPath)) {
      setMessagePage(EMPTY_MESSAGE_PAGE)
      messagePageLoadingRef.current = false
      setMessagePageLoading(false)
      return
    }
    messagesAtPageRequest.current = snapshot.messages
    messagePageLoadingRef.current = true
    setMessagePageLoading(true)
    setMessagePageError('')
    setNewMessageCount(0)
    const recentInbox = !archiveId
      ? snapshot.messages.filter(message => matchesMessageView(message, readFilter, messageFilter, debouncedQuery, snapshot.analyses)).reverse()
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
    messagesAtPageRequest.current = snapshot.messages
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
    // Replay arrivals during the query, without overwriting a newer page with
    // the snapshot that was already available when the query started.
    if (messagesAtPageRequest.current === snapshot.messages) return
    messagesAtPageRequest.current = undefined
    const incoming = [...snapshot.messages].reverse().filter((message) => (
      matchesMessageView(message, readFilter, messageFilter, debouncedQuery, snapshot.analyses)
    ))
    // A read in Gentoo can remove the last item from the unread view. Update
    // known rows even when no recent row still matches the active filter.
    // Search also matches raw DB fields (including attachment paths). A
    // shortened preview alone cannot invalidate a result from that query.
    const changedFilter = new Set(snapshot.messages.filter(message => message.direction === 'recv' && (
      (readFilter === 'unread' && !message.unread) || (readFilter === 'read' && message.unread)
    )).map(messageIdentity))
    for (const message of snapshot.messages) loadedMessageCache.current.set(messageIdentity(message), message)
    const currentMessages = visibleMessagesRef.current
    const known = new Set(currentMessages.map(messageIdentity))
    const newItems = currentMessages.length > 0 ? incoming.filter((message) => !known.has(messageIdentity(message)) && message.key > currentMessages[0].key) : []
    if (newItems.length > 0 && (messageList.current?.scrollTop ?? 0) > 80) {
      setNewMessageCount((current) => current + newItems.length)
    }
    const merged = mergeMessages(currentMessages.filter(message => !changedFilter.has(messageIdentity(message))), incoming)
    visibleMessagesRef.current = merged
    setMessagePage((current) => ({ ...current, messages: merged }))
  }, [archiveId, mailboxOpened, messagePageLoading, snapshot?.messages, snapshot?.analyses, readFilter, messageFilter, debouncedQuery])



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
      if (scope === mailboxScope) notify(result.scheduledFor ? '쪽지 발송을 예약했습니다.' : '쿨메신저 서버가 쪽지를 접수했습니다.', 'success')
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
        if (window.matchMedia('(max-width: 800px)').matches) setMailMode('list')
        else if (mailMode === 'wide') setMailMode('reading')
        requestAnimationFrame(() => {
          searchInput.current?.focus()
          searchInput.current?.select()
        })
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
      if (event.key === 'Escape' && view === 'messages' && mailMode !== 'list') {
        if (document.querySelector(':popover-open')) return
        if (mailMode === 'wide' && !window.matchMedia('(max-width: 800px)').matches) {
          setMailMode('reading')
          return
        }
        backToList()
      }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [mailMode, eventDetailOpen, launchComposer, refreshAll, snapshot?.directory.connected, view])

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
        setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailMode('list')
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
  const selectedIndex = selectedMessage ? messages.findIndex(item => messageIdentity(item) === messageIdentity(selectedMessage)) : -1
  // An unread item can disappear while its body is still open.
  const removedUnread = selectedIndex < 0 && readFilter === 'unread' && selectedMessage && selectedPageGeneration.current === messagePageGeneration.current
  // The inbox is sorted by descending key. New arrivals can shift the old row's index.
  const nextUnread = removedUnread ? messages.findIndex(item => item.key < selectedMessage.key) : -1
  const unreadSlot = removedUnread && nextUnread < 0 ? messages.length : nextUnread
  const previousIndex = (removedUnread ? unreadSlot : selectedIndex) - 1
  const nextIndex = selectedIndex >= 0 ? selectedIndex + 1 : unreadSlot

  useEffect(() => {
    // In full-screen reading the list's intersection observer cannot request the next page.
    if (view === 'messages' && mailMode !== 'list' && nextIndex >= messages.length && messagePage.hasMore && !messagePageLoading && !messagePageError) {
      void loadMoreMessages()
    }
  }, [view, mailMode, nextIndex, messages.length, messagePage.hasMore, messagePageLoading, messagePageError, loadMoreMessages])

  function backToList(): void {
    readerFocus.current = messageList.current?.querySelector<HTMLButtonElement>('.message-row.selected, .message-row:focus') ?? null
    setMailMode('list')
    setSelectedMessageKey(null)
    setSelectedMessageDirection(null)
  }

  useLayoutEffect(() => {
    const list = messageList.current
    if (!list || view !== 'messages') return
    const focus = readerFocus.current
    readerFocus.current = null
    const row = focus instanceof HTMLButtonElement ? focus : list.querySelector<HTMLButtonElement>('.message-row.selected')
    if (list.clientWidth) row?.scrollIntoView({ block: 'nearest' })
    if (focus instanceof HTMLButtonElement) focus.focus({ preventScroll: true })
    else if (focus) {
      const toolbar = list.closest('.unified-mail')?.querySelector('.message-detail-header')
      const button = toolbar?.querySelector<HTMLButtonElement>('.mail-' + focus + ':enabled') ?? toolbar?.querySelector<HTMLButtonElement>('.mail-paging button:enabled')
      button?.focus({ preventScroll: true })
    }
  }, [mailMode, selectedMessageKey, selectedMessageDirection, view])

  function openAdjacent(index: number, direction: 'previous' | 'next'): void {
    readerFocus.current = direction
    selectMessage(messages[index], '', mailMode === 'wide' ? 'wide' : 'reading')
  }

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
    const next = index >= 0 ? index + step : step > 0 ? nextIndex : previousIndex
    if (rows[next]) {
      rows[next].focus()
      rows[next].click()
    } else if (next === rows.length && step > 0 && messagePage.hasMore) {
      pendingNextRow.current = { focus, index: next, generation: messagePageGeneration.current }
      void loadMoreMessages()
    }
  }

  const selectMessage = (message: Message, searchTerm = '', mode: 'wide' | 'reading' = 'reading'): void => {
    selectedPageGeneration.current = messagePageGeneration.current
    setMessageSearchTerm(searchTerm)
    loadedMessageCache.current.set(messageIdentity(message), message)
    setSelectedMessageKey(message.key)
    setSelectedMessageDirection(message.direction)
    setMailMode(mode)
    if (!snapshot?.directory.connected || message.direction !== 'recv' || !message.unread || markingRead.current.has(message.key)) return
    const pendingReads = markingRead.current
    const generation = messagePageGeneration.current
    pendingReads.add(message.key)
    void window.coolcalendar.markMessageRead(message.key)
      .then((result) => {
        // An earlier unread-only filter must not remove rows from a newly
        // opened inbox, archive, or another account with the same local keys.
        if (!result.marked || pendingReads !== markingRead.current || generation !== messagePageGeneration.current) return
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
      .finally(() => pendingReads.delete(message.key))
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

  const clearMessageQuery = (): void => {
    setQuery('')
    setDebouncedQuery('')
    searchInput.current?.focus()
  }

  const resetMessageFilters = (): void => {
    clearMessageQuery()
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
    <WorkIcon name="archive" size={16}/><span>{filedIn.length ? '보관됨' : '보관'}</span>
  </button>
  const filtering = Boolean(searchTerm || messageFilter !== 'all')
  const emptyUnread = !archiveId && readFilter === 'unread' && !unreadCount && !filtering && !snapshot.dbError
  const messageContent = !snapshot.config.dbPath && !(archiveId && serverBox) ? <div className="work-empty">
    <h2>{serverBox ? '받은 쪽지' : '쿨메신저에 로그인하세요'}</h2>
    <p>{serverBox ? '보관한 쪽지는 바로 열 수 있습니다. 새 쪽지를 주고받으려면 쿨메신저에 로그인하세요.' : snapshot.directory.error || '로그인하면 계정의 쪽지를 확인하고 보낼 수 있습니다.'}</p>
    {serverBox && <>
      {availableBoxes.length > 1 && <select aria-label="보관한 쪽지 계정" value={serverBox.id} onChange={event => setMailboxChoice(event.target.value)}>
        {availableBoxes.map(box => <option key={box.id} value={box.id}>{box.label}</option>)}
      </select>}
      <button className="button primary mailbox-shortcut" onClick={() => openMailbox('inbox', folders?.[0]?.id ?? IMPORTANT_ARCHIVE)}><WorkIcon name="archive" size={15}/>쪽지 보관함 열기</button>
    </>}
    <button className={serverBox ? 'button secondary' : 'button primary'} onClick={openMessengerAccount}>쿨메신저 로그인</button>
  </div> : <ResizableMail mode={selectedMessage ? mailMode : 'list'}>
      <aside className="message-panel panel" aria-label="쪽지 목록">
        <header className="panel-head">
          <h1>{archiveId ? '쪽지 보관함' : readFilter === 'sent' ? '보낸 쪽지' : '받은 쪽지'}</h1>
          <div className="mailbox-heading-actions">
            {!archiveId && readFilter === 'sent' && snapshot.directory.accountActive && mailboxScope &&
              <SentCopies key={'copies-' + mailboxScope} scope={mailboxScope}/>}
            {readFilter !== 'sent' && <button type="button" className="button secondary small mailbox-shortcut" onClick={switchInboxArchive}
              title={archiveId ? '받은 쪽지로 돌아가기' : '쪽지 보관함 열기'}>
              <WorkIcon name={archiveId ? 'chevronLeft' : 'archive'} size={15}/>{archiveId ? '받은 쪽지' : '보관함'}
            </button>}
            <button className="icon-button refresh-button" disabled={loading || messagePageLoading} aria-busy={loading || messagePageLoading} onClick={() => void refreshAll()} title="새로고침" aria-label="쪽지 새로고침"><span className={loading || messagePageLoading ? 'spinning' : ''}><WorkIcon name="refresh" size={17}/></span></button>
          </div>
        </header>
        {!archiveId && readFilter !== 'sent' && snapshot.directory.incomingMemoError && <div className="directory-alert" role="status">{snapshot.directory.incomingMemoError}</div>}
        <div className="search-box" role="search">
          <WorkIcon name="search" size={17}/>
          <input ref={searchInput} id="message-search" aria-label="쪽지 검색" aria-keyshortcuts="Control+f"
            value={query} placeholder="사람, 제목, 내용, 첨부파일 검색"
            onChange={event => { setQuery(event.target.value); setMessageSearchTerm('') }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Escape' && query) {
                event.stopPropagation()
                clearMessageQuery()
              } else if (event.key === 'ArrowDown' && query === debouncedQuery) {
                event.preventDefault()
                messageList.current?.querySelector<HTMLButtonElement>('.message-row')?.focus()
              }
            }}/>
          {query ? <button type="button" aria-label="검색어 지우기" title="검색어 지우기 (Esc)" onClick={clearMessageQuery}><WorkIcon name="close" size={16}/></button>
            : <kbd aria-hidden="true">Ctrl F</kbd>}
        </div>
        <div className="mailbox-filter-row">
          {archiveId ? <div className="mail-folder-select">
            <FolderMark folder={folders?.find(folder => folder.id === archiveId)}/>
            <select aria-label="쪽지 보관함 선택" value={archiveId} onChange={event => openMailbox('inbox', event.target.value)}>
              {folders?.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
            {school.connection?.authenticated && folders && <button type="button" className="icon-button" title="보관함 관리" aria-label="보관함 관리" onClick={() => setManagingFolders(true)}><WorkIcon name="settings" size={17}/></button>}
          </div> : readFilter === 'sent' ? <span>전체 {sentCount.toLocaleString('ko-KR')}개</span> :
            <div className="read-filter" role="group" aria-label="읽음 상태" data-large={unreadCount + readCount >= 1000}>
              <button value="inbox" aria-pressed={readFilter === 'inbox'} onClick={() => setReadFilter('inbox')}>전체 <span>{(unreadCount + readCount).toLocaleString('ko-KR')}</span></button>
              <button value="unread" aria-pressed={readFilter === 'unread'} onClick={() => setReadFilter('unread')}>안 읽음 <span>{unreadCount.toLocaleString('ko-KR')}</span></button>
              <button value="read" aria-pressed={readFilter === 'read'} onClick={() => setReadFilter('read')}>읽음 <span>{readCount.toLocaleString('ko-KR')}</span></button>
            </div>}
          {!archiveId && readFilter !== 'sent' && snapshot.config.messageAnalysisEnabled
            ? <select className="mail-type-filter" aria-label="쪽지 종류" value={messageFilter} onChange={event => setMessageFilter(event.target.value as MessageListFilter)}>
                <option value="all">모든 종류</option>
                <option value="attachment">첨부파일</option>
                <option value="schedule">일정 후보</option>
                <option value="analyzed">정리됨</option>
              </select>
            : <button className="mail-type-filter" aria-pressed={messageFilter === 'attachment'} title="첨부파일이 있는 쪽지만 보기"
                onClick={() => setMessageFilter(messageFilter === 'attachment' ? 'all' : 'attachment')}><WorkIcon name="paperclip" size={15}/>첨부</button>}
        </div>
        {!archiveId && snapshot.dbError && <div className="inline-alert"><b>DB를 읽지 못했습니다</b><span>{snapshot.dbError}</span><button onClick={() => setSettingsOpen(true)}>경로 설정</button></div>}
        {error && <div className="inline-alert error-alert" role="alert"><b>새로고침하지 못했습니다</b><span>{userErrorMessage(error)}</span><button onClick={() => void refreshAll()}>다시 시도</button></div>}
        {filtering && <div className="message-list-meta">
          <span role="status">{messagePageLoading && !messages.length ? '불러오는 중…' :
            `${searchTerm ? '검색 결과' : '필터 결과'} ${messages.length.toLocaleString('ko-KR')}개${messagePage.hasMore ? ' 이상' : ''}`}</span>
          <button onClick={resetMessageFilters}>전체 보기</button>
        </div>}
        <div className="message-list" ref={messageList} tabIndex={-1} onKeyDown={navigateMessageList} aria-busy={messagePageLoading} onScroll={(event) => { if (event.currentTarget.scrollTop < 24 && newMessageCount > 0) setNewMessageCount(0) }}>
          {newMessageCount > 0 && <div className="new-message-notice-wrap"><button className="new-message-notice" onClick={showNewestMessages}>새 메시지 {newMessageCount}개 <span aria-hidden="true">↑</span></button></div>}
          {messages.length === 0 && messagePageLoading
            ? <div className="message-page-status"><span className="spinner" />메시지를 불러오는 중…</div>
            : messages.length === 0 ? <div className="message-empty" role="status">
                {messagePageError ? <p>{messagePageError}</p>
                  : filtering ? <>
                    <WorkIcon name={searchTerm ? 'search' : messageFilter === 'attachment' ? 'paperclip' : 'inbox'} size={24}/>
                    <b>{searchTerm ? '검색 결과가 없습니다' : '조건에 맞는 쪽지가 없습니다'}</b>
                    <p>검색어나 필터를 바꿔 보세요.</p>
                  </> : archiveId ? <>
                    <WorkIcon name="archive" size={24}/>
                    <b>아직 보관한 쪽지가 없습니다</b>
                    <p>쪽지에서 ‘보관’을 눌러 추가하세요.</p>
                  </> : emptyUnread ? <>
                    <WorkIcon name="inbox" size={24}/>
                    <b>안 읽은 쪽지가 없습니다</b>
                    <button className="button secondary small" onClick={() => setReadFilter('inbox')}>받은 쪽지 전체 보기</button>
                  </> : <b>표시할 쪽지가 없습니다</b>}
              </div>
            : messages.map(message => <MessageListRow key={messageIdentity(message)}
                message={message} peer={messagePeerLabel(message)} today={today} pattern={listPattern}
                selected={message.key === selectedMessageKey && message.direction === selectedMessageDirection}
                analysis={message.direction === 'recv' ? snapshot.analyses[message.key] : undefined}
                linked={message.direction === 'recv' && linkedEventsByMessage.has(message.key)}
                folders={archiveId ? undefined : foldersFor(message)}
                onSelect={() => {
                  pendingNextRow.current = null
                  if (readFilter === 'unread') messageList.current?.focus({ preventScroll: true })
                  selectMessage(message)
                }}/>)}
          <div ref={messageListEnd} className="message-page-status" aria-live="polite">
            {messages.length > 0 && messagePageLoading && <><span className="spinner" />이전 메시지를 불러오는 중…</>}
            {!messagePageLoading && messagePageError && <button onClick={() => messagePage.hasMore && messagePage.nextBeforeKey ? void loadMoreMessages() : setMessagePageReloadKey((current) => current + 1)}>다시 불러오기</button>}
          </div>
        </div>
      </aside>
      <aside key={selectedMessage ? messageIdentity(selectedMessage) : 'empty'} className="unified-message-detail" aria-label="쪽지 내용">
        {selectedMessage ? <MessageDetail searchTerm={searchTerm || messageSearchTerm} key={messageIdentity(selectedMessage)}
          wide={mailMode === 'wide'} onToggleWidth={() => setMailMode(mode => mode === 'wide' ? 'reading' : 'wide')}
          onBack={backToList} onReveal={selectedIndex < 0 ? revealSelectedMessage : undefined}
          onPrevious={messages[previousIndex] ? () => openAdjacent(previousIndex, 'previous') : undefined}
          onNext={messages[nextIndex] ? () => openAdjacent(nextIndex, 'next') : undefined}
          archiveButton={archiveButton} analysisEnabled={snapshot.config.messageAnalysisEnabled} message={selectedMessage}
          analysis={selectedAnalysis} linkedEvent={selectedLinkedEvent} analyzing={analyzing} recalling={recallingMessageKey === selectedMessage.key}
          connected={snapshot.directory.connected} onReply={() => replyToMessage(selectedMessage)} canResend={Boolean(mailboxScope)}
          onResend={() => launchComposer({ original: selectedMessage, resend: true, fresh: true })}
          onForward={() => launchComposer({ original: selectedMessage, forward: true })}
          onRecall={() => void recallMessage(selectedMessage)} onAnalyze={() => void analyze()}
          onReviewSuggested={() => selectedAnalysis && setManualSuggestion({ messageKey: selectedMessage.key, analysis: selectedAnalysis })}
          onOpenLinkedEvent={() => selectedLinkedEvent && openEvent(selectedLinkedEvent)} onSchedule={() => setEditor({ message: selectedMessage })} />
          : <div className="mail-reading-empty"><WorkIcon name="mail" size={32}/><p>목록에서 쪽지를 선택하세요.</p></div>}
      </aside>
    </ResizableMail>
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

    {managingFolders && folders && <ArchiveManager initialId={archiveId} key={archiveScope} folders={folders} onClose={() => setManagingFolders(false)} onUpdate={async change => {
      const updated = await window.coolcalendar.updateArchiveFolder(archiveScope, change)
      if (archiveScope !== archiveScopeRef.current) return updated
      setArchiveCatalog({ scope: archiveScope, folders: updated })
      setArchiveRevision(value => value + 1)
      if (change.action === 'delete' && archiveId === change.id) {
        setArchiveId(updated[0].id)
        setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailMode('list')
      }
      return updated
    }}/>}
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
    {settingsOpen && <SettingsModal key={schoolAlerts.scope} schoolAlerts={schoolSession ? schoolAlerts.preferences : undefined} onSaveSchoolAlerts={schoolAlerts.setPreferences} config={snapshot.config} mailboxLocked={snapshot.directory.mailboxLocked}
      deliveryDiagnostics={snapshot.directory.accountActive && <DeliveryDiagnostics key={mailboxScope} directory={snapshot.directory}/>}
      onClose={() => setSettingsOpen(false)} onSaved={(config: AppConfig) => {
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

function MessageDetail({ wide, onToggleWidth, onBack, onPrevious, onNext, onReveal, searchTerm, message, archiveButton, analysisEnabled, analysis, linkedEvent, analyzing, recalling, onRecall, onAnalyze, onReviewSuggested, onOpenLinkedEvent, onSchedule, connected, onReply, onForward, onResend, canResend }: {
  onPrevious?: () => void; onNext?: () => void
  wide: boolean; onToggleWidth: () => void; onBack: () => void; onReveal?: () => void
  searchTerm: string; archiveButton: React.ReactNode
  message: Message; analysisEnabled: boolean; analysis?: MessageAnalysis; linkedEvent?: CalendarEvent; analyzing: boolean; recalling: boolean; onRecall: () => void; onAnalyze: () => void; onReviewSuggested: () => void; onOpenLinkedEvent: () => void; onSchedule: () => void; connected: boolean; onReply: () => void; onForward: () => void; onResend: () => void; canResend: boolean
}): React.JSX.Element {
  const hasReceivedRecipient = message.receipts.some((receipt) => receipt.received)
  const singleRecipient = message.direction === 'recv' && message.recipients?.length === 1 && !message.ccRecipients?.length
    ? message.recipients[0] : undefined
  const [printBody, setPrintBody] = useState<HTMLDivElement | null>(null)
  const [printout, setPrintout] = useState<HTMLElement | null>(null)
  const files = useRef<HTMLDetailsElement>(null)
  const received = message.direction === 'recv'
  const peer = messagePeerLabel(message)
  const expandLabel = wide ? '목록과 함께 보기 (Esc)' : '넓게 보기'
  const timestamp = message.whenText.replace(/^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}:\d{2})(?::\d{2})?/, '$1.$2.$3  $4')

  function showFiles(): void {
    if (!files.current) return
    files.current.open = true
    files.current.querySelector('summary')?.focus({ preventScroll: true })
    files.current.scrollIntoView({ block: 'nearest' })
  }

  return <div className="detail-content message-detail-content">
    <header className="message-detail-header">
      <button type="button" className="mail-back" aria-label="쪽지 목록" title="쪽지 목록" onClick={onBack}><WorkIcon name="chevronLeft" size={19}/></button>
      <div className="mail-action-bar" role="group" aria-label="쪽지 작업">
        <div className="mail-action-group">
          {received
            ? <button type="button" className="button primary" disabled={!connected} title={connected ? '보낸 사람에게 답장' : '쪽지 로그인 후 답장할 수 있습니다'} onClick={onReply}><WorkIcon name="reply" size={16}/>답장</button>
            : <button type="button" className="button primary message-resend" disabled={!canResend} title="기존 받는 사람과 내용으로 새 쪽지 작성" onClick={onResend}><WorkIcon name="send" size={16}/>재전송</button>}
          <button type="button" className="button secondary message-forward" disabled={!connected} title={connected ? '다른 사람에게 쪽지 전달' : '쪽지 로그인 후 전달할 수 있습니다'} onClick={onForward}><WorkIcon name="forward" size={16}/><span>전달</span></button>
          {archiveButton}
        </div>
        {linkedEvent
          ? <button type="button" className="button secondary" title="등록된 일정 보기" onClick={onOpenLinkedEvent}><WorkIcon name="calendar" size={16}/><span>일정 보기</span></button>
          : <button type="button" className="button secondary" title="일정 등록" onClick={onSchedule}><WorkIcon name="calendar" size={16}/><span>일정 등록</span></button>}
        <button type="button" className="button message-print" title="인쇄" aria-haspopup="dialog" disabled={!printBody}
          onClick={() => printBody && setPrintout(createMessagePrintout(message, peer, printBody))}><WorkIcon name="printer" size={16}/><span>인쇄</span></button>
      </div>
      <div className="mail-paging" role="group" aria-label="쪽지 이동">
        <button type="button" className="mail-previous" title="이전 쪽지" aria-label="이전 쪽지" disabled={!onPrevious} onClick={onPrevious}><WorkIcon name="chevronUp" size={18}/></button>
        <button type="button" className="mail-next" title="다음 쪽지" aria-label="다음 쪽지" disabled={!onNext} onClick={onNext}><WorkIcon name="chevronDown" size={18}/></button>
      </div>
      <button type="button" className="mail-expand" aria-label={expandLabel} title={expandLabel} onClick={onToggleWidth}>
        <WorkIcon name={wide ? 'shrink' : 'expand'} size={16}/>
      </button>
    </header>
    {printout && <MessagePrintPreview printout={printout} title={message.title || '(제목 없음)'} onClose={() => setPrintout(null)} />}
    <div className="message-reading-scroll" tabIndex={0} role="region" aria-label="쪽지 본문과 첨부파일">
      {onReveal && <button className="detail-context-note" onClick={onReveal}>현재 필터에 없는 쪽지입니다. 목록에서 보기</button>}
      {!message.archiveScope && received && message.inOfficialInbox === false && <div className="detail-context-note" role="status">교무.zip에 저장된 쪽지입니다. 이 PC의 쿨메신저 받은 쪽지함에서는 아직 확인되지 않았습니다.</div>}
      <section className="detail-section message-detail-body">
        <div className="mail-envelope">
          <div className="mail-subject">
            <h3>{message.title || '(제목 없음)'}</h3>
            {message.attachments.length > 0 && <button type="button" className="mail-jump-files" title="첨부파일로 이동"
              aria-label={`첨부파일 ${message.attachments.length}개로 이동`} onClick={showFiles}>
              <WorkIcon name="paperclip" size={15}/>첨부 {message.attachments.length}
            </button>}
          </div>
          <div className="mail-sender-meta">
            <div className="mail-party"><span>{received ? '보낸 사람' : '받는 사람'}</span><span className="mail-peer">{peer}</span></div>
            {timestamp && <time title={message.whenText}>{timestamp}</time>}
            {singleRecipient && <div className="mail-party mail-single-recipient"><span>받는 사람</span>{singleRecipient.name}</div>}
          </div>
          {received && !singleRecipient && <ReceivedMessageRecipients key={`recipients:${message.key}`} recipients={message.recipients} ccRecipients={message.ccRecipients} />}
          {message.scheduledFor && <div className="mail-schedule-time">예약 발송 · {new Date(message.scheduledFor).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}</div>}
        </div>
        <FormattedMessageBody key={`${message.direction}:${message.key}`} message={message} searchTerm={searchTerm} onBodyReady={setPrintBody}/>
      </section>
      {message.surveyId && <MessageSurvey key={`survey:${message.direction}:${message.key}`} message={message}/>}
      {(message.attachments.length > 0 || message.linkUrl) && <MessageAttachments key={`${message.direction}:${message.key}`} message={message} filesRef={files} />}
      {analysisEnabled && !message.archiveScope && message.direction === 'recv' && <details key={`summary:${message.key}`} className={`ai-card message-summary ${analysis?.error ? 'has-error' : ''}`}>
        <summary className="message-summary-toggle"><span className="message-summary-label"><b>쪽지 정리</b></span><span className="message-summary-meta">{analyzing ? '정리 중…' : analysis?.error ? '정리 실패' : analysis ? '요약 있음' : ''}<span className="summary-expand">펼치기</span><span className="summary-collapse">접기</span><span className="summary-chevron" aria-hidden="true">⌄</span></span></summary>
        {analysis ? <>{analysis.error ? <p className="form-error">{analysis.error}</p> : <><p>{analysis.summary || '요약 내용이 없습니다.'}</p><div className="analysis-grid"><span><small>할 일</small><b>{analysis.hasActionItem ? '있음' : '없음'}</b></span><span><small>날짜 후보</small><b>{analysis.dueDate || '없음'} {analysis.dueTime}</b></span></div>{analysis.reason && <details><summary>정리 기준</summary><p>{analysis.reason}</p></details>}</>}</> : <p>핵심 내용과 일정 후보를 간단히 정리할 수 있습니다.</p>}
        <button className="button ai-button" disabled={analyzing} onClick={onAnalyze}>{analyzing ? <><span className="spinner" /> 정리 중…</> : analysis ? '다시 정리' : '메시지 정리'}</button>
      </details>}
      {message.direction === 'send' && <MessageReceiptCard message={message} />}
      {!message.archiveScope && !linkedEvent && received && analysis?.shouldCreateEvent && !analysis.autoCreatedEventPath &&
        <footer className="detail-actions"><button className="button secondary" disabled={analyzing} onClick={onReviewSuggested}>일정 후보 확인</button></footer>}
      {!message.archiveScope && !received && <footer className="detail-actions">
        <button className="button recall-button" disabled={!message.memoId || recalling || message.recalled || hasReceivedRecipient}
          title={hasReceivedRecipient ? '받는 사람이 쪽지를 수신하여 회수할 수 없습니다.' : undefined} onClick={onRecall}>
          {message.recalled ? '회수됨' : hasReceivedRecipient ? '읽음 확인 · 회수 불가' : recalling ? '회수 중…' : '쪽지 회수'}
        </button>
      </footer>}
    </div>
  </div>
}

function MessageReceiptCard({ message }: { message: Message }): React.JSX.Element {
  const receivedCount = message.receipts.filter((receipt) => receipt.received).length
  return <section className={`sent-message-card receipt-card ${message.recalled ? 'recalled' : ''}`}>
    <header><div><b>{message.recalled ? '회수된 쪽지' : message.memoId > 0 ? `서버 접수 #${message.memoId} · 읽음 확인` : '서버 접수 미확인'}</b><span>{message.recalled ? '쿨메신저에 쪽지 회수 요청을 전송했습니다.' : `${receivedCount}명 읽음 · ${message.receipts.length - receivedCount}명 미확인`}</span></div><strong>{receivedCount}/{message.receipts.length}</strong></header>
    {!message.recalled && <p className="delivery-hint">PC #{message.key} · {!message.memoId || message.memoId < 0 ? '접수 번호가 없습니다. 중복 발송을 피하려면 재전송 전에 수신자에게 확인하세요.' : !message.receipts.length || receivedCount < message.receipts.length ? '미확인은 읽음 회신이 없는 상태입니다. 실제 전달 여부는 알 수 없습니다.' : '모든 수신자의 읽음 회신이 도착했습니다.'}</p>}
    {message.receipts.length > 0 ? <div className="receipt-table">
      <div className="receipt-table-head"><span>받는 사람</span><span>읽은 날짜</span></div>
      {message.receipts.map((receipt) => <div className={`receipt-row ${receipt.received ? 'received' : ''}`} key={receipt.memberKey}>
        <span className="receipt-person" title={receipt.recipient}><i aria-label={receipt.received ? '읽음' : '미확인'}>{receipt.received ? '✓' : ''}</i><b>{receipt.cc && '참조 · '}{receipt.recipient}</b></span>
        <time title={receipt.receivedAt}>{receipt.receivedAt ? receipt.receivedAt.replace(/\s*\((?:[A-Za-z]{3}|[일월화수목금토])\)\s*$/, '') : '미확인'}</time>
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
