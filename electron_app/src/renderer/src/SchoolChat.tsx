import { visibleDialog } from './visible-dialog'
import { AttachmentImage, canPreviewImage } from './AttachmentImage'
import { UploadMeter } from './UploadMeter'
import type { UploadProgress } from '../../shared/upload-progress'
import { linkMessageText } from './message-links'
import { fileDrop } from './file-drop'
import { confirmAction } from './confirmation'
import { UserAvatar } from './SchoolProfiles'
import { HistoryBlock } from './HistoryBlock'
import { PollCard, PollEditor } from './ChannelPoll'
import { ChannelComposer, type PendingChannelFile } from './ChannelComposer'
import { mentionsEveryone } from '../../shared/mentions'
import { announcementCategoryLabel } from '../../shared/announcements'
import { mentionIds, MessageBody } from './CollaborationTools'
import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ChannelDrafts } from './channel-drafts'
import type { Announcement, ChannelFile, ChannelHistory, ThreadHistory, ChannelMessage, SchoolChannel } from '../../shared/school'
import { schoolError, workStatusLabels, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import type { WorkDraft } from './SchoolWorkspace'

const seoulDay = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'short' })
const dayLabel = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'long' })

export class ChannelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return <div className="work-alert" role="alert">
      대화를 표시하는 중 오류가 발생했습니다.
      <button className="button secondary small" onClick={() => this.setState({ failed: false })}>다시 열기</button>
    </div>
  }
}

export function ChannelConversation({ channel, school, drafts, draftKey, onDraftSent, files, onFilesChange, onTaskDraft, onOpenTask, threadId, activeThreadId, onOpenThread, onCloseThread, onOpenAnnouncement, onCreateAnnouncement, announcementDiscussion = false, focusDiscussion = false }: { announcementDiscussion?: boolean; focusDiscussion?: boolean; onOpenAnnouncement?: (id:string) => void; onCreateAnnouncement?: () => void; onOpenTask?: (id: string) => void; threadId?: string; activeThreadId?: string; onOpenThread?: (id: string) => void; onCloseThread?: () => void; channel: SchoolChannel; school: SchoolState; files: PendingChannelFile[]; onFilesChange: (update: (files: PendingChannelFile[]) => PendingChannelFile[]) => void; onDraftSent: (value: string) => void; drafts: ChannelDrafts; draftKey: string; onTaskDraft: (draft: WorkDraft) => void }): React.JSX.Element {
  const [pollOpen,setPollOpen]=useState(false)
  const [rootExpanded,setRootExpanded]=useState(false)
  const [confirming,setConfirming]=useState<string|null>(null), confirmBusy=useRef(false)
  const [editing,setEditing]=useState<string|null>(null),[editBody,setEditBody]=useState('')
  const [unreadFrom,setUnreadFrom]=useState(0),[moreNewer,setMoreNewer]=useState(false)
  const catchupPaused=useRef(false), changesAfter=useRef(0),changesBusy=useRef(false), nextBatch=useRef(false)
  const [root, setRoot] = useState<ChannelMessage | null>(null), [followed, setFollowed] = useState(false)
  const [messages, setMessages] = useState<ChannelMessage[]>([]), [hasMore, setHasMore] = useState(false)
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState('')
  const [uploading, setUploading] = useState(false), [actionError, setActionError] = useState(''), [downloading, setDownloading] = useState('')
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)
  const uploadBusy = useRef(false)
  const followBusy = useRef(false)
  const [following, setFollowing] = useState(false)
  const [newBelow, setNewBelow] = useState(false), [sentWhileReading, setSentWhileReading] = useState(false)
  const pendingUnread = useRef(0)
  const bottomPinned = useRef(true)
  const scroller = useRef<HTMLDivElement>(null), lastSeq = useRef(0), acknowledged = useRef(0), alive = useRef(true)
  const reading = useRef(0)
  const fetchBusy = useRef(false), sendBusy = useRef(false), requestId = useRef(crypto.randomUUID()), requestBody = useRef('')
  const reload = useRef<() => Promise<void>>(async () => {})
  const refreshSchool = useRef(school.refresh); refreshSchool.current = school.refresh
  const users = school.data?.users ?? [], userId = school.data?.user.id || ''
  const name = (id: string): string => users.find((person) => person.id === id)?.name || '알 수 없는 사용자'
  const blocks: ChannelMessage[][] = []
  for (const message of messages) {
    const last = blocks.at(-1)
    if (last && Math.floor(last[0].seq / 30) === Math.floor(message.seq / 30)) last.push(message)
    else blocks.push([message])
  }
  const messageIndexes = new Map(messages.map((message, index) => [message.id, index]))
  const oneToOne = Boolean(channel.direct && channel.memberIds.length === 2)
  const members = users.filter((person) => school.data?.capabilities?.channelOrganization ? channel.memberIds.includes(person.id) : channel.visibility === 'school' ? person.active : channel.memberIds.includes(person.id))
  async function changes():Promise<void>{
    if(!school.data?.capabilities?.collaboration||changesBusy.current)return
    changesBusy.current=true
    try{const result=await window.coolcalendar.school.request<{messages:ChannelMessage[];nextAfter:number}>('message-updates',{channelId:channel.id,after:changesAfter.current});if(!alive.current)return;changesAfter.current=result.nextAfter;setMessages(old=>old.map(m=>result.messages.find(x=>x.id===m.id)||m));setRoot(old=>old?result.messages.find(x=>x.id===old.id)||old:old)}catch{/* Normal message polling reports connectivity. */}finally{changesBusy.current=false}
  }
  async function messageAction(action:'edit-message'|'delete-message'|'react-message'|'pin-message',message:ChannelMessage,extra:Record<string,unknown>={}):Promise<void>{if(channel.archived||sendBusy.current)return;sendBusy.current=true;try{await window.coolcalendar.school.request(action,{messageId:message.id,version:message.version,...extra});if(alive.current){setEditing(null);await changes();void refreshSchool.current()}}catch(e){if(alive.current)setActionError(schoolError(e))}finally{sendBusy.current=false}}
  useEffect(()=>{if(channel.archived)setEditing(null)},[channel.archived])
  const atBottom = (): boolean => {
    const history = scroller.current
    if (!history) return true
    if (announcementDiscussion && !history.closest('.notice-article-discussion')) {
      const viewport = history.closest('.announcement-detail')?.getBoundingClientRect()
      const bounds = history.getBoundingClientRect()
      return Boolean(viewport && bounds.bottom <= viewport.bottom + 64 && bounds.bottom >= viewport.top)
    }
    return history.scrollHeight - history.scrollTop - history.clientHeight < 64
  }
  async function acknowledge(): Promise<void> {
    const seq = lastSeq.current
    if (!school.online || !alive.current || pendingUnread.current || seq <= Math.max(acknowledged.current, reading.current) ||
        document.hidden || !document.hasFocus() || !scroller.current?.checkVisibility({visibilityProperty:true}) || !atBottom()) return
    const dialog = visibleDialog()
    if (dialog && (!announcementDiscussion || !dialog.contains(scroller.current))) return
    if (announcementDiscussion) {
      const viewport = scroller.current.closest('.announcement-detail')?.getBoundingClientRect()
      const history = scroller.current.getBoundingClientRect()
      // Opening the notice does not read questions below the visible portion of the document.
      if (!viewport || history.bottom > viewport.bottom + 1 || history.bottom < viewport.top || history.top > viewport.bottom) return
    }
    reading.current = seq
    try {
      await window.coolcalendar.school.request(threadId ? 'read-thread' : 'read-channel', {
        channelId: channel.id, rootId: threadId, throughSeq: seq
      })
      acknowledged.current = Math.max(acknowledged.current, seq)
      if (!threadId) setUnreadFrom(first => first <= seq ? 0 : first)
      if (alive.current) void refreshSchool.current()
    } catch { /* Retry while this conversation is visible. */ }
    finally { if (reading.current === seq) reading.current = 0 }
  }
  // A resumed conversation can receive a whole screenful in one incremental fetch.
  // Wait for the new DOM before measuring the end or advancing the read position.
  useLayoutEffect(() => {
    const history = scroller.current
    if (!history || !pendingUnread.current || pendingUnread.current !== unreadFrom) return
    const divider = history.querySelector('.unread-divider')
    if (!divider) return
    pendingUnread.current = 0
    history.scrollTop += divider.getBoundingClientRect().top - history.getBoundingClientRect().top
    bottomPinned.current = atBottom()
    void acknowledge()
  }, [messages, unreadFrom])
  useEffect(() => {
    if (threadId || !unreadFrom || pendingUnread.current) return
    if (unreadFrom <= (channel.lastReadSeq ?? 0) || messages.some(m => m.seq === unreadFrom && m.deleted)) {
      setUnreadFrom(0)
    }
  }, [channel.lastReadSeq, threadId, messages, unreadFrom])
  function bottom(): void {
    bottomPinned.current=true
    if (announcementDiscussion) scroller.current?.lastElementChild?.scrollIntoView({block:'nearest'})
    else if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
    setNewBelow(false); void acknowledge()
  }
  useEffect(()=>{
    if (announcementDiscussion) return
    const element=scroller.current;if(!element)return
    // The main chat is hidden when a thread fills a narrow window or another tab is open.
    let visible=element.clientHeight>0
    const observer=new ResizeObserver(()=>{
      const shown=element.clientHeight>0
      if(shown && bottomPinned.current)element.scrollTop=element.scrollHeight
      if(shown && !visible)void reload.current()
      visible=shown
    })
    observer.observe(element);return()=>observer.disconnect()
  },[])
  async function latest():Promise<void>{
    if(fetchBusy.current)return
    fetchBusy.current=true
    try{const history=await window.coolcalendar.school.request<ChannelHistory>('channel-messages',{channelId:channel.id});if(!alive.current)return;lastSeq.current=history.nextAfter || history.messages.at(-1)?.seq || 0;setMessages(history.messages);setHasMore(history.hasMore);setUnreadFrom(0);setSentWhileReading(false);catchupPaused.current=false;setMoreNewer(false);requestAnimationFrame(()=>{if(alive.current)bottom()})}catch(e){if(alive.current)setError(schoolError(e))}finally{fetchBusy.current=false}
  }
  useEffect(() => {
    alive.current = true
    if (!school.online) {
      let active = true
      void window.coolcalendar.school.request<ThreadHistory>(threadId ? 'thread-messages' : 'channel-messages', {channelId: channel.id, rootId: threadId, offline: true})
        .then(history => {
          if (!active) return
          setMessages(history.messages); setHasMore(history.hasMore)
          if (history.root) setRoot(history.root)
        }).catch(reason => { if (active) setError(schoolError(reason)) })
        .finally(() => { if (active) setLoading(false) })
      return () => { active = false; alive.current = false }
    }
    let queued = false, live = Boolean(school.connection?.eventsConnected)
    const load = async (): Promise<void> => {
      void changes()
      if (fetchBusy.current || document.hidden || !scroller.current?.getClientRects().length || catchupPaused.current) return
      fetchBusy.current = true
      try {
        const initial = lastSeq.current === 0
        const history = await window.coolcalendar.school.request<ThreadHistory>(threadId ? 'thread-messages' : 'channel-messages', { channelId: channel.id, rootId: threadId, ...(initial ? {catchup:!threadId && Boolean(school.data?.capabilities?.collaboration)} : { after: lastSeq.current }) })
        if (!alive.current) return
        const pinned = atBottom()
        if (threadId) { setRoot(history.root); setFollowed(history.followed); lastSeq.current = Math.max(lastSeq.current, history.root.seq) }
        if (initial || threadId) setHasMore(history.hasMore)
        if (!threadId) {
          const more = initial ? Boolean(history.moreNewer) : history.hasMore
          catchupPaused.current = more
          setMoreNewer(more)
        }
        if (history.nextAfter !== undefined) lastSeq.current = history.nextAfter
        if (history.threadUpdates?.length) setMessages(current => current.map(message => ({ ...message, ...history.threadUpdates?.find(update => update.id === message.id) })))
        if (history.messages.length) {
          let firstUnread = pendingUnread.current || history.unreadFrom
          if (!firstUnread && !initial && !threadId && pinned) {
            firstUnread = history.messages.find(message => !message.deleted && message.authorId !== userId)?.seq
          }
          lastSeq.current = history.nextAfter ?? history.messages.at(-1)!.seq
          setMessages((current) => [...new Map([...current, ...history.messages].map((message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq))
          if(nextBatch.current) { nextBatch.current=false; const first=history.messages[0].id;requestAnimationFrame(()=>{const el=scroller.current?.querySelector(`[data-message-id="${first}"]`);if(alive.current&&scroller.current&&el)scroller.current.scrollTop+=el.getBoundingClientRect().top-scroller.current.getBoundingClientRect().top}) }
          else if (firstUnread) {
            pendingUnread.current = firstUnread
            bottomPinned.current = false
            setUnreadFrom(firstUnread)
          } else if (initial && announcementDiscussion) requestAnimationFrame(() => { if (alive.current) void acknowledge() })
          else if (initial || pinned) requestAnimationFrame(() => { if (alive.current) bottom() }); else setNewBelow(true)
        } else void acknowledge()
        setError('')
      } catch (reason) { if (alive.current) setError(schoolError(reason)) }
      finally { fetchBusy.current = false; if (alive.current) { setLoading(false); if (queued) { queued = false; void load() } } }
    }
    reload.current = load
    void load()
    const unsubscribe = window.coolcalendar.school.onChanged?.(connected => {
      live = connected
      if (!connected) return
      if (fetchBusy.current) queued = true
      else void load()
    })
    let ticks = 0
    const timer = window.setInterval(() => {
      if (!document.hasFocus()) return
      if (!live || ++ticks % 12 === 0) void load()
      void acknowledge()
    }, 5000)
    const focus = (): void => { void load(); void acknowledge() }
    const retryRead = (): void => { if (alive.current) void acknowledge() }
    window.addEventListener('focus', focus)
    document.addEventListener('focusin', retryRead)
    const documentScroller = announcementDiscussion ? scroller.current?.closest('.announcement-detail') : null
    const readVisible = (): void => { bottomPinned.current=atBottom(); if (atBottom()) setNewBelow(false); void acknowledge() }
    documentScroller?.addEventListener('scroll', readVisible, {passive:true})
    return () => { unsubscribe?.(); alive.current = false; window.clearInterval(timer); window.removeEventListener('focus', focus); document.removeEventListener('focusin', retryRead); documentScroller?.removeEventListener('scroll', readVisible) }
  }, [channel.id, threadId])
  useEffect(() => {
    if (!announcementDiscussion || !focusDiscussion || !root) return
    const frame = requestAnimationFrame(() => {scroller.current?.parentElement?.scrollIntoView({block:'start'}); scroller.current?.parentElement?.querySelector<HTMLElement>('h3')?.focus({preventScroll:true})})
    return () => cancelAnimationFrame(frame)
  }, [announcementDiscussion, focusDiscussion, root?.id])
  async function older(): Promise<void> {
    if (fetchBusy.current || !messages.length) return
    fetchBusy.current = true; setLoading(true)
    const previousHeight = scroller.current?.scrollHeight || 0, previousTop = scroller.current?.scrollTop || 0
    try {
      const history = await window.coolcalendar.school.request<ChannelHistory>(threadId ? 'thread-messages' : 'channel-messages', { channelId: channel.id, rootId: threadId, before: messages[0].seq, offline: !school.online })
      if (!alive.current) return
      setMessages((current) => [...new Map([...history.messages, ...current].map((message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq)); setHasMore(history.hasMore)
      requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = previousTop + scroller.current.scrollHeight - previousHeight })
    } catch (reason) { if (alive.current) setError(schoolError(reason)) } finally { fetchBusy.current = false; if (alive.current) setLoading(false) }
  }
  async function attach(dropped?: File[]): Promise<void> {
    if (channel.archived || uploadBusy.current || sendBusy.current || !school.online || !school.data?.capabilities?.channelFiles) return
    uploadBusy.current = true; setUploadProgress(null); setUploading(true); setActionError('')
    try {
      if (files.length + (dropped?.length ?? 1) > 5) throw new Error('첨부파일은 최대 5개까지 추가할 수 있습니다.')
      for (const item of dropped ?? [undefined]) {
        if (!alive.current) break
        const file = await window.coolcalendar.school.uploadChannel(channel.id, item, progress => { if (alive.current) setUploadProgress(progress) })
        if (file) {
          const preview = item && /^image\/(png|jpeg|webp|gif)$/i.test(item.type) ? item : undefined
          onFilesChange(current => [...current, { ...file, preview }])
        }
      }
    } catch (reason) { if (alive.current) setActionError(schoolError(reason)) }
    finally { uploadBusy.current = false; if (alive.current) setUploading(false) }
  }
  function removeAttachment(id: string): void {
    onFilesChange((current) => current.filter((file) => file.id !== id))
    // Offline removals still clear the draft; abandoned server uploads expire.
    void window.coolcalendar.school.request('discard-channel-file', { fileId: id }).catch(() => undefined)
  }
  async function download(file: ChannelFile): Promise<void> {
    if (downloading) return
    setDownloading(file.id); setActionError('')
    try { await window.coolcalendar.school.downloadChannel(file.id, file.name) }
    catch (reason) { if (alive.current) setActionError(schoolError(reason)) }
    finally { if (alive.current) setDownloading('') }
  }
  async function submit(draft: string): Promise<void> {
    if (channel.archived || sendBusy.current || uploadBusy.current || (!draft.trim() && !files.length) || !school.online) return
    const notifyAll = mentionsEveryone(draft)
    if (notifyAll && (threadId || !school.data?.capabilities?.channelWideMentions)) { setActionError(threadId ? '모두에게 알림은 대화방의 새 메시지에서 사용할 수 있어요.' : '학교 서버를 업데이트한 뒤 모두에게 알림을 사용할 수 있어요.'); return }
    if (notifyAll && !draft.replace(/(^|\s)@모두(?=$|\s|[.,!?，。！？])/gu, '$1').trim() && !files.length) { setActionError('함께 보낼 메시지나 파일을 추가해 주세요.'); return }
    sendBusy.current = true; setBusy(true); setActionError('')
    const signature = JSON.stringify({ parentId: threadId, body: draft, notifyAll, fileIds: files.map((file) => file.id), ...(school.data?.capabilities?.collaboration?{mentionIds:mentionIds(draft,members)}:{}) })
    if (requestBody.current && requestBody.current !== signature) requestId.current = crypto.randomUUID()
    requestBody.current = signature
    try {
      const sent = await window.coolcalendar.school.request<{ message?: ChannelMessage }>('send-channel-message', { channelId: channel.id, parentId: threadId, id: requestId.current, body: draft, notifyAll, fileIds: files.map((file) => file.id), ...(school.data?.capabilities?.collaboration ? {mentionIds:mentionIds(draft,members)} : {}) })
      onDraftSent(draft); onFilesChange((current) => current.filter((file) => !files.some((sent) => sent.id === file.id))); requestId.current = crypto.randomUUID(); requestBody.current = ''
      if (alive.current) { if(catchupPaused.current) setSentWhileReading(true); else { if (sent.message) setMessages(current => [...new Map([...current, sent.message!].map(m => [m.id,m])).values()].sort((a,b) => a.seq-b.seq)); void reload.current(); requestAnimationFrame(() => { if (alive.current) { bottom(); if(announcementDiscussion)scroller.current?.parentElement?.querySelector('.channel-composer')?.scrollIntoView({block:'nearest'}) } }) } }
      void refreshSchool.current()
    } catch (reason) { if (alive.current) setActionError(schoolError(reason)) } finally { sendBusy.current = false; if (alive.current) setBusy(false) }
  }
  async function confirmAnnouncement(id: string): Promise<void> {
    if(confirmBusy.current)return
    confirmBusy.current=true;setConfirming(id);setActionError('')
    try {
      const result=await window.coolcalendar.school.request<Announcement>('acknowledge-announcement',{id})
      if(alive.current){window.dispatchEvent(new CustomEvent('school-announcement-updated',{detail:result}));await refreshSchool.current()}
    } catch(e) {if(alive.current)setActionError(schoolError(e))}
    finally {confirmBusy.current=false;if(alive.current)setConfirming(null)}
  }
  useEffect(() => {
    const updated = (event: Event): void => {
      const item = (event as CustomEvent<Announcement>).detail
      setMessages(old=>old.map(m=>m.id===item.id?{...m,announcement:item}:m))
      setRoot(old=>old?.id===item.id?{...old,announcement:item}:old)
    }
    window.addEventListener('school-announcement-updated',updated)
    return()=>window.removeEventListener('school-announcement-updated',updated)
  },[])
  function messageCard(message: ChannelMessage, grouped = false): React.JSX.Element {
    const reacts = (emoji: string): boolean => Boolean(message.reactions?.some(r => r.emoji === emoji && r.userId === userId))
    const react = (emoji: string): void => { void messageAction('react-message', message, { emoji, active: !reacts(emoji) }) }
    const task = (): void => onTaskDraft({ title: message.body.split('\n')[0].slice(0, 120) || message.files?.[0]?.name || '첨부파일 확인', description: `[${channel.name}] ${name(message.authorId)}님의 대화\n\n${message.body}`, sourceMessageId: school.data?.capabilities?.taskLists ? message.id : undefined })
    return <article data-message-id={message.id} tabIndex={0} aria-label={`${name(message.authorId)}님의 메시지`} className={`channel-message ${grouped && !message.announcementId ? 'grouped' : ''} ${message.announcementId ? 'announcement-message' : ''} ${message.id===activeThreadId ? 'thread-selected' : ''} ${message.authorId === userId ? 'own' : ''}`} onKeyDown={event => { if(event.key === 'Escape') { const menu=event.currentTarget.querySelector('details'); if(menu?.open){menu.open=false;event.stopPropagation();event.currentTarget.focus()} } }}>
      <UserAvatar user={users.find(person => person.id === message.authorId)} />
      <div className="channel-message-body"><header><b>{name(message.authorId)}</b>{announcementDiscussion && message.authorId === root?.authorId && <span className="notice-author-badge">게시자</span>}{message.authorId === userId && <span className="message-me">나</span>}<time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}>{new Date(message.createdAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Seoul' })}</time></header>
        {message.deleted ? <p className="work-help">삭제된 메시지입니다.</p> : editing === message.id ? <div className="message-edit"><textarea autoFocus aria-label="메시지 수정 내용" value={editBody} onChange={e => setEditBody(e.target.value)} maxLength={5000} /><button className="button primary small" onClick={() => void messageAction('edit-message', message, { body: editBody })}>수정 저장</button><button className="button secondary small" onClick={() => setEditing(null)}>취소</button></div> : message.poll ? <PollCard poll={message.poll} question={message.body} messageId={message.id} author={message.authorId===userId} disabled={!school.online || Boolean(channel.archived)} name={name} onChanged={changes}/> : message.announcementId ? <div className="announcement-message-content"><span className="announcement-message-label"><WorkIcon name="announcement" size={15}/> 학교 공지 · {announcementCategoryLabel(message.announcement?.category)} · {message.announcement?.audienceLabel || "전 교직원"}{message.announcement?.requiresAcknowledgment===false ? " · 일반 안내" : " · 확인 요청"}{message.announcement?.archived ? ' · 종료' : ''}</span><h3>{message.announcement?.title || message.body.split('\n')[0].replace(/^📢 /,'')}</h3><p>{linkMessageText(message.body.slice(message.body.indexOf('\n\n')+2))}</p></div> : message.body && <p><MessageBody body={message.body} users={users} />{message.editedAt && <small className="message-edited"> (수정됨)</small>}</p>}
        {message.announcementId && <div className="announcement-message-actions">
          {message.announcement?.acknowledgedAt && <span className="announcement-confirmed"><WorkIcon name="check" size={15}/> 확인 완료</span>}
          {message.announcement?.eligible && !message.announcement.acknowledgedAt && !message.announcement.archived && <button className="button primary small" disabled={Boolean(confirming)||!school.online} onClick={()=>void confirmAnnouncement(message.id)}>{confirming===message.id?'기록 중…':'확인했습니다'}</button>}
          <button className="button secondary small" onClick={()=>onOpenAnnouncement?.(message.announcementId!)}>공지 상세 보기</button>
        </div>}
        {Boolean(message.pinned) && <small className="message-pin-label">📌 고정한 메시지</small>}
        {Boolean(message.files?.length) && <div className="channel-files">{message.files!.map(file => {
          const save = <button type="button" className="channel-file" key={file.id} disabled={Boolean(downloading) || !school.online} onClick={() => void download(file)} aria-label={`${file.name} 다운로드`}><span className="channel-file-symbol"><WorkIcon name="file" size={20} /></span><span><b>{file.name}</b><small>{fileSize(file.size)} · {downloading === file.id ? '저장 중…' : '다운로드'}</small></span><WorkIcon name="download" size={17} /></button>
          return school.online && canPreviewImage(file.name)
            ? <div className="channel-image-card" key={file.id}><AttachmentImage id={file.id} name={file.name}/>{save}</div>
            : save
        })}</div>}
        {school.data?.tasks.filter(t => t.source?.messageId === message.id).map(t => <button key={t.id} className="message-linked-task" onClick={() => onOpenTask?.(t.id)}><WorkIcon name="tasks" size={16} /><span><b>{t.title}</b><small>{workStatusLabels[t.status]} · {name(t.members.find(m => m.role === 'assignee')?.userId || '')}</small></span><WorkIcon name="arrow" size={15} /></button>)}
        {Boolean(message.reactions?.length) && !message.deleted && <div className="message-reactions">{[...new Set(message.reactions!.map(r => r.emoji))].map(emoji => <button key={emoji} title={message.reactions!.filter(r => r.emoji === emoji).map(r => name(r.userId)).join(', ')} aria-label={`${emoji} 반응`} aria-pressed={reacts(emoji)} disabled={!school.online || channel.archived} onClick={() => react(emoji)}>{emoji} {message.reactions!.filter(r => r.emoji === emoji).length}</button>)}</div>}
        {!threadId && !message.deleted && school.data?.capabilities?.threads && Boolean(message.replyCount) && <button className="channel-reply-link" onClick={() => onOpenThread?.(message.id)}><WorkIcon name="chat" size={15} />답글 {message.replyCount}개<span>대화 열기 →</span></button>}
      </div>
      {!channel.archived && !message.deleted && editing !== message.id && <div className="message-hover-actions" aria-label="메시지 작업">
        {school.data?.capabilities?.collaboration && ['👍', '✅', '👀', '넵!'].map(emoji => <button key={emoji} className={emoji === '넵!' ? 'message-text-reaction' : undefined} type="button" title={`${emoji} 반응`} aria-label={`${emoji} 반응 추가`} aria-pressed={reacts(emoji)} disabled={!school.online} onClick={() => react(emoji)}>{emoji}</button>)}
        {!threadId && school.data?.capabilities?.threads && <button type="button" title="답글 달기" aria-label="답글 달기" onClick={() => onOpenThread?.(message.id)}><WorkIcon name="chat" size={17} /></button>}
        <button type="button" title="업무로 등록" aria-label="이 대화를 업무로 등록" onClick={task}><WorkIcon name="tasks" size={17} /></button>
        {school.data?.capabilities?.collaboration && <details onBlur={event => { if(!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open=false }}><summary aria-label="메시지 더보기" title="메시지 더보기">···</summary><div><button disabled={!school.online} onClick={event => { event.currentTarget.closest('details')!.open=false;void messageAction('pin-message', message, { pinned: !message.pinned }) }}>{message.pinned ? '고정 해제' : '중요 메시지 고정'}</button>{message.authorId === userId && !message.announcementId && <>{!message.poll && <button disabled={!school.online} onClick={() => { setEditing(message.id); setEditBody(message.body) }}>메시지 수정</button>}<button disabled={!school.online} onClick={async () => { if (await confirmAction({ title: '메시지를 삭제할까요?', description: '메시지와 첨부가 삭제됩니다. 답글은 남습니다.', confirmLabel: '메시지 삭제', destructive: true })) void messageAction('delete-message', message) }}>메시지 삭제</button></>}</div></details>}
      </div>}
    </article>
  }
  async function toggleFollow(): Promise<void> {
    if (followBusy.current) return
    followBusy.current = true; setFollowing(true)
    try {
      await window.coolcalendar.school.request('follow-thread', { channelId: channel.id, rootId: threadId, followed: !followed })
      if (alive.current) { setFollowed(!followed); if (!followed) { acknowledged.current = 0; await acknowledge() }; void refreshSchool.current() }
    } catch (reason) { if (alive.current) setActionError(schoolError(reason)) }
    finally { followBusy.current = false; if (alive.current) setFollowing(false) }
  }
  return <section {...fileDrop(files => attach(files), busy || uploading || !school.online || Boolean(channel.archived) || !school.data?.capabilities?.channelFiles || Boolean(channel.announcements && !threadId))} className={`channel-conversation ${announcementDiscussion ? 'notice-discussion' : threadId ? 'thread-panel' : 'channel-main'}`} aria-label={announcementDiscussion ? '공지 질문·답변' : threadId ? '질문별 답글' : `${channel.name} 대화`} onKeyDown={e => { if(threadId && !announcementDiscussion && e.key === 'Escape' && !e.nativeEvent.isComposing && !visibleDialog()) { e.stopPropagation();onCloseThread?.() } }}>
    {announcementDiscussion && <header className="notice-discussion-heading"><h3 tabIndex={-1}>질문·답변 <span>{root?.replyCount || 0}</span></h3><button className="button secondary small" aria-pressed={followed} disabled={!school.online || following || !root} onClick={() => void toggleFollow()}>{followed ? '답변 알림 켜짐' : '답변 알림 받기'}</button></header>}
    {threadId && !announcementDiscussion && <header className="thread-header"><div><h2>답글</h2><span title={root?.body.split('\n')[0]}>{!channel.direct && '# '}{channel.name}{root && ` · ${root.body.split('\n')[0]}`}</span></div><button className="button secondary small" disabled={!school.online || following} onClick={() => void toggleFollow()}>{followed ? '답글 알림 끄기' : '답글 알림 받기'}</button><button className="icon-button" aria-label="답글 닫기" title="답글 닫기 (Esc)" onClick={onCloseThread}><WorkIcon name="close" /></button></header>}
    {error && <div className="work-alert" role="alert">{error}<button className="button secondary small" onClick={() => void reload.current()}>다시 연결</button></div>}
    <div className="channel-history" ref={scroller} onScroll={() => { bottomPinned.current=atBottom(); if (atBottom()) { setNewBelow(false); void acknowledge() } }}>
      {hasMore && (!threadId || !school.online) && <button className="channel-older" disabled={loading} onClick={() => void older()}>{loading ? '불러오는 중…' : '이전 대화 보기'}</button>}
      {threadId && root && !announcementDiscussion && <div className={`thread-root ${!rootExpanded ? 'collapsed' : ''}`}><div className="thread-context-label">이 메시지에 답하는 중</div>{messageCard(root)}{(root.body.length>180 || root.body.split('\n').length>4) && <button className="thread-expand-root" aria-expanded={rootExpanded} onClick={()=>setRootExpanded(!rootExpanded)}>{rootExpanded?'원글 접기':'원글 전체 보기'}</button>}<div className="thread-divider">답글 {root.replyCount || 0}개</div></div>}
      {!school.online && !loading && !messages.length && <p className="work-help">이 PC에 저장된 대화가 없습니다.</p>}
      {school.online && !threadId && !hasMore && !loading && !messages.length && <div className="channel-intro">
        <WorkIcon name={channel.direct ? 'chat' : channel.visibility === 'school' ? 'hash' : 'lock'} size={24}/>
        <h2>{channel.direct ? '아직 주고받은 메시지가 없습니다' : '아직 메시지가 없습니다'}</h2>
        <p>{channel.direct ? '이 대화에 참여한 사람만 메시지를 볼 수 있습니다.' : channel.visibility === 'school' ? '학교 교직원이 볼 수 있는 공개 채널입니다.' : '초대받은 사람만 볼 수 있는 비공개 채널입니다.'}</p>
      </div>}
      {loading && !messages.length && <p className="work-help">{announcementDiscussion ? '질문·답변을 불러오는 중…' : '대화를 불러오고 있습니다…'}</p>}
      {blocks.map(block => <HistoryBlock key={Math.floor(block[0].seq / 30)} root={scroller} keepVisible={announcementDiscussion || block.some(m => m.seq === unreadFrom || m.id === editing || m.id === activeThreadId)} render={() => block.map(message => {
        const previous = messages[messageIndexes.get(message.id)! - 1]
        const date = new Date(message.createdAt)
        const newDay = !previous || seoulDay.format(new Date(previous.createdAt)) !== seoulDay.format(date)
        const unread = message.seq === unreadFrom
        const grouped = !announcementDiscussion && !newDay && !unread && previous.authorId === message.authorId &&
          date.getTime() - Date.parse(previous.createdAt) < 300000
        return <div key={message.id}>
          {(newDay || unread) && <div className={`channel-date${unread ? ' unread-divider' : ''}`}>
            {newDay && <span>{dayLabel.format(date)}</span>}
            {unread && <span>여기부터 안 읽음</span>}
          </div>}
          {messageCard(message, grouped)}
        </div>
      })
} />)}
      {moreNewer && !threadId && <div className="work-inline-actions"><button className="channel-older" onClick={()=>{nextBatch.current=true;catchupPaused.current=false;void reload.current()}}>다음 대화 더 보기</button><button className="channel-older" onClick={()=>void latest()}>최근 대화로 이동 · 모두 읽음</button></div>}
      {school.online && threadId && hasMore && <button className="channel-older" disabled={loading} onClick={() => void reload.current()}>다음 답글 더 보기</button>}
    </div>
    {moreNewer && <p className="work-help catchup-help">{sentWhileReading ? '메시지를 보냈습니다. 읽던 위치를 유지하고 있어요.' : '이전 대화를 읽고 있습니다. 메시지를 보내도 읽던 위치가 유지됩니다.'}<button onClick={() => void latest()}>최근 대화로 이동 ↓</button></p>}
    {newBelow && <button className="channel-new" onClick={bottom}>새 대화가 도착했습니다 ↓</button>}
    {uploading && uploadProgress && <UploadMeter progress={uploadProgress}/>}
    {actionError && <div className="work-alert" role="alert">{actionError}<button type="button" aria-label="첨부 안내 닫기" onClick={() => setActionError('')}>×</button></div>}
    {pollOpen && <PollEditor channelId={channel.id} online={school.online && !channel.archived} onClose={()=>setPollOpen(false)} onPosted={()=>{setPollOpen(false);if(catchupPaused.current)setSentWhileReading(true);else void reload.current();void refreshSchool.current()}}/>}
    {channel.archived ? <div className="channel-archive-notice" role="status">보관된 채널 · 대화와 파일을 읽을 수 있습니다.</div> : !threadId && channel.announcements ? <div className="announcement-conversation-footer"><span>새 안내는 공지로 등록하고, 질문은 해당 공지의 답글에 남겨 주세요.</span><button className="button primary" disabled={!school.online} onClick={onCreateAnnouncement}>공지 등록</button></div> : <ChannelComposer onPoll={!threadId && !channel.announcements && school.data?.capabilities?.channelPolls ? ()=>setPollOpen(true) : undefined} announcementDiscussion={announcementDiscussion} drafts={drafts} draftKey={draftKey} files={files} onRemove={removeAttachment} onAttach={attach} onSend={submit} busy={busy} uploading={uploading} online={school.online} canAttach={Boolean(school.data?.capabilities?.channelFiles)} users={school.data?.capabilities?.collaboration ? members : []} channelName={channel.name} direct={channel.direct} oneToOne={oneToOne} thread={Boolean(threadId)} canNotifyEveryone={!oneToOne && Boolean(school.data?.capabilities?.channelWideMentions)} recipientCount={members.filter(u => u.active && u.id !== userId).length} />}
  </section>
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}


