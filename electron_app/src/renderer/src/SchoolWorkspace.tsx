import { canRequestCorrection } from './AssignmentCorrection'
import { SubmissionDocumentRow, TaskDocumentButton } from './TaskDocuments'
import { TaskPanelHeading, TaskSubmissionPanel } from './TaskSubmissionPanel'
import { TaskConversationMessages } from './TaskConversationMessages'
import { TaskBroadcastPanel } from './TaskBroadcastPanel'
import { NoticeRichBody } from './NoticeRichEditor'
import { confirmAction } from './confirmation'
import { TaskCollection } from './TaskCollection'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { SchoolTask, SchoolUser, WorkStatus, TaskNotification, SchoolSnapshot, TaskCollection as CollectionData } from '../../shared/school'
import { schoolPasswordMaxLength, schoolPasswordMinLength, schoolUsernameMaxLength } from '../../../../school_server/account-policy.mjs'
import { Modal } from './components'
import { schoolError, taskDeadline, taskOverdue, taskStatus, workStatusLabels, submissionLabels, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import { SchoolServerAddress } from './SchoolServerAddress'
import { nextTaskAction } from '../../shared/task-actions'
import { isTaskReply } from '../../shared/task-notifications'
import { TaskSubmissions } from './TaskSubmissions'
import { TaskConversationPeople } from './TaskConversationPeople'
import './task-page.css'
import { TaskReplyComposer } from './TaskReplyComposer'
import { TaskFilePicker } from './TaskAttachments'
import { TaskPrivacyHint } from './TaskPrivacyHint'
import { useTaskNewsRead } from './useTaskNewsRead'
import './school.css'
import './task-detail.css'

export interface WorkDraft { title: string; description: string; sourceMessageId?: string; sharedChannelId?: string }
export function StatusBadge({ status, submissionCheck = false, label }: { status: WorkStatus; submissionCheck?: boolean; label?: string }): React.JSX.Element {
  return <span className={`work-status ${status}`}>{label ?? (submissionCheck ? (status==='done'?'제출 완료':status==='todo'?'미제출':'일부 제출') : workStatusLabels[status])}</span>
}

export function SchoolLogin({ school, onLogin }: { school: SchoolState; onLogin: () => void }): React.JSX.Element {
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [rememberPassword, setRememberPassword] = useState(true)
  const savedPassword = Boolean(school.connection?.hasSavedPassword && url === school.connection.serverUrl && username === school.connection.username)
  const initialized = useRef(false)
  useEffect(() => {
    if (!school.connection || initialized.current) return
    initialized.current = true; setUrl(school.connection.serverUrl); setUsername(school.connection.username)
  }, [school.connection])
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault(); if (busy) return
    setBusy(true); setError('')
    try { await window.coolcalendar.school.login({ serverUrl: url, username, password, rememberPassword, useSavedPassword: savedPassword && !password }); setPassword(''); onLogin(); school.reset(); await school.refresh() }
    catch (reason) { setError(schoolError(reason)) }
    finally { setBusy(false) }
  }
  return <section className="work-welcome"><div className="work-welcome-copy"><span className="eyebrow">학교 협업 공간</span><h1>이야기도, 업무도<br />한곳에서.</h1><p>동료와 이야기하고, 함께할 일을 정하고,<br />완료할 때까지 흐름을 이어가세요.</p><div className="work-welcome-steps"><span>01 <b>부서와 프로젝트별 대화</b></span><span>02 <b>대화에서 업무로 연결</b></span><span>03 <b>기한·제출·완료까지 함께</b></span></div><small>왼쪽 ‘소통’에서 쪽지와 채널을 함께 이용할 수 있습니다.</small></div>
    <form className="work-login work-form" onSubmit={event => void submit(event)}>
      <h2>학교 서버에 연결</h2>
      <p>학교 서버를 선택하거나 주소를 직접 입력하세요.</p>
      <SchoolServerAddress connection={school.connection} value={url} onChange={setUrl} busy={busy} />
      <label>아이디<input autoComplete="username" required maxLength={schoolUsernameMaxLength} value={username} onChange={event => setUsername(event.target.value)} /></label>
      <label>비밀번호<input type="password" autoComplete="current-password" required={!savedPassword} placeholder={savedPassword ? '저장된 비밀번호 사용' : undefined} maxLength={schoolPasswordMaxLength} value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label className="checkbox-row"><span><input type="checkbox" checked={rememberPassword} onChange={event => setRememberPassword(event.target.checked)} /> 이 PC에 비밀번호 저장</span></label>
      {(error || school.error) && <p className="work-form-error" role="alert">{error || school.error}</p>}
      <button className="button primary" disabled={busy || !school.connection}>{busy ? '연결 중…' : '학교 계정으로 로그인'}</button>
      <small>학교 계정은 쿨메신저 계정과 별도로 관리됩니다.</small>
    </form>
  </section>
}

export { TaskEditor } from './TaskEditor'

export function TaskDetail({ taskGroupChat = false, taskRichComments = false, page = false, initialTab = 'overview', onExpand, submissionConversations, notifications, onReadNews, draftKey, collaboration, task, user, name, busy, online, notice, onClose, onEdit, onOpenSource, channelName, act, onCorrection }: {
  onCorrection?: (id: string, requestId?: string) => void
  initialTab?: 'overview' | 'submissions' | 'compose'
  taskGroupChat?: boolean; taskRichComments?: boolean; page?: boolean; onExpand?: (entry?: 'compose') => void; submissionConversations?: boolean
  notifications: TaskNotification[]; onReadNews: (ids: number[]) => Promise<void>
  draftKey: string; collaboration?:boolean; task: SchoolTask; user: SchoolUser; name: (id: string) => string; busy: boolean; online: boolean; notice: string
  onClose: () => void; onEdit: () => void; act: (fn: () => Promise<unknown>, success?: string) => Promise<void>
  onOpenSource?: () => void; channelName?: string
}): React.JSX.Element {
  const individual = task.kind === 'submission'
  const creator = task.creatorId === user.id
  const assignees = task.members.filter(m=>m.role==='assignee')
  const [conversation, setConversation] = useState(() => individual ? notifications.find(n=>n.conversationId)?.conversationId || (creator ? '' : user.id) : '')
  const [privatePerson, setPrivatePerson] = useState(() => creator ? (assignees.some(m=>m.userId===conversation) ? conversation : '') : user.id)
  type DetailTab = 'overview' | 'submissions' | 'private' | 'all' | 'legacy' | 'discussion'
  const nextAction = nextTaskAction(task,user.id)
  const startWriting = initialTab === 'compose' && !!nextAction && 'open' in nextAction
  const [enterSubmission,setEnterSubmission] = useState(startWriting)
  const [tab,setTab]=useState<DetailTab>(individual && initialTab !== 'overview' ? 'submissions' : 'overview')
  const [submissionFilter, setSubmissionFilter] = useState<'all' | 'review'>('all')
  const pageHeading=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{if(page && !startWriting)pageHeading.current?.focus({preventScroll:true})},[page,task.id])
  const broadcastMode=Boolean(taskGroupChat && individual && (conversation==='all'||conversation==='group') && (!page||tab==='all'))
  const showOverview=!page || tab==='overview'
  const mySubmission=page && individual && !creator && tab==='submissions'
  const ownCheckPage = mySubmission && task.submissionCheck
  const fileSubmission = mySubmission && !task.documentName && !task.submissionCheck && !task.collectionColumns
  const myCollection = mySubmission && !task.submissionCheck && Boolean(task.collectionColumns)
  const showConversation=!page || ['private','all','legacy','discussion'].includes(tab)
  const [jumpPending,setJumpPending] = useState(false)
  const visibleComments = individual ? task.comments.filter(c=>c.conversationId===conversation) : task.comments
  const visibleFiles = individual ? task.files.filter(f=>f.conversationId===(mySubmission ? user.id : conversation)) : task.files
  const canWrite = !task.archived && (!individual || Boolean(submissionConversations && conversation && conversation!=='legacy' && (creator || conversation===user.id)))
  const commonFiles = page && individual && tab==='overview'
  const displayFiles = commonFiles ? task.files.filter(f=>f.conversationId==='all' && !f.isDocument) : visibleFiles
  const responsible = assignees.some(member=>member.userId===user.id)
  const ownDocumentPage = Boolean(mySubmission && task.documentName && responsible)
  const personalPanel = mySubmission && responsible && !task.submissionCheck
  const submittedFile = task.documentName && responsible ? task.files.find(file=>file.isDocument && file.conversationId===user.id) : undefined
  const attachmentFiles = ownDocumentPage && submittedFile ? displayFiles.filter(file=>file.id!==submittedFile.id) : displayFiles
  const canAddFile = commonFiles ? creator && submissionConversations && !task.archived : canWrite
  const conversationLabel = !individual ? '' : conversation==='all' ? '전체 안내 · 제출 대상 모두에게 공개' : conversation==='legacy' ? '이전 기록 · 요청자만 보기' : conversation ? `${name(creator ? conversation : task.creatorId)}님과 개별 대화` : '대화할 제출자를 선택하세요'
  function chooseConversation(id: string, jump = false): void {
    if(busy) return
    setEnterSubmission(false)
    setConversation(id)
    if(page) setTab(!individual ? 'discussion' : ['all','group'].includes(id) ? 'all' : id==='legacy' ? 'legacy' : 'private')
    if(assignees.some(m=>m.userId===id)) setPrivatePerson(id)
    setJumpPending(jump)
  }
  const scrollArea = useRef<HTMLDivElement>(null)
  const [sessionNews,setSessionNews] = useState(notifications)
  useEffect(()=>{setSessionNews(previous=>{const ids=new Set(previous.map(n=>n.id)); const fresh=notifications.filter(n=>!ids.has(n.id));return fresh.length?[...previous,...fresh]:previous})},[notifications])
  const readError = useTaskNewsRead(scrollArea,broadcastMode?[]:notifications.filter(n=>creator && !isTaskReply(n) || !individual || !n.conversationId || n.conversationId===conversation),online,onReadNews,true)
  const newReplies = notifications.filter(isTaskReply)
  const newCommentIds = new Set(sessionNews.map(n=>n.commentId).filter(Boolean))
  function jumpToReply(): void {
    const next = newReplies.find(n=>!individual || !n.conversationId || n.conversationId===conversation) || newReplies[0]
    chooseConversation(individual ? next?.conversationId || (creator ? 'legacy' : user.id) : '', true)
  }
  useEffect(()=>{
    if(!jumpPending) return
    const frame=requestAnimationFrame(()=>{
      const unreadIds=new Set(newReplies.filter(n=>!individual || n.conversationId===conversation).map(n=>n.commentId))
      const target=[...(scrollArea.current?.querySelectorAll<HTMLElement>('[data-task-comment]')||[])].find(el=>unreadIds.has(el.dataset.taskComment)) || scrollArea.current?.querySelector<HTMLElement>('.task-conversation-switcher, .task-discussion')
      target?.scrollIntoView({block:'start'});target?.focus({preventScroll:true});setJumpPending(false)
    })
    return ()=>cancelAnimationFrame(frame)
  },[conversation,jumpPending,tab])
  const managementMenu = useRef<HTMLDivElement>(null)
  const canChange = !task.archived && (creator || responsible)

  const changeStatus = (status: WorkStatus, memberId?: string): void => {
    void act(() => window.coolcalendar.school.request('status', { taskId: task.id, version: task.version, status, memberId }))
  }
  const pageTabs: Array<{id:DetailTab;label:string;count?:number}> = [
    {id:'overview',label:'업무 내용'},
    ...(individual ? [
      {id:'submissions' as const,label:creator?'제출 현황':'내 제출',count:creator?assignees.length:undefined},
      {id:'private' as const,label:'개별 대화',count:notifications.filter(n=>n.conversationId && !['all','group','legacy'].includes(n.conversationId)).length || undefined},
      {id:'all' as const,label:'전체 대화',count:notifications.filter(n=>['all','group'].includes(n.conversationId||'')).length || undefined},
      ...(creator && [...task.comments,...task.files].some(c=>c.conversationId==='legacy') ? [{id:'legacy' as const,label:'이전 기록'}] : [])
    ] : [{id:'discussion' as const,label:'대화',count:newReplies.length || undefined}])
  ]
  function openTab(id: DetailTab, filter: 'all' | 'review' = 'all', write = false): void {
    if(busy) return
    setEnterSubmission(write)
    if (id === 'submissions') setSubmissionFilter(filter)
    if(['private','all','legacy','discussion'].includes(id)) chooseConversation(id==='private'?privatePerson:id==='discussion'?'':id)
    else { setTab(id); if(id==='submissions' && !creator) setConversation(user.id) }
    if(scrollArea.current) scrollArea.current.scrollTop=0
  }
  const inlineAnnouncement = page && showConversation && conversation==='all' && canWrite
  const announcementEditor = useRef<HTMLDivElement>(null)
  const replyComposer = showConversation && (canWrite ? <TaskReplyComposer
    richEnabled={taskRichComments && conversation === 'all'} key={individual ? conversation : 'shared'}
    draftKey={individual ? `${draftKey}:conversation:${conversation}` : draftKey} taskId={task.id}
    conversationId={individual ? conversation : undefined} label={conversationLabel} busy={busy} online={online} act={act}
    onSent={()=>requestAnimationFrame(()=>{const area=scrollArea.current;if(area)area.scrollTop=area.scrollHeight})}
  /> : individual && <footer className="task-reply-footer task-conversation-readonly">{conversationLabel}{conversation==='all' && !creator && <button disabled={busy} onClick={()=>chooseConversation(user.id,true)}>요청자에게 질문</button>}</footer>)
  async function submitMaterials(): Promise<void> {
    const latest = await window.coolcalendar.school.request<SchoolSnapshot>('snapshot')
    const current = latest.tasks.find(t=>t.id === task.id)
    if (!current) throw new Error('업무를 찾을 수 없습니다.')
    await window.coolcalendar.school.request('status',{taskId:task.id,version:current.version,status:'review',memberId:user.id})
  }
  function focusAnnouncement(): void {
    const field=announcementEditor.current?.querySelector<HTMLElement>('textarea,[contenteditable="true"]')
    field?.scrollIntoView({block:'nearest'})
    field?.focus({preventScroll:true})
  }
  const waiting = assignees.filter(member => member.status === 'review').length
  const confirmed = assignees.filter(member => member.status === 'done').length
  const submitted = confirmed + (task.submissionCheck ? 0 : waiting)
  const needsReview = !task.archived && !task.submissionCheck && waiting > 0
  const summaryTitle = individual ? (creator ? '제출 현황' : '내 제출') : '업무 진행'
  function goToSubmissions(filter: 'all' | 'review' = 'all'): void {
    openTab('submissions', filter)
    pageHeading.current?.closest('.task-page')?.querySelector<HTMLButtonElement>('#task-tab-submissions')?.focus({preventScroll:true})
  }
  const ownStatus = taskStatus(task,user.id)
  const submissionRecorded = ownStatus === 'review' || ownStatus === 'done'

  function performNextAction(): void {
    if (!nextAction) return
    if ('open' in nextAction) {
      if (!page && onExpand) { onExpand(nextAction.open); return }
      openTab('submissions', 'all', true)
    } else changeStatus(nextAction.status, nextAction.memberId)
  }
  const actionControls = !task.archived && !(creator && individual) && <div className="task-next-step">
    {individual ? <StatusBadge submissionCheck={task.submissionCheck} status={taskStatus(task,user.id)}/> :
      <select aria-label="업무 진행 상태" value={task.status}
        disabled={!online || busy || !canChange || (!creator && task.approvalRequired !== false && task.status === 'done')}
        onChange={event => changeStatus(event.target.value as WorkStatus)}>
        {Object.entries(workStatusLabels).map(([status,label]) => <option key={status} value={status} disabled={!creator && task.approvalRequired !== false && status === 'done'}>{label}</option>)}
      </select>}
    {nextAction ? <button className="button primary small" disabled={busy || !online} onClick={performNextAction}>
      {task.documentName?'문서 작성하기':nextAction.label}<WorkIcon name="arrow" size={14}/>
    </button> : taskStatus(task,user.id)==='review' && !creator && <span>요청자 확인 대기</span>}
  </div>
  const properties = (!page || !individual) && <dl className="task-properties">

        {task.kind==='shared' && <div><dt><WorkIcon name="people" size={16}/>담당자</dt><dd className="task-people">{task.members.map(member => <span key={member.userId} title={member.role === 'assignee' ? '책임 담당자' : '참여자'}><i aria-hidden="true">{name(member.userId).slice(0,1)}</i>{name(member.userId)}<small>{member.role === 'assignee' ? '책임' : '참여'}</small></span>)}</dd></div>}
        {!page && <><div><dt>요청자</dt><dd>{name(task.creatorId)}{creator && <small className="task-self-label">나</small>}</dd></div>
        <div><dt><WorkIcon name="calendar" size={16}/>마감일</dt><dd className={taskOverdue(task,user.id) ? 'work-overdue' : ''}>{task.dueDate ? <><time dateTime={task.dueDate}>{task.dueDate}</time> <span>{task.dueTime || '하루 종일'}</span>{taskOverdue(task,user.id) && <small className="task-due-late">기한 지남</small>}</> : <span className="task-property-empty">기한 없음</span>}</dd></div></>}
      </dl>
  const sharing = <p className="task-access-note">{page && <WorkIcon name={task.sharedChannelId ? 'hash' : 'lock'} size={14}/>} {task.sharedChannelId ? `# ${channelName || '공유 채널'}에 공유` : '지정된 사람에게만 공유'}{task.remindersEnabled && task.dueDate && ' · 마감 알림 켜짐'}</p>
  const taskSource = task.source && <div className="work-source"><span># {task.source.channelName}에서 시작한 업무</span>{onOpenSource ? <button className="button secondary small" onClick={onOpenSource}>원본 대화 보기</button> : <small>채널에 참여하면 원본 대화를 열 수 있습니다.</small>}</div>
  const descriptionLabel = individual ? '제출 안내' : '업무 내용'
  const instructions = task.description || task.richDescription ? (
    <section className="task-description-section" aria-label={descriptionLabel}>
      {!page && <h3>{descriptionLabel}</h3>}
      {task.richDescription ? <NoticeRichBody doc={task.richDescription}/> : <p className="work-description">{task.description}</p>}
    </section>
  ) : page && <p className="task-page-empty">등록된 업무 내용이 없습니다</p>
  const showFilePicker = canAddFile && !showConversation && (!mySubmission || task.submissionCheck)
  const showFiles = !page || showOverview || mySubmission || showConversation
  const attachments = showFiles && (attachmentFiles.length > 0 || showFilePicker) && <section className="task-file-section task-detail-files" aria-label="업무 첨부파일">
    <h3>{commonFiles?'공통 첨부파일':'첨부파일'} {ownCheckPage && !attachmentFiles.length && <small>선택 사항</small>}{attachmentFiles.length > 0 && <small>{attachmentFiles.length}개</small>}</h3>
    {showFilePicker && <TaskFilePicker draftKey={`${draftKey}:files:${commonFiles?'all':conversation || 'shared'}`} key={commonFiles?'all':conversation || 'shared'}
      taskId={task.id} conversationId={individual ? commonFiles ? 'all' : conversation : undefined}
      label="파일 추가" disabled={busy || !online} act={act}/>}
    {attachmentFiles.length > 0 && <div className="work-files">{attachmentFiles.map(file =>
      <button type="button" key={file.id} disabled={busy || !online} aria-label={`${file.name} 내려받기`}
        onClick={() => void act(() => window.coolcalendar.school.download(file.id,file.name))}>
        <WorkIcon name="file" size={20}/>
        <span><b>{file.name}</b><small>{name(file.authorId)} · {(file.size/1024).toFixed(0)} KB</small></span>
        <WorkIcon name="download" size={17}/>
      </button>
    )}</div>}
  </section>
  function submissionRoster(collection?: CollectionData | null, collectionError = ''): React.JSX.Element {
    return <TaskSubmissions collection={collection} collectionError={collectionError} attachments={ownCheckPage ? attachments : undefined}
      onDownload={online && !busy ? file=>void act(()=>window.coolcalendar.school.download(file.id,file.name)) : undefined}
      initialFilter={submissionFilter} showOwnStatusOnly={mySubmission} key={task.id} task={task} userId={user.id} name={name} disabled={!online || busy || Boolean(task.archived)} onStatus={changeStatus} onOpenConversation={creator && submissionConversations ? id=>chooseConversation(id,true) : undefined}/>
  }
  const documentEditable = !task.archived && ownStatus!=='done'
  const viewDocumentFirst = !documentEditable || Boolean(page && submittedFile && submissionRecorded)
  const documentLabel = viewDocumentFirst ? (submittedFile?'제출 문서 보기':'원본 양식 보기') : (submittedFile?'제출 문서 수정':'문서 작성하기')
  const personalDocument = task.documentName && responsible && <TaskDocumentButton taskId={task.id} memberId={submittedFile || !viewDocumentFirst ? user.id : undefined}
    appearance="primary" label={documentLabel} editable={documentEditable} openInPreview={viewDocumentFirst} disabled={!online || busy}
    onSaved={()=>void act(async()=>undefined,submittedFile?'수정본을 제출했습니다.':'문서를 제출했습니다.')}/>
  const collection = task.collectionColumns && (!page || tab==='submissions') && <TaskCollection focusOnEntry={enterSubmission}
    submissionPanel={myCollection && personalPanel ? {requester:name(task.creatorId), attachments} : undefined}
    renderRoster={creator ? submissionRoster : undefined} task={task} userId={user.id} draftKey={draftKey} disabled={!online||busy} act={act}/>
  const corrections = task.pendingCorrections || []
  const pendingCorrection = corrections[0]
  const correctionAction = onCorrection && !task.archived && (pendingCorrection || canRequestCorrection(task, user.id)) &&
    <button type="button" className={`correction-link${pendingCorrection ? ' is-pending' : ''}`} onClick={() => onCorrection(task.id, pendingCorrection?.id)}>
      {pendingCorrection ? creator ? `배정 정정 ${corrections.length}건 검토` : '배정 확인 중' : '배정 정정 요청'}
    </button>
  const isPersonalStatus = individual && responsible && !creator
  const displayedStatus = isPersonalStatus ? ownStatus : task.status
  let statusLabel: string | undefined
  if (individual && !task.submissionCheck && (isPersonalStatus || displayedStatus === 'review')) statusLabel = submissionLabels[displayedStatus]
  if (task.submissionCheck && isPersonalStatus) statusLabel = displayedStatus === 'done' ? '제출 완료' : '미제출'
  return <aside className={`hub-task-detail slack-task-detail${page?' task-page':''}`} aria-label="업무 상세" onKeyDown={event => { if(event.key === 'Escape') { event.stopPropagation(); const popover=event.currentTarget.querySelector<HTMLElement>('[popover]:popover-open'); if(popover) { event.preventDefault(); popover.hidePopover() } else onClose() } }}>
    {page && <div className="task-page-backbar">
      <button type="button" onClick={onClose} aria-label="업무 목록으로 돌아가기"><WorkIcon name="arrow" size={26}/>업무 목록</button>
      <span className="task-page-kind">{task.submissionCheck ? '제출 확인' : task.kind === 'submission' ? '개별 제출 요청' : '공동 업무'}</span>
    </div>}
    <header className="hub-detail-head">
      <div><span><WorkIcon name="tasks" size={15}/>{task.submissionCheck ? '제출 확인' : task.kind === 'submission' ? '개별 제출 요청' : '공동 업무'}</span><h2 ref={pageHeading} tabIndex={-1}>{task.title}</h2></div>
      <div className="task-detail-header-actions">{!page && onExpand && <button aria-label="넓은 업무 화면으로 보기" title="넓은 업무 화면으로 보기" onClick={()=>onExpand()}><WorkIcon name="expand" size={18}/></button>}{creator && <><button className="task-management-trigger" aria-label="업무 관리" title="업무 관리" popoverTarget={`task-management-${task.id}`}>···</button><div ref={managementMenu} id={`task-management-${task.id}`} popover="auto" className="task-management-popover"><button className="button secondary small" disabled={!online || busy || task.archived} onClick={()=>{managementMenu.current?.hidePopover();onEdit()}}>업무 수정</button>{collaboration && <button className="button secondary small" disabled={busy || !online} onClick={async () => { managementMenu.current?.hidePopover(); if(await confirmAction({ title: task.archived ? '업무를 복원할까요?' : '업무를 취소·보관할까요?', description: task.archived ? '진행 중인 업무로 돌아갑니다.' : '대화와 파일은 보관함에 남습니다.', confirmLabel: task.archived ? '업무 복원' : '취소·보관' })) void act(() => window.coolcalendar.school.request('archive-task',{taskId:task.id,version:task.version,archived:!task.archived})) }}>{task.archived ? '업무 복원' : '업무 취소·보관'}</button>}</div></>}{!page && <button aria-label="업무 상세 닫기" onClick={onClose}><WorkIcon name="close" size={20}/></button>}</div>
    </header>
    {!page && correctionAction && <div className="task-correction-strip">
      {task.assignmentReply && <span>배정 유지 · {task.assignmentReply}</span>}
      {correctionAction}
    </div>}
    {page && <><div className="task-page-facts">
      <span><WorkIcon name="people" size={15}/>요청자 <b>{name(task.creatorId)}</b></span>
      <span><WorkIcon name="calendar" size={15}/>마감 <b>{taskDeadline(task)}</b>{taskOverdue(task,user.id) && <small className="task-page-overdue">기한 지남</small>}</span>
      <span role="status" aria-label="업무 상태"><StatusBadge submissionCheck={task.submissionCheck} status={displayedStatus} label={statusLabel}/></span>
      {correctionAction}
      {correctionAction && task.assignmentReply && <small className="task-assignment-reply">배정 유지 · {task.assignmentReply}</small>}
    </div>
      <nav className="task-page-tabs" role="tablist" aria-label="업무 상세 보기" onKeyDown={event=>{
        if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
        event.preventDefault()
        const index=pageTabs.findIndex(t=>t.id===tab)
        const next=event.key==='Home'?0:event.key==='End'?pageTabs.length-1:(index+(event.key==='ArrowRight'?1:-1)+pageTabs.length)%pageTabs.length
        openTab(pageTabs[next].id)
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
      }}>{pageTabs.map(t=><button role="tab" id={`task-tab-${t.id}`} aria-controls="task-page-panel" key={t.id} aria-selected={tab===t.id} tabIndex={tab===t.id?0:-1} disabled={busy} onClick={()=>openTab(t.id)}>{t.label}{t.count!==undefined && <span>{t.count}</span>}</button>)}</nav></>}
    {newReplies.length>0 && <button className="task-new-replies" onClick={jumpToReply}><WorkIcon name="chat" size={15}/>새 답글 {newReplies.length}<span aria-hidden="true">↓</span></button>}
    <div className="task-detail-body" id={page?'task-page-panel':undefined} role={page?'tabpanel':undefined} aria-labelledby={page?`task-tab-${tab}`:undefined}>
      {page && individual && creator && tab==='private' && <TaskConversationPeople members={assignees} name={name} notifications={notifications} selected={conversation} disabled={busy} onSelect={id=>chooseConversation(id)}/>}
      <div className="task-detail-main">
    {broadcastMode?<TaskBroadcastPanel task={task} userId={user.id} name={name} draftKey={draftKey} busy={busy} online={online} act={act} notifications={notifications} onReadNews={onReadNews} scrollRef={scrollArea}/>:<>
    <div className="work-detail" ref={scrollArea}>
      {page && showConversation && <div className="task-page-conversation-heading"><div><WorkIcon name={!individual?'chat':conversation==='all'?'announcement':'lock'} size={18}/><h3>{individual ? conversation==='all'?'전체 안내':conversation==='legacy'?'이전 기록':conversation?`${name(creator?conversation:task.creatorId)}님과 개별 대화`:'제출자 선택' : '업무 대화'}</h3></div>{individual && <TaskPrivacyHint/>}</div>}
      {page && showConversation && conversation==='all' && !visibleComments.length && !displayFiles.length && <section className="task-announcement-empty" aria-label="전체 안내 없음"><div><strong>아직 전체 안내가 없습니다</strong><p>{canWrite?'제출 대상 모두에게 전달할 내용을 아래에 작성해 주세요.':task.archived?'보관된 업무입니다.':'요청자가 안내를 등록하면 여기에 표시됩니다.'}</p></div>{canWrite&&<button type="button" className="button secondary small" disabled={busy} onClick={focusAnnouncement}>안내 작성</button>}</section>}
      {inlineAnnouncement && <div ref={announcementEditor} className="task-inline-announcement">{replyComposer}</div>}
      {readError && <p className="work-alert" role="status">{readError}</p>}
      {task.archived && <p className="work-alert">보관된 업무입니다. 업무 목록과 마감 알림에서 제외됩니다.</p>}
      {!page && notice && <div className="work-alert" role="status">{notice}</div>}
      {showOverview && (page ? <div className="task-overview-content task-overview-layout">
        <TaskPanelHeading title={descriptionLabel} icon="tasks"/>
        <div className="task-overview-brief">
          {instructions}
          {taskSource}
          {attachments}
        </div>
        <section className="task-overview-summary" aria-label={summaryTitle}>
          <div className="task-summary-heading">
            <h3>{summaryTitle}</h3>
          </div>
          {individual && creator && <>
            <p className="task-submitted-total"><strong>{submitted}</strong> / {assignees.length}명 제출</p>
            {assignees.length > 0 && <progress aria-label="제출 인원" max={assignees.length} value={submitted}/>}
            <dl className="task-submission-breakdown">
              <div><dt>미제출</dt><dd>{assignees.length - submitted}명</dd></div>
              {!task.submissionCheck && <><div className={waiting ? 'needs-review' : undefined}><dt>확인 대기</dt><dd>{waiting}명</dd></div><div><dt>확인 완료</dt><dd>{confirmed}명</dd></div></>}
            </dl>
          </>}
          {!individual && properties}
          {(!individual || creator) && sharing}
          <div className="task-summary-actions">{individual && creator ?
            <button className="task-overview-link" disabled={busy} onClick={() => goToSubmissions(needsReview ? 'review' : 'all')}>{needsReview ? '대기 중인 제출 확인' : '제출 현황 보기'}<WorkIcon name="arrow" size={15}/></button>
          : individual ? (
            personalDocument || (task.submissionCheck && nextAction && 'status' in nextAction
              ? <button className={ownStatus==='done' ? 'task-overview-link' : 'button primary task-summary-action'} disabled={!online || busy}
                  onClick={()=>changeStatus(nextAction.status,nextAction.memberId)}>{ownStatus==='done'?'제출 표시 취소':'제출 완료로 표시'}</button>
              : <button className={nextAction ? 'button primary task-summary-action' : 'task-overview-link'} disabled={busy} onClick={nextAction ? performNextAction : () => goToSubmissions()}>
                  {nextAction ? (task.documentName ? '문서 작성하기' : task.collectionColumns?.[0]?.answerField ? '응답 작성하기' : task.collectionColumns ? '입력표 작성하기' : '자료 제출하기') : '제출 내역 보기'}<WorkIcon name="arrow" size={15}/>
                </button>)
          ) : actionControls}</div>
        </section>
      </div> : <div className="task-overview-content">{actionControls}{properties}{sharing}{taskSource}{instructions}</div>)}
      {personalPanel && !myCollection && <TaskSubmissionPanel task={task} status={ownStatus} requester={name(task.creatorId)}>
        {attachments}
        {ownDocumentPage && task.documentName && <SubmissionDocumentRow taskId={task.id} templateName={task.documentName} file={submittedFile}
          memberId={user.id} editable={documentEditable} viewFirst={viewDocumentFirst} openOnEntry={enterSubmission} disabled={!online || busy}
          onSaved={()=>void act(async()=>undefined,submittedFile?'수정본을 제출했습니다.':undefined)}
          onDownload={()=>{if(submittedFile)void act(()=>window.coolcalendar.school.download(submittedFile.id,submittedFile.name))}}/>}
        {fileSubmission && task.comments.some(comment=>comment.conversationId===user.id) && <button type="button" className="button quiet submission-conversation" disabled={busy} onClick={()=>chooseConversation(user.id)}>개별 대화 보기<WorkIcon name="arrow" size={14}/></button>}
        {fileSubmission && submissionConversations && !task.archived && ownStatus !== 'done' && <TaskReplyComposer
          key={`submission:${user.id}`} draftKey={`${draftKey}:submission:${user.id}`} taskId={task.id} conversationId={user.id}
          hasRegisteredMaterials={attachmentFiles.some(file=>file.authorId===user.id) || task.comments.some(comment=>comment.conversationId===user.id && comment.authorId===user.id)}
          label="제출 자료" focusOnEntry={enterSubmission} submitted={ownStatus==='review'} onSubmit={submitMaterials} busy={busy} online={online} act={act}
        />}
        {fileSubmission && !submissionConversations && !task.archived && ownStatus!=='done' && <p className="work-alert">자료를 제출하려면 학교 서버를 업데이트해 주세요.</p>}
      </TaskSubmissionPanel>}
      {!ownDocumentPage && task.documentName && (!page || tab==='submissions') && responsible && <section className="document-detail document-personal"><h3>내 제출 문서</h3><span>{task.documentName}</span>
        {personalDocument}</section>}
      {task.documentName && showOverview && (!page || creator || !responsible) && <section className="document-detail"><h3>제출 양식</h3><span>{task.documentName}</span>
        <TaskDocumentButton taskId={task.id} editable={creator && online && !task.archived} label={creator && online && !task.archived?'양식 편집':'양식 보기'}/></section>}
      {(!page || tab==='submissions') && individual && !personalPanel && !myCollection && !(creator && task.collectionColumns) && submissionRoster()}
      {collection}
      {individual && showConversation && (!page || tab==='legacy' || !submissionConversations) && <section className="task-conversation-switcher" tabIndex={-1} aria-label="업무 대화 선택">
        {!page && <div className="task-conversation-tabs"><nav aria-label="대화 공개 범위">
          {[['private','개별 대화'],['all','전체 대화'],...(creator && [...task.comments,...task.files].some(c=>c.conversationId==='legacy') ? [['legacy','이전 기록']] : [])].map(([id,label])=>{
            const active=id==='private' ? !['all','group','legacy'].includes(conversation) : conversation===id
            const count=notifications.filter(n=>n.conversationId && (id==='private' ? !['all','group','legacy'].includes(n.conversationId) : n.conversationId===id)).length
            return <button key={id} disabled={busy} aria-pressed={active} onClick={()=>chooseConversation(id==='private'?privatePerson:id)}>{label}{count>0 && <span>{count}</span>}</button>
          })}
        </nav><TaskPrivacyHint/></div>}
        {!page && creator && !['all','group','legacy'].includes(conversation) && <select aria-label="개별 대화 제출자" value={conversation} disabled={busy} onChange={e=>chooseConversation(e.target.value)}><option value="">제출자 선택</option>{assignees.map(m=>{const count=notifications.filter(n=>n.conversationId===m.userId).length;return <option key={m.userId} value={m.userId}>{name(m.userId)}{count ? ` · 새 소식 ${count}` : ''}</option>})}</select>}
        {!submissionConversations ? <p className="work-alert">개별 대화를 사용하려면 학교 서버를 업데이트해 주세요.</p> : conversation==='legacy' ? <p className="task-conversation-note">상대를 지정하지 않은 이전 댓글·파일입니다. 요청자만 볼 수 있습니다.</p> : null}
      </section>}
      {(!page || !showOverview) && !ownCheckPage && !personalPanel && attachments}
      {showConversation && (!page || !individual || Boolean(conversation)) && <section className="task-discussion" tabIndex={-1} aria-label="업무 대화"><div className="task-discussion-heading"><h3>{individual ? conversation==='all' ? '전체 안내' : conversation==='legacy' ? '이전 기록' : '개별 대화' : '대화'} <span>{visibleComments.length}</span></h3></div><TaskConversationMessages messages={visibleComments} name={name} newCommentIds={newCommentIds}/>{page && conversation!=='all' && !visibleComments.length && <p className="task-page-empty">{conversation==='all'?'등록된 전체 안내가 없습니다':'아직 대화가 없습니다'}</p>}</section>}
    </div>
    {!inlineAnnouncement && replyComposer}
    </>}

      </div>
    </div>
  </aside>
}


export function PasswordModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }): React.JSX.Element {
  const [currentPassword, setCurrent] = useState(''), [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault(); if (busy) return
    if (password !== confirmation) { setError('새 비밀번호가 서로 다릅니다.'); return }
    setBusy(true); setError('')
    try { await window.coolcalendar.school.request('password', { currentPassword, password }); await onSaved() }
    catch (reason) { setError(schoolError(reason)) } finally { setBusy(false) }
  }
  return <Modal title="비밀번호 변경" onClose={() => { if (!busy) onClose() }} size="small"><form className="work-form password-change" onSubmit={(event) => void submit(event)}><label>현재 비밀번호<input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrent(event.target.value)} /></label><label>새 비밀번호<input type="password" autoComplete="new-password" required minLength={schoolPasswordMinLength} maxLength={schoolPasswordMaxLength} value={password} onChange={(event) => setPassword(event.target.value)} /></label><label>새 비밀번호 확인<input type="password" autoComplete="new-password" required minLength={schoolPasswordMinLength} maxLength={schoolPasswordMaxLength} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label><p className="work-help">{schoolPasswordMinLength}자 이상 입력하세요. 변경하면 다른 PC의 학교 계정 연결이 해제됩니다.</p>{error && <p className="work-form-error" role="alert">{error}</p>}<button className="button primary" disabled={busy}>{busy ? '변경 중…' : '비밀번호 변경'}</button></form></Modal>
}

export { StaffManager } from './SchoolProfiles'
