import { fileDrop } from './file-drop'
import { canWrite, calendarLabels, schoolKinds } from './calendar-sources'
import { todayIso } from './date-utils'
import { DatePicker } from './DatePicker'
import { confirmAction } from './confirmation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RichNode, Announcement, AnnouncementSummary, ChannelFile, SchoolChannel } from '../../shared/school'
import { announcementCategories, announcementCategoryLabel } from '../../shared/announcements'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import { NoticeRichEditor, NoticeRichBody, noticeImageIds } from './NoticeRichEditor'

function noticeState(item: AnnouncementSummary, isMine: boolean, isRead?: boolean): { readLabel: string; status: string; tone: string } {
  const needsAck = item.requiresAcknowledgment !== false && item.eligible && !item.acknowledgedAt && !item.archived
  return {
    readLabel: isMine || item.acknowledgedAt || isRead===undefined ? '' : isRead ? '읽음' : '안 읽음',
    status: item.archived ? '게시 종료' : isMine ? '' : item.acknowledgedAt ? '확인 완료' : needsAck ? '확인 필요' : '',
    tone: item.archived ? 'quiet' : needsAck ? 'pending' : item.acknowledgedAt ? 'done' : 'quiet'
  }
}
function NoticeState({ item, isMine, isRead, showRead = true }: { item: AnnouncementSummary; isMine: boolean; isRead?: boolean; showRead?: boolean }): React.JSX.Element | null {
  const { readLabel, status, tone } = noticeState(item, isMine, isRead)
  const visibleReadLabel = showRead || !isRead ? readLabel : ''
  if (!visibleReadLabel && !status) return null
  return <span className="notice-state-group">
    {visibleReadLabel && <span className={isRead ? 'notice-read-label' : 'notice-unread-label'}>{visibleReadLabel}</span>}
    {status && <span className={`announcement-state ${tone}`}>{tone === 'done' && <WorkIcon name="check" size={12} />}{status}</span>}
  </span>
}

export function PendingAnnouncements({ items, onOpen, compact = false }: { items: AnnouncementSummary[]; onOpen: (id: string) => void; compact?: boolean }): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  if (!items.length) return null
  return <section className={`pending-announcements ${compact ? 'compact' : ''}`} aria-label="확인이 필요한 공지"><header><span className="announcement-symbol">📢</span><div><h2>확인이 필요한 공지 <b>{items.length}건</b></h2>{!compact && <p>내용을 읽고 ‘확인했습니다’를 눌러 주세요.</p>}</div></header><div>{items.slice(0, expanded ? undefined : compact ? 2 : 3).map(item => <button key={item.id} data-activity={'notice:'+item.id} onClick={() => onOpen(item.id)}><span className="announcement-unconfirmed">확인 필요</span><b>{item.title}</b><WorkIcon name="arrow" size={16} /></button>)}</div>{items.length > (compact ? 2 : 3) && <button className="announcement-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '접기' : `확인할 공지 ${items.length}건 모두 보기`}</button>}</section>
}

function AnnouncementCategoryTabs({ category, onChange }: { category: string; onChange: (id: string) => void }): React.JSX.Element {
  const tabs = [{id:'',label:'전체'}, ...announcementCategories]
  const list = useRef<HTMLDivElement>(null)
  useEffect(()=>{list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'})},[category])
  return <div className="notice-category-navigation" ref={list} role="tablist" aria-label="공지 분류">{tabs.map((tab,index)=><button type="button" role="tab" key={tab.id} id={`notice-category-${tab.id || 'all'}`} aria-selected={category===tab.id} aria-controls="notice-category-panel" tabIndex={category===tab.id?0:-1} onClick={()=>onChange(tab.id)} onKeyDown={e=>{
    const next=e.key==='ArrowRight'?(index+1)%tabs.length:e.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:e.key==='Home'?0:e.key==='End'?tabs.length-1:null
    if(next===null)return;e.preventDefault();onChange(tabs[next].id);list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }}>{tab.label}</button>)}</div>
}

export function AnnouncementList({ school, onOpen, onCreate, selectedId, category, onCategoryChange, onFilterChange }: { school: SchoolState; onOpen: (id: string) => void; onCreate: () => void; selectedId: string | null; category: string; onCategoryChange: (id: string) => void; onFilterChange: () => void }): React.JSX.Element {
  const [filter, setFilter] = useState('active'), [query, setQuery] = useState(''), [pendingOnly, setPendingOnly] = useState(false), [mineOnly,setMineOnly] = useState(false), [unreadOnly,setUnreadOnly] = useState(false)
  const enhanced = Boolean(school.data?.capabilities?.announcementOptions)
  const [items, setItems] = useState<AnnouncementSummary[]>([]), [hasMore, setHasMore] = useState(false), [busy, setBusy] = useState(true), [error, setError] = useState('')
  const epoch = useRef(0), busyRef = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  async function load(version: number, more = false): Promise<void> {
    if (more && busyRef.current) return
    busyRef.current = true; setBusy(true); setError('')
    try {
      const collected: AnnouncementSummary[] = []
      const target = more ? 50 : Math.max(50, items.length)
      let next = false
      do {
        const result = await window.coolcalendar.school.request<{ announcements: AnnouncementSummary[]; hasMore: boolean }>('announcements', { filter: !enhanced && pendingOnly ? 'pending' : filter, ...(enhanced ? {category, pendingOnly} : {}), mineOnly, unreadOnly, q: query, offset: (more ? items.length : 0) + collected.length })
        if(version !== epoch.current)return
        collected.push(...result.announcements); next = result.hasMore
      } while(next && collected.length < target)
      setItems(old => more ? [...new Map([...old,...collected].map(item=>[item.id,item])).values()] : collected);setHasMore(next)
    }
    catch (e) { if (version === epoch.current) setError(schoolError(e)) }
    finally { if (version === epoch.current) { busyRef.current = false; setBusy(false) } }
  }
  useEffect(() => { const version = ++epoch.current; setBusy(true); const timer = window.setTimeout(() => void load(version), 180); return () => { window.clearTimeout(timer); epoch.current++ } }, [filter, query, category, pendingOnly, mineOnly, unreadOnly, school.data?.serverTime])
  useEffect(() => { setItems([]); setHasMore(false) }, [category])
  const unread = new Set((school.data?.announcementNotifications || []).map(item => item.id))
  function clearResults(): void { epoch.current++; busyRef.current=false; setItems([]); setHasMore(false); setBusy(true); onFilterChange() }
  function resetFilters(): void { onCategoryChange(''); setQuery(''); setPendingOnly(false); setMineOnly(false); setUnreadOnly(false); clearResults(); searchInput.current?.focus() }
  function changeArchive(): void { setFilter(filter==='archived'?'active':'archived'); setPendingOnly(false); setUnreadOnly(false); clearResults() }
  const archived = filter === 'archived'
  const narrowed = Boolean(query || category || pendingOnly || mineOnly || unreadOnly)
  const resultCount = `${items.length.toLocaleString('ko-KR')}${hasMore ? '+' : ''}건`
  return <section className="announcement-page" aria-label="학교 공지 목록">
    <div className="notice-list-content">
      <header className="notice-page-heading">
        <h2>{archived ? '지난 공지' : '공지 목록'}</h2>
        <div className="notice-heading-actions">
          <button type="button" className="notice-archive-toggle" onClick={changeArchive}>
            <WorkIcon name={archived ? 'arrow' : 'inbox'} size={16} />{archived ? '현재 공지' : '지난 공지'}
          </button>
          <button type="button" className="button primary notice-create" disabled={!school.online} onClick={onCreate}><WorkIcon name="plus" size={16} />공지 쓰기</button>
        </div>
      </header>
      <div className="notice-board">
        {enhanced && <AnnouncementCategoryTabs category={category} onChange={id => { if (id !== category) { onCategoryChange(id); clearResults() } }} />}
        <div id="notice-category-panel" role={enhanced ? 'tabpanel' : undefined} aria-labelledby={enhanced ? `notice-category-${category || 'all'}` : undefined}>
          <div className="notice-filter-panel">
            <label className="announcement-search">
              <WorkIcon name="search" size={17} />
              <input ref={searchInput} type="search" aria-label="공지 검색" placeholder="제목이나 내용 검색" value={query} maxLength={100} onChange={event => { setQuery(event.target.value); clearResults() }} />
              {query && <button type="button" aria-label="검색어 지우기" onClick={() => { setQuery(''); clearResults(); searchInput.current?.focus() }}><WorkIcon name="close" size={15} /></button>}
            </label>
            <div className="notice-quick-filters" role="group" aria-label="공지 필터">
              {!archived && school.data?.capabilities?.announcementReadFilter && <button type="button" aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(!unreadOnly); setMineOnly(false); clearResults() }}><WorkIcon name="mail" size={14} />안 읽음</button>}
              {!archived && <button type="button" aria-pressed={pendingOnly} onClick={() => { setPendingOnly(!pendingOnly); setMineOnly(false); clearResults() }}><WorkIcon name="clock" size={14} />확인 필요</button>}
              {school.data?.capabilities?.announcementAuthorFilter && <button type="button" aria-pressed={mineOnly} onClick={() => { setMineOnly(!mineOnly); setPendingOnly(false); setUnreadOnly(false); clearResults() }}><WorkIcon name="file" size={14} />내가 쓴 공지</button>}
            </div>
          </div>
          <div className="notice-results-bar">
            <span role="status">{busy && !items.length ? '' : resultCount}</span>
            {narrowed && <button type="button" onClick={resetFilters}>필터 초기화</button>}
            <span className="notice-sort">최신순</span>
          </div>
          {error && <div className="work-alert" role="alert">{error}<button onClick={() => void load(++epoch.current)}>다시 시도</button></div>}
          <div className="announcement-list" aria-busy={busy}>
            {items.map(item => {
              const isMine = item.authorId === school.data?.user.id
              const isRead = item.isRead ?? (item.archived ? undefined : !unread.has(item.id))
              const state = noticeState(item, isMine, isRead)
              return <article className={`announcement-list-card${!isMine && isRead === false ? ' unread' : ''}`} key={item.id}>
                <button type="button" className="announcement-list-item" onClick={() => onOpen(item.id)} aria-current={selectedId === item.id ? 'true' : undefined} aria-label={[item.title, isMine ? '내가 쓴 공지' : '', state.readLabel, state.status].filter(Boolean).join(' · ')}>
                  <span className="notice-row-content">
                    <span className="notice-row-headline"><b className="notice-row-title">{item.title}</b><NoticeState item={item} isMine={isMine} isRead={isRead} showRead={false} /></span>
                    <span className="notice-row-meta">
                      <span className="notice-category-label">{announcementCategoryLabel(item.category)}</span>
                      <span>{isMine ? '내가 쓴 공지' : school.data?.users.find(user => user.id === item.authorId)?.name || '교직원'}</span>
                      {item.audienceMode === 'selected' && <span className="notice-audience-label"><WorkIcon name="lock" size={12} />{item.audienceLabel || '선택한 교직원'}</span>}
                      {isMine && item.requiresAcknowledgment !== false && <span>확인 {item.acknowledgedCount}/{item.targetCount}명</span>}
                    </span>
                  </span>
                  <span className="notice-row-trailing">
                    <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}</time>
                    <WorkIcon name="arrow" size={15} />
                  </span>
                </button>
              </article>
            })}
            {busy && !items.length && <div className="notice-empty notice-list-loading" role="status"><span className="spinner" aria-hidden="true" />공지를 불러오는 중…</div>}
            {!busy && !error && !items.length && <div className="notice-empty">
              <WorkIcon name={narrowed ? 'search' : 'inbox'} size={23} />
              <h3>{narrowed ? '조건에 맞는 공지가 없습니다' : archived ? '지난 공지가 없습니다' : '게시된 공지가 없습니다'}</h3>
            </div>}
            {hasMore && <div className="notice-load-more"><button className="channel-older" disabled={busy} onClick={() => void load(epoch.current, true)}>{busy ? '불러오는 중…' : '공지 더 보기'}</button></div>}
          </div>
        </div>
      </div>
    </div>
  </section>
}

export function AnnouncementDetail({ id, school, onClose, discussion, showDiscussion = false }: { id: string; school: SchoolState; onClose: () => void; discussion: ReactNode; showDiscussion?: boolean }): React.JSX.Element {
  const title = useRef<HTMLHeadingElement>(null)
  const [tab,setTab] = useState('body')
  const tabList = useRef<HTMLDivElement>(null)
  const [item, setItem] = useState<Announcement | null>(null), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState(''), [downloadId, setDownloadId] = useState('')
  const alive = useRef(true), acting = useRef(false), version = useRef(0)
  async function load(markRead = true): Promise<void> { const request = ++version.current; try { const result = await window.coolcalendar.school.request<Announcement>('announcement', { id }); if (alive.current && request === version.current) { setItem(result); setError(''); if(markRead && school.data?.capabilities?.announcementOptions)void window.coolcalendar.school.request('read-announcement',{id}).then(()=>{if(alive.current && request===version.current)setItem(old=>old?.id===id?{...old,isRead:true}:old);return school.refresh()}).catch(()=>undefined) } } catch (e) { if (alive.current && request === version.current) setError(schoolError(e)) } finally { if (alive.current) setLoading(false) } }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; version.current++ } }, [id])
  useEffect(() => { if (item?.canManage && item.requiresAcknowledgment !== false && school.online && !acting.current) void load(false) }, [school.data?.serverTime, item?.canManage, school.online])
  async function act(action: 'acknowledge-announcement' | 'archive-announcement'): Promise<void> { if (acting.current) return; acting.current = true; version.current++; setBusy(true); setError(''); try { const result = await window.coolcalendar.school.request<Announcement>(action, { id, archived: true }); if (alive.current) { setItem(result); window.dispatchEvent(new CustomEvent('school-announcement-updated',{detail:result})); await school.refresh() } } catch (e) { if (alive.current) setError(schoolError(e)) } finally { acting.current = false; if (alive.current) setBusy(false) } }
  async function download(file: ChannelFile): Promise<void> { if(downloadId)return;setDownloadId(file.id);try{await window.coolcalendar.school.downloadChannel(file.id,file.name)}catch(e){if(alive.current)setError(schoolError(e))}finally{if(alive.current)setDownloadId('')} }
  async function endPublication(): Promise<void> {
    const confirmed = await confirmAction({
      title: '공지 게시를 종료할까요?',
      description: '미확인 목록에서 제외됩니다. 내용과 확인 기록은 지난 공지에 보관됩니다.',
      confirmLabel: '게시 종료'
    })
    if (confirmed) await act('archive-announcement')
  }
  useEffect(() => { setTab(showDiscussion && discussion ? 'discussion' : 'body') }, [id, showDiscussion])
  const author = school.data?.users.find(u => u.id === item?.authorId)
  const isMine = item?.authorId === school.data?.user.id
  const needsAck = Boolean(item?.eligible && !item.acknowledgedAt && !item.archived && item.requiresAcknowledgment !== false)
  const acknowledgedAt = item?.requiresAcknowledgment !== false ? item?.acknowledgedAt : null
  const outsideAudience = item && item.requiresAcknowledgment !== false && !item.eligible && !acknowledgedAt && !item.archived && !isMine
  const canEndPublication = item?.canManage && !item.archived
  useEffect(() => { if (item && !showDiscussion) title.current?.focus({preventScroll:true}) }, [item?.id])
  const tabs=[{id:'body',label:'본문'},...(discussion ? [{id:'discussion',label:'질문·답변'}] : []),...(item?.canManage && item.requiresAcknowledgment!==false ? [{id:'receipts',label:'확인 현황'}] : [])]
  return <section className="notice-reader" aria-label="공지 상세" onKeyDown={e=>{if(e.key==='Escape' && !e.nativeEvent.isComposing && !document.querySelector('[role="dialog"]') && !busy){e.stopPropagation();onClose()}}}>
    <header className="notice-reader-toolbar">
      <button type="button" className="notice-back" disabled={busy} onClick={onClose}><WorkIcon name="arrow" size={16}/>목록으로</button>
    </header>
    <div className="announcement-detail">
      {loading && <p className="notice-reader-loading" role="status">공지를 불러오는 중…</p>}
      {error && <div className="work-alert" role="alert">{error}<button disabled={busy} onClick={() => void load()}>다시 확인</button></div>}
      {item && <div className="notice-document" data-view={tab}>
        <header className="notice-detail-info">
          <div className="notice-detail-labels">
            <span className="notice-category-label">{announcementCategoryLabel(item.category)}</span>
            <NoticeState item={item} isMine={isMine} isRead={item.isRead} showRead={false}/>
          </div>
          <h2 ref={title} tabIndex={-1} className="notice-reader-title">{item.title}</h2>
          {school.data?.calendar?.events.filter(event=>event.announcementId===item.id).map(event=>
            <p key={event.id} className="notice-event-date">{calendarLabels[event.kind]} · {event.date} {event.timeText || '종일'} · {event.title}</p>)}
          <div className="announcement-meta">
            <div className="notice-byline">
              <span><b>{author?.name || '교직원'}</b>{author?.department && ` · ${author.department}`}</span>
              {isMine && <span className="notice-own-label">내가 쓴 공지</span>}
            </div>
            <div className="notice-detail-facts">
              <span><WorkIcon name="clock" size={14}/><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('ko-KR', {timeZone:'Asia/Seoul',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></span>
              <span title={item.audienceMode==='selected'?'선택된 교직원과 게시자·관리자에게만 보이는 공지입니다.':undefined}><WorkIcon name={item.audienceMode === 'selected' ? 'lock' : 'people'} size={14}/>{item.audienceLabel || '전 교직원'}</span>
              {item.endDate && <span><WorkIcon name="calendar" size={14}/>{item.endDate.replaceAll('-', '.')}까지 게시</span>}
            </div>
          </div>
        </header>
        <div className="notice-article-tabs" role="tablist" aria-label="공지 상세 보기" ref={tabList}>{tabs.map((entry,index)=><button key={entry.id} id={`notice-tab-${entry.id}`} role="tab" aria-selected={tab===entry.id} aria-controls={`notice-panel-${entry.id}`} tabIndex={tab===entry.id?0:-1} onClick={()=>setTab(entry.id)} onKeyDown={e=>{
          const next=e.key==='ArrowRight'?(index+1)%tabs.length:e.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:e.key==='Home'?0:e.key==='End'?tabs.length-1:null
          if(next===null)return;e.preventDefault();setTab(tabs[next].id);tabList.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
        }}>{entry.label}{entry.id==='discussion' && Boolean(item.replyCount) && <span>{item.replyCount}</span>}{entry.id==='receipts' && <span>{item.acknowledgedCount}/{item.targetCount}</span>}</button>)}</div>
        <div className="notice-article-body" id="notice-panel-body" role="tabpanel" aria-labelledby="notice-tab-body" tabIndex={0} hidden={tab!=='body'}>
          <section className="notice-content" aria-label="공지 내용"><div className="announcement-body">{item.richBody ? <NoticeRichBody doc={item.richBody}/> : item.body}</div></section>
          {item.files.length > 0 && <section className="notice-attachments" aria-labelledby="notice-attachments-heading">
            <h3 id="notice-attachments-heading">첨부파일 <span>{item.files.length}</span></h3>
            <ul className="notice-file-list">{item.files.map(file => <li key={file.id}>
              <button type="button" className="notice-file-download" disabled={!school.online || Boolean(downloadId)} onClick={() => void download(file)}>
                <span className="notice-file-icon"><WorkIcon name="file" size={16}/></span>
                <span className="notice-file-name">{file.name}</span>
                <span className="notice-file-label"><WorkIcon name="download" size={15}/>{downloadId === file.id ? '저장 중…' : '다운로드'}</span>
              </button>
            </li>)}</ul>
          </section>}
          {(needsAck || acknowledgedAt || outsideAudience || canEndPublication) && <footer className="notice-reader-actions">
            {acknowledgedAt && <div className="announcement-confirmation is-done" role="status"><WorkIcon name="check" size={17}/><div><b>확인 완료</b><small>{new Date(acknowledgedAt).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'})}</small></div></div>}
            {outsideAudience && <p className="work-help">확인 대상 아님</p>}
            {needsAck && <div className="notice-ack-action"><button type="button" className="button primary" disabled={busy || !school.online} onClick={() => void act('acknowledge-announcement')}><WorkIcon name="check" size={16}/>{busy ? '기록 중…' : '확인했습니다'}</button></div>}
            {canEndPublication && <div className="notice-manage"><button type="button" disabled={busy || !school.online} onClick={() => void endPublication()}>게시 종료</button></div>}
          </footer>}
        </div>
        {discussion && <div className="notice-article-discussion" id="notice-panel-discussion" role="tabpanel" aria-labelledby="notice-tab-discussion" hidden={tab!=='discussion'}>{tab==='discussion' && discussion}</div>}
        {item.canManage && item.requiresAcknowledgment !== false && <div className="notice-article-receipts" id="notice-panel-receipts" role="tabpanel" aria-labelledby="notice-tab-receipts" hidden={tab!=='receipts'}><AnnouncementReceipts key={item.id} item={item} school={school} /></div>}
      </div>}
    </div>
  </section>
}

function AnnouncementReceipts({ item, school }: { item: Announcement; school: SchoolState }): React.JSX.Element {
  const [filter, setFilter] = useState<'pending' | 'confirmed'>('pending'), [query, setQuery] = useState('')
  const panelId = `notice-recipients-${item.id}`
  const recipients = (item.recipients || []).map(receipt => ({ ...receipt, user: school.data?.users.find(user => user.id === receipt.userId) }))
  const matching = recipients.filter(r => filter === 'confirmed' ? Boolean(r.acknowledgedAt) : !r.acknowledgedAt)
  const visible = matching.filter(r => !query.trim() || `${r.user?.name || '교직원'} ${r.user?.department || ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <section className="notice-receipts" aria-label="교직원 확인 현황">
    <div className="notice-receipt-summary">
      <span className="notice-receipt-label"><WorkIcon name="people" size={16}/>대상 {item.targetCount}명</span>
      {([{id:'pending',label:'미확인',count:item.targetCount-item.acknowledgedCount},{id:'confirmed',label:'확인 완료',count:item.acknowledgedCount}] as const).map(tab => <button key={tab.id} type="button" aria-pressed={filter === tab.id} aria-controls={panelId} onClick={() => { setFilter(tab.id); setQuery('') }}>{tab.label} <b>{tab.count}명</b></button>)}
    </div>
    {filter && <div className="notice-receipt-panel" id={panelId}>
      <input type="search" className="notice-receipt-search" aria-label="확인 대상 검색" placeholder="이름·소속 검색" value={query} onChange={e => setQuery(e.target.value)} />
      <ul className="notice-recipient-list">{visible.map(r => <li key={r.userId}>
        <span className="notice-recipient-avatar" aria-hidden="true">{(r.user?.name || '교').slice(0,1)}</span>
        <div className="notice-recipient-person"><b>{r.user?.name || '교직원'}</b><span>{r.user?.department}{r.user && !r.user.active ? ' · 비활성 계정' : ''}</span></div>
        {r.acknowledgedAt && <time dateTime={r.acknowledgedAt} title={new Date(r.acknowledgedAt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}>{new Date(r.acknowledgedAt).toLocaleString('ko-KR', {timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>}
      </li>)}</ul>
      {!visible.length && <p className="notice-receipt-empty">{query.trim() ? '검색 결과 없음' : filter === 'pending' ? '모두 확인했습니다' : '아직 확인한 사람이 없습니다'}</p>}
    </div>}
  </section>
}

export function AnnouncementEditor({ channel, school, onClose, onSaved, initialCategory = 'academic' }: { channel: SchoolChannel; school: SchoolState; onClose: () => void; onSaved: (id: string) => void; initialCategory?: string }): React.JSX.Element {
  const [title, setTitle] = useState(''), [content, setContent] = useState(''), [endDate, setEndDate] = useState(''), [files, setFiles] = useState<ChannelFile[]>([]), [busy, setBusy] = useState(false), [uploading, setUploading] = useState(false), [error, setError] = useState('')
  const calendars = school.data?.calendar?.groups ? schoolKinds.filter(kind=>canWrite(school.data,kind)) : []
  const [calendar,setCalendar] = useState('')
  const [eventDate,setEventDate] = useState(todayIso)
  const [eventTime,setEventTime] = useState('')
  const enhanced=Boolean(school.data?.capabilities?.announcementOptions)
  const richEnabled=Boolean(school.data?.capabilities?.announcementRichText)
  const [richBody,setRichBody]=useState<RichNode|null>(null), [imageFiles,setImageFiles]=useState<ChannelFile[]>([])
  const imageIds=noticeImageIds(richBody)
  const activeImages=imageFiles.filter(file=>imageIds.includes(file.id))
  const allFiles=[...files,...activeImages]
  const tooLong=content.length>5000
  const [category,setCategory]=useState(initialCategory || 'academic'), [requiresAck,setRequiresAck]=useState(!enhanced), [audienceMode,setAudienceMode]=useState('all'), [departments,setDepartments]=useState<string[]>([]), [people,setPeople]=useState<string[]>([]), [search,setSearch]=useState('')
  const staff=(school.data?.users || []).filter(u=>u.active&&u.id!==school.data?.user.id)
  const groups=[...new Set(staff.map(u=>u.department).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ko'))
  const recipients=staff.filter(u=>audienceMode==='all'||departments.includes(u.department)||people.includes(u.id))
  const request = useRef({ id: crypto.randomUUID(), signature: '' }), working = useRef(false), alive = useRef(true)
  useEffect(() => { alive.current=true;return()=>{alive.current=false} },[])
  async function attach(dropped?: File[]): Promise<void> {
    if (working.current || busy || !school.online) return
    working.current = true; setUploading(true); setError('')
    try {
      if (allFiles.length + (dropped?.length ?? 1) > 5) throw new Error('사진과 첨부파일은 합계 5개까지 넣을 수 있어요.')
      for (const item of dropped ?? [undefined]) {
        if (!alive.current) break
        const file = await window.coolcalendar.school.uploadChannel(channel.id, item)
        if (file && alive.current) setFiles(old => [...old, file])
      }
    } catch (error) { if (alive.current) setError(schoolError(error)) }
    finally { working.current = false; if (alive.current) setUploading(false) }
  }
  async function insertPhoto(): Promise<{file:ChannelFile;dataUrl:string}|null> {
    if(working.current || allFiles.length>=5){setError('사진과 첨부파일은 합계 5개까지 넣을 수 있어요.');return null}
    working.current=true;setUploading(true);setError('')
    try {const result=await window.coolcalendar.school.uploadNoticeImage(channel.id);if(result&&alive.current){setImageFiles(old=>[...old,result.file]);return result}return null}
    catch(e){if(alive.current)setError(schoolError(e));return null}
    finally{working.current=false;if(alive.current)setUploading(false)}
  }
  async function close(): Promise<void> { if(working.current)return;if((calendar || title || content || imageIds.length || files.length || endDate || category !== (initialCategory || 'academic') || requiresAck !== !enhanced || audienceMode !== 'all') && !await confirmAction({ title: '작성 중인 공지를 버릴까요?', description: '작성 내용과 첨부 대기는 저장되지 않습니다.', confirmLabel: '버리고 닫기', cancelLabel: '계속 작성', destructive: true }))return;onClose() }
  async function submit(): Promise<void> { if(working.current)return;working.current=true;setBusy(true);setError('');const input={title,body:content,...(calendar?{calendarEvent:{kind:calendar,date:eventDate,timeText:eventTime}}:{}),...(richEnabled&&richBody?{richBody}:{}),endDate,fileIds:allFiles.map(f=>f.id),...(enhanced?{category,requiresAcknowledgment:requiresAck,audienceMode,departmentNames:audienceMode==="selected"?departments:[],recipientIds:audienceMode==="selected"?people:[]}:{})},signature=JSON.stringify(input);if(request.current.signature&&request.current.signature!==signature)request.current.id=crypto.randomUUID();request.current.signature=signature;try{const result=await window.coolcalendar.school.request<Announcement>('create-announcement',{id:request.current.id,...input});if(alive.current){await school.refresh();onSaved(result.id)}}catch(e){if(alive.current)setError(schoolError(e))}finally{working.current=false;if(alive.current)setBusy(false)} }
  const matchingStaff = staff.filter(u => `${u.name} ${u.department}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const invalidAudience = audienceMode === 'selected' && !recipients.length
  const publishHint = !school.online ? '연결이 끊겼어요. 연결 후 게시할 수 있습니다.' : uploading ? '파일을 첨부하고 있어요.' : tooLong ? '본문은 5,000자 이내로 줄여 주세요.' : !title.trim() ? '제목을 입력해 주세요.' : !content.trim() ? '내용을 입력해 주세요.' : invalidAudience ? '게시 대상을 한 명 이상 선택해 주세요.' : '게시 후에는 내용과 대상을 수정할 수 없어요.'
  return <Modal title="공지 쓰기" onClose={close} size="large">
    <form {...fileDrop(files => attach(files), busy || uploading || !school.online)} className="work-form notice-editor" onSubmit={e => {e.preventDefault();if(title.trim() && content.trim() && !invalidAudience && !tooLong && school.online && !busy && !uploading)void submit()}}>
      <div className="notice-editor-scroll">
        <section className="notice-editor-section notice-compose" aria-labelledby="notice-content-heading">
          <h3 id="notice-content-heading" className="notice-visually-hidden">공지 내용</h3>
          <label><span>제목 <small className="notice-required">필수</small></span><input data-autofocus aria-label="공지 제목" required maxLength={120} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} placeholder="예: 10월 교직원 연수 장소 안내"/></label>
          <div><span className="notice-field-caption">내용 <small className="notice-required">필수</small><small>{content.length.toLocaleString()} / 5,000</small></span>{richEnabled ? <NoticeRichEditor disabled={busy || uploading} onChange={(text,doc)=>{setContent(text);setRichBody(doc)}} onImage={insertPhoto}/> : <textarea aria-label="공지 내용" required rows={6} maxLength={5000} value={content} disabled={busy} onChange={e => setContent(e.target.value)} placeholder="일시와 장소, 선생님들이 알아야 할 내용을 적어 주세요."/>}</div>
          <div className="notice-attachment-editor"><button type="button" className="button secondary small" disabled={busy || uploading || !school.online || allFiles.length >= 5} onClick={() => void attach()}><WorkIcon name="file" size={16}/>{uploading ? '첨부 중…' : '파일 첨부'}</button><span>선택 · 최대 5개{files.length > 0 && ` · ${files.length}개 첨부됨`}</span></div>
          {files.length > 0 && <div className="channel-pending-files">{files.map(f => <div data-attachment-row className="channel-pending-file" key={f.id}><WorkIcon name="file" size={17}/><b>{f.name}</b><button type="button" aria-label={`${f.name} 첨부 빼기`} disabled={busy || uploading} onClick={() => setFiles(old => old.filter(x => x.id !== f.id))}>×</button></div>)}</div>}
        </section>
        {calendars.length>0 && <section className="notice-editor-section notice-calendar">
          <label><span>학교 캘린더에도 등록</span>
            <select className="calendar-select" value={calendar} disabled={busy} onChange={e=>setCalendar(e.target.value)}>
              <option value="">등록 안 함</option>
              {calendars.map(key=><option key={key} value={key}>{calendarLabels[key]}</option>)}
            </select>
          </label>
          {calendar && <>
            <label>행사 날짜<DatePicker label="행사 날짜" required value={eventDate} onChange={setEventDate} disabled={busy}/></label>
            <label>시작 시간 · 비우면 종일<input type="time" value={eventTime} onChange={e=>setEventTime(e.target.value)} disabled={busy}/></label>
            <small>{audienceMode==='all'?'전 교직원':'공지 대상과 게시자·관리자'}에게 공지 제목과 일정이 표시됩니다.</small>
          </>}
        </section>}
        <details className="notice-settings-disclosure">
          <summary><span className="notice-settings-caption">게시 설정</span><span className="notice-settings-current">{announcementCategoryLabel(category)} · {audienceMode === 'all' ? '전 교직원' : `${recipients.length}명 선택`} · {requiresAck ? '확인 요청' : '일반 안내'}{endDate ? ` · ${endDate}까지` : ''}</span><span className="notice-settings-edit">변경</span></summary>
          <section className="notice-editor-section notice-settings" aria-label="게시 설정">

          {enhanced && <label className="notice-category-field">분류<select value={category} disabled={busy} onChange={e => setCategory(e.target.value)}>{announcementCategories.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>}
          {enhanced && <><label>게시 대상<select value={audienceMode} disabled={busy} onChange={e => setAudienceMode(e.target.value)}><option value="all">전 교직원</option><option value="selected">소속·교직원 선택</option></select></label>
          {audienceMode === 'selected' && <fieldset className="notice-audience-picker" disabled={busy}><legend>대상 선택 <b>{recipients.length}명</b></legend><p className="work-help">부서·학년을 선택하거나 선생님을 개별로 추가하세요.</p><div className="notice-departments">{groups.map(group => <label key={group}><input type="checkbox" checked={departments.includes(group)} onChange={e => setDepartments(old => e.target.checked ? [...old,group] : old.filter(d => d !== group))}/>{group}<small>{staff.filter(u => u.department === group).length}명</small></label>)}</div><input aria-label="공지 대상 검색" placeholder="이름 또는 소속으로 찾기" value={search} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}} onChange={e => setSearch(e.target.value)}/><div className="notice-people">{matchingStaff.map(u => <label key={u.id}><input type="checkbox" disabled={departments.includes(u.department)} checked={people.includes(u.id) || departments.includes(u.department)} onChange={e => setPeople(old => e.target.checked ? [...old,u.id] : old.filter(id => id !== u.id))}/><span>{u.name}<small>{u.department || '소속 미지정'}{departments.includes(u.department) ? ' · 소속에 포함' : ''}</small></span></label>)}</div>{!matchingStaff.length && <p className="work-help">이름이나 소속이 일치하는 교직원이 없습니다.</p>}{invalidAudience && <p className="notice-selection-hint">안내받을 소속이나 교직원을 한 명 이상 선택해 주세요.</p>}</fieldset>}
          <fieldset className="notice-kind" disabled={busy}><legend>확인 방식</legend><label className={!requiresAck ? 'selected' : ''}><input type="radio" name="notice-kind" checked={!requiresAck} onChange={() => setRequiresAck(false)}/><span><b>일반 안내</b><small>소식·일정 공유에 사용해요.</small></span></label><label className={requiresAck ? 'selected' : ''}><input type="radio" name="notice-kind" checked={requiresAck} onChange={() => setRequiresAck(true)}/><span><b>확인 요청</b><small>대상자가 ‘확인했습니다’를 누릅니다.</small></span></label></fieldset></>}
          <div className="announcement-audience" role="status"><WorkIcon name={audienceMode === 'selected' ? 'lock' : 'people'} size={18}/><div><b>{audienceMode === 'all' ? '전 교직원' : '선택한 교직원'} · 나를 제외한 {recipients.length}명</b><small>{audienceMode === 'selected' ? '선택한 대상과 게시자·관리자만 볼 수 있어요.' : '모든 교직원이 볼 수 있어요.'} {requiresAck ? '대상별 확인 여부를 기록합니다.' : '읽기만 하면 되는 안내입니다.'}</small></div></div>
        <details className="notice-period"><summary>게시 기간 설정 <span>{endDate ? `${endDate}까지` : '종료일 없음 · 선택 사항'}</span></summary><label>게시 종료일<DatePicker label="게시 종료일" value={endDate} disabled={busy} onChange={setEndDate}/></label><p className="work-help">종료일 다음 날부터 지난 공지로 옮깁니다. 비워 두면 직접 종료할 때까지 게시됩니다.</p></details>
          </section>
        </details>
      </div>
      <footer className="notice-editor-footer">
        <p className="notice-publish-help" id="notice-publish-hint" role="status">{publishHint}</p>
        {error && <p className="work-form-error" role="alert">{error}</p>}
        <div className="notice-editor-buttons"><button type="button" className="button secondary" disabled={busy || uploading} onClick={close}>취소</button><button className="button primary" aria-describedby="notice-publish-hint" disabled={busy || uploading || !school.online || invalidAudience || tooLong || !title.trim() || !content.trim()}>{busy ? '게시 중…' : requiresAck ? '게시하고 확인 요청' : '공지 게시'}</button></div>
      </footer>
    </form>
  </Modal>
}
