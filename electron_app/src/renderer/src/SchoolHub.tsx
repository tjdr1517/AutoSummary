import { TimetableWorkspace } from './TimetableWorkspace'
import { AssignmentDialog } from './AssignmentCorrection'
import { confirmAction } from './confirmation'
import { HomeTimetable, TimetableSettings } from './TeacherTimetables'
import { SchoolAdministration } from './SchoolAdministration'
import { ProfileAvatarScope, ProfileEditor, UserAvatar } from './SchoolProfiles'
import { AnnouncementList, AnnouncementDetail, AnnouncementEditor, PendingAnnouncements } from './SchoolAnnouncements'
import { ChannelView, ChannelResources, ChannelJump } from './ChannelResources'
import { ChannelGroups, SchoolSearch, useStoredState } from './CollaborationTools'
import { Activity, Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Message, MessageReadFilter } from '../../shared/types'
import type { ChannelFile, SchoolTask, WorkStatus } from '../../shared/school'
import { SchoolLogin, TaskEditor, TaskDetail, PasswordModal, type WorkDraft } from './SchoolWorkspace'
import { ChannelConversation } from './SchoolChat'
import { ChannelEditor } from './ChannelEditor'
import { ChannelBrowser, ChannelInvite } from './ChannelBrowser'
import { ChannelTasks } from './ChannelTasks'
import { TaskManager, type TaskFilter, type TaskFocus } from './TaskManager'
import { schoolError, taskStatus, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import { WorkLinks } from './WorkLinks'
import { groupTaskNews, taskNewsLabel } from '../../shared/task-notifications'
import { mentionsEveryone } from '../../shared/mentions'
import { allowsChannelAlert, type ChannelAlertMode, channelAttention, messageNotifications } from './school-notifications'
import './school.css'
import './school-hub.css'
import './school-usability.css'
import './notice-layout.css'
import './notice-page.css'

export type HubView = 'timetable-management' | 'administration' | 'home' | 'activity' | 'directory' | 'tasks' | 'channel' | 'messages' | 'surveys' | 'calendar' | 'links' | 'channels' | 'search'

const mainNavigation = [
  { id: 'home', label: '홈', icon: 'home' },
  { id: 'activity', label: '알림', icon: 'activity' },
  { id: 'directory', label: '조직도', icon: 'people' },
  { id: 'messages', label: '쪽지', icon: 'inbox' },
  { id: 'tasks', label: '업무', icon: 'tasks' },
  { id: 'calendar', label: '캘린더', icon: 'calendar' },
  { id: 'links', label: '링크 모음', icon: 'link' }
] as const

type TabPanelProps = { active: boolean; children: ReactNode }

function OnceVisited({ active, children }: TabPanelProps): React.JSX.Element | null {
  const [visited, setVisited] = useState(active)
  if (active && !visited) setVisited(true)
  if (!active && !visited) return null
  return <>{children}</>
}

function TabPanel({ active, children }: TabPanelProps): React.JSX.Element {
  return <OnceVisited active={active}><Activity mode={active ? 'visible' : 'hidden'}>{children}</Activity></OnceVisited>
}

export interface MailIntegration {
  searchScope?: string
  connected: boolean; accountId?: string; loggingOut: boolean; unread: number; sent: number; filter: MessageReadFilter
  archiveId: string | null; onSelect: (filter: MessageReadFilter) => void; onOpen: (message: Message, searchTerm?: string) => void
  hasComposer?: boolean; draftCount?: number; onDrafts?: () => void
  directoryContent: ReactNode; onCompose: () => void; onNewMessage: () => void; onConnect: () => void; onLogout: () => void
}
export function SchoolWorkspace({ onSuccess, onSettings, channelModes, onChannelMode, desktopAlerts = true, onToggleAlerts, school, view, onView, mail, messageContent, surveyContent, calendarContent, selectedId, onSelect }: {
  onSuccess: (message: string) => void; channelModes: Record<string,ChannelAlertMode>; onChannelMode: (id:string, mode:ChannelAlertMode) => void; desktopAlerts?: boolean; onToggleAlerts?: () => void
  onSettings: () => void; school: SchoolState; view: HubView; onView: (view: HubView) => void; mail: MailIntegration; messageContent: ReactNode; surveyContent: ReactNode; calendarContent: ReactNode; selectedId: string | null; onSelect: (id: string | null) => void
}): React.JSX.Element {
  const setView = onView
  const isMailView=view==='messages'||view==='surveys'
  const lastMailView = useRef<'messages' | 'surveys'>('messages')
  useEffect(() => { if (view === 'messages' || view === 'surveys') lastMailView.current = view }, [view])
  const [channelTaskId, setChannelTaskId] = useState<string | null>(null)
  const usesSchoolContent = view !== 'directory' && !(view === 'search' && mail.searchScope) && !isMailView && view !== 'calendar'
  const taskListArea=useRef<HTMLDivElement>(null)
  const taskListPosition=useRef(0)
  const taskListTrigger=useRef<HTMLElement | null>(null)
  const [submissionPage, setSubmissionPage] = useState<{ id: string; entry: 'submissions' | 'compose' } | null>(null)
  const [correction, setCorrection] = useState<{ scope: string; taskId: string; requestId?: string } | null>(null)
  useEffect(() => {
    if (submissionPage && selectedId !== submissionPage.id) setSubmissionPage(null)
  }, [selectedId, submissionPage])
  function openTaskPage(id: string, entry?: 'submissions' | 'compose'): void {
    setSubmissionPage(entry ? { id, entry } : null)
    taskListPosition.current=taskListArea.current?.scrollTop || 0
    taskListTrigger.current=document.activeElement instanceof HTMLElement ? document.activeElement : null
    onSelect(id)
  }
  function closeTaskDetail(): void {
    if (view === 'channel') setChannelTaskId(null)
    else onSelect(null)
    if(view==='tasks') requestAnimationFrame(()=>{
      if(taskListArea.current) taskListArea.current.scrollTop=taskListPosition.current
      if(taskListTrigger.current?.isConnected) taskListTrigger.current.focus({preventScroll:true})
    })
  }
  const [taskListRevision,setTaskListRevision] = useState(0)
  const [taskFocus,setTaskFocus] = useState<TaskFocus | undefined>(undefined)
  function focusTasks(scope: TaskFilter, focus: TaskFocus = {}): void {
    setView('tasks'); onSelect(null); setFilter(scope); setTaskFocus(focus); setTaskListRevision(n=>n+1)
  }
  const [channelId, setChannelId] = useState<string | null>(null), [channelEditor, setChannelEditor] = useState(false)
  const channelSearchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (view === 'channels') channelSearchInput.current?.focus()
  }, [view])
  const openChannelId = useRef<string | null>(null)
  openChannelId.current = view === 'channel' ? channelId : null
  const [channelMode, setChannelMode] = useState<'conversation' | 'tasks' | 'files' | 'pinned' | 'messages' | 'announcements'>('conversation')
  const [threadId, setThreadId] = useState<string | null>(null), [inviteOpen, setInviteOpen] = useState(false)
  const [attachments, setAttachments] = useState<Record<string, ChannelFile[]>>({})
  const activeUser = useRef(''); activeUser.current = school.data?.user.id || ''
  const scope = `school:${school.connection?.serverUrl || ''}:${school.data?.user.id || ''}`
  const [filter, setFilter] = useStoredState<TaskFilter>(`${scope}:task-list:scope`, 'mine')
  const [filedIds, setFiledIds, filingError] = useStoredState<string[]>(`${scope}:task-list:personal-archive`, [])
  const filed = useMemo(() => new Set(filedIds), [filedIds])
  function fileTask(id: string, archive: boolean): void {
    setFiledIds(ids => archive ? [...new Set([...ids, id])] : ids.filter(item => item !== id))
    onSuccess(archive ? '내 보관함으로 옮겼습니다.' : '내 업무 목록에 복원했습니다.')
  }
  const [drafts, setDrafts, draftError] = useStoredState<Record<string,string>>(`${scope}:drafts`, {})
  const [showAnnouncementDiscussion,setShowAnnouncementDiscussion] = useState(false)
  const noticeListArea = useRef<HTMLDivElement>(null)
  const noticeListPosition = useRef(0)
  const noticeListTrigger = useRef<HTMLElement | null>(null)
  const [announcementCategory,setAnnouncementCategory] = useState('')
  const [announcementListRevision,setAnnouncementListRevision] = useState(0)
  const [announcementId,setAnnouncementId] = useState<string|null>(null), [announcementEditor,setAnnouncementEditor] = useState(false)
  const [directOpen,setDirectOpen] = useState(false), [jumpOpen,setJumpOpen] = useState(false)
  const [editor, setEditor] = useState<{ task?: SchoolTask; draft?: WorkDraft } | null>(null)
  const [timetableHasDraft, setTimetableHasDraft] = useState(false)
  const [adminHasDraft, setAdminHasDraft] = useState(false), [passwordOpen, setPasswordOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const accountPopover = useRef<HTMLDivElement>(null)
  const [timetableSettingsScope, setTimetableSettingsScope] = useState<string | null>(null)
  useEffect(() => { setTimetableSettingsScope(null) }, [scope])
  const [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), busyRef = useRef(false)
  const { data, online } = school, user = data?.user
  const serverState = online ? 'online' : school.connection?.authenticated === false ? 'signedOut' : school.error ? 'offline' : 'checking'
  const serverLabel = { online: '학교 서버 연결됨', signedOut: '학교 계정 로그인 필요', offline: '학교 서버 미연결', checking: '학교 서버 연결 확인 중' }[serverState]
  const canManageTimetable = user?.role === 'admin' || user?.role === 'timetable_manager'
  const canLinkTimetable = online && !user?.mustChangePassword && (!data?.organization?.readOnly || user?.role === 'admin')
  const users = useMemo(() => new Map(data?.users.map((person) => [person.id, person]) ?? []), [data?.users])
  const name = (id: string): string => users.get(id)?.name || '알 수 없는 사용자'
  const readTaskNews = useCallback(async (ids: number[]): Promise<void> => {
    if (data?.capabilities?.taskNotificationRead) {
      for (let i=0;i<ids.length;i+=500) await window.coolcalendar.school.request('read-notifications',{ids:ids.slice(i,i+500)})
    } else {
      for (const id of ids) await window.coolcalendar.school.request('read-notifications',{id})
    }
    await school.refresh()
  },[scope,data?.capabilities?.taskNotificationRead,school.refresh])
  const currentUserId = user?.id || '', allTasks = data?.tasks ?? [], channels = data?.channels ?? []
  const correctionTask = correction?.scope === scope ? allTasks.find(t => t.id === correction.taskId) : undefined
  function openCorrection(taskId: string, requestId?: string): void { setCorrection({ scope, taskId, requestId }) }
  const taskNews = groupTaskNews(data?.notifications || [])
  const visibleNewsCount = allTasks.filter(t => taskNews.has(t.id) && !filed.has(t.id)).length
  const activeTaskId = view === 'channel' && channelTaskId ? channelTaskId : selectedId
  useEffect(() => { school.selectTask(activeTaskId); return () => school.selectTask(null) }, [activeTaskId, school.selectTask])
  const selectedSummary = allTasks.find(task => task.id === selectedId)
  const selected = selectedSummary?.detailsOmitted ? undefined : selectedSummary, channel = channels.find((item) => item.id === channelId)
  const channelTask = allTasks.find(task => task.id === channelTaskId && !task.detailsOmitted)
  const channelTaskCount = allTasks.filter(task => task.sharedChannelId === channel?.id && !task.archived && task.status !== 'done').length
  const pendingAnnouncements = data?.pendingAnnouncements || [], announcementChannel = channels.find(c=>c.announcements)
  const attentionMessages = messageNotifications(data).filter(m => allowsChannelAlert(channelModes[m.channelId], m.kind))
  const activityAnnouncements = pendingAnnouncements.filter(item => allowsChannelAlert(channelModes[item.channelId]))
  const unread = attentionMessages.length + mail.unread + (data?.notifications.length || 0) + activityAnnouncements.length
  const hasActivity = unread > 0 || channels.some(c => c.unread > 0 && allowsChannelAlert(channelModes[c.id]))
  const listedTasks = allTasks.filter(task => !task.archived && !filed.has(task.id))
  const mine = listedTasks.filter(task => task.members.some(member => member.userId === currentUserId && member.role === 'assignee'))
  const pending = mine.filter((task) => taskStatus(task, currentUserId, true) !== 'done')
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const dueToday = pending.filter((task) => task.dueDate === today)
  const reviews = listedTasks.filter(task => task.creatorId === currentUserId && (task.kind==='submission' ? task.members.some(m=>m.role==='assignee' && m.status==='review') : task.status==='review'))
  useEffect(() => { setEditor(null); setAdminHasDraft(false); setProfileOpen(false); setPasswordOpen(false); setChannelEditor(false); setNotice(''); setDirectOpen(false); setJumpOpen(false); setAnnouncementId(null); setAnnouncementCategory(''); setAnnouncementEditor(false); setAttachments({}); setChannelId(null); setChannelMode('conversation'); setThreadId(null); setInviteOpen(false); setChannelTaskId(null); onSelect(null) }, [scope])
  useEffect(() => { setNotice('') }, [selectedId])
  async function act(fn: () => Promise<unknown>, success = ''): Promise<void> {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setNotice('')
    try { await fn(); if (success) onSuccess(success); await school.refresh() }
    catch (reason) { setNotice(schoolError(reason)); await school.refresh() }
    finally { busyRef.current = false; setBusy(false) }
  }
  useEffect(() => {
    if (view === 'administration' && user && user.role !== 'admin') setView('home')
  }, [view, user?.role, setView])
  useEffect(()=>{
    const key=(event:KeyboardEvent):void=>{if(data?.capabilities?.collaboration && !document.querySelector('[role="dialog"]') && (event.ctrlKey||event.metaKey) && (event.key.toLowerCase()==='k'||(event.key.toLowerCase()==='f'&&view!=='messages'&&view!=='links'))){event.preventDefault();if(event.key.toLowerCase()==='k')setJumpOpen(true);else if(view==='channel'){setChannelMode('messages');setThreadId(null)}else setView('search')}}
    window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)
  },[view,data?.capabilities?.collaboration])
  function openMailbox(filter: MessageReadFilter): void { setView('messages'); mail.onSelect(filter) }
  function openChannel(id: string, rootId: string | null = null): void {
    const target = channels.find(c => c.id === id)
    if (target?.hidden && online) {
      void window.coolcalendar.school.request('set-direct-hidden', { channelId: id, hidden: false })
        .then(() => school.refresh()).catch(reason => setNotice(schoolError(reason)))
    }
    const isAnnouncement = Boolean(target?.announcements)
    setChannelTaskId(null); setView('channel'); setChannelMode(isAnnouncement ? 'announcements' : 'conversation'); setChannelId(id); setThreadId(isAnnouncement ? null : rootId); setInviteOpen(false)
    if (isAnnouncement && rootId) { setAnnouncementId(rootId); setShowAnnouncementDiscussion(true) }
  }
  function openAnnouncement(id:string, questions = false):void { if(announcementChannel){
    if(!announcementId){
      const list=noticeListArea.current?.querySelector<HTMLElement>('.announcement-page')
      noticeListPosition.current=list?.scrollTop || 0
      noticeListTrigger.current=list?.contains(document.activeElement) ? document.activeElement as HTMLElement : null
    }
    openChannel(announcementChannel.id);setAnnouncementId(id);setShowAnnouncementDiscussion(questions)
  } }
  function closeAnnouncement(): void {
    setAnnouncementId(null); setShowAnnouncementDiscussion(false)
    requestAnimationFrame(() => {
      const list=noticeListArea.current?.querySelector<HTMLElement>('.announcement-page')
      if(list)list.scrollTop=noticeListPosition.current
      const target=noticeListTrigger.current?.isConnected ? noticeListTrigger.current : list?.querySelector<HTMLElement>('.announcement-list-item, input')
      target?.focus({preventScroll:true})
    })
  }
  function openChannelResource(id:string):void { if(channel?.announcements)openAnnouncement(id,true);else {setChannelMode('conversation');setThreadId(id)} }
  useEffect(()=>window.coolcalendar.school.onAnnouncement?.(id=>openAnnouncement(id)),[announcementChannel?.id])
  useEffect(() => window.coolcalendar.school.onNotification?.(target => {
    if (target.channelId) openChannel(target.channelId, target.rootId || null)
    else if (target.taskId) {
      const notes = taskNews.get(target.taskId)
      if (notes?.length) openTaskNotification(notes[0].id, target.taskId)
      else { setView('tasks'); onSelect(target.taskId) }
    }
  }), [scope, channels, data])
  function openChannelAlert(item: typeof channels[number]): void {
    if (item.id === channelId && view !== 'channel') { setView('channel'); return }
    const next = channelAttention(attentionMessages, item.id).at(-1)
    openChannel(item.id, online && next ? attentionRoot(next) : null)
  }
  function attentionRoot(message: (typeof attentionMessages)[number]): string | null {
    return message.kind === 'direct' || (message.messageId === message.rootId && channels.some(c => c.id === message.channelId && c.direct)) ? null : message.rootId
  }
  function channelButton(item: typeof channels[number]): React.JSX.Element {
    const attention = channelAttention(attentionMessages, item.id).length
    const hasUnread = item.unread > 0 || attention > 0 || Boolean(item.pendingAnnouncements)
    const starred = item.starred && !item.direct && !item.announcements
    const hint = [starred ? '즐겨찾기' : '', item.unread > 0 ? (item.announcements ? '안 읽은 공지 ' : '새 메시지 ') + item.unread + '개' : '', attention > 0 ? '내 알림 ' + attention + '개' : '', item.pendingAnnouncements ? '확인 필요한 공지 ' + item.pendingAnnouncements + '개' : ''].filter(Boolean).join(' · ')
    const openButton = <button key={item.id} className={`${view === 'channel' && channelId === item.id ? 'active' : ''} ${hasUnread ? 'unread' : ''}`} aria-current={view === 'channel' && channelId === item.id ? 'page' : undefined} aria-label={item.name + (hint ? ' · ' + hint : '')} title={hint || item.name} onClick={() => openChannelAlert(item)}>
      {starred && <i className="sidebar-favorite-star" aria-hidden="true">★</i>}
      <WorkIcon name={item.announcements ? 'announcement' : item.direct ? 'chat' : item.visibility === 'school' ? 'hash' : 'lock'} size={17} /><span>{item.name}</span>{item.announcements && Boolean(item.pendingAnnouncements) && <b className="announcement-sidebar-count">확인 필요 {item.pendingAnnouncements}</b>}{attention > 0 ? <b className="attention-badge" aria-label={`내 알림 ${attention}개`}>{attention > 99 ? '99+' : attention}</b> : item.unread > 0 && <i className={`channel-unread-dot ${item.announcements ? 'notice-unread-dot' : ''}`} aria-label={item.announcements ? `안 읽은 공지 ${item.unread}개` : '읽지 않은 메시지'} />}</button>
    if (!item.direct || !data?.capabilities?.directHiding) return openButton
    return <div key={item.id} className="direct-sidebar-row">{openButton}
      <button type="button" className="direct-hide-button" aria-label={item.name + ' 대화 목록에서 숨기기'} title="내 목록에서 숨기기" disabled={!online || busy} onClick={() => void hideDirect(item.id)}><WorkIcon name="close" size={15}/></button>
    </div>
  }
  async function hideDirect(id: string): Promise<void> {
    await act(async () => {
      await window.coolcalendar.school.request('set-direct-hidden', { channelId: id, hidden: true })
      if (openChannelId.current === id) {
        setThreadId(null); setChannelId(null); setView('home')
      }
    })
  }
  async function leaveChannel(): Promise<void> {
    if (!channel || !await confirmAction({ title: '채널에서 나갈까요?', subject: channel.name, description: '비공개 채널은 다시 초대받아야 들어갈 수 있습니다.', confirmLabel: '채널 나가기', destructive: true })) return
    await act(async () => { await window.coolcalendar.school.request('leave-channel', { channelId: channel.id }); setThreadId(null); setChannelId(null); setView('channels') })
  }
  function openTaskNotification(id: number, taskId: string): void {
    const task = allTasks.find(t => t.id === taskId)
    if (!task) {
      setView('activity')
      const notes = taskNews.get(taskId) || []
      if (notes.length) {
        setNotice(notes[0].message)
        void readTaskNews(notes.map(n => n.id)).catch(e => setNotice(schoolError(e)))
      }
      return
    }
    setView('tasks'); setFilter('news'); onSelect(taskId)
    const pending = task.pendingCorrections?.find(r => r.noticeId === id)
    if (pending && task.creatorId === currentUserId && !task.archived) openCorrection(taskId, pending.id)
  }
  function conversation(rootId?: string, announcementDiscussion = false): React.JSX.Element | null {
    const targetChannel = announcementDiscussion ? announcementChannel : channel
    if (!targetChannel) return null
    const activeChannel = targetChannel
    const key = rootId ? `${activeChannel.id}:${rootId}` : activeChannel.id
    return <ChannelConversation focusDiscussion={announcementDiscussion && showAnnouncementDiscussion} announcementDiscussion={announcementDiscussion} key={`${scope}:${key}:${online}`} channel={activeChannel} school={school} activeThreadId={threadId || undefined} threadId={rootId} onOpenAnnouncement={id=>openAnnouncement(id)} onCreateAnnouncement={()=>setAnnouncementEditor(true)} onOpenTask={id => { setAnnouncementId(null); setThreadId(null); setChannelTaskId(id) }} onOpenThread={id => { setChannelTaskId(null); setThreadId(id) }} onCloseThread={() => { const id=threadId;setThreadId(null);requestAnimationFrame(()=>{ const card=document.querySelector<HTMLElement>(`.channel-main [data-message-id="${id}"]`); const target=card?.querySelector<HTMLElement>('.channel-reply-link') || card || document.getElementById('channel-message-input');target?.focus({preventScroll:true}) }) }} files={attachments[key] || []} onFilesChange={update => { if (activeUser.current === currentUserId) setAttachments(current => ({ ...current, [key]: update(current[key] || []) })) }} draft={drafts[key] || ''} onDraftSent={value => { if (activeUser.current === currentUserId) setDrafts(current => ({ ...current, [key]: current[key] === value ? '' : current[key] })) }} onDraftChange={value => setDrafts(current => ({ ...current, [key]: value }))} onTaskDraft={draft => { if(announcementDiscussion)setAnnouncementId(null);setEditor({ draft }) }} />
  }
  return <ProfileAvatarScope scope={scope}><main className={`school-workspace school-hub unified-hub ${channelTask && view === 'channel' ? 'has-detail' : ''}`}>
      <aside className="hub-sidebar">
        <nav className="hub-navigation" aria-label="협업 메뉴">
          {mainNavigation.map(item => item.id === 'messages' ? <Fragment key={item.id}>
            <div className="hub-mail-entry">
              <button className={isMailView ? 'active' : ''} aria-current={isMailView ? 'page' : undefined}
                aria-expanded={isMailView} aria-controls="hub-mail-navigation" onClick={() => setView(lastMailView.current)}>
                <WorkIcon name={item.icon} size={19}/><span>{item.label}</span>
                {mail.unread > 0 && <b>{mail.unread > 99 ? '99+' : mail.unread}</b>}
              </button>
              {isMailView && <button className="hub-mail-more" popoverTarget="messenger-options"
                aria-label="쪽지 더보기" title="쿨메신저 계정 및 연결 상태"><WorkIcon name="more" size={17}/></button>}
            </div>
            <div id="hub-mail-navigation" className="hub-mail-navigation" role="group" aria-label="쿨메신저 쪽지" hidden={!isMailView}>
              <button disabled={!mail.connected && !mail.hasComposer && !mail.accountId} onClick={mail.onCompose}><WorkIcon name={mail.hasComposer ? 'edit' : 'plus'} size={14}/><span>{mail.hasComposer ? '작성 중인 쪽지' : '새 쪽지'}</span></button>
              <button className={view === 'messages' && mail.filter !== 'sent' ? 'selected' : ''} aria-current={view === 'messages' && mail.filter !== 'sent' ? (mail.archiveId ? 'location' : 'page') : undefined} onClick={() => openMailbox('inbox')}><WorkIcon name="inbox" size={14}/><span>받은 쪽지</span></button>
              <button className={view==='messages'&&!mail.archiveId && mail.filter === 'sent' ? 'selected' : ''} aria-current={view === 'messages' && !mail.archiveId && mail.filter === 'sent' ? 'page' : undefined} onClick={() => openMailbox('sent')}><WorkIcon name="send" size={14}/><span>보낸 쪽지</span></button>
              {mail.onDrafts && <button onClick={mail.onDrafts}><WorkIcon name="edit" size={14}/><span>임시보관함</span>{Boolean(mail.draftCount) && <small>{mail.draftCount}</small>}</button>}
              <button className={view==='surveys'?'selected':''} aria-current={view==='surveys'?'page':undefined} onClick={()=>setView('surveys')}><WorkIcon name="tasks" size={14}/><span>설문</span></button>
            </div>
          </Fragment> : <button key={item.id} className={view === item.id ? 'active' : ''} aria-current={view === item.id ? 'page' : undefined} onClick={() => setView(item.id)}>
            <WorkIcon name={item.icon} size={19}/><span>{item.label}</span>
            {item.id === 'activity' && unread > 0 && <b className="attention-badge" aria-label={`내 알림 ${unread}개`}>{unread > 99 ? '99+' : unread}</b>}
            {item.id === 'activity' && !unread && hasActivity && <i className="channel-unread-dot" aria-label="읽지 않은 채널 메시지" />}
            {item.id === 'tasks' && visibleNewsCount > 0 && <b className="attention-badge" aria-label={`새 소식이 있는 업무 ${visibleNewsCount}건`}>{visibleNewsCount>99?'99+':visibleNewsCount}</b>}
          </button>)}
          {announcementChannel && channelButton(announcementChannel)}
        </nav>
        <nav className="hub-channel-list" aria-label="대화 채널">
          <ChannelGroups key={scope} activeChannel={view === 'channel' ? channel : undefined} channels={channels} onBrowseChannels={online && data?.capabilities?.channelOrganization ? () => {
            setView('channels')
            channelSearchInput.current?.focus()
          } : undefined} render={channelButton} onCreateChannel={() => setChannelEditor(true)} createChannelDisabled={!online || !user || user.mustChangePassword || !data?.channels} onCreateDirect={data?.capabilities?.collaboration ? () => setDirectOpen(true) : undefined} createDirectDisabled={!online || !user || user.mustChangePassword} attentionCounts={Object.fromEntries(channels.map(c => [c.id, channelAttention(attentionMessages, c.id).length]))}>
            {user && !data?.channels && <p>대화 채널을 사용하려면 학교 서버를 업데이트하세요.</p>}{!user && <button className="hub-connect-school" onClick={() => setView('home')}><WorkIcon name="plus" size={17} /><span>학교 계정 연결</span></button>}
          </ChannelGroups>
        </nav>
        {isMailView && <div id="messenger-options" popover="auto" className="hub-account-popover messenger-options" aria-label="쿨메신저 계정">
          <div className="messenger-status">
            <strong>쿨메신저</strong>
            <span><i className="hub-server-dot" data-state={mail.connected ? 'online' : mail.accountId ? 'offline' : undefined} />
              {mail.connected ? '연결됨' : mail.accountId ? '연결 끊김' : '미연결'}</span>
          </div>
          {mail.accountId && <p title={mail.accountId}>{mail.accountId}</p>}
          {mail.accountId ? <button type="button" popoverTarget="messenger-options" popoverTargetAction="hide"
            disabled={mail.loggingOut} onClick={mail.onLogout}><WorkIcon name="arrow" size={16}/>쿨메신저 로그아웃</button>
            : !mail.connected && <button type="button" popoverTarget="messenger-options" popoverTargetAction="hide"
              onClick={mail.onConnect}><WorkIcon name="link" size={16}/>쿨메신저 로그인</button>}
        </div>}
        <div className="hub-sidebar-bottom">
          <button className="hub-profile hub-profile-trigger" popoverTarget="school-account-options" aria-label={`${user?.name || '교무.zip'} 더 보기`} aria-describedby="profile-server-status">
            <UserAvatar user={user} />
            <span className="hub-profile-name"><span className="hub-profile-identity"><b>{user?.name || '교무.zip'}</b><i className="hub-server-dot" data-state={serverState} aria-hidden="true"/></span><small>{user?.department || (user ? '학교 계정' : '계정 설정')}</small></span>
            <span className="hub-profile-more" aria-hidden="true">···</span>
            <span id="profile-server-status" role="tooltip">{serverLabel}</span>
          </button>
          <div id="school-account-options" ref={accountPopover} popover="auto" className="hub-account-popover" aria-label="계정 설정">
            <button onClick={() => { accountPopover.current?.hidePopover(); onSettings() }}><WorkIcon name="settings" size={17}/><span>설정</span></button>
            {user && data?.capabilities?.timetableSelection && <button disabled={!canLinkTimetable} onClick={() => { accountPopover.current?.hidePopover(); setTimetableSettingsScope(scope) }}><WorkIcon name="calendar" size={17}/><span>내 시간표 설정</span></button>}
            {user && data?.capabilities?.profiles && <button disabled={!online || user.mustChangePassword} onClick={() => { accountPopover.current?.hidePopover(); setProfileOpen(true) }}><WorkIcon name="people" size={17} /><span>내 프로필</span></button>}
            {user && data?.capabilities?.collaboration && <button aria-pressed={desktopAlerts} onClick={onToggleAlerts}><WorkIcon name="activity" size={17}/><span>학교 활동 알림</span><b>{desktopAlerts?'켜짐':'꺼짐'}</b></button>}
          {!user?.mustChangePassword && (user?.role === 'admin' || (canManageTimetable && data?.capabilities?.timetableChanges)) && <div className="hub-account-management" role="group" aria-label="관리 메뉴">
            <span className="hub-account-group-label">관리</span>
            {canManageTimetable && data?.capabilities?.timetableChanges && <button className={view === 'timetable-management' ? 'active' : ''} aria-current={view === 'timetable-management' ? 'page' : undefined} disabled={!online} onClick={() => { accountPopover.current?.hidePopover(); setView('timetable-management') }}>
              <WorkIcon name="calendar" size={18}/><span>시간표 관리</span>
            </button>}
            {user?.role === 'admin' && <button className={view === 'administration' ? 'active' : ''} aria-current={view === 'administration' ? 'page' : undefined} disabled={!online} onClick={() => { accountPopover.current?.hidePopover(); setView('administration') }}>
              <WorkIcon name="settings" size={18}/><span>학교 관리 센터</span>
            </button>}
          </div>}
            {user && <><button onClick={()=>{accountPopover.current?.hidePopover();setPasswordOpen(true)}}><WorkIcon name="lock" size={17}/><span>비밀번호 변경</span></button><button className="hub-account-logout" disabled={busy} onClick={()=>{accountPopover.current?.hidePopover();void act(async () => { await window.coolcalendar.school.logout(); school.reset(); await school.refresh() })}}><WorkIcon name="arrow" size={17}/><span>로그아웃</span></button></>}
          </div>
        </div>
      </aside>
      <section className={`hub-content ${view === 'channel' ? 'is-channel' : ''}`}>
        {data?.organization && (data.organization.readOnly || data.organization.description) && <div className="school-organization-notice">{data.organization.readOnly && <b>읽기 전용 운영 중 · </b>}{data.organization.description || '현재 일반 교직원은 내용을 조회할 수 있습니다.'}</div>}
        {school.error && usesSchoolContent && <div className="work-alert" role="alert">{data && !online ? '오프라인 · 이 PC에 마지막으로 저장된 내용을 보고 있습니다.' : school.error}</div>}
        {view !== 'links' && draftError && <div className="work-alert" role="alert">{draftError}</div>}
        {view === 'tasks' && filingError && <div className="work-alert" role="alert">보관함을 이 PC에 저장하지 못했습니다. 창을 닫으면 이번 변경이 사라질 수 있습니다.</div>}
        {view !== 'links' && notice && <div className="work-alert" role="status">{notice}<button aria-label="안내 닫기" onClick={() => setNotice('')}>×</button></div>}
        {user?.role === 'admin' && !user.mustChangePassword && <OnceVisited active={view === 'administration' || adminHasDraft}><section className="hub-admin-page" hidden={view !== 'administration'} aria-label="학교 관리 센터">
          <SchoolAdministration key={scope} school={school} active={view === 'administration'} onDirty={setAdminHasDraft} onCreate={kind => { if (kind === 'channels') setChannelEditor(true); else if (kind === 'announcements') setAnnouncementEditor(true); else setEditor({}) }} />
        </section></OnceVisited>}
        {canManageTimetable && user && !user.mustChangePassword && <OnceVisited active={view === 'timetable-management' || timetableHasDraft}><section className="hub-admin-page" hidden={view !== 'timetable-management'}><TimetableWorkspace key={scope} school={school} onDirty={setTimetableHasDraft}/></section></OnceVisited>}
        <TabPanel active={view === 'directory'}><section className="directory-page" aria-label="조직도">{mail.directoryContent}</section></TabPanel>
        <section className="hub-mail-slot" hidden={view !== 'messages'} aria-label="쪽지 공간">{messageContent}</section>
        <section className="hub-mail-slot" hidden={view !== 'surveys'} aria-label="설문 공간"><OnceVisited active={view === 'surveys'}>{surveyContent}</OnceVisited></section>
        <section className="hub-calendar-slot" hidden={view !== 'calendar'} aria-label="캘린더 공간">{calendarContent}</section>
        {(mail.searchScope || (user && !user.mustChangePassword)) && <TabPanel active={view === 'search'}><SchoolSearch key={JSON.stringify([scope, mail.searchScope, data?.capabilities?.collaboration, user?.mustChangePassword])} school={school} mailScope={mail.searchScope} onOpenMail={mail.onOpen} onOpen={async result=>{if(result.taskId){setView('tasks');onSelect(result.taskId)}else if(result.channelId&&result.rootId){if(!channels.some(c=>c.id===result.channelId)){await window.coolcalendar.school.request('join-channel',{channelId:result.channelId});await school.refresh()}openChannel(result.channelId,result.rootId)}}}/></TabPanel>}
        {!user ? usesSchoolContent && <SchoolLogin school={school} onLogin={() => setView(view === 'links' ? 'links' : 'home')} /> : user.mustChangePassword ? usesSchoolContent && <div className="work-empty"><WorkIcon name="lock" size={36} /><h2>학교 계정을 시작해 볼까요?</h2><p>먼저 임시 비밀번호를 본인만 아는 비밀번호로 변경해 주세요.</p><button className="button primary" onClick={() => setPasswordOpen(true)}>비밀번호 변경</button></div> : <Fragment key={scope}>
          <TabPanel active={view === 'links'}><WorkLinks key={scope} scope={scope} userId={user.id} admin={user.role === 'admin'}
            writable={online && (!data.organization?.readOnly || user.role === 'admin')} revision={data.workLinksRevision} onSuccess={onSuccess}/></TabPanel>

          {channel && <TabPanel active={view === 'channel'}><ChannelView alertMode={channelModes[channel.id] || 'all'} onAlertMode={mode => onChannelMode(channel.id, mode)}
              onGlobalSearch={() => setView('search')} key={channel.id} channel={channel} school={school} onStar={() => void act(() => window.coolcalendar.school.request('star-channel', { channelId: channel.id, starred: !channel.starred }))} onInvite={() => setInviteOpen(true)} onLeave={() => void leaveChannel()} onHide={() => void hideDirect(channel.id)} onSearch={() => { setChannelMode('messages');setThreadId(null) }}>
            <div className="channel-toolbar"><nav className="channel-work-tabs" aria-label="채널 보기">{([...(channel.announcements ? [{id:'announcements',label:'공지',icon:'announcement'}] : [{id:'conversation',label:'대화',icon:'chat'}]),...(data.capabilities?.collaboration ? [{id:'files',label:'파일',icon:'file'},{id:'pinned',label:'고정',icon:'star'}] : []),...(data.capabilities?.taskLists ? [{id:'tasks',label:'업무',icon:'tasks'}] : []),...(channelMode==='messages' ? [{id:'messages',label:'채널 검색',icon:'search'}] : [])] as const).map(tab => <button key={tab.id} className={channelMode===tab.id ? 'active' : ''} aria-pressed={channelMode===tab.id} onClick={() => {setChannelMode(tab.id as typeof channelMode);setChannelTaskId(null);setThreadId(null)}}>{tab.label}{tab.id==='tasks' && channelTaskCount > 0 && <span>{channelTaskCount}</span>}</button>)}</nav></div>
            {!channel.announcements && <div className={`channel-with-thread ${threadId ? 'has-thread' : ''} ${channelMode !== 'conversation' ? 'channel-view-hidden' : ''}`} aria-hidden={channelMode !== 'conversation'}>{conversation()}{threadId && conversation(threadId)}</div>}
            {channelMode === 'announcements' && <div className="notice-workspace-frame notice-full-page">
              <div className="notice-list-view" ref={noticeListArea} hidden={Boolean(announcementId)}>
                <div className="notice-workspace">
                  <AnnouncementList key={`${scope}:${announcementListRevision}`} category={announcementCategory} onCategoryChange={setAnnouncementCategory} onFilterChange={()=>{setAnnouncementId(null);setShowAnnouncementDiscussion(false)}} selectedId={announcementId} school={school} onOpen={id=>openAnnouncement(id)} onCreate={()=>setAnnouncementEditor(true)} />
                </div>
              </div>
              {announcementId && <AnnouncementDetail key={`${scope}:${announcementId}`} id={announcementId} school={school} onClose={closeAnnouncement} showDiscussion={showAnnouncementDiscussion} discussion={data?.capabilities?.threads ? conversation(announcementId,true) : null} />}
            </div>}
            {channelMode === 'tasks' && <ChannelTasks key={channel.id} channel={channel} notifications={data.notifications} tasks={allTasks.filter(task => task.sharedChannelId === channel.id && !task.archived)} userId={currentUserId} name={name} online={online} onStatus={data.capabilities?.collaboration ? (task,status)=>void act(()=>window.coolcalendar.school.request('status',{taskId:task.id,version:task.version,status})) : undefined} onCreate={() => setEditor({ draft: { title: '', description: '', sharedChannelId: channel.id } })} onOpen={setChannelTaskId} />}
            {['files','pinned','messages'].includes(channelMode) && <ChannelResources key={`${channel.id}:${channelMode}`} channel={channel} school={school} kind={channelMode as 'files'|'pinned'|'messages'} onOpen={openChannelResource} />}
          </ChannelView></TabPanel>}
          <TabPanel active={view === 'channels'}><ChannelBrowser searchInput={channelSearchInput} school={school} onOpen={openChannel} /></TabPanel>
          {view === 'channel' && !channel && <div className="work-empty"><h2>대화할 채널을 선택하세요</h2><p>부서나 프로젝트의 이야기를 한곳에 모을 수 있습니다.</p></div>}
          <TabPanel active={view === 'home'}><div className="hub-page hub-home-page">
              <div className="hub-stats" role="group" aria-label="업무 현황과 바로가기">
                {[
                  { label: '진행할 업무', count: pending.length, icon: 'tasks', open: () => focusTasks('mine') },
                  { label: '오늘 마감', count: dueToday.length, icon: 'calendar', open: () => focusTasks('mine', { deadline: 'today' }) },
                  { label: '내 확인 대기', count: reviews.length, icon: 'check', open: () => focusTasks('requested', { status: 'review' }) }
                ].map(item => <button key={item.label} onClick={item.open} aria-label={`${item.label} ${item.count}건 보기`}>
                  <span><WorkIcon name={item.icon} size={18}/>{item.label}</span><strong className={item.count ? undefined : 'zero-count'}>{item.count}<small>건</small></strong>
                </button>)}
                <button className="hub-new-message" onClick={mail.onNewMessage}>
                  <span className="hub-compose-icon" aria-hidden="true"><WorkIcon name="edit" size={24}/></span>
                  새 쪽지
                </button>
              </div>
              <PendingAnnouncements compact items={pendingAnnouncements} onOpen={openAnnouncement} />
              {data?.capabilities?.teacherTimetables && <HomeTimetable key={scope} slots={data.myTimetable} online={online} changesEnabled={data.capabilities?.timetableChanges}/>}
              {data?.capabilities?.timetableSelection && !data.myTimetable && <button className="tt-first-link" disabled={!canLinkTimetable} onClick={() => setTimetableSettingsScope(scope)}><WorkIcon name="calendar" size={18}/>내 시간표 연결하기<WorkIcon name="arrow" size={15}/></button>}
          </div></TabPanel>
          <TabPanel active={view === 'activity'}><div className="hub-page"><PendingAnnouncements items={activityAnnouncements} onOpen={openAnnouncement} /><div className="hub-page-title"><div><span className="eyebrow">놓치지 않도록, 한곳에</span><h1>알림</h1><p>새 쪽지, 채널 대화와 업무 변경 사항을 함께 확인하세요.</p></div>{data.notifications.length > 0 && <button className="button secondary" disabled={!online || busy} onClick={() => void act(() => window.coolcalendar.school.request('read-notifications', { throughId: Math.max(...data.notifications.map((item) => item.id)) }))}>업무 알림 모두 읽음</button>}</div><div className="hub-activity-list">{attentionMessages.map(item => <button key={item.messageId} onClick={() => openChannel(item.channelId,attentionRoot(item))}><span className="activity-symbol chat">{item.kind === 'mention' ? '@' : <WorkIcon name="chat" />}</span><span><b>{item.kind === 'mention' ? name(item.authorId) + (mentionsEveryone(item.body) ? '님이 모두에게 알렸습니다' : '님이 나를 멘션했습니다') : item.kind === 'reply' ? '참여한 대화에 새 답글' : name(item.authorId) + '님의 새 개인 대화'}<small>{channels.find(c => c.id === item.channelId)?.name}</small></b><p>{item.body || '첨부파일 메시지'}</p></span><WorkIcon name="arrow" size={18} /></button>)} {mail.unread > 0 && <button onClick={() => openMailbox('unread')}><span className="activity-symbol chat"><WorkIcon name="inbox" /></span><span><b>읽지 않은 쪽지<small>{mail.unread}개</small></b><p>새로 도착한 쪽지를 확인하세요.</p></span><WorkIcon name="arrow" size={18} /></button>}{channels.filter((item) => allowsChannelAlert(channelModes[item.id]) && !item.pendingAnnouncements && !item.direct && item.unread > 0 && !channelAttention(attentionMessages,item.id).length).map((item) => <button key={item.id} onClick={() => openChannel(item.id)}><span className="activity-symbol chat"><WorkIcon name="chat" /></span><span><b>{item.name}<small>새 대화 {item.unread}개</small></b><p>{item.lastMessage?.body || '채널의 새 대화를 확인하세요.'}</p></span><WorkIcon name="arrow" size={18} /></button>)}{[...taskNews].map(([taskId,notes]) => <button key={taskId} onClick={() => openTaskNotification(notes[0].id,taskId)}><span className="activity-symbol"><WorkIcon name="tasks" /></span><span><b>{allTasks.find(task=>task.id===taskId)?.title || '업무'}<small>{new Date(notes[0].createdAt).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small></b><p>{taskNewsLabel(notes)} · {notes[0].message}</p></span><WorkIcon name="arrow" size={18}/></button>)}{!hasActivity && <div className="hub-quiet"><span className="hub-quiet-icon"><WorkIcon name="check" size={30} /></span><h3>새 소식을 모두 확인했어요</h3><p>새 대화나 업무 변경이 생기면 여기에 알려드릴게요.</p></div>}</div></div></TabPanel>
          <TabPanel active={view === 'tasks'}><div className="hub-page" ref={taskListArea} hidden={Boolean(selected)}>
            <TaskManager onCorrection={openCorrection} storageKey={`${scope}:task-list`} filed={filed} onFile={fileTask} onFocusConsumed={() => setTaskFocus(undefined)} initialFocus={taskFocus} key={`${scope}:${taskListRevision}`} tasks={allTasks} notifications={data.notifications} users={data.users} userId={currentUserId} filter={filter} onFilter={setFilter} selectedId={selectedId} onOpen={openTaskPage} onCreate={()=>setEditor({})} online={online} busy={busy} onStatus={(task,status,memberId)=>void act(()=>window.coolcalendar.school.request('status',{taskId:task.id,version:task.version,status,memberId}), '업무 상태를 변경했습니다.')} />
          </div></TabPanel>
        </Fragment>}
        {((view === 'tasks' && selectedSummary?.detailsOmitted) || (view === 'channel' && allTasks.some(task => task.id === channelTaskId && task.detailsOmitted))) && <div className="work-alert" role="status">{school.error || '업무 내용을 불러오는 중…'}<button className="button secondary small" onClick={() => void school.refresh()}>다시 불러오기</button><button className="button secondary small" onClick={closeTaskDetail}>닫기</button></div>}
        {selected && user && !user.mustChangePassword && <TabPanel active={view === 'tasks'}><TaskDetail onCorrection={openCorrection} taskGroupChat={data?.capabilities?.taskGroupChat} taskRichComments={data?.capabilities?.taskRichComments} page initialTab={submissionPage?.id === selected.id ? submissionPage.entry : 'overview'} submissionConversations={data?.capabilities?.submissionConversations} notifications={taskNews.get(selected.id)||[]} onReadNews={readTaskNews} key={`${scope}:${selected.id}`} draftKey={`${scope}:task:${selected.id}`} collaboration={data?.capabilities?.collaboration} task={selected} user={user} name={name} busy={busy} online={online} notice={notice || school.error} onClose={closeTaskDetail} onEdit={() => setEditor({ task: selected })} channelName={channels.find(item => item.id === selected.sharedChannelId)?.name} onOpenSource={selected.source && channels.some(item => item.id === selected.source?.channelId) ? () => openChannel(selected.source!.channelId, selected.source!.rootId) : undefined} act={act} /></TabPanel>}
      </section>
      {channelTask && user && !user.mustChangePassword && <TabPanel active={view === 'channel'}><TaskDetail onCorrection={openCorrection} taskGroupChat={data?.capabilities?.taskGroupChat} taskRichComments={data?.capabilities?.taskRichComments} onExpand={entry=>{setView('tasks');openTaskPage(channelTask.id,entry)}} submissionConversations={data?.capabilities?.submissionConversations} notifications={taskNews.get(channelTask.id)||[]} onReadNews={readTaskNews} key={`${scope}:${channelTask.id}`} draftKey={`${scope}:task:${channelTask.id}`} collaboration={data?.capabilities?.collaboration} task={channelTask} user={user} name={name} busy={busy} online={online} notice={notice || school.error} onClose={closeTaskDetail} onEdit={() => setEditor({ task: channelTask })} channelName={channels.find(item => item.id === channelTask.sharedChannelId)?.name} onOpenSource={channelTask.source && channels.some(item => item.id === channelTask.source?.channelId) ? () => openChannel(channelTask.source!.channelId, channelTask.source!.rootId) : undefined} act={act} /></TabPanel>}
      {editor && user && data && <TaskEditor taskDocuments={data.capabilities?.taskDocuments} mixedAnswerForms={data.capabilities?.mixedAnswerForms} shortAnswerForms={data.capabilities?.shortAnswerForms} taskAnswers={data.capabilities?.taskAnswers} taskRecipientAdditions={data.capabilities?.taskRecipientAdditions} submissionConversations={data.capabilities?.submissionConversations} taskRichText={data.capabilities?.taskRichText} submissionCheckEnabled={data.capabilities?.submissionCheck} taskCollection={data.capabilities?.taskCollection} draftScope={scope} task={editor.task} draft={editor.draft} users={data.users} user={user} online={online} channels={channels} taskLists={data.capabilities?.taskLists} collaboration={data.capabilities?.collaboration} taskReminders={data.capabilities?.taskReminders} onClose={() => setEditor(null)} onSaved={async (id) => { setEditor(null); if (view !== 'channel') setView('tasks'); else setThreadId(null); if (view === 'channel') setChannelTaskId(id); else onSelect(id); if(!editor.task) { setFilter('requested'); setTaskFocus({}); setTaskListRevision(n=>n+1) }; await school.refresh() }} />}
      {announcementEditor && announcementChannel && <AnnouncementEditor initialCategory={announcementCategory} channel={announcementChannel} school={school} onClose={()=>setAnnouncementEditor(false)} onSaved={id=>{setAnnouncementEditor(false);setAnnouncementCategory('');setAnnouncementListRevision(n=>n+1);openAnnouncement(id)}} />}
      {jumpOpen && <ChannelJump channels={channels} onClose={()=>setJumpOpen(false)} onOpen={id=>openChannel(id)}/>}
      {correctionTask && correction && data && <AssignmentDialog key={`${scope}:${correction.taskId}:${correction.requestId || 'new'}`}
        task={correctionTask} request={correctionTask.pendingCorrections?.find(r => r.id === correction.requestId) || (!correction.requestId ? correctionTask.pendingCorrections?.find(r => r.requesterId === currentUserId) : undefined)}
        creating={!correction.requestId} review={correctionTask.creatorId === currentUserId} users={data.users} online={online} onChoose={id => openCorrection(correctionTask.id, id)}
        onClose={() => setCorrection(null)} onSaved={async () => {
          setCorrection(null); onSuccess(correctionTask.creatorId === currentUserId ? '배정 정정 요청을 처리했습니다.' : '업무 요청자에게 정정을 요청했습니다.')
          await school.refresh()
        }}/>}
      {directOpen && data && user && <ChannelEditor direct online={online} onlineUserIds={data.onlineUserIds} users={data.users} user={user} onClose={()=>setDirectOpen(false)} onSaved={async id=>{await school.refresh();setDirectOpen(false);openChannel(id)}}/>}
      {inviteOpen && channel && <ChannelInvite channel={channel} school={school} onClose={() => setInviteOpen(false)} />}
      {channelEditor && user && data && <ChannelEditor defaultChannels={data.capabilities?.defaultChannels} online={online} users={data.users} user={user} onClose={() => setChannelEditor(false)} onSaved={async (id) => { setChannelEditor(false); await school.refresh(); openChannel(id) }} />}
      {profileOpen && user && <ProfileEditor key={user.id} user={user} onClose={() => setProfileOpen(false)} onChanged={school.refresh} />}
      {timetableSettingsScope === scope && user && !user.mustChangePassword && data.capabilities?.timetableSelection &&
        <TimetableSettings key={scope} name={user.name} enabled={canLinkTimetable} onClose={() => setTimetableSettingsScope(null)}
          onLinked={async () => { await school.refresh(); setTimetableSettingsScope(null) }}/>}

      {passwordOpen && user && <PasswordModal onClose={() => setPasswordOpen(false)} onSaved={async () => { setPasswordOpen(false); await school.refresh() }} />}
  </main></ProfileAvatarScope>
}


