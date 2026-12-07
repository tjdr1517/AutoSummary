import { TimetableWorkspace } from './TimetableWorkspace'
import { AssignmentDialog } from './AssignmentCorrection'
import { confirmAction } from './confirmation'
import { HomeTimetable, TimetableSettings } from './TeacherTimetables'
import { SchoolAdministration } from './SchoolAdministration'
import { ProfileAvatarScope, ProfileEditor, UserAvatar } from './SchoolProfiles'
import { AnnouncementList, AnnouncementDetail, AnnouncementEditor, PendingAnnouncements } from './SchoolAnnouncements'
import { ChannelHeader, ChannelResources, ChannelJump } from './ChannelResources'
import { ChannelGroups, SchoolSearch, useStoredState } from './CollaborationTools'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Message, MessageReadFilter } from '../../shared/types'
import type { ChannelFile, SchoolTask, WorkStatus } from '../../shared/school'
import { SchoolLogin, TaskEditor, TaskDetail, PasswordModal, StatusBadge, type WorkDraft } from './SchoolWorkspace'
import { ChannelConversation } from './SchoolChat'
import { ChannelEditor } from './ChannelEditor'
import { ChannelBrowser, ChannelInvite } from './ChannelBrowser'
import { ChannelTasks } from './ChannelTasks'
import { TaskManager, type TaskFilter, type TaskFocus } from './TaskManager'
import { schoolError, taskDeadline, taskOverdue, taskStatus, type SchoolState } from './school-hooks'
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

export type HubView = 'timetable-management' | 'administration' | 'home' | 'activity' | 'directory' | 'tasks' | 'channel' | 'messages' | 'surveys' | 'calendar' | 'links' | 'channels' | 'threads' | 'search'

const mainNavigation = [
  { id: 'home', label: '홈', icon: 'home' },
  { id: 'activity', label: '알림', icon: 'activity' },
  { id: 'directory', label: '주소록', icon: 'people' },
  { id: 'messages', label: '쪽지', icon: 'inbox' },
  { id: 'tasks', label: '업무', icon: 'tasks' },
  { id: 'calendar', label: '캘린더', icon: 'calendar' },
  { id: 'links', label: '링크 모음', icon: 'link' }
] as const

export interface MailIntegration {
  connected: boolean; accountId?: string; loggingOut: boolean; unread: number; sent: number; filter: MessageReadFilter; loading: boolean
  archiveId: string | null; recent: Message[]; onSelect: (filter: MessageReadFilter) => void; onOpen: (message: Message) => void
  hasComposer?: boolean; draftCount?: number; onDrafts?: () => void
  directoryContent: ReactNode; onCompose: () => void; onConnect: () => void; onLogout: () => void; onRefresh: () => void
}
export function SchoolWorkspace({ onSuccess, onSettings, channelModes, onChannelMode, desktopAlerts = true, onToggleAlerts, school, view, onView, mail, messageContent, surveyContent, calendarContent, selectedId, onSelect }: {
  onSuccess: (message: string) => void; channelModes: Record<string,ChannelAlertMode>; onChannelMode: (id:string, mode:ChannelAlertMode) => void; desktopAlerts?: boolean; onToggleAlerts?: () => void
  onSettings: () => void; school: SchoolState; view: HubView; onView: (view: HubView) => void; mail: MailIntegration; messageContent: ReactNode; surveyContent: ReactNode; calendarContent: ReactNode; selectedId: string | null; onSelect: (id: string | null) => void
}): React.JSX.Element {
  const setView = onView
  const isMailView=view==='messages'||view==='surveys'
  const usesSchoolContent = view !== 'directory' && !isMailView && view !== 'calendar'
  const taskListArea=useRef<HTMLDivElement>(null)
  const taskListPosition=useRef(0)
  const taskListTrigger=useRef<HTMLElement | null>(null)
  const [submissionPage, setSubmissionPage] = useState<{ id: string; entry: 'submissions' | 'compose' } | null>(null)
  const [correction, setCorrection] = useState<{ scope: string; taskId: string; requestId?: string } | null>(null)
  useEffect(() => {
    if (submissionPage && (view !== 'tasks' || selectedId !== submissionPage.id)) setSubmissionPage(null)
  }, [view, selectedId, submissionPage])
  function openTaskPage(id: string, entry?: 'submissions' | 'compose'): void {
    setSubmissionPage(entry ? { id, entry } : null)
    taskListPosition.current=taskListArea.current?.scrollTop || 0
    taskListTrigger.current=document.activeElement instanceof HTMLElement ? document.activeElement : null
    onSelect(id)
  }
  function closeTaskDetail(): void {
    onSelect(null)
    if(view==='tasks') requestAnimationFrame(()=>{
      if(taskListArea.current) taskListArea.current.scrollTop=taskListPosition.current
      if(taskListTrigger.current?.isConnected) taskListTrigger.current.focus({preventScroll:true})
    })
  }
  const [taskListRevision,setTaskListRevision] = useState(0)
  const [taskFocus,setTaskFocus] = useState<TaskFocus | undefined>(undefined)
  function focusTasks(scope: TaskFilter, focus: TaskFocus = {}): void {
    navigate('tasks'); setFilter(scope); setTaskFocus(focus); setTaskListRevision(n=>n+1)
  }
  const [channelId, setChannelId] = useState<string | null>(null), [channelEditor, setChannelEditor] = useState(false)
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
  useEffect(() => { school.selectTask(selectedId); return () => school.selectTask(null) }, [selectedId, school.selectTask])
  const selectedSummary = allTasks.find(task => task.id === selectedId)
  const selected = selectedSummary?.detailsOmitted ? undefined : selectedSummary, channel = channels.find((item) => item.id === channelId)
  const channelTaskCount = allTasks.filter(task => task.sharedChannelId === channel?.id && !task.archived && task.status !== 'done').length
  const pendingAnnouncements = data?.pendingAnnouncements || [], announcementChannel = channels.find(c=>c.announcements)
  const threadActivity = [...(data?.threadActivity ?? [])].sort((a,b) => Number(b.unread > 0) - Number(a.unread > 0) || b.lastReplyAt.localeCompare(a.lastReplyAt))
  const attentionMessages = messageNotifications(data).filter(m => allowsChannelAlert(channelModes[m.channelId], m.kind))
  const threadUnread = threadActivity.reduce((total,item) => total + item.unread, 0)
  const activityAnnouncements = pendingAnnouncements.filter(item => allowsChannelAlert(channelModes[item.channelId]))
  const unread = attentionMessages.length + mail.unread + (data?.notifications.length || 0) + activityAnnouncements.length
  const hasActivity = unread > 0 || channels.some(c => c.unread > 0 && allowsChannelAlert(channelModes[c.id]))
  const listedTasks = allTasks.filter(task => !task.archived && !filed.has(task.id))
  const mine = listedTasks.filter(task => task.members.some(member => member.userId === currentUserId && member.role === 'assignee'))
  const pending = mine.filter((task) => taskStatus(task, currentUserId, true) !== 'done')
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  const dueToday = pending.filter((task) => task.dueDate === today)
  const overdue = pending.filter((task) => taskOverdue(task, currentUserId))
  const reviews = listedTasks.filter(task => task.creatorId === currentUserId && (task.kind==='submission' ? task.members.some(m=>m.role==='assignee' && m.status==='review') : task.status==='review'))
  const recentMail = mail.recent.filter(item=>item.direction==='recv' && !item.recalled).slice().sort((a,b)=>b.key-a.key).slice(0,3)
  const recentConversations = channels.filter(item => !item.hidden && !item.announcements && item.lastMessage)
    .sort((a,b) => (b.lastMessage?.createdAt || '').localeCompare(a.lastMessage?.createdAt || '')).slice(0,4)
  const noticePreview = announcementChannel?.lastMessage?.body.split('\n')[0].replace(/^📢\s*/, '')
  const previewDate = (value: string): string => {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return ''
    const options = {timeZone:'Asia/Seoul'}
    return date.toLocaleDateString('sv-SE', options) === new Date().toLocaleDateString('sv-SE', options)
      ? date.toLocaleTimeString('ko-KR', {...options,hour:'2-digit',minute:'2-digit'})
      : date.toLocaleDateString('ko-KR', {...options,month:'numeric',day:'numeric'})
  }
  const upcoming = [...pending].sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999')).slice(0, 5)

  useEffect(() => { setEditor(null); setAdminHasDraft(false); setProfileOpen(false); setPasswordOpen(false); setChannelEditor(false); setNotice(''); setDirectOpen(false); setJumpOpen(false); setAnnouncementId(null); setAnnouncementCategory(''); setAnnouncementEditor(false); setAttachments({}); setChannelId(null); setChannelMode('conversation'); setThreadId(null); setInviteOpen(false); onSelect(null) }, [user?.id])
  useEffect(() => { setNotice('') }, [selectedId])
  useEffect(() => { if (selectedId && view !== 'channel') setView('tasks') }, [selectedId])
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
  function navigate(next: HubView): void { setView(next); onSelect(null) }
  useEffect(()=>{
    const key=(event:KeyboardEvent):void=>{if(data?.capabilities?.collaboration && !document.querySelector('[role="dialog"]') && (event.ctrlKey||event.metaKey) && (event.key.toLowerCase()==='k'||(event.key.toLowerCase()==='f'&&view!=='messages'&&view!=='links'))){event.preventDefault();if(event.key.toLowerCase()==='k')setJumpOpen(true);else if(view==='channel'){setChannelMode('messages');setThreadId(null)}else navigate('search')}}
    window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)
  },[view,data?.capabilities?.collaboration])
  function openMailbox(filter: MessageReadFilter): void { navigate('messages'); mail.onSelect(filter) }
  function openChannel(id: string, rootId: string | null = null): void {
    const target = channels.find(c => c.id === id)
    if (target?.hidden && online) {
      void window.coolcalendar.school.request('set-direct-hidden', { channelId: id, hidden: false })
        .then(() => school.refresh()).catch(reason => setNotice(schoolError(reason)))
    }
    const isAnnouncement = Boolean(target?.announcements)
    navigate('channel'); setChannelMode(isAnnouncement ? 'announcements' : 'conversation'); setChannelId(id); setThreadId(isAnnouncement ? null : rootId); setInviteOpen(false)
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
      else { navigate('tasks'); onSelect(target.taskId) }
    }
  }), [scope, channels, data])
  function openChannelAlert(item: typeof channels[number]): void {
    const next = channelAttention(attentionMessages, item.id).at(-1)
    openChannel(item.id, online && next ? attentionRoot(next) : null)
  }
  function attentionRoot(message: (typeof attentionMessages)[number]): string | null {
    return message.kind === 'direct' || (message.messageId === message.rootId && channels.some(c => c.id === message.channelId && c.direct)) ? null : message.rootId
  }
  function channelButton(item: typeof channels[number]): React.JSX.Element {
    const attention = channelAttention(attentionMessages, item.id).length
    const hasUnread = item.unread > 0 || attention > 0 || Boolean(item.pendingAnnouncements)
    const hint = [item.unread > 0 ? (item.announcements ? '안 읽은 공지 ' : '새 메시지 ') + item.unread + '개' : '', attention > 0 ? '내 알림 ' + attention + '개' : '', item.pendingAnnouncements ? '확인 필요한 공지 ' + item.pendingAnnouncements + '개' : ''].filter(Boolean).join(' · ')
    const openButton = <button key={item.id} className={`${view === 'channel' && channelId === item.id ? 'active' : ''} ${hasUnread ? 'unread' : ''}`} aria-current={view === 'channel' && channelId === item.id ? 'page' : undefined} aria-label={item.name + (hint ? ' · ' + hint : '')} title={hint || item.name} onClick={() => openChannelAlert(item)}><WorkIcon name={item.announcements ? 'announcement' : item.direct ? 'chat' : item.visibility === 'school' ? 'hash' : 'lock'} size={17} /><span>{item.name}</span>{item.announcements && Boolean(item.pendingAnnouncements) && <b className="announcement-sidebar-count">확인 필요 {item.pendingAnnouncements}</b>}{attention > 0 ? <b className="attention-badge" aria-label={`내 알림 ${attention}개`}>{attention > 99 ? '99+' : attention}</b> : item.unread > 0 && <i className={`channel-unread-dot ${item.announcements ? 'notice-unread-dot' : ''}`} aria-label={item.announcements ? `안 읽은 공지 ${item.unread}개` : '읽지 않은 메시지'} />}</button>
    if (!item.direct || !data?.capabilities?.directHiding) return openButton
    return <div key={item.id} className="direct-sidebar-row">{openButton}
      <button type="button" className="direct-hide-button" aria-label={item.name + ' 대화 목록에서 숨기기'} title="내 목록에서 숨기기" disabled={!online || busy} onClick={() => void hideDirect(item.id)}><WorkIcon name="close" size={15}/></button>
    </div>
  }
  async function hideDirect(id: string): Promise<void> {
    await act(async () => {
      await window.coolcalendar.school.request('set-direct-hidden', { channelId: id, hidden: true })
      if (openChannelId.current === id) {
        setThreadId(null); setChannelId(null); navigate('home')
      }
    })
  }
  async function leaveChannel(): Promise<void> {
    if (!channel || !await confirmAction({ title: '채널에서 나갈까요?', subject: channel.name, description: '비공개 채널은 다시 초대받아야 들어갈 수 있습니다.', confirmLabel: '채널 나가기', destructive: true })) return
    await act(async () => { await window.coolcalendar.school.request('leave-channel', { channelId: channel.id }); setThreadId(null); setChannelId(null); navigate('channels') })
  }
  function openTaskNotification(id: number, taskId: string): void {
    const task = allTasks.find(t => t.id === taskId)
    if (!task) {
      navigate('activity')
      const notes = taskNews.get(taskId) || []
      if (notes.length) {
        setNotice(notes[0].message)
        void readTaskNews(notes.map(n => n.id)).catch(e => setNotice(schoolError(e)))
      }
      return
    }
    navigate('tasks'); setFilter('news'); onSelect(taskId)
    const pending = task.pendingCorrections?.find(r => r.noticeId === id)
    if (pending && task.creatorId === currentUserId && !task.archived) openCorrection(taskId, pending.id)
  }
  function conversation(rootId?: string, announcementDiscussion = false): React.JSX.Element | null {
    const targetChannel = announcementDiscussion ? announcementChannel : channel
    if (!targetChannel) return null
    const activeChannel = targetChannel
    const key = rootId ? `${activeChannel.id}:${rootId}` : activeChannel.id
    return <ChannelConversation focusDiscussion={announcementDiscussion && showAnnouncementDiscussion} announcementDiscussion={announcementDiscussion} key={`${scope}:${key}:${online}`} channel={activeChannel} school={school} activeThreadId={threadId || undefined} threadId={rootId} onOpenAnnouncement={id=>openAnnouncement(id)} onCreateAnnouncement={()=>setAnnouncementEditor(true)} onOpenTask={id => { setAnnouncementId(null); setThreadId(null); onSelect(id) }} onOpenThread={id => { onSelect(null); setThreadId(id) }} onCloseThread={() => { const id=threadId;setThreadId(null);requestAnimationFrame(()=>{ const card=document.querySelector<HTMLElement>(`.channel-main [data-message-id="${id}"]`); const target=card?.querySelector<HTMLElement>('.channel-reply-link') || card || document.getElementById('channel-message-input');target?.focus({preventScroll:true}) }) }} files={attachments[key] || []} onFilesChange={update => { if (activeUser.current === currentUserId) setAttachments(current => ({ ...current, [key]: update(current[key] || []) })) }} draft={drafts[key] || ''} onDraftSent={value => { if (activeUser.current === currentUserId) setDrafts(current => ({ ...current, [key]: current[key] === value ? '' : current[key] })) }} onDraftChange={value => setDrafts(current => ({ ...current, [key]: value }))} onTaskDraft={draft => { if(announcementDiscussion)setAnnouncementId(null);setEditor({ draft }) }} />
  }
  function taskRow(task: SchoolTask, compact = false): React.JSX.Element {
    return <button className={`hub-task-row ${task.id === selectedId ? 'selected' : ''} ${compact ? 'compact' : ''}`} key={task.id} onClick={() => onSelect(task.id)}>
      <span className={`task-check ${taskStatus(task, currentUserId)}`}><WorkIcon name={taskStatus(task, currentUserId) === 'done' ? 'check' : 'tasks'} size={17} /></span>
      <span className="hub-task-title"><b>{task.title}</b><small>{task.kind === 'submission' ? '개별 제출' : '공동 업무'} · {name(task.creatorId)} 요청{(task.commentCount ?? task.comments.length) > 0 && ` · 대화 ${(task.commentCount ?? task.comments.length)}`}</small></span>
      <span className={`hub-task-date ${taskOverdue(task, currentUserId) ? 'work-overdue' : ''}`}>{taskDeadline(task)}{taskOverdue(task,currentUserId) && <small className="task-late-label">기한 지남</small>}</span>
      <StatusBadge status={taskStatus(task, currentUserId)} />
    </button>
  }
  return <ProfileAvatarScope scope={scope}><main className={`school-workspace school-hub unified-hub ${selected && view === 'channel' ? 'has-detail' : ''}`}>
      <aside className="hub-sidebar">
        <nav className="hub-navigation" aria-label="협업 메뉴">
          {mainNavigation.map(item => <Fragment key={item.id}>
            <button className={(item.id==='messages'?isMailView:view===item.id) ? 'active' : ''} aria-current={(item.id==='messages'?isMailView:view===item.id) ? 'page' : undefined} aria-expanded={item.id === 'messages' ? isMailView : undefined} aria-controls={item.id === 'messages' ? 'hub-mail-navigation' : undefined} onClick={() => item.id === 'messages' ? openMailbox('inbox') : navigate(item.id)}>
              <WorkIcon name={item.icon} size={19}/><span>{item.label}</span>
              {item.id === 'activity' && unread > 0 && <b className="attention-badge" aria-label={`내 알림 ${unread}개`}>{unread > 99 ? '99+' : unread}</b>}
              {item.id === 'activity' && !unread && hasActivity && <i className="channel-unread-dot" aria-label="읽지 않은 채널 메시지" />}
              {item.id === 'messages' && mail.unread > 0 && <b>{mail.unread > 99 ? '99+' : mail.unread}</b>}
              {item.id === 'tasks' && visibleNewsCount > 0 && <b className="attention-badge" aria-label={`새 소식이 있는 업무 ${visibleNewsCount}건`}>{visibleNewsCount>99?'99+':visibleNewsCount}</b>}
            </button>
            {item.id === 'messages' && <div id="hub-mail-navigation" className="hub-mail-navigation" role="group" aria-label="쿨메신저 쪽지" hidden={!isMailView}>
              <button disabled={!mail.connected && !mail.hasComposer && !mail.accountId} onClick={mail.onCompose}><WorkIcon name={mail.hasComposer ? 'edit' : 'plus'} size={14}/><span>{mail.hasComposer ? '작성 중인 쪽지' : '새 쪽지'}</span></button>
              <button className={view === 'messages' && mail.filter !== 'sent' ? 'selected' : ''} aria-current={view === 'messages' && mail.filter !== 'sent' ? (mail.archiveId ? 'location' : 'page') : undefined} onClick={() => openMailbox('inbox')}><WorkIcon name="inbox" size={14}/><span>받은 쪽지</span></button>
              <button className={view==='messages'&&!mail.archiveId && mail.filter === 'sent' ? 'selected' : ''} aria-current={view === 'messages' && !mail.archiveId && mail.filter === 'sent' ? 'page' : undefined} onClick={() => openMailbox('sent')}><WorkIcon name="send" size={14}/><span>보낸 쪽지</span></button>
              {mail.onDrafts && <button onClick={mail.onDrafts}><WorkIcon name="edit" size={14}/><span>임시보관함</span>{Boolean(mail.draftCount) && <small>{mail.draftCount}</small>}</button>}
              <button className={view==='surveys'?'selected':''} aria-current={view==='surveys'?'page':undefined} onClick={()=>navigate('surveys')}><WorkIcon name="tasks" size={14}/><span>설문</span></button>
            </div>}
          </Fragment>)}
          {announcementChannel && channelButton(announcementChannel)}
        </nav>
        <nav className="hub-channel-list" aria-label="대화 채널">
          <ChannelGroups channels={channels} render={channelButton} onCreateChannel={() => setChannelEditor(true)} createChannelDisabled={!online || !user || user.mustChangePassword || !data?.channels} onCreateDirect={data?.capabilities?.collaboration ? () => setDirectOpen(true) : undefined} createDirectDisabled={!online || !user || user.mustChangePassword} attentionCounts={Object.fromEntries(channels.map(c => [c.id, channelAttention(attentionMessages, c.id).length]))}/>

          {data?.capabilities?.threads && <button className={view === 'threads' ? 'active' : ''} onClick={() => navigate('threads')}><WorkIcon name="chat" size={17} /><span>내 답글</span>{threadUnread > 0 && <b className="attention-badge" aria-label={`읽지 않은 답글 ${threadUnread}개`}>{threadUnread > 99 ? '99+' : threadUnread}</b>}</button>}

          {user && <button className={view === 'channels' ? 'active' : ''} onClick={() => navigate('channels')}><WorkIcon name="search" size={17} /><span>채널 찾아보기</span></button>}
          {user && !data?.channels && <p>대화 채널을 사용하려면 학교 서버를 업데이트하세요.</p>}{!user && <button className="hub-connect-school" onClick={() => navigate('home')}><WorkIcon name="plus" size={17} /><span>학교 계정 연결</span></button>}</nav>
        <div className="hub-sidebar-bottom">
          <button className="hub-profile hub-profile-trigger" popoverTarget="school-account-options" title="더 보기" aria-label={`${user?.name || '교무.zip'} 더 보기`}><UserAvatar user={user} /><span className="hub-profile-name"><b>{user?.name || '교무.zip'}</b><small>{user?.department || (user ? '학교 계정' : '계정 설정')}</small></span><span className="hub-profile-more" aria-hidden="true">···</span></button>
          <div id="school-account-options" ref={accountPopover} popover="auto" className="hub-account-popover" aria-label="계정 설정">
            <button onClick={() => { accountPopover.current?.hidePopover(); onSettings() }}><WorkIcon name="settings" size={17}/><span>설정</span></button>
            {user && data?.capabilities?.timetableSelection && <button disabled={!canLinkTimetable} onClick={() => { accountPopover.current?.hidePopover(); setTimetableSettingsScope(scope) }}><WorkIcon name="calendar" size={17}/><span>내 시간표 설정</span></button>}
            {user && data?.capabilities?.profiles && <button disabled={!online || user.mustChangePassword} onClick={() => { accountPopover.current?.hidePopover(); setProfileOpen(true) }}><WorkIcon name="people" size={17} /><span>내 프로필</span></button>}
            {user && data?.capabilities?.collaboration && <button aria-pressed={desktopAlerts} onClick={onToggleAlerts}><WorkIcon name="activity" size={17}/><span>학교 활동 알림</span><b>{desktopAlerts?'켜짐':'꺼짐'}</b></button>}
          {!user?.mustChangePassword && (user?.role === 'admin' || (canManageTimetable && data?.capabilities?.timetableChanges)) && <div className="hub-account-management" role="group" aria-label="관리 메뉴">
            <span className="hub-account-group-label">관리</span>
            {canManageTimetable && data?.capabilities?.timetableChanges && <button className={view === 'timetable-management' ? 'active' : ''} aria-current={view === 'timetable-management' ? 'page' : undefined} disabled={!online} onClick={() => { accountPopover.current?.hidePopover(); navigate('timetable-management') }}>
              <WorkIcon name="calendar" size={18}/><span>시간표 관리</span>
            </button>}
            {user?.role === 'admin' && <button className={view === 'administration' ? 'active' : ''} aria-current={view === 'administration' ? 'page' : undefined} disabled={!online} onClick={() => { accountPopover.current?.hidePopover(); navigate('administration') }}>
              <WorkIcon name="settings" size={18}/><span>학교 관리 센터</span>
            </button>}
          </div>}
            {user && <><button onClick={()=>{accountPopover.current?.hidePopover();setPasswordOpen(true)}}><WorkIcon name="lock" size={17}/><span>비밀번호 변경</span></button><button className="hub-account-logout" disabled={busy} onClick={()=>{accountPopover.current?.hidePopover();void act(async () => { await window.coolcalendar.school.logout(); school.reset(); await school.refresh() })}}><WorkIcon name="arrow" size={17}/><span>로그아웃</span></button></>}
          </div>
        </div>
      </aside>
      <section className={`hub-content ${view === 'channel' ? 'is-channel' : ''}`}>
        {!(view === 'channel' && channel && user && !user.mustChangePassword) && <header className="hub-topbar">
          <div className="hub-breadcrumb"><span>{data?.organization?.name || '우리 학교'}</span><span>/</span><b>{view === 'timetable-management' ? '시간표 관리' : view === 'administration' ? '학교 관리 센터' : view === 'home' ? '홈' : view === 'directory' ? '주소록' : view === 'activity' ? '알림' : view === 'tasks' ? '업무' : view === 'surveys' ? '설문' : view === 'messages' ? (mail.archiveId ? '쪽지 보관함' : mail.filter === 'sent' ? '보낸 쪽지' : '받은 쪽지') : view === 'calendar' ? '캘린더' : view === 'links' ? '링크 모음' : view === 'channels' ? '채널 찾아보기' : view === 'search' ? '학교 검색' : view === 'threads' ? '내 답글' : channel?.name || '대화'}</b></div>
          {view !== 'links' && <div className="hub-connection">
            {data?.capabilities?.collaboration && <button className="school-search-button" onClick={() => navigate('search')}><WorkIcon name="search" size={16}/> 대화·파일·업무 검색</button>}
            {isMailView && (mail.accountId ? <>
              <span className="hub-messenger-account" title={`${mail.connected ? '연결됨' : '연결 끊김'} · ${mail.accountId}`}>
                <span className={mail.connected ? 'status-dot' : 'status-dot warning'} />
                <span className="hub-messenger-label">{mail.accountId}</span>
              </span>
              <button type="button" aria-label="쿨메신저 로그아웃" disabled={mail.loggingOut} onClick={mail.onLogout}>로그아웃</button>
            </> : mail.connected ? <span>쪽지 연결됨</span> : <button type="button" onClick={mail.onConnect}>쿨메신저 로그인</button>)}
            <button title="최신 내용 불러오기" disabled={isMailView || view === 'directory' || view === 'calendar' ? mail.loading : school.loading} onClick={() => { if (isMailView || view === 'directory' || view === 'calendar') mail.onRefresh(); else void school.refresh() }}>새로고침</button>
          </div>}
        </header>}
        {data?.organization && (data.organization.readOnly || data.organization.description) && <div className="school-organization-notice">{data.organization.readOnly && <b>읽기 전용 운영 중 · </b>}{data.organization.description || '현재 일반 교직원은 내용을 조회할 수 있습니다.'}</div>}
        {school.error && usesSchoolContent && <div className="work-alert" role="alert">{data && !online ? '오프라인 · 이 PC에 마지막으로 저장된 내용을 보고 있습니다.' : school.error}</div>}
        {view !== 'links' && draftError && <div className="work-alert" role="alert">{draftError}</div>}
        {view === 'tasks' && filingError && <div className="work-alert" role="alert">보관함을 이 PC에 저장하지 못했습니다. 창을 닫으면 이번 변경이 사라질 수 있습니다.</div>}
        {view !== 'links' && notice && <div className="work-alert" role="status">{notice}<button aria-label="안내 닫기" onClick={() => setNotice('')}>×</button></div>}
        {(view === 'administration' || adminHasDraft) && user?.role === 'admin' && !user.mustChangePassword && <section className="hub-admin-page" hidden={view !== 'administration'} aria-label="학교 관리 센터">
          <SchoolAdministration key={scope} school={school} active={view === 'administration'} onDirty={setAdminHasDraft} onCreate={kind => { if (kind === 'channels') setChannelEditor(true); else if (kind === 'announcements') setAnnouncementEditor(true); else setEditor({}) }} />
        </section>}
        {(view === 'timetable-management' || timetableHasDraft) && canManageTimetable && user && !user.mustChangePassword && <section className="hub-admin-page" hidden={view !== 'timetable-management'}><TimetableWorkspace key={scope} school={school} onDirty={setTimetableHasDraft}/></section>}
        {view === 'directory' && <section className="directory-page" aria-label="주소록"><h1>주소록</h1>{mail.directoryContent}</section>}
        <section className="hub-mail-slot" hidden={view !== 'messages'} aria-label="쪽지 공간">{messageContent}</section>
        <section className="hub-mail-slot" hidden={view !== 'surveys'} aria-label="설문 공간">{surveyContent}</section>
        <section className="hub-calendar-slot" hidden={view !== 'calendar'} aria-label="캘린더 공간">{calendarContent}</section>
        {usesSchoolContent && (!user ? <SchoolLogin school={school} onLogin={() => navigate(view === 'links' ? 'links' : 'home')} /> : user.mustChangePassword ? <div className="work-empty"><WorkIcon name="lock" size={36} /><h2>학교 계정을 시작해 볼까요?</h2><p>먼저 임시 비밀번호를 본인만 아는 비밀번호로 변경해 주세요.</p><button className="button primary" onClick={() => setPasswordOpen(true)}>비밀번호 변경</button></div> : <>
          {view === 'links' && <WorkLinks key={scope} scope={scope} userId={user.id} admin={user.role === 'admin'}
            writable={online && (!data.organization?.readOnly || user.role === 'admin')} revision={data.workLinksRevision} onSuccess={onSuccess}/>}
          {view==='search' && <SchoolSearch key={scope} school={school} onOpen={async result=>{if(result.taskId){navigate('tasks');onSelect(result.taskId)}else if(result.channelId&&result.rootId){if(!channels.some(c=>c.id===result.channelId)){await window.coolcalendar.school.request('join-channel',{channelId:result.channelId});await school.refresh()}openChannel(result.channelId,result.rootId)}}}/>}
          {view === 'channel' && channel && <>
            <ChannelHeader key={channel.id} channel={channel} school={school} onStar={() => void act(() => window.coolcalendar.school.request('star-channel', { channelId: channel.id, starred: !channel.starred }))} onInvite={() => setInviteOpen(true)} onLeave={() => void leaveChannel()} onHide={() => void hideDirect(channel.id)} onSearch={() => { setChannelMode('messages');setThreadId(null) }} />
            <div className="channel-toolbar"><nav className="channel-work-tabs" aria-label="채널 보기">{([...(channel.announcements ? [{id:'announcements',label:'공지',icon:'announcement'}] : [{id:'conversation',label:'대화',icon:'chat'}]),...(data.capabilities?.collaboration ? [{id:'files',label:'파일',icon:'file'},{id:'pinned',label:'고정',icon:'star'}] : []),...(data.capabilities?.taskLists ? [{id:'tasks',label:'업무',icon:'tasks'}] : []),...(channelMode==='messages' ? [{id:'messages',label:'채널 검색',icon:'search'}] : [])] as const).map(tab => <button key={tab.id} className={channelMode===tab.id ? 'active' : ''} aria-pressed={channelMode===tab.id} onClick={() => {setChannelMode(tab.id as typeof channelMode);onSelect(null);setThreadId(null)}}>{tab.label}{tab.id==='tasks' && channelTaskCount > 0 && <span>{channelTaskCount}</span>}</button>)}</nav><label className="channel-alert-mode">알림 <select aria-label="이 채널의 알림" value={channelModes[channel.id] || 'all'} onChange={event => onChannelMode(channel.id, event.target.value as ChannelAlertMode)}><option value="all">모두 받기</option><option value="mentions">멘션만 받기</option><option value="off">모두 끄기</option></select></label>{data.capabilities?.collaboration && <button className="channel-global-search" onClick={()=>navigate('search')} title="대화·파일·업무 전체 검색"><WorkIcon name="search" size={14}/>전체 검색</button>}</div>
            {!channel.announcements && <div className={`channel-with-thread ${threadId ? 'has-thread' : ''} ${channelMode !== 'conversation' ? 'channel-view-hidden' : ''}`} aria-hidden={channelMode !== 'conversation'}>{conversation()}{threadId && conversation(threadId)}</div>}
            {channelMode === 'announcements' && <div className="notice-workspace-frame notice-full-page">
              <div className="notice-list-view" ref={noticeListArea} hidden={Boolean(announcementId)}>
                <div className="notice-workspace">
                  <AnnouncementList key={`${scope}:${announcementListRevision}`} category={announcementCategory} onCategoryChange={setAnnouncementCategory} onFilterChange={()=>{setAnnouncementId(null);setShowAnnouncementDiscussion(false)}} selectedId={announcementId} school={school} onOpen={id=>openAnnouncement(id)} onCreate={()=>setAnnouncementEditor(true)} />
                </div>
              </div>
              {announcementId && <AnnouncementDetail key={`${scope}:${announcementId}`} id={announcementId} school={school} onClose={closeAnnouncement} showDiscussion={showAnnouncementDiscussion} discussion={data?.capabilities?.threads ? conversation(announcementId,true) : null} />}
            </div>}
            {channelMode === 'tasks' && <ChannelTasks key={channel.id} channel={channel} notifications={data.notifications} tasks={allTasks.filter(task => task.sharedChannelId === channel.id && !task.archived)} userId={currentUserId} name={name} online={online} onStatus={data.capabilities?.collaboration ? (task,status)=>void act(()=>window.coolcalendar.school.request('status',{taskId:task.id,version:task.version,status})) : undefined} onCreate={() => setEditor({ draft: { title: '', description: '', sharedChannelId: channel.id } })} onOpen={onSelect} />}
            {['files','pinned','messages'].includes(channelMode) && <ChannelResources key={`${channel.id}:${channelMode}`} channel={channel} school={school} kind={channelMode as 'files'|'pinned'|'messages'} onOpen={openChannelResource} />}
          </>}
          {view === 'channels' && <ChannelBrowser school={school} onOpen={openChannel} />}
          {view === 'threads' && <div className="hub-page"><div className="hub-page-title"><div><span className="eyebrow">질문부터 답변까지</span><h1>내 답글</h1><p>내가 질문하거나 답한 대화, 알림을 받기로 한 대화가 모입니다.</p></div></div><div className="hub-activity-list">{threadActivity.map(item => <button key={item.rootId} onClick={() => openChannel(item.channelId,item.rootId)}><span className="activity-symbol chat"><WorkIcon name="chat" /></span><span><b>{item.body || '첨부파일 대화'}{item.unread > 0 && <small>새 답글 {item.unread}개</small>}</b><p># {channels.find(channel => channel.id === item.channelId)?.name} · {name(item.authorId)}님의 대화</p></span><WorkIcon name="arrow" size={18} /></button>)}{allTasks.filter(task=>(task.commentCount ?? task.comments.length)>0 && (task.creatorId===currentUserId || (task.participated || task.comments.some(c=>c.authorId===currentUserId)) || task.members.some(m=>m.userId===currentUserId))).map(task=><button key={'task:'+task.id} onClick={()=>{navigate('tasks');onSelect(task.id)}}><span className="activity-symbol"><WorkIcon name="tasks"/></span><span><b>{task.title}<small>업무 대화 {(task.commentCount ?? task.comments.length)}개</small></b><p>{(task.lastComment || task.comments.at(-1))?.body}</p></span></button>)}{!threadActivity.length && !allTasks.some(t=>(t.commentCount ?? t.comments.length)) && <div className="hub-quiet"><h3>아직 참여한 답글이 없어요</h3><p>채널 메시지의 ‘답글 달기’로 대화를 이어가세요.</p></div>}</div></div>}
          {view === 'channel' && !channel && <div className="work-empty"><h2>대화할 채널을 선택하세요</h2><p>부서나 프로젝트의 이야기를 한곳에 모을 수 있습니다.</p></div>}
          {['home', 'activity', 'tasks'].includes(view) && <div className="hub-page" ref={taskListArea} hidden={view==='tasks' && Boolean(selected)}>
            {view === 'home' && <>
              <div className="hub-stats">{[{ label: '진행할 업무', count: pending.length, icon: 'tasks', filter: 'mine' }, { label: '오늘 마감', count: dueToday.length, icon: 'calendar', filter: 'mine' }, { label: '기한 지남', count: overdue.length, icon: 'activity', filter: 'mine' }, { label: '내 확인 대기', count: reviews.length, icon: 'check', filter: 'requested' }].map((item) => <button key={item.label} className={item.label === '기한 지남' && item.count ? 'urgent' : ''} onClick={()=>focusTasks(item.filter as TaskFilter, item.label==='오늘 마감'?{deadline:'today'}:item.label==='기한 지남'?{deadline:'overdue'}:item.label==='내 확인 대기'?{status:'review'}:{})} aria-label={`${item.label} ${item.count}건 보기`}><span><WorkIcon name={item.icon} size={18} />{item.label}</span><strong>{item.count}<small>건</small></strong></button>)}</div>
              {data?.capabilities?.teacherTimetables && <HomeTimetable key={scope} slots={data.myTimetable} online={online} changesEnabled={data.capabilities?.timetableChanges}/>}
              <PendingAnnouncements compact items={pendingAnnouncements} onOpen={openAnnouncement} />
              <div className="hub-home-columns"><section className="hub-card"><header><h2>먼저 확인할 업무</h2><button onClick={() => { focusTasks('mine') }}>전체 보기 <WorkIcon name="arrow" size={15} /></button></header>{upcoming.map((task) => taskRow(task, true))}{!upcoming.length && <div className="hub-quiet"><span className="hub-quiet-icon"><WorkIcon name="check" size={27} /></span><h3>지금은 담당 업무가 없어요</h3><p>새로 배정된 업무가 여기에 모입니다.</p><button className="button secondary small" onClick={() => { focusTasks('requested') }}>요청한 업무 보기</button></div>}</section><section className="hub-card hub-home-updates">
                <header><h2>쪽지와 소식</h2><button onClick={()=>navigate('activity')}>알림 보기 <WorkIcon name="arrow" size={15}/></button></header>
                <div className="hub-recent-heading"><h3>최근 받은 쪽지{mail.connected && mail.unread>0 && <span className="hub-mail-unread">안 읽음 {mail.unread}</span>}</h3><button onClick={()=>openMailbox('inbox')}>전체 보기 <WorkIcon name="arrow" size={13}/></button></div>
                {mail.connected && recentMail.map(message=><button className="hub-channel-preview" key={message.key} onClick={()=>mail.onOpen(message)}>
                  <span className="hub-channel-symbol"><WorkIcon name="inbox" size={16}/></span>
                  <span><b>{message.title || '(제목 없음)'}</b><small>{message.peer}{message.whenText && ` · ${message.whenText}`}</small></span>
                  {message.unread && <i>안 읽음</i>}
                </button>)}
                {(!mail.connected || !recentMail.length) && <p className="hub-recent-empty">{mail.connected ? '최근 받은 쪽지가 없습니다.' : '쪽지 연결을 확인해 주세요.'}</p>}
                {announcementChannel && <button className="hub-channel-preview" onClick={()=>openChannel(announcementChannel.id)}>
                  <span className="hub-channel-symbol"><WorkIcon name="announcement" size={18}/></span>
                  <span><b>{announcementChannel?.name || '학교공지'}</b><small>{noticePreview || '학교 공지 목록 열기'}</small></span>
                  {announcementChannel.pendingAnnouncements ? <i>확인 필요 {announcementChannel.pendingAnnouncements}</i> : announcementChannel.unread>0 ? <i>안 읽음 {announcementChannel.unread}</i> : null}
                </button>}
                <div className="hub-recent-heading"><h3>최근 대화</h3><span>최신 메시지순</span></div>
                {recentConversations.map(item=><button className="hub-channel-preview" key={item.id} onClick={()=>openChannel(item.id)}>
                  <span className="hub-channel-symbol"><WorkIcon name={item.visibility==='school'?'hash':'lock'} size={16}/></span>
                  <span><b>{item.name}</b><small>{name(item.lastMessage!.authorId)} · {item.lastMessage!.body.replace(/\s+/g,' ')}</small></span>
                  <span className="hub-preview-meta"><time dateTime={item.lastMessage!.createdAt}>{previewDate(item.lastMessage!.createdAt)}</time>{item.unread>0 && <i aria-label={`안 읽은 메시지 ${item.unread}개`}>{item.unread}</i>}</span>
                </button>)}
                {!recentConversations.length && <p className="hub-recent-empty">아직 대화가 없습니다.</p>}
              </section></div>
              {data?.capabilities?.timetableSelection && !data.myTimetable && <button className="tt-first-link" disabled={!canLinkTimetable} onClick={() => setTimetableSettingsScope(scope)}>내 시간표 연결하기</button>}
            </>}
            {view === 'activity' && <><PendingAnnouncements items={activityAnnouncements} onOpen={openAnnouncement} /><div className="hub-page-title"><div><span className="eyebrow">놓치지 않도록, 한곳에</span><h1>알림</h1><p>새 쪽지, 채널 대화와 업무 변경 사항을 함께 확인하세요.</p></div>{data.notifications.length > 0 && <button className="button secondary" disabled={!online || busy} onClick={() => void act(() => window.coolcalendar.school.request('read-notifications', { throughId: Math.max(...data.notifications.map((item) => item.id)) }))}>업무 알림 모두 읽음</button>}</div><div className="hub-activity-list">{attentionMessages.map(item => <button key={item.messageId} onClick={() => openChannel(item.channelId,attentionRoot(item))}><span className="activity-symbol chat">{item.kind === 'mention' ? '@' : <WorkIcon name="chat" />}</span><span><b>{item.kind === 'mention' ? name(item.authorId) + (mentionsEveryone(item.body) ? '님이 모두에게 알렸습니다' : '님이 나를 멘션했습니다') : item.kind === 'reply' ? '참여한 대화에 새 답글' : name(item.authorId) + '님의 새 개인 대화'}<small>{channels.find(c => c.id === item.channelId)?.name}</small></b><p>{item.body || '첨부파일 메시지'}</p></span><WorkIcon name="arrow" size={18} /></button>)} {mail.unread > 0 && <button onClick={() => openMailbox('unread')}><span className="activity-symbol chat"><WorkIcon name="inbox" /></span><span><b>읽지 않은 쪽지<small>{mail.unread}개</small></b><p>새로 도착한 쪽지를 확인하세요.</p></span><WorkIcon name="arrow" size={18} /></button>}{channels.filter((item) => allowsChannelAlert(channelModes[item.id]) && !item.pendingAnnouncements && !item.direct && item.unread > 0 && !channelAttention(attentionMessages,item.id).length).map((item) => <button key={item.id} onClick={() => openChannel(item.id)}><span className="activity-symbol chat"><WorkIcon name="chat" /></span><span><b>{item.name}<small>새 대화 {item.unread}개</small></b><p>{item.lastMessage?.body || '채널의 새 대화를 확인하세요.'}</p></span><WorkIcon name="arrow" size={18} /></button>)}{[...taskNews].map(([taskId,notes]) => <button key={taskId} onClick={() => openTaskNotification(notes[0].id,taskId)}><span className="activity-symbol"><WorkIcon name="tasks" /></span><span><b>{allTasks.find(task=>task.id===taskId)?.title || '업무'}<small>{new Date(notes[0].createdAt).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small></b><p>{taskNewsLabel(notes)} · {notes[0].message}</p></span><WorkIcon name="arrow" size={18}/></button>)}{!hasActivity && <div className="hub-quiet"><span className="hub-quiet-icon"><WorkIcon name="check" size={30} /></span><h3>새 소식을 모두 확인했어요</h3><p>새 대화나 업무 변경이 생기면 여기에 알려드릴게요.</p></div>}</div></>}
            {view === 'tasks' && <TaskManager onCorrection={openCorrection} storageKey={`${scope}:task-list`} filed={filed} onFile={fileTask} onFocusConsumed={() => setTaskFocus(undefined)} initialFocus={taskFocus} key={`${scope}:${taskListRevision}`} tasks={allTasks} notifications={data.notifications} users={data.users} userId={currentUserId} filter={filter} onFilter={setFilter} selectedId={selectedId} onOpen={openTaskPage} onCreate={()=>setEditor({})} online={online} busy={busy} onStatus={(task,status,memberId)=>void act(()=>window.coolcalendar.school.request('status',{taskId:task.id,version:task.version,status,memberId}), '업무 상태를 변경했습니다.')} />}
          </div>}
        </>)}
        {selectedSummary?.detailsOmitted && <div className="work-alert" role="status">{school.error || '업무 내용을 불러오는 중…'}<button className="button secondary small" onClick={() => void school.refresh()}>다시 불러오기</button><button className="button secondary small" onClick={closeTaskDetail}>닫기</button></div>}
        {selected && user && view === 'tasks' && !user.mustChangePassword && <TaskDetail onCorrection={openCorrection} taskGroupChat={data?.capabilities?.taskGroupChat} taskRichComments={data?.capabilities?.taskRichComments} page initialTab={submissionPage?.id === selected.id ? submissionPage.entry : 'overview'} submissionConversations={data?.capabilities?.submissionConversations} notifications={taskNews.get(selected.id)||[]} onReadNews={readTaskNews} key={`${scope}:${selected.id}`} draftKey={`${scope}:task:${selected.id}`} collaboration={data?.capabilities?.collaboration} task={selected} user={user} name={name} busy={busy} online={online} notice={notice || school.error} onClose={closeTaskDetail} onEdit={() => setEditor({ task: selected })} channelName={channels.find(item => item.id === selected.sharedChannelId)?.name} onOpenSource={selected.source && channels.some(item => item.id === selected.source?.channelId) ? () => openChannel(selected.source!.channelId, selected.source!.rootId) : undefined} act={act} />}
      </section>
      {selected && user && view === 'channel' && !user.mustChangePassword && <TaskDetail onCorrection={openCorrection} taskGroupChat={data?.capabilities?.taskGroupChat} taskRichComments={data?.capabilities?.taskRichComments} onExpand={entry=>{setView('tasks');openTaskPage(selected.id,entry)}} submissionConversations={data?.capabilities?.submissionConversations} notifications={taskNews.get(selected.id)||[]} onReadNews={readTaskNews} key={`${scope}:${selected.id}`} draftKey={`${scope}:task:${selected.id}`} collaboration={data?.capabilities?.collaboration} task={selected} user={user} name={name} busy={busy} online={online} notice={notice || school.error} onClose={closeTaskDetail} onEdit={() => setEditor({ task: selected })} channelName={channels.find(item => item.id === selected.sharedChannelId)?.name} onOpenSource={selected.source && channels.some(item => item.id === selected.source?.channelId) ? () => openChannel(selected.source!.channelId, selected.source!.rootId) : undefined} act={act} />}
      {editor && user && data && <TaskEditor taskDocuments={data.capabilities?.taskDocuments} mixedAnswerForms={data.capabilities?.mixedAnswerForms} shortAnswerForms={data.capabilities?.shortAnswerForms} taskAnswers={data.capabilities?.taskAnswers} taskRecipientAdditions={data.capabilities?.taskRecipientAdditions} submissionConversations={data.capabilities?.submissionConversations} taskRichText={data.capabilities?.taskRichText} submissionCheckEnabled={data.capabilities?.submissionCheck} taskCollection={data.capabilities?.taskCollection} draftScope={scope} task={editor.task} draft={editor.draft} users={data.users} user={user} online={online} channels={channels} taskLists={data.capabilities?.taskLists} collaboration={data.capabilities?.collaboration} taskReminders={data.capabilities?.taskReminders} onClose={() => setEditor(null)} onSaved={async (id) => { setEditor(null); if (view !== 'channel') setView('tasks'); else setThreadId(null); onSelect(id); if(!editor.task) { setFilter('requested'); setTaskFocus({}); setTaskListRevision(n=>n+1) }; await school.refresh() }} />}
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


