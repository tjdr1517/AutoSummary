import { useCalendarVisibility } from './calendar-visibility'
import { ReceiptTabs } from './ReceiptTabs'
import { DeliveryDiagnostics } from './DeliveryDiagnostics'
import { compareMailRows } from '../../shared/message-order'
import { matchesMessageView, mergeMessages, messageIdentity, messageReaderKey } from './mail-page'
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
import { mailDisplayName, MailPerson, RecipientRow } from './ReceivedMessageRecipients'
import { MessageAttachments } from './MessageAttachments'
import { MessageArchiveButton, ArchiveManager, FolderMark } from './MessageArchivePicker'
import { IMPORTANT_ARCHIVE, messageArchiveScope, type ArchiveFolderChange, type MessageArchiveFolder, type MessageArchiveSelection } from '../../shared/types'
import { WorkIcon } from './work-icons'
import { MessengerAccountModal } from './MessengerAccountModal'
import { confirmAction } from './confirmation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AiEventSuggestion, AppConfig, CalendarEvent, Message, MessageAnalysis, MessageListFilter, MessagePage, MessageReadFilter, MessengerLoginInput } from '../../shared/types'
import { AppUpdates } from './AppUpdates'
import { DirectoryPanel } from './DirectoryPanel'
import { CalendarList, useCalendarList } from './CalendarList'
import { CalendarTools } from './CalendarFilters'
import { calendarSource, calendarKey, calendarName, groupLabel, canEditShared, type CalendarSource } from './calendar-sources'
import { AiEventSuggestionModal, EventEditor, GoogleCalendarModal, SettingsModal, Toast, TrashModal, WindowControls } from './components'
import { agendaOrder, CalendarViews, EventPreview, type CalendarMode } from './CalendarViews'
import { calendarBars, recordOn, lastOccupiedDay, spanDates, dateInMonth, eventTime, monthStart, occursOn, shiftMonth, shortDate, todayIso } from './date-utils'
import { ResizableMail } from './ResizableMail'
import { MessageListRow } from './MessageListRow'
import { OpenReaderButton, SideReaderActions, useMailWindows } from './MailWindows'
import { PopupInbox } from './PopupInbox'
import { WindowedRows } from './WindowedRows'
import { searchTermPattern } from './mail-search-highlight'
import { useAppSnapshot } from './hooks'
import { SchoolWorkspace, type HubView } from './SchoolHub'
import { schoolError, tasksAsEvents, useSchool } from './school-hooks'
import { useSchoolDesktopAlerts } from './useSchoolDesktopAlerts'

type ToastState = { undo?:()=>void; message: string; kind: 'success' | 'error' | 'info' }

const EMPTY_MESSAGE_PAGE: MessagePage = {
  messages: [],
  counts: { unread: 0, read: 0, sent: 0 },
  hasMore: false
}

function userErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  return message
    .replace(/^Error invoking remote method '[^']+': Error:\s*/i, '')
    .replace(/^Error:\s*/i, '')
}

function messagePeerLabel(message: Message): string {
  if (message.direction === 'send' && message.receipts.length > 1) {
    return `${mailDisplayName(message.receipts[0].recipient) || '받는 사람'} 외 ${message.receipts.length - 1}명`
  }
  return mailDisplayName(message.peer.replace(/;\s*$/, '')) || '알 수 없음'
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
  const announcementOpener = useRef<((id:string)=>void) | null>(null)
  const list=useCalendarList(school,view==='calendar')
  const hiddenCalendars=list.hidden
  const schoolEvents = useMemo(() => {
    const data=school.data
    if(!data?.calendar)return []
    const names=new Map(data.calendar.groups?.map(g=>[g.id,groupLabel(data,g)]))
    return data.calendar.events.map(schoolEvent => ({
      ...schoolEvent, schoolEvent, calendarName:names.get(schoolEvent.groupId ?? ''),
      filePath: 'school-event:' + schoolEvent.id, completed: false
    }))
  }, [school.data?.calendar])
  const calendarRecords = useMemo<CalendarEvent[]>(() => [
    ...(snapshot?.events ?? []),
    ...schoolEvents,
    ...tasksAsEvents(school.data?.tasks ?? [], school.data?.user.id ?? '')
  ], [snapshot?.events, schoolEvents, school.data?.tasks, school.data?.user.id])
  const visibility=useCalendarVisibility(calendarRecords,snapshot?.config.eventDir ?? '',JSON.stringify([school.connection?.serverUrl,school.data?.user.id]))
  const allCalendarEvents=useMemo(()=>visibility.visible.filter(event=>!hiddenCalendars.has(calendarKey(event))),[visibility,hiddenCalendars])
  const openSchoolTask = useCallback((event: CalendarEvent): boolean => {
    if (!event.filePath.startsWith('school-task:')) return false
    setSelectedTaskId(event.filePath.slice('school-task:'.length)); setView('tasks'); return true
  }, [])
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
  const [lastRead, setLastRead] = useState<{ key: number; scope: string }>()
  const [archiveRevision, setArchiveRevision] = useState(0)
  const [archiveError, setArchiveError] = useState('')
  const requestedArchiveOwner = useRef('')
  useEffect(() => window.coolcalendar.on('mail-archives-changed', () => setArchiveRevision(value => value + 1)), [])
  const localSource = snapshot?.config.messageStateDbId ?? ''
  const schoolMailboxOwner = !localSource && school.connection?.authenticated ? messageArchiveScope('school',school.connection) : ''
  const [serverMailboxes, setServerMailboxes] = useState<{owner:string; boxes:{id:string; label:string}[]} | null>(null)
  const [mailboxChoice, setMailboxChoice] = useState('')
  const [importingBackup, setImportingBackup] = useState(false)
  const [exportingArchive,setExportingArchive] = useState(false)
  const [backupReport, setBackupReport] = useState('')
  useEffect(() => { setBackupReport('') }, [schoolMailboxOwner])
  async function downloadArchive(mailbox:string): Promise<void> {
    setExportingArchive(true); setBackupReport('')
    try {
      const result = await window.coolcalendar.school.request<{root:string;count:number;saved:number;missing:number}|null>('export-archive',{mailbox})
      if (result) setBackupReport('보관함 내보내기 완료 · 쪽지 '+result.count+'건 · 첨부 '+result.saved+'개 · 원본 미보관 '+result.missing+'개 · '+result.root)
    } catch (reason) { setBackupReport(userErrorMessage(reason)) }
    finally { setExportingArchive(false) }
  }
  async function importBackup(): Promise<void> {
    if (importingBackup) {
      await window.coolcalendar.school.request('import-mail-backup', {cancel:true}).catch(() => {})
      return
    }
    setImportingBackup(true); setBackupReport('')
    try {
      const result = await window.coolcalendar.school.request<{box:string; checked:number; added:number; cancelled:boolean; files:{added:number; duplicate:number; skipped:number; conflict:number}|null} | null>('import-mail-backup',{includeFiles:school.data?.capabilities?.mailBackupFiles})
      if (!result) return
      setMailboxChoice(result.box)
      const f = result.files
      const fileReport = f ? ' / 첨부 추가 '+f.added+'개 · 기존 '+f.duplicate+'개 · 미확인 '+f.skipped+'개 · 충돌 '+f.conflict+'개' : ''
      setBackupReport((result.cancelled ? '가져오기 중지' : '가져오기 완료') + ' · 추가 ' + result.added + '건 · 중복 ' + (result.checked - result.added) + '건' + fileReport)
    } catch (reason) { setBackupReport(userErrorMessage(reason)) }
    finally { setImportingBackup(false); setArchiveRevision(r => r+1) }
  }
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
  const [editor, setEditor] = useState<{ event?: CalendarEvent; message?: Message; suggestion?: MessageAnalysis; date?: string; initialTime?: string } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [surveyComposeOpen, setSurveyComposeOpen] = useState(false)
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [drafts, setDrafts] = useState<DraftSummary[]>([])
  const [toast, setToast] = useState<ToastState | null>(null)
  useEffect(()=>{
    if(selectedEventPath)setToast(current=>current?.kind==='success' && !current.undo ? null : current)
  },[selectedEventPath])
  const [analyzing, setAnalyzing] = useState(false)
  const [googleOpen, setGoogleOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [messengerLoginMode, setMessengerLoginMode] = useState<'initial' | 'manual' | null>(null)
  const [messengerLoggingOut, setMessengerLoggingOut] = useState(false)
  const [mailboxOpened, setMailboxOpened] = useState(false)
  const [recallingMessageKey, setRecallingMessageKey] = useState<number | null>(null)
  const [overlayVisible, setOverlayVisible] = useState(false)
  useEffect(() => {
    setEditor(current => current?.event?.schoolEvent && !schoolEvents.some(item=>item.id===current.event?.schoolEvent?.id) ? null : current)
    // A later invitation must not reopen an old preview or mark its alert as read.
    setSelectedEventPath(path => path?.startsWith('school-event:') && !schoolEvents.some(item=>item.filePath===path) ? null : path)
  }, [schoolEvents])
  const [mailMode, setMailMode] = useState<'list' | 'reading' | 'wide'>('list')
  const [manualSuggestion, setManualSuggestion] = useState<AiEventSuggestion | null>(null)
  const [dismissedQueuedMessageKey, setDismissedQueuedMessageKey] = useState<number | null>(null)
  const markingRead = useRef(new Set<number>())
  const searchInput = useRef<HTMLInputElement>(null)
  const messageList = useRef<HTMLDivElement>(null)
  const selectedPageGeneration = useRef(-1)
  const readerFocus = useRef<'row' | 'previous' | 'next' | null>(null)
  const [returnIndex, setReturnIndex] = useState(-1)
  const pendingNextRow = useRef<{ focus: Element; index: number; generation: number } | null>(null)
  const [calendarHost,setCalendarHost]=useState<HTMLDivElement|null>(null)
  const [narrowCalendar,setNarrowCalendar]=useState(false)
  const [drawerOpen,setDrawerOpen]=useState(false)
  useLayoutEffect(()=>{
    if(!calendarHost)return
    const observer=new ResizeObserver(([entry])=>{
      if(entry.contentRect.width)setNarrowCalendar(entry.contentRect.width<(list.open && !list.compact?920:1080))
    })
    observer.observe(calendarHost)
    return ()=>observer.disconnect()
  },[calendarHost,list.open,list.compact])
  const [pinnedAgenda, setAgendaOpen] = useState(() => localStorage.getItem('calendar.agendaOpen') !== 'false')
  const agendaOpen=narrowCalendar?drawerOpen:pinnedAgenda
  const [calendarMode, setCalendarMode] = useState<CalendarMode>('month')
  useEffect(()=>{
    if(!drawerOpen)return
    if(view!=='calendar'||calendarMode!=='month'||!narrowCalendar){setDrawerOpen(false);return}
    const escape=(e:KeyboardEvent)=>{
      if(e.key==='Escape' && !document.querySelector('[role=dialog]:not([popover]),:popover-open')){
        setDrawerOpen(false)
        calendarHost?.querySelector<HTMLButtonElement>('.agenda-toggle')?.focus()
      }
    }
    window.addEventListener('keydown',escape)
    return ()=>window.removeEventListener('keydown',escape)
  },[drawerOpen,view,calendarMode,narrowCalendar,calendarHost])
  const messageListEnd = useRef<HTMLDivElement>(null)
  const messagePageGeneration = useRef(0)
  const messagePageLoadingRef = useRef(false)
  const appliedMailRevision = useRef(0)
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
  const messengerNeedsLogin = Boolean(school.data?.organization?.noteMode !== 'school' && snapshot && !messengerConnected && (!snapshot.directory.accountActive || snapshot.directory.error))

  const notify = useCallback((message: string, kind: ToastState['kind'] = 'info'): void => {
    const now = Date.now()
    if (lastNotification.current.message === message && now - lastNotification.current.at < 800) return
    lastNotification.current = { message, at: now }
    setToast({ message, kind })
  }, [])

  const popupError = useCallback((message: string) => notify(message, 'error'), [notify])
  const mailWindows = useMailWindows<{ message: Message; term: string } | { notification: Message } | null>(
    JSON.stringify([schoolSession, archiveScope, snapshot?.directory.account?.officeId, snapshot?.directory.mailboxLocked]), popupError)
  const openPopupInbox = useCallback(() => {
    void mailWindows.open('inbox', '쪽지함', null)
  }, [mailWindows.open])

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
    setArchiveId(folderId)
    setMailboxOpened(true); setView('messages'); setReadFilter(filter); setQuery(''); setDebouncedQuery(''); setMessageFilter('all')
    setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailMode('list')
  }, [])

  function openArchive(): void {
    void window.coolcalendar.showMain()
    requestedArchiveOwner.current = !archiveScope ? schoolMailboxOwner : ''
    openMailbox('inbox', archiveScope ? folders?.[0]?.id ?? IMPORTANT_ARCHIVE : null)
  }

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

  useLayoutEffect(() => {
    if (!snapshot) return
    const sourceId = snapshot.config.messageStateDbId
    if (messageSourceId.current === sourceId && archiveScopeRef.current === archiveScope) return
    setManagingFolders(false)
    archiveScopeRef.current = archiveScope
    messageSourceId.current = sourceId
    inboxBeforeArchive.current = null
    const requested = !!serverBox && !!schoolMailboxOwner && requestedArchiveOwner.current === schoolMailboxOwner
    requestedArchiveOwner.current = ''
    setArchiveId(requested ? IMPORTANT_ARCHIVE : null)
    setArchiveError('')
    setArchiveCatalog(null)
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

  const needsFolders = mailboxOpened || mailWindows.active || school.connection?.authenticated
  useEffect(() => {
    if (!archiveScope || !needsFolders) return
    let active = true
    setArchiveError('')
    void window.coolcalendar.getMessageArchives(archiveScope).then(folders => {
      if (active) {
        setArchiveCatalog({ scope: archiveScope, folders })
        if (archiveId && !folders.some(folder => folder.id === archiveId)) openMailbox('inbox', folders?.[0]?.id ?? IMPORTANT_ARCHIVE)
      }
    }).catch(reason => {
      if (!active) return
      setArchiveError(userErrorMessage(reason))
      notify(userErrorMessage(reason), 'error')
    })
    return () => { active = false }
  }, [archiveScope, archiveId, archiveRevision, needsFolders, messagePageReloadKey, notify])

  useEffect(() => {
    const generation = ++messagePageGeneration.current
    if (!mailboxOpened || !snapshot || (!archiveId && !snapshot.config.dbPath)) {
      setMessagePage(EMPTY_MESSAGE_PAGE)
      messagePageLoadingRef.current = false
      setMessagePageLoading(false)
      return
    }
    appliedMailRevision.current = snapshot.mailChange?.revision ?? 0
    messagePageLoadingRef.current = true
    setMessagePageLoading(true)
    setMessagePageError('')
    setNewMessageCount(0)
    const recentInbox = !archiveId
      ? snapshot.messages.filter(message => matchesMessageView(message, readFilter, messageFilter, debouncedQuery, snapshot.analyses)).sort(compareMailRows)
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
        beforeWhen: messagePage.nextBeforeWhen,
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
  }, [snapshot, archiveId, archiveScope, readFilter, messageFilter, debouncedQuery, messagePage.hasMore, messagePage.nextBeforeKey, messagePage.nextBeforeWhen])

  useLayoutEffect(() => {
    const pending = pendingNextRow.current
    if (!pending || messagePageLoading) return
    pendingNextRow.current = null
    if (pending.generation !== messagePageGeneration.current || document.activeElement !== pending.focus) return
    openRowAt(pending.index)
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
    const change = snapshot.mailChange
    if (!change || change.revision <= appliedMailRevision.current) return
    const gap = change.reset || change.revision !== appliedMailRevision.current + 1
    appliedMailRevision.current = change.revision
    // React may coalesce two data-changed events while a page is loading.
    // Never apply only the tail of a missed sequence.
    if (gap) {
      setMessagePageReloadKey(current => current + 1)
      return
    }
    const changed = new Set(change.changed)
    const removed = new Set(change.removed)
    const updated = snapshot.messages.filter(message => changed.has(messageIdentity(message)))
    for (const key of removed) loadedMessageCache.current.delete(key)
    for (const message of updated) loadedMessageCache.current.set(messageIdentity(message), message)
    const incoming = updated.filter(message =>
      matchesMessageView(message, readFilter, messageFilter, debouncedQuery, snapshot.analyses))
    const currentMessages = visibleMessagesRef.current
    const known = new Set(currentMessages.map(messageIdentity))
    const lastArrival = currentMessages.reduce((key, row) => Math.max(key, row.key), 0)
    const newItems = currentMessages.length > 0 ? incoming.filter(message => !known.has(messageIdentity(message)) && message.key > lastArrival) : []
    if (newItems.length > 0 && (messageList.current?.scrollTop ?? 0) > 80) {
      setNewMessageCount(current => current + newItems.length)
    }
    const kept = currentMessages.filter(message => !removed.has(messageIdentity(message)) && !changed.has(messageIdentity(message)))
    if (!incoming.length && kept.length === currentMessages.length) return
    const merged = mergeMessages(kept, incoming)
    visibleMessagesRef.current = merged
    setMessagePage(current => ({ ...current, messages: merged }))
    if (!merged.length && messagePage.hasMore) setMessagePageReloadKey(current => current + 1)
  }, [archiveId, mailboxOpened, messagePageLoading, snapshot?.mailChange?.revision, readFilter, messageFilter, debouncedQuery, messagePage.hasMore])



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
  }, [mailMode, launchComposer, refreshAll, snapshot?.directory.connected, view])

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
  }, [snapshot?.events, snapshot?.config.messageStateDbId])

  const candidateMessage = currentMailbox ? (messages.find((message) => message.key === selectedMessageKey && message.direction === selectedMessageDirection)
    ?? (selectedMessageKey && selectedMessageDirection ? loadedMessageCache.current.get(`${selectedMessageDirection}:${selectedMessageKey}`) : undefined)
    ?? snapshot?.messages.find((message) => message.key === selectedMessageKey && message.direction === selectedMessageDirection)) : undefined
  const selectedEvent = selectedEventPath ? calendarRecords.find(event => event.filePath === selectedEventPath) : undefined
  // Calendar, home, activity and desktop notifications share the same event preview.
  const previewId = view==='calendar' && school.online ? selectedEvent?.schoolEvent?.id : undefined
  const alertId = previewId && school.data?.calendarAlerts?.find(item=>item.eventId===previewId)?.id
  useEffect(()=>{
    if(!alertId)return
    let sent=false
    function read(){
      if(sent || document.visibilityState!=='visible')return
      sent=true
      void window.coolcalendar.school.request('change-calendar',{action:'read',alertId})
        .then(()=>school.refresh()).catch(reason=>notify('일정 알림을 읽음 처리하지 못했습니다. '+schoolError(reason),'error'))
    }
    read()
    document.addEventListener('visibilitychange',read)
    return ()=>document.removeEventListener('visibilitychange',read)
  },[previewId,alertId,school.refresh,notify])
  const foldersFor = useCallback((message: Message) => filings.get(message.archiveRef ?? '') ?? filings.get(messageIdentity(message)), [filings])
  const filedIn = candidateMessage ? foldersFor(candidateMessage) ?? [] : []
  const selectedMessage = archiveId && folders && !filedIn.some(folder => folder.id === archiveId) ? undefined : candidateMessage
  async function updateArchiveFolder(change: ArchiveFolderChange): Promise<MessageArchiveFolder[]> {
    const updated = await window.coolcalendar.updateArchiveFolder(archiveScope, change)
    if (archiveScope !== archiveScopeRef.current) return updated
    setArchiveCatalog({ scope: archiveScope, folders: updated })
    setArchiveRevision(value => value + 1)
    if (change.action === 'delete' && archiveId === change.id) {
      setArchiveId(updated[0].id)
      setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailMode('list')
    }
    return updated
  }
  async function saveArchiveSelection(archiveTarget: Message, selection: MessageArchiveSelection, standalone: boolean): Promise<string> {
    const updated = await window.coolcalendar.saveMessageArchives(archiveScope, archiveTarget.key, archiveTarget.direction, selection)
    if (archiveScope !== archiveScopeRef.current) return ''
    setArchiveCatalog({ scope: archiveScope, folders: updated })
    if (archiveId) {
      if (!selection.folderIds.includes(archiveId) && selectedMessage && messageIdentity(archiveTarget) === messageIdentity(selectedMessage)) {
        setSelectedMessageKey(null); setSelectedMessageDirection(null); setMailMode('list')
      }
      setMessagePageReloadKey(current => current + 1)
    }
    const notice = selection.folderIds.length || selection.newFolderName ? '선택한 보관함에 저장했습니다.' : '쪽지 보관을 해제했습니다.'
    if (!standalone) notify(notice, 'success')
    return notice
  }
  const selectedEventSourceMessage = selectedEvent?.sourceMessageKey && selectedEvent.sourceMessageDbId === snapshot?.config.messageStateDbId
    ? snapshot?.messages.find((message) => message.direction === 'recv' && message.key === selectedEvent.sourceMessageKey)
      ?? loadedMessageCache.current.get(`recv:${selectedEvent.sourceMessageKey}`)
    : undefined
  const agendaBars=useMemo(()=>calendarBars(allCalendarEvents),[allCalendarEvents])
  const selectedSeries = selectedEvent?.schoolEvent?.importSource==='neis' ? calendarBars(calendarRecords).find(bar=>bar.dailyRecords?.get(selectedEvent.date)?.filePath===selectedEvent.filePath) : undefined
  const dayEvents = useMemo(() => agendaBars.filter(event=>occursOn(event, selectedDate)).sort(agendaOrder), [agendaBars, selectedDate])
  const { unread: unreadCount, read: readCount, sent: sentCount } = snapshot?.messageCounts ?? (currentMailbox ? messagePage.counts : EMPTY_MESSAGE_PAGE.counts)
  const selectedIndex = selectedMessage ? messages.findIndex(item => messageIdentity(item) === messageIdentity(selectedMessage)) : -1
  // An unread item can disappear while its body is still open.
  const removedUnread = selectedIndex < 0 && readFilter === 'unread' && selectedMessage && selectedPageGeneration.current === messagePageGeneration.current
  const nextUnread = removedUnread ? messages.findIndex(item => compareMailRows(item, selectedMessage) > 0) : -1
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
    // In a narrow or expanded reader the selected item may be far outside the
    // last visible range. Keep it mounted until focus is back on the list.
    const selected = messageList.current?.querySelector<HTMLButtonElement>('.message-row.selected')
    const target = selected ?? messageList.current?.querySelector<HTMLButtonElement>('.message-row:focus')
    setReturnIndex(Number(target?.dataset.index ?? -1))
    setMailMode('list')
    setSelectedMessageKey(null)
    setSelectedMessageDirection(null)
  }

  useLayoutEffect(() => {
    const list = messageList.current
    if (!list || view !== 'messages') return
    const focus = readerFocus.current
    readerFocus.current = null
    const row = list.querySelector<HTMLButtonElement>(returnIndex >= 0 ? `.message-row[data-index="${returnIndex}"]` : '.message-row.selected')
    if (list.clientWidth) row?.scrollIntoView({ block: 'nearest' })
    if (returnIndex >= 0 || focus === 'row') {
      row?.focus({ preventScroll: true })
      if (returnIndex >= 0) {
        // scrollIntoView updates the virtual range on the next scroll event.
        const frame = requestAnimationFrame(() => setReturnIndex(-1))
        return () => cancelAnimationFrame(frame)
      }
    } else if (focus) {
      const toolbar = list.closest('.unified-mail')?.querySelector('.message-detail-header')
      const button = toolbar?.querySelector<HTMLButtonElement>('.mail-' + focus + ':enabled') ?? toolbar?.querySelector<HTMLButtonElement>('.mail-paging button:enabled')
      button?.focus({ preventScroll: true })
    }
  }, [mailMode, selectedMessageKey, selectedMessageDirection, view, returnIndex])

  function openAdjacent(index: number, direction: 'previous' | 'next'): void {
    readerFocus.current = direction
    selectMessage(messages[index], '', mailMode === 'wide' ? 'wide' : 'reading')
  }

  const selectDate = useCallback((date: string): void => {
    setSelectedDate(date)
    setMonth(monthStart(date))
    setSelectedEventPath(null)
  }, [])

  function openRowAt(index: number): void {
    const message = messages[index]
    if (!message) return
    const row = messageList.current?.querySelector<HTMLButtonElement>(`.message-row[data-index="${index}"]`)
    if (row) row.focus()
    else if (readFilter !== 'unread') readerFocus.current = 'row'
    selectRow(message)
  }

  function navigateMessageList(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const list = event.currentTarget
    const focus = document.activeElement
    const index = focus instanceof HTMLButtonElement && focus.matches('.message-row') ? Number(focus.dataset.index) : -1
    if (!focus || (index < 0 && focus !== list)) return
    event.preventDefault()
    pendingNextRow.current = null
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = index >= 0 ? index + step : step > 0 ? nextIndex : previousIndex
    if (messages[next]) {
      openRowAt(next)
    } else if (next === messages.length && step > 0 && messagePage.hasMore) {
      pendingNextRow.current = { focus, index: next, generation: messagePageGeneration.current }
      void loadMoreMessages()
    }
  }

  const markRead = useCallback((message: Message): void => {
    if (!currentMailbox || !snapshot?.directory.accountActive || !mailboxScope || message.archiveScope ||
        message.direction !== 'recv' || !message.unread || markingRead.current.has(message.key)) return
    const pendingReads = markingRead.current
    const generation = messagePageGeneration.current
    pendingReads.add(message.key)
    void window.coolcalendar.markMessageRead(message.key, mailboxScope)
      .then((result) => {
        // An earlier unread-only filter must not remove rows from a newly
        // opened inbox, archive, or another account with the same local keys.
        if ((!result.marked && !result.alreadyRead) || pendingReads !== markingRead.current) return
        setLastRead({ key: message.key, scope: mailboxScope })
        if (generation !== messagePageGeneration.current) return
        // A newer packet may already have extended the attachment list or
        // cleared unread while the database worker was handling this click.
        const id = messageIdentity(message)
        const latest = loadedMessageCache.current.get(id)
        if (latest) loadedMessageCache.current.set(id, { ...latest, unread: false })
        setMessagePage((current) => {
          if (!current.messages.some(item => messageIdentity(item) === id && item.unread)) return current
          return {
            ...current,
            messages: current.messages.map(item => messageIdentity(item) === id ? { ...item, unread: false } : item)
              .filter(item => readFilter !== 'unread' || item.unread),
            counts: {
              ...current.counts,
              unread: Math.max(0, current.counts.unread - 1),
              read: current.counts.read + 1
            }
          }
        })
      })
      .catch((reason) => notify(reason instanceof Error ? reason.message : String(reason), 'error'))
      .finally(() => pendingReads.delete(message.key))
  }, [currentMailbox, snapshot?.directory.accountActive, mailboxScope, readFilter, notify])

  const selectMessage = useCallback((message: Message, searchTerm = '', mode: 'wide' | 'reading' = 'reading'): void => {
    selectedPageGeneration.current = messagePageGeneration.current
    setMessageSearchTerm(searchTerm)
    loadedMessageCache.current.set(messageIdentity(message), message)
    setSelectedMessageKey(message.key)
    setSelectedMessageDirection(message.direction)
    setMailMode(mode)
    markRead(message)
  }, [markRead])

  const readPopup = useCallback((message: Message): void => {
    if (mailboxScope !== messageSourceId.current) return
    if (!message.archiveScope) loadedMessageCache.current.set(messageIdentity(message), message)
    markRead(message)
  }, [mailboxScope, markRead])
  const openReader = useCallback((message: Message, term = '', replace?: string): void => {
    void mailWindows.open(messageReaderKey(message), message.title || messagePeerLabel(message), { message, term }, replace).then(created => {
      if (created) readPopup(message)
    })
  }, [mailWindows.open, readPopup])

  useEffect(() => window.coolcalendar.on('open-inbox', payload => {
    if (typeof payload === 'string') {
      if (!payload || payload !== messageSourceId.current) return
      openMailbox('inbox')
      setMessagePageReloadKey(current => current + 1)
      return
    }
    const request = payload as { sourceId: string; message?: Message }
    if (!request?.sourceId || request.sourceId !== messageSourceId.current) return
    if (request.message && snapshot?.config.popupReaderMode === 'right') {
      void mailWindows.open('inbox', '쪽지함', { notification: request.message })
    } else if (request.message) openReader(request.message)
    else openPopupInbox()
  }), [openMailbox, openPopupInbox, openReader, mailWindows.open, snapshot?.config.popupReaderMode])

  const selectRow = useCallback((message: Message): void => {
    pendingNextRow.current = null
    if (readFilter === 'unread') messageList.current?.focus({ preventScroll: true })
    selectMessage(message)
  }, [readFilter, selectMessage])

  const openEvent = (event: CalendarEvent): void => {
    list.reveal(calendarKey(event))
    setView('calendar')
    setSelectedDate(event.date)
    setMonth(monthStart(event.date))
    setSelectedEventPath(event.filePath)
  }

  const openSourceMessage = (message: Message, searchTerm = ''): void => {
    setArchiveId(null)
    setView('messages')
    setQuery('')
    setMessageFilter('all')
    setReadFilter(message.direction === 'send' ? 'sent' : 'inbox')
    selectMessage(message, searchTerm)
  }

  const analyze = async (message: Message): Promise<void> => {
    setAnalyzing(true)
    try {
      const result = await window.coolcalendar.analyzeMessage(message.key)
      if (result.error) notify(result.error, 'error')
      else {
        notify('메시지를 정리했습니다.', 'success')
        if (snapshot?.config.aiEventSuggestionPopup && result.shouldCreateEvent && result.dueDate) {
          setManualSuggestion({ messageKey: message.key, analysis: result })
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

  const moveMonth = useCallback((amount: number): void => {
    setMonth((current) => {
      const next = shiftMonth(current, amount)
      setSelectedDate((date) => dateInMonth(next, date))
      return next
    })
    setSelectedEventPath(null)
  }, [])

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

  const compactMail = snapshot?.config.messageDensity === 'compact'
  const openListReader = useCallback((message: Message) => openReader(message, searchTerm), [openReader, searchTerm])
  const messageRows = useMemo(() => (
    <WindowedRows kind="mail" items={messages} itemKey={messageIdentity} estimate={compactMail ? 76 : 104} pinnedIndex={returnIndex >= 0 ? returnIndex : selectedIndex}>
      {(message, index, measure) => <MessageListRow key={messageIdentity(message)} index={index} measure={measure}
        message={message} peer={messagePeerLabel(message)} today={today} pattern={listPattern}
        selected={index === selectedIndex}
        analysis={message.direction === 'recv' ? snapshot?.analyses[message.key] : undefined}
        linked={message.direction === 'recv' && linkedEventsByMessage.has(message.key)}
        folders={archiveId ? undefined : foldersFor(message)}
        onSelect={selectRow} onOpenWindow={openListReader} removesOnRead={readFilter === 'unread'}/>}
    </WindowedRows>
  ), [messages, compactMail, selectedIndex, returnIndex, today, listPattern, snapshot?.analyses, linkedEventsByMessage, archiveId, foldersFor, selectRow, openListReader, readFilter])

  const canEditEvent = useCallback((event: CalendarEvent) => {
    const item = event.schoolEvent
    return item ? !!(school.online && canEditShared(school.data,item)) : calendarSource(event) === 'personal'
  }, [school.online,school.data])


  if (!snapshot) return <div className="startup-screen" role={error ? 'alert' : 'status'} aria-live="polite"><img className="startup-mark" src={brandIcon} alt=""/><p>{error ? userErrorMessage(error) : '교무.zip을 준비하고 있습니다…'}</p>{error && <button className="button secondary" disabled={loading} onClick={() => void refresh()}>{loading ? '다시 연결 중…' : '다시 시도'}</button>}</div>

  const composeMessage = (): void => launchComposer()
  const replyToMessage = (message: Message): void => {
    const sender = snapshot.directory.contacts.find(contact => contact.key === message.senderKey)
    launchComposer({ original: message, recipientKey: sender?.key })
  }
  const openMessengerAccount = (): void => setMessengerLoginMode('manual')
  const renderPopupReader = (message: Message, term: string, close?: () => void): React.JSX.Element => {
    const latest = message.archiveScope ? message : snapshot.messages.find(m => messageIdentity(m) === messageIdentity(message))
      ?? loadedMessageCache.current.get(messageIdentity(message)) ?? message
    return renderDetail(message.archivedBody ? { ...latest, archivedBody: message.archivedBody } : latest, term, close)
  }
  const renderDetail = (message: Message, readerTerm?: string, closeSideReader?: () => void): React.JSX.Element => {
    const standalone = readerTerm !== undefined
    const highlight = readerTerm ?? (searchTerm || messageSearchTerm)
    const savedIn = foldersFor(message) ?? []
    const analysis = message.direction === 'recv' ? snapshot.analyses[message.key] : undefined
    const linked = message.direction === 'recv' ? linkedEventsByMessage.get(message.key) : undefined
    const foreground = (): void => { if (standalone) void window.coolcalendar.showMain() }
    const archiveButton = <MessageArchiveButton key={archiveScope} folders={folders} savedIn={savedIn} standalone={standalone}
      onSave={selection => saveArchiveSelection(message, selection, standalone)}/>
    return <MessageDetail key={messageReaderKey(message)} searchTerm={highlight}
      standalone={standalone} closeSideReader={closeSideReader} onOpenWindow={() => openReader(message, highlight)} wide={mailMode === 'wide'}
      onToggleWidth={() => setMailMode(mode => mode === 'wide' ? 'reading' : 'wide')}
      onBack={backToList} onReveal={!standalone && selectedIndex < 0 ? revealSelectedMessage : undefined}
      onPrevious={messages[previousIndex] ? () => openAdjacent(previousIndex, 'previous') : undefined}
      onNext={messages[nextIndex] ? () => openAdjacent(nextIndex, 'next') : undefined}
      archiveButton={archiveButton} analysisEnabled={snapshot.config.messageAnalysisEnabled} message={message}
      analysis={analysis} linkedEvent={linked} analyzing={analyzing} recalling={recallingMessageKey === message.key}
      connected={snapshot.directory.connected} onReply={() => replyToMessage(message)} canResend={Boolean(mailboxScope)}
      onResend={() => launchComposer({ original: message, resend: true, fresh: true })}
      onForward={() => launchComposer({ original: message, forward: true })}
      onRecall={() => { foreground(); void recallMessage(message) }} onAnalyze={() => void analyze(message)}
      onReviewSuggested={() => analysis && setManualSuggestion({ messageKey: message.key, analysis })}
      onOpenLinkedEvent={() => { foreground(); if (linked) openEvent(linked) }}
      onSchedule={() => { foreground(); setEditor({ message }) }} />
  }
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
    {schoolMailboxOwner && school.online && school.data?.capabilities?.mailBackupImport && <>
      {serverBox && school.data.capabilities.mailBackupFiles && <button className="button secondary" disabled={importingBackup || exportingArchive}
        onClick={()=>void downloadArchive(serverBox.id)}>{exportingArchive ? '저장 중…' : '선택한 보관함 내보내기'}</button>}
      <button className="button secondary" disabled={exportingArchive} onClick={() => void importBackup()}>{importingBackup ? '가져오는 중 · 중지' : '내 쿨메신저 백업 가져오기'}</button>
      {backupReport && <p role="status">{backupReport}</p>}
    </>}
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
            : messageRows}
          <div ref={messageListEnd} className="message-page-status" aria-live="polite">
            {messages.length > 0 && messagePageLoading && <><span className="spinner" />이전 메시지를 불러오는 중…</>}
            {!messagePageLoading && messagePageError && <button onClick={() => messagePage.hasMore && messagePage.nextBeforeKey ? void loadMoreMessages() : setMessagePageReloadKey((current) => current + 1)}>다시 불러오기</button>}
          </div>
        </div>
      </aside>
      <aside key={selectedMessage ? messageIdentity(selectedMessage) : 'empty'} className="unified-message-detail" aria-label="쪽지 내용">
        {selectedMessage ? renderDetail(selectedMessage)
          : <div className="mail-reading-empty"><WorkIcon name="mail" size={32}/><p>목록에서 쪽지를 선택하세요.</p></div>}
      </aside>
    </ResizableMail>
  const openImportedEvent = (id:string) => {
    const event = schoolEvents.find(item=>item.id===id)
    if (!event) return
    openEvent(event)
  }
  const shared = selectedEvent?.schoolEvent
  const personal = selectedEvent && calendarSource(selectedEvent) === 'personal'
  const editable = selectedEvent && canEditEvent(selectedEvent)
  const closePreview = () => setSelectedEventPath(null)
  const calendarEditorProps = {
    school,
    onAnnouncement: (id:string) => announcementOpener.current?.(id),
    onSharedSaved: (date:string, kind:CalendarSource, groupId?:string) => {
      list.reveal(groupId || kind)
      selectDate(date)
      notify('학교 일정을 저장했습니다.', 'success')
    },
    onSaved: (event:CalendarEvent) => {
      list.reveal('personal')
      setView('calendar')
      selectDate(event.date)
      notify('일정을 저장했습니다.', 'success')
    }
  }
  function toggleAgenda(){
    if(narrowCalendar){setDrawerOpen(!drawerOpen);return}
    localStorage.setItem('calendar.agendaOpen',String(!agendaOpen))
    setAgendaOpen(!agendaOpen)
  }
  const calendarBoard = <CalendarViews
    visibility={visibility}
    onRestore={()=>setToast(current=>current?.undo?null:current)}
    agendaOpen={agendaOpen} toggleAgenda={toggleAgenda}
    canEdit={canEditEvent}
    edit={event => setEditor({event})}
    mode={calendarMode} change={setCalendarMode} month={month} date={selectedDate} events={allCalendarEvents}
    select={selectDate} moveMonth={moveMonth} open={event => setSelectedEventPath(event.filePath)}
    add={(date, initialTime) => setEditor({date, initialTime})}
    drop={(date, messageKey) => {
      const message = loadedMessageCache.current.get(`recv:${messageKey}`)
        ?? snapshot?.messages.find((item) => item.key === messageKey && item.direction === 'recv')
      if (message) { setSelectedDate(date); setMonth(monthStart(date)); setEditor({ message, date }) }
    }}
    tools={view==='calendar' && <CalendarTools school={school} open={openImportedEvent}/>}
    filters={(!list.open || list.compact) && <button className="view-tool calendar-list-trigger" aria-controls="calendar-list" aria-expanded={list.open}
      title={list.open?'캘린더 목록 접기':'캘린더 목록 펼치기'} aria-label={list.open?'캘린더 목록 접기':'캘린더 목록 펼치기'}
      onClick={list.toggle}><WorkIcon name={list.open?'sidebarClose':'sidebarOpen'} size={18}/></button>}
  />
  const calendarContent = <div className="calendar-shell" ref={list.setHost} data-compact={list.compact}>
    <CalendarList list={list}/>
    <div ref={setCalendarHost} className="unified-calendar" data-split={list.open && !list.compact}><section className={`calendar-column ${calendarMode !== 'month' ? 'daily-column' : agendaOpen ? '' : 'agenda-closed'}`}>
        {snapshot.eventError && <div className="calendar-inline-alert inline-alert error-alert" role="alert"><b>일정 폴더를 읽지 못했습니다</b><span>{snapshot.eventError}</span><button onClick={() => setSettingsOpen(true)}>경로 설정</button></div>}
        {calendarBoard}
        {calendarMode === 'month' &&
        <section id="calendar-agenda" className="agenda-strip panel" hidden={!agendaOpen} aria-label="선택한 날짜의 일정">
          <header>
            <div aria-live="polite">
              <h3>{shortDate(selectedDate)} <span>{'일월화수목금토'[new Date(selectedDate+'T12:00:00').getDay()]}요일</span></h3>
              <span className="agenda-total">{dayEvents.length}개</span>
            </div>
            {narrowCalendar && <button className="agenda-close" aria-label="일정 목록 닫기" onClick={toggleAgenda}><WorkIcon name="close" size={16}/></button>}
            <button className="agenda-open-day" onClick={() => setCalendarMode('day')}>일간 보기 <WorkIcon name="chevronRight" size={14}/></button>
          </header>
          <div key={selectedDate} className="agenda-list">
            {dayEvents.length === 0 ? <div className="agenda-empty">
              <span>등록된 일정이 없습니다.</span>
              <button className="button secondary small" onClick={() => setEditor({date:selectedDate})}>＋ 일정 추가</button>
            </div> : dayEvents.map(event => {
              const source = calendarName(event)
              const end=lastOccupiedDay(event)
              const time = event.allDay && end>event.date ? spanDates(event.date,end) : event.date < selectedDate && !event.allDay ? '계속' : eventTime(event)
              return <button key={event.filePath} data-calendar={calendarSource(event)} data-group={event.schoolEvent?.groupId}
                className={`agenda-item ${event.completed ? 'completed' : ''}`} title={event.title}
                onClick={() => setSelectedEventPath(recordOn(event,selectedDate).filePath)}>
                <span className="agenda-info"><strong>{time}</strong>{source}</span>
                <b>{event.title}</b>
              </button>
            })}
          </div>
        </section>}
      </section>
      {view === 'calendar' && selectedEvent && <EventPreview event={selectedEvent} series={selectedSeries} close={closePreview}
        hidden={visibility.has(selectedEvent)}
        toggleHidden={(whole=false)=>{
          const hide=!visibility.has(selectedEvent)
          const targets=whole && selectedSeries?.dailyRecords
            ? [...selectedSeries.dailyRecords.values()].filter(item=>!visibility.has(item)) : [selectedEvent]
          visibility.setHidden(targets,hide)
          closePreview()
          setToast({kind:'success',message:hide?(whole?'연속 일정을 모두 숨겼습니다.':'내 달력에서 숨겼습니다.'):'숨김을 해제했습니다.',
            undo:()=>visibility.setHidden(targets,!hide)})
        }}
        source={selectedEvent.calendarName}
        author={shared && (school.data?.users.find(user => user.id === shared.author)?.name || '교직원')}
        editor={calendarEditorProps} editable={editable}
        trash={personal ? () => void trashEvent(selectedEvent) : undefined}
        complete={personal ? () => void setCompleted(selectedEvent,!selectedEvent.completed) : undefined}>
        {calendarSource(selectedEvent) === 'task' && <button className="button secondary" onClick={() => {
          closePreview(); openSchoolTask(selectedEvent)
        }}>업무 열기</button>}
        {shared?.announcementId && <button className="button secondary" disabled={!school.online} onClick={() => {
          closePreview(); announcementOpener.current?.(shared.announcementId!)
        }}>원본 공지 및 첨부파일 보기</button>}
        {selectedEvent.sourceMessageKey && <section className="event-source-card">
          <div><small>원본 메시지</small><b>{selectedEventSourceMessage ? messagePeerLabel(selectedEventSourceMessage) : '현재 목록에 없음'}</b>
          <span>{selectedEventSourceMessage?.title || '메시지를 불러올 수 없습니다.'}</span></div>
          {selectedEventSourceMessage && <button className="button secondary small" onClick={() => {
            closePreview(); openSourceMessage(selectedEventSourceMessage)
          }}>메시지 보기</button>}
        </section>}
      </EventPreview>}
    </div></div>

  return <div className="app-shell">
    <style>{list.css}</style>
    <header className="titlebar drag-region">
      <div className="brand"><img className="brand-mark" src={brandIcon} alt=""/><b>교무.zip</b></div>
      <div className="title-actions no-drag">
        {(school.data?.capabilities?.collaboration || (localSource && !snapshot.directory.mailboxLocked)) && <button type="button" className="title-search" aria-label="통합검색" title="통합검색" onClick={() => { setView('search') }}>
          <WorkIcon name="search" size={15}/><span>통합검색</span>
        </button>}
        <AppUpdates placement="title" />
        {view === 'calendar' && <button className="top-action sync-top-action" onClick={() => setGoogleOpen(true)}>{syncing ? '동기화 중' : snapshot.config.googleCalendarEnabled ? 'Google 캘린더' : 'Google 계정으로 연결'}</button>}
        {snapshot.config.overlayEnabled && <button className={`top-action ${overlayVisible ? 'active' : ''}`} aria-pressed={overlayVisible} onClick={() => void window.coolcalendar.showOverlay(!overlayVisible)}>바탕화면</button>}
        {view === 'calendar' && <button className="top-action" onClick={() => setTrashOpen(true)}>휴지통</button>}
        <WindowControls />
      </div>
    </header>
    <AppUpdates placement="banner" />

    <SchoolWorkspace onSuccess={message => notify(message, 'success')} channelModes={schoolAlerts.preferences.channels ?? {}} onChannelMode={(id, mode) => schoolAlerts.setPreferences({ ...schoolAlerts.preferences, channels: { ...schoolAlerts.preferences.channels, [id]: mode } })} desktopAlerts={schoolAlerts.preferences.enabled} onToggleAlerts={() => schoolAlerts.setPreferences({ ...schoolAlerts.preferences, enabled: !schoolAlerts.preferences.enabled })} onSettings={() => setSettingsOpen(true)} school={school} view={view} onView={setView}
      mail={{ popupMode: snapshot.config.mailWindowMode === 'popup', dockReader: snapshot.config.popupReaderMode === 'right', onPopup: openPopupInbox, onArchive: openArchive, searchScope: snapshot.directory.mailboxLocked ? '' : localSource, connected: snapshot.directory.connected, accountId: snapshot.directory.accountActive ? snapshot.directory.account?.officeId : undefined, unread: unreadCount, sent: sentCount, filter: readFilter, archiveId, onSelect: openMailbox, onOpen: openSourceMessage, directoryContent: sourceSwitch => currentMailbox && snapshot.directory.accountActive ? <DirectoryPanel sourceSwitch={sourceSwitch} key={mailboxScope} directory={snapshot.directory} onMessage={keys => launchComposer(keys.length === 1 ? { recipientKey: keys[0] } : { recipientKeys: keys, fresh: true })}/> : <>{sourceSwitch ? <div className="school-directory-offline">{sourceSwitch}</div> : <h1>조직도</h1>}<div className="work-empty"><p>조직도를 보려면 쿨메신저에 로그인해 주세요.</p><button className="button primary" onClick={() => openMessengerAccount()}>쿨메신저 로그인</button></div></>, onCompose: composeMessage, onNewMessage: () => mailboxScope ? launchComposer({ fresh: true }) : openMessengerAccount(), hasComposer: drafts.some(item => item.open), draftCount: drafts.length, onDrafts: mailboxScope ? () => setDraftsOpen(true) : undefined, onConnect: openMessengerAccount, onLogout: () => void logoutCoolMessenger(), loggingOut: messengerLoggingOut }}
      announcementOpener={announcementOpener}
      homeCalendar={{ events: allCalendarEvents, selectDate, schoolEvents, groups:school.data?.calendar?.groups, openSchoolEvent:openImportedEvent }}
      messageContent={messageContent} surveyContent={<SurveyInbox key={snapshot.config.messageStateDbId} connected={snapshot.directory.connected} refreshKey={messagePageReloadKey} onCompose={()=>setSurveyComposeOpen(true)} onConnect={openMessengerAccount}/>} calendarContent={calendarContent} selectedId={selectedTaskId} onSelect={setSelectedTaskId} />

    {mailWindows.render(({ data, id }) => {
      if (!data || 'notification' in data) return <PopupInbox windowId={id} snapshot={snapshot} lastRead={lastRead} peer={messagePeerLabel}
        onRead={readPopup} renderReader={renderPopupReader} notification={data?.notification}
        archive={{ scope: archiveScope, folders, error: archiveError, open: openArchive, reload: () => setArchiveRevision(n => n + 1),
          manage: school.connection?.authenticated ? updateArchiveFolder : undefined }}
        onFull={(filter, query, type, id) => { openMailbox(filter, id); setQuery(query); setDebouncedQuery(query); setMessageFilter(type) }}
        onOpen={openReader} onCompose={keys => launchComposer({ fresh: true, recipientKeys: keys })}
        onLogin={() => { void window.coolcalendar.showMain(); openMessengerAccount() }}/>
      const { message, term } = data
      return <aside className="unified-message-detail" aria-label="쪽지 내용">
        {renderPopupReader(message, term)}
      </aside>
    })}
    {managingFolders && folders && <ArchiveManager initialId={archiveId} key={archiveScope} folders={folders}
      onClose={() => setManagingFolders(false)} onUpdate={updateArchiveFolder}/>}
    {messengerLoginMode && <MessengerAccountModal hasSavedPassword={snapshot.directory.hasSavedPassword} account={snapshot.directory.account} initial={messengerLoginMode === 'initial'} onClose={() => setMessengerLoginMode(null)} onLogin={loginCoolMessenger} />}
    {editor && (currentMailbox || !editor.message) && <EventEditor {...calendarEditorProps} initialTime={editor.initialTime}
      key={school.connection?.serverUrl + '/' + school.data?.user.id} event={editor.event} message={editor.message}
      suggestion={editor.suggestion} date={editor.date || (editor.message ? undefined : selectedDate)} onClose={() => setEditor(null)}/>}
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
    {googleOpen && <GoogleCalendarModal syncing={syncing} onClose={() => setGoogleOpen(false)} />}
    {trashOpen && <TrashModal onClose={() => setTrashOpen(false)} onChanged={() => void refresh()} notify={notify} />}
    {toast && <Toast {...toast} onClose={() => setToast(null)} />}
  </div>
}

const mailScaleKey = 'mail.bodyScale'
function readMailScale(): number {
  const value = Number(localStorage.getItem(mailScaleKey))
  return value >= 70 && value <= 200 && value % 10 === 0 ? value : 100
}

function MessageDetail({ standalone, closeSideReader, onOpenWindow, wide, onToggleWidth, onBack, onPrevious, onNext, onReveal, searchTerm, message, archiveButton, analysisEnabled, analysis, linkedEvent, analyzing, recalling, onRecall, onAnalyze, onReviewSuggested, onOpenLinkedEvent, onSchedule, connected, onReply, onForward, onResend, canResend }: {
  standalone?: boolean; closeSideReader?: () => void; onOpenWindow: () => void
  onPrevious?: () => void; onNext?: () => void
  wide: boolean; onToggleWidth: () => void; onBack: () => void; onReveal?: () => void
  searchTerm: string; archiveButton: React.ReactNode
  message: Message; analysisEnabled: boolean; analysis?: MessageAnalysis; linkedEvent?: CalendarEvent; analyzing: boolean; recalling: boolean; onRecall: () => void; onAnalyze: () => void; onReviewSuggested: () => void; onOpenLinkedEvent: () => void; onSchedule: () => void; connected: boolean; onReply: () => void; onForward: () => void; onResend: () => void; canResend: boolean
}): React.JSX.Element {
  const hasCc = message.direction === 'send' && message.receipts.some(r => r.cc)
  const [printBody, setPrintBody] = useState<HTMLDivElement | null>(null)
  const [printout, setPrintout] = useState<HTMLElement | null>(null)
  const received = message.direction === 'recv'
  const peer = messagePeerLabel(message)
  const expandLabel = wide ? '목록과 함께 보기 (Esc)' : '넓게 보기'
  const sentParty = (cc: boolean) => {
    const group = message.receipts.filter(r => !!r.cc === cc)
    return <span className="mail-sent-party">
      <MailPerson value={group[0]?.recipient || (hasCc ? '정보 없음' : peer)}/>
      {group.length > 1 && <span className="mail-party-count"> 외 {group.length - 1}명</span>}
    </span>
  }
  const timestamp = message.whenText.replace(/^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}:\d{2})(?::\d{2})?/, '$1.$2.$3  $4')

  const [bodyScale, setBodyScale] = useState(readMailScale)
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === mailScaleKey || event.key === null) setBodyScale(readMailScale())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  function resizeBody(percent: number): void {
    setBodyScale(percent)
    localStorage.setItem(mailScaleKey, String(percent))
  }

  const subject = <div className="mail-subject"><h3>{message.title || '(제목 없음)'}</h3></div>
  const sizeControls = <div className="mail-size" role="group" aria-label="본문 글자 크기">
    <button type="button" title="본문 글자 작게" aria-label="본문 글자 작게" disabled={bodyScale <= 70} onClick={() => resizeBody(bodyScale - 10)}>가−</button>
    <button type="button" title="기본 크기로 되돌리기" aria-label={`본문 크기 ${bodyScale}%, 기본 크기로 되돌리기`} onClick={() => resizeBody(100)}>{bodyScale}%</button>
    <button type="button" title="본문 글자 크게" aria-label="본문 글자 크게" disabled={bodyScale >= 200} onClick={() => resizeBody(bodyScale + 10)}>가+</button>
  </div>
  const sentAt = timestamp && <time title={message.whenText}>{timestamp}</time>

  return <div className="detail-content message-detail-content" data-received={received}>
    <header className="message-detail-header">
      {!standalone && <button type="button" className="mail-back" aria-label="쪽지 목록" title="쪽지 목록" onClick={onBack}><WorkIcon name="chevronLeft" size={19}/></button>}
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
          onClick={() => { if (standalone) void window.coolcalendar.showMain(); if (printBody) setPrintout(createMessagePrintout(message, peer, printBody)) }}><WorkIcon name="printer" size={16}/><span>인쇄</span></button>
      </div>
      {closeSideReader && <SideReaderActions onOpen={onOpenWindow} onClose={closeSideReader}/>}
      {!standalone && <>
      <div className="mail-paging" role="group" aria-label="쪽지 이동">
        <button type="button" className="mail-previous" title="이전 쪽지" aria-label="이전 쪽지" disabled={!onPrevious} onClick={onPrevious}><WorkIcon name="chevronUp" size={18}/></button>
        <button type="button" className="mail-next" title="다음 쪽지" aria-label="다음 쪽지" disabled={!onNext} onClick={onNext}><WorkIcon name="chevronDown" size={18}/></button>
      </div>
      <button type="button" className="mail-expand" aria-label={expandLabel} title={expandLabel} onClick={onToggleWidth}>
        <WorkIcon name={wide ? 'shrink' : 'expand'} size={16}/>
      </button>
      <OpenReaderButton onClick={onOpenWindow}/>
      </>}
    </header>
    {printout && <MessagePrintPreview printout={printout} title={message.title || '(제목 없음)'} onClose={() => setPrintout(null)} />}
    <div className="message-reading-scroll" tabIndex={0} role="region" aria-label="쪽지 본문과 첨부파일">
      {onReveal && <button className="detail-context-note" onClick={onReveal}>현재 필터에 없는 쪽지입니다. 목록에서 보기</button>}
      {!message.archiveScope && received && message.inOfficialInbox === false && <div className="detail-context-note" role="status">교무.zip에 저장된 쪽지입니다. 이 PC의 쿨메신저 받은 쪽지함에서는 아직 확인되지 않았습니다.</div>}
      <section className="detail-section message-detail-body" style={{ '--mail-body-scale': bodyScale / 100 } as React.CSSProperties}>
        <div className="mail-envelope">
          <table className="mail-fields" aria-label={received ? '받은 쪽지 정보' : '보낸 쪽지 정보'}>
            <tbody>
              <tr><th scope="row">제목</th><td>{subject}</td></tr>
              <tr className="mail-primary-party">
                <th scope="row">{received ? '보낸 사람' : '받는 사람'}</th>
                <td><div className="mail-party-line">
                  <div className="mail-party-details">
                    {received ? <MailPerson value={peer}/> : sentParty(false)}
                    {sentAt}
                  </div>
                  {!received && !hasCc && sizeControls}
                </div></td>
              </tr>
              {received && <>
                <RecipientRow key={`to:${message.key}`} label="받는 사람" recipients={message.recipients} controls={!message.ccRecipients?.length && sizeControls}/>
                {!!message.ccRecipients?.length && <RecipientRow key={`cc:${message.key}`} label="참조" recipients={message.ccRecipients} controls={sizeControls}/>}
              </>}
              {hasCc && <tr>
                <th scope="row">참조</th>
                <td><div className="mail-party-line">{sentParty(true)}{sizeControls}</div></td>
              </tr>}
            </tbody>
          </table>
          {message.scheduledFor && <div className="mail-schedule-time">예약 발송 · {new Date(message.scheduledFor).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}</div>}
        </div>
        <FormattedMessageBody key={`${message.direction}:${message.key}`} message={message} searchTerm={searchTerm} onBodyReady={setPrintBody}/>
      </section>
      {message.surveyId && <MessageSurvey message={message}
        onOpen={standalone ? () => void window.coolcalendar.showMain() : undefined}/>}
      {(message.attachments.length > 0 || message.linkUrl) && <MessageAttachments message={message} />}
      {analysisEnabled && !message.archiveScope && message.direction === 'recv' && <details key={`summary:${message.key}`} className={`ai-card message-summary ${analysis?.error ? 'has-error' : ''}`}>
        <summary className="message-summary-toggle"><span className="message-summary-label"><b>쪽지 정리</b></span><span className="message-summary-meta">{analyzing ? '정리 중…' : analysis?.error ? '정리 실패' : analysis ? '요약 있음' : ''}<span className="summary-expand">펼치기</span><span className="summary-collapse">접기</span><span className="summary-chevron" aria-hidden="true">⌄</span></span></summary>
        {analysis ? <>{analysis.error ? <p className="form-error">{analysis.error}</p> : <><p>{analysis.summary || '요약 내용이 없습니다.'}</p><div className="analysis-grid"><span><small>할 일</small><b>{analysis.hasActionItem ? '있음' : '없음'}</b></span><span><small>날짜 후보</small><b>{analysis.dueDate || '없음'} {analysis.dueTime}</b></span></div>{analysis.reason && <details><summary>정리 기준</summary><p>{analysis.reason}</p></details>}</>}</> : <p>핵심 내용과 일정 후보를 간단히 정리할 수 있습니다.</p>}
        <button className="button ai-button" disabled={analyzing} onClick={onAnalyze}>{analyzing ? <><span className="spinner" /> 정리 중…</> : analysis ? '다시 정리' : '메시지 정리'}</button>
      </details>}
      {message.direction === 'send' && <MessageReceiptCard message={message} recalling={recalling} onRecall={onRecall}/>}
      {!message.archiveScope && !linkedEvent && received && analysis?.shouldCreateEvent && !analysis.autoCreatedEventPath &&
        <footer className="detail-actions"><button className="button secondary" disabled={analyzing} onClick={onReviewSuggested}>일정 후보 확인</button></footer>}
    </div>
  </div>
}

function ReceiptList({ rows, label }: { rows: Message['receipts']; label: string }) {
  const [filter, setFilter] = useState<'all' | 'read' | 'pending'>('all')
  const [query, setQuery] = useState('')
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  const needle = normalize(query)
  const matching = needle ? rows.filter(row => normalize(mailDisplayName(row.recipient)).includes(needle)) : rows
  const read = matching.filter(row => row.received).length
  const visible = filter === 'all' ? matching : matching.filter(row => row.received === (filter === 'read'))
  const filters = [
    ['all', '전체', matching.length],
    ['read', '읽음', read],
    ['pending', '미확인', matching.length - read]
  ] as const
  return <div className="receipt-list">
    {rows.length > 3 && <div className="receipt-tools">
      <div className="receipt-filters" role="group" aria-label={label + ' 읽음 상태 필터'}>
        {filters.map(([id, title, count]) => <button key={id} type="button" data-filter={id}
          aria-pressed={filter === id} onClick={() => setFilter(id)}>{title} <span>{count}</span></button>)}
      </div>
      {rows.length > 7 && <label className="receipt-search">
        <WorkIcon name="search" size={14}/>
        <input type="search" value={query} aria-label={label + ' 이름 또는 업무 검색'} placeholder="이름·업무 검색"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') } }}/>
      </label>}
    </div>}
    <div className="receipt-scroll" key={filter + ':' + needle}>
      <table className="receipt-table" aria-label={label + ' 읽음 상태'}>
        <thead><tr><th scope="col">이름·업무</th><th scope="col">상태</th><th scope="col">읽은 시각</th></tr></thead>
        <tbody>
          {visible.map(receipt => <tr className="receipt-row" key={receipt.memberKey}>
            <td className="receipt-person"><MailPerson value={receipt.recipient}/></td>
            <td><span className="receipt-status" data-read={receipt.received}>
              <WorkIcon name={receipt.received ? 'check' : 'clock'} size={13}/>{receipt.received ? '읽음' : '미확인'}
            </span></td>
            <td className="receipt-result">{receipt.receivedAt
              ? <time title={receipt.receivedAt}>{receipt.receivedAt.replace(/\s*\((?:[A-Za-z]{3}|[일월화수목금토])\)\s*$/, '')}</time>
              : '—'}</td>
          </tr>)}
        </tbody>
      </table>
      {!visible.length && <p className="receipt-no-match" role="status">
        {needle ? '조건에 맞는 사람이 없습니다.' : filter === 'pending' ? '모두 읽었습니다.' : '아직 읽은 사람이 없습니다.'}
      </p>}
    </div>
  </div>
}

function MessageReceiptCard({ message, recalling, onRecall }: {
  message: Message; recalling: boolean; onRecall: () => void
}): React.JSX.Element {
  const receivedCount = message.receipts.filter(receipt => receipt.received).length
  const pending = message.receipts.length - receivedCount
  const confirmed = message.memoId > 0
  return <section className="receipt-card" aria-label="읽음 확인">
    <header>
      <h4>읽음 확인</h4>
      {!!message.receipts.length && (message.receipts.length <= 3 || message.receipts.some(r => r.cc)) && <span className="receipt-total">{receivedCount}명 읽음 · {pending}명 미확인</span>}
    </header>
    {!confirmed && !message.recalled && <p className="receipt-warning" role="status">
      <b>서버 접수 미확인</b> · 중복 발송을 피하려면 재전송 전에 수신자에게 확인하세요.
    </p>}
    {message.receipts.length > 0 ? <ReceiptTabs rows={message.receipts} isRead={receipt => receipt.received}>
      {(visible, label) => <ReceiptList key={label} rows={visible} label={label}/>}
    </ReceiptTabs> : <p className="receipt-empty">수신자 정보를 확인할 수 없습니다.</p>}
    {!message.archiveScope && (message.recalled || receivedCount > 0 || confirmed) && <footer>
      {message.recalled || receivedCount > 0
        ? <><WorkIcon name="info" size={14}/>{message.recalled ? '쪽지 회수를 요청했습니다.' : '이미 읽은 사람이 있어 회수할 수 없습니다.'}</>
        : <button className="button recall-button" disabled={recalling} onClick={onRecall}>
          <WorkIcon name="undo" size={14}/>{recalling ? '회수 중…' : '쪽지 회수'}
        </button>}
    </footer>}
  </section>
}
