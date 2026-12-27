import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useStoredState } from './CollaborationTools'
import type { SchoolTask, SchoolUser, WorkStatus, TaskNotification } from '../../shared/school'
import { groupTaskNews, taskNewsLabel } from '../../shared/task-notifications'
import { nextTaskAction } from '../../shared/task-actions'
import { StatusBadge } from './SchoolWorkspace'
import { taskDeadline, taskOverdue, taskStatus, workStatusLabels } from './school-hooks'
import { WorkIcon } from './work-icons'
import { AssignmentMenu, canRequestCorrection } from './AssignmentCorrection'
import { WindowedRows } from './WindowedRows'
import './task-manager.css'

const taskKey = (task: SchoolTask) => task.id

export type TaskFilter = 'mine' | 'requested' | 'all' | 'done' | 'archived' | 'news'
const scopes: Record<TaskFilter,string> = { mine:'담당 업무', requested:'요청한 업무', all:'전체 진행', news:'새 소식', done:'완료', archived:'보관함' }
type Deadline = '' | 'today' | 'overdue' | 'week' | 'none'
export interface TaskFocus { deadline?: Deadline; status?: string }
export function TaskManager({ storageKey, filed, onFile, onCorrection, onFocusConsumed, tasks, notifications, users, userId, filter, onFilter, selectedId, onOpen, onCreate, onStatus, online, busy, initialFocus }: {
  onCorrection: (taskId: string, requestId?: string) => void
  filed: ReadonlySet<string>; onFile: (id: string, archive: boolean) => void
  storageKey: string; onFocusConsumed: () => void
  tasks: SchoolTask[]; notifications: TaskNotification[]; users: SchoolUser[]; userId: string; filter: TaskFilter; onFilter: (filter: TaskFilter) => void
  selectedId: string | null; onOpen: (id: string, tab?: 'submissions' | 'compose') => void; onCreate: () => void; online: boolean; busy: boolean
  onStatus: (task: SchoolTask, status: WorkStatus, memberId?: string) => void
  initialFocus?: TaskFocus
}): React.JSX.Element {
  const [query,setQuery] = useStoredState(`${storageKey}:query`, ''), [department,setDepartment] = useStoredState(`${storageKey}:department`, '')
  const [status,setStatus] = useStoredState(`${storageKey}:status`, ''), [deadline,setDeadline] = useStoredState<Deadline>(`${storageKey}:deadline`, ''), [sort,setSort] = useStoredState(`${storageKey}:sort`, 'due')
  const news = groupTaskNews(notifications)
  const [newsOnly,setNewsOnly] = useStoredState(`${storageKey}:newsOnly`, false)
  const [layout,setLayout] = useStoredState<'list'|'board'>(`${storageKey}:layout`, 'list')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const manager = useRef<HTMLElement>(null)
  const filterPanelId = useId()
  useEffect(() => {
    if (!initialFocus) return
    setQuery(''); setDepartment(''); setStatus(initialFocus.status || ''); setDeadline(initialFocus.deadline || ''); setNewsOnly(false)
    onFocusConsumed()
  }, [initialFocus])
  const byId = useMemo(() => new Map(users.map(u => [u.id, u])), [users])
  const name = (id: string): string => byId.get(id)?.name || '교직원'
  const search = query.trim().toLocaleLowerCase('ko')
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date())
  const weekEnd = new Date(Date.parse(today+'T00:00:00+09:00')+6*86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'})
  const visibleStatus = (t: SchoolTask): WorkStatus => taskStatus(t, userId, filter === 'mine')
  function inScope(t: SchoolTask, scope: TaskFilter): boolean {
    if (scope==='archived') return Boolean(t.archived) || filed.has(t.id)
    if (filed.has(t.id)) return false
    if (scope==='news') return news.has(t.id)
    if (t.archived) return false
    if (scope==='done') return taskStatus(t,userId)==='done'
    if (scope==='requested') return t.creatorId===userId
    if (taskStatus(t,userId,scope === 'mine')==='done') return false
    return scope==='all' || t.members.some(m=>m.userId===userId && m.role==='assignee')
  }
  const mine = tasks.filter(t=>inScope(t,'mine'))
  const reviewCount = tasks.filter(t=>!filed.has(t.id) && !t.archived && t.creatorId===userId && (t.kind==='submission' ? t.members.some(m=>m.role==='assignee' && m.status==='review') : t.status==='review')).length
  const scopeTasks = tasks.filter(t=>inScope(t,filter))
  const visible = scopeTasks.filter(t=>{
    if (newsOnly && !news.has(t.id)) return false
    if (status && (filter==='requested' && status==='review' && t.kind==='submission' ? !t.members.some(m=>m.role==='assignee' && m.status==='review') : visibleStatus(t)!==status)) return false
    if (deadline && deadline !== 'none' && visibleStatus(t)==='done') return false
    if (deadline==='today' && t.dueDate!==today) return false
    if (deadline==='overdue' && !taskOverdue(t,userId)) return false
    if (deadline==='week' && (!t.dueDate || t.dueDate<today || t.dueDate>weekEnd)) return false
    if (deadline==='none' && t.dueDate) return false
    if (department && byId.get(t.creatorId)?.department !== department && !t.members.some(m => byId.get(m.userId)?.department === department)) return false
    if (!search) return true
    return `${t.title} ${t.description} ${name(t.creatorId)} ${t.members.map(m=>name(m.userId)).join(' ')}`.toLocaleLowerCase('ko').includes(search)
  }).sort((a,b)=>filter==='news' ? Math.max(...(news.get(b.id)||[]).map(n=>n.id)) - Math.max(...(news.get(a.id)||[]).map(n=>n.id)) : sort==='updated' ? b.updatedAt.localeCompare(a.updatedAt) : sort==='title' ? a.title.localeCompare(b.title,'ko') :
    (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59') || b.updatedAt.localeCompare(a.updatedAt))
  const narrowed = Boolean(query || department || status || deadline || newsOnly)
  function reset(): void { setQuery('');setDepartment('');setStatus('');setDeadline('');setNewsOnly(false) }
  function focus(scope: TaskFilter, due: Deadline='', state=''): void { onFilter(scope);reset();setDeadline(due);setStatus(state) }
  function progress(t: SchoolTask, interactive = false): React.JSX.Element {
    const pending = t.pendingCorrections || []
    if (!t.archived && pending.length) {
      const label = t.creatorId === userId ? `배정 정정 ${pending.length}건 검토` : '배정 확인 중'
      return interactive ? <button className="correction-link" onClick={() => onCorrection(t.id, pending[0].id)}>{label}</button> : <span>{label}</span>
    }
    const members = t.members.filter(m => m.role === 'assignee')
    if (t.kind !== 'submission' || t.creatorId !== userId) {
      const status = visibleStatus(t)
      return <StatusBadge status={status} submissionCheck={t.submissionCheck} label={!t.submissionCheck && status === 'review' ? '확인 대기' : undefined}/>
    }
    const done = members.filter(m => m.status === 'done').length
    const waiting = t.submissionCheck ? 0 : members.filter(m => m.status === 'review').length
    const label = t.submissionCheck ? '제출' : '확인 완료'
    const summary = <>{waiting > 0 && <span className="task-progress-waiting">확인 대기 {waiting}명</span>}
      <span className="task-progress-caption">{label} {done}/{members.length}명</span></>
    return interactive
      ? <button className="task-progress" aria-label={`${t.title} 제출 현황 보기 · ${label} ${done}/${members.length}명${waiting ? ` · 확인 대기 ${waiting}명` : ''}`} onClick={() => onOpen(t.id, 'submissions')}>{summary}</button>
      : <span className="task-progress">{summary}</span>
  }
  function archiveControl(t: SchoolTask): React.JSX.Element {
    if (t.archived) return <span className="task-filed-label">전체 보관</span>
    const restore = filed.has(t.id)
    const label = restore ? '내 목록에 복원' : '내 보관함으로 이동'
    const offerCorrection = !restore && !t.pendingCorrections?.length && canRequestCorrection(t, userId)
    const archive = <button type="button" className={`task-filing-button${restore ? ' restore' : ''}`} title={label} aria-label={`${t.title} · ${label}`}
      onClick={event => {
        const buttons = [...(manager.current?.querySelectorAll<HTMLButtonElement>('.task-filing-button') || [])].filter(b => b.getClientRects().length)
        const index = buttons.indexOf(event.currentTarget)
        const neighbor = buttons[index + 1] || buttons[index - 1]
        onFile(t.id, !restore)
        requestAnimationFrame(() => {
          const nav = manager.current?.querySelector<HTMLButtonElement>('nav [aria-pressed=true]')
          const fallback = nav?.getClientRects().length ? nav : manager.current?.querySelector<HTMLSelectElement>('.task-scope-picker')
          const target = neighbor?.isConnected && neighbor.getClientRects().length ? neighbor : fallback
          target?.focus({preventScroll: true})
        })
      }}><WorkIcon name={restore ? 'restore' : 'archive'} size={16}/>{restore ? '복원' : offerCorrection ? '내 보관함으로 이동' : ''}</button>
    return offerCorrection ? <AssignmentMenu title={t.title} onRequest={() => onCorrection(t.id)} archive={archive}/> : archive
  }
  function assignment(t: SchoolTask): string {
    const assignees = t.members.filter(m => m.role === 'assignee')
    const own = assignees.some(m => m.userId === userId)
    const relation = own ? '내 담당' : t.creatorId === userId ? '내가 요청' : '참조 업무'
    if (!own && t.kind === 'shared' && assignees.length) return `${relation} · ${name(assignees[0].userId)} 담당`
    if (t.creatorId !== userId) return `${relation} · ${name(t.creatorId)} 요청`
    return relation
  }
  function row(t: SchoolTask, index: number, measure?: (node: HTMLElement | null) => void): React.JSX.Element {
    const action = filter === 'archived' ? null : nextTaskAction(t, userId)
    const actionLabel = t.submissionCheck && action && 'status' in action && action.status === 'done' ? '제출 완료 표시' : action?.label
    const notes = news.get(t.id) || []
    const overdue = taskOverdue(t, userId)
    const dueHint = overdue ? '기한 지남' : t.dueDate === today && visibleStatus(t) !== 'done' && !t.archived ? '오늘 마감' : ''
    return <tr ref={measure} data-index={index} aria-rowindex={index+2} className={`task-manager-row ${selectedId === t.id ? 'selected' : ''}`} key={t.id}>
      <td className="task-row-heading">
        <button className="task-manager-title" onClick={() => onOpen(t.id)} aria-current={selectedId === t.id ? 'true' : undefined}>
          <b>{notes.length > 0 && <i className="task-news-dot" aria-label="읽지 않은 업무 소식"/>}{t.title}</b>
          <small>{assignment(t)}</small>
          {filter === 'news' && <span className="task-news-label">{taskNewsLabel(notes)}</span>}
        </button>
      </td>
      <td className="task-row-progress">{progress(t, true)}</td>
      <td className="task-manager-due">
        {dueHint && <small className={overdue ? 'due-late' : 'due-today'}>{dueHint}</small>}
        {t.dueDate ? <time dateTime={t.dueDate + (t.dueTime ? 'T' + t.dueTime + '+09:00' : '')}>{taskDeadline(t)}</time> : <span className="task-undated" aria-label="기한 없음">—</span>}
      </td>
      <td className="task-row-action">
        {action && <button className="task-quick-action" disabled={busy || !online} aria-label={`${t.title} · ${actionLabel}`}
          onClick={() => 'open' in action ? onOpen(t.id, action.open) : onStatus(t, action.status, action.memberId)}>{actionLabel}</button>}
        {archiveControl(t)}
      </td>
    </tr>
  }
  const shortcuts = [
    { label: '오늘 마감', scope: 'mine', due: 'today', state: '', count: mine.filter(t=>t.dueDate===today).length },
    { label: '기한 지남', scope: 'mine', due: 'overdue', state: '', count: mine.filter(t=>taskOverdue(t,userId)).length },
    { label: '확인 대기', scope: 'requested', due: '', state: 'review', count: reviewCount }
  ] as const
  const activeFilters = [status && (status === 'review' && filter === 'requested' ? '확인 대기' : workStatusLabels[status as WorkStatus]), deadline && ({today:'오늘 마감',overdue:'기한 지남',week:'7일 이내',none:'기한 없음'} as const)[deadline], department, newsOnly && '새 소식만'].filter(Boolean)
  const scopeNames = Object.keys(scopes) as TaskFilter[]
  return <section ref={manager} className="task-manager" aria-label="업무 관리">
    <header className="task-manager-heading"><h1>업무</h1><button className="button primary" disabled={!online} onClick={onCreate}><WorkIcon name="plus" size={17}/>업무 등록</button></header>
    <div className="task-manager-tabs"><nav aria-label="업무 보기">
      {scopeNames.map(s => <button key={s} aria-pressed={filter === s} onClick={() => focus(s)}>{scopes[s]}
        {s === 'news' && tasks.some(t => inScope(t, 'news')) && <span>{tasks.filter(t => inScope(t, 'news')).length}</span>}
      </button>)}
    </nav>
    <select className="task-scope-picker" aria-label="업무 보기 선택" value={filter} onChange={e => focus(e.target.value as TaskFilter)}>
      {scopeNames.map(s => <option key={s} value={s}>{scopes[s]}</option>)}
    </select><div className="hub-view-switch" aria-label="업무 표시 방식"><button aria-label="목록 보기" aria-pressed={layout==='list'} onClick={()=>setLayout('list')}><WorkIcon name="list" size={17}/></button><button aria-label="보드 보기" aria-pressed={layout==='board'} onClick={()=>setLayout('board')}><WorkIcon name="board" size={17}/></button></div></div>
    <div className="task-manager-toolbar">
      <label className="work-search"><WorkIcon name="search" size={16}/><input type="search" aria-label="업무 검색" placeholder="제목·내용·담당자 검색" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <button className="task-filter-toggle" aria-expanded={filtersOpen} aria-controls={filterPanelId} onClick={()=>setFiltersOpen(!filtersOpen)}>
        필터{activeFilters.length > 0 && <b>{activeFilters.length}</b>}<WorkIcon name="chevronDown" size={13}/>
      </button>
      <span className="task-result-count" role="status">{visible.length}건{narrowed && ` / ${scopeTasks.length}건`}</span>
      <select disabled={filter==='news'} aria-label="업무 정렬" value={filter==='news'?'news':sort} onChange={e=>setSort(e.target.value)}>{filter==='news' && <option value="news">새 소식순</option>}<option value="due">마감 빠른순</option><option value="updated">최근 변경순</option><option value="title">제목순</option></select>
    </div>
    <div className="task-manager-filters" id={filterPanelId} hidden={!filtersOpen}>
      <div className="task-shortcuts" role="group" aria-label="빠른 업무 필터">{shortcuts.map(item => <button key={item.label} aria-pressed={filter === item.scope && deadline === item.due && status === item.state} onClick={() => focus(item.scope, item.due, item.state)}>{item.label} {item.count}건</button>)}</div>
      <select aria-label="업무 상태 필터" value={status} onChange={e=>setStatus(e.target.value)} disabled={filter==='done'}><option value="">모든 상태</option>{Object.entries(workStatusLabels).filter(([key])=>key!=='done' || filter==='requested' || filter==='archived' || filter==='done').map(([key,label])=><option key={key} value={key}>{key==='review' && filter==='requested'?'확인 대기':label}</option>)}</select>
      <select aria-label="업무 마감 필터" value={deadline} onChange={e=>setDeadline(e.target.value as Deadline)} disabled={filter==='done' || filter==='archived'}><option value="">모든 마감</option><option value="today">오늘 마감</option><option value="week">7일 이내</option><option value="overdue">기한 지남</option><option value="none">기한 없음</option></select>
      <select aria-label="업무 부서 필터" value={department} onChange={e=>setDepartment(e.target.value)}><option value="">모든 부서</option>{[...new Set(users.map(u=>u.department).filter(Boolean))].sort().map(d=><option key={d}>{d}</option>)}</select>
      {filter!=='news' && <label className="task-news-toggle"><input type="checkbox" checked={newsOnly} onChange={e=>setNewsOnly(e.target.checked)}/>새 소식만</label>}
    </div>
    {narrowed && <div className="task-active-filters"><span>{activeFilters.join(' · ') || '검색 결과'}</span><button onClick={reset}>필터 초기화</button></div>}
    {!visible.length ? <div className="task-manager-empty"><WorkIcon name="tasks" size={26}/><p>{narrowed?'조건에 맞는 업무가 없습니다':filter==='news'?'새 소식을 모두 확인했습니다':filter==='mine'?'담당 업무가 없습니다':filter==='requested'?'요청한 업무가 없습니다':filter==='done'?'완료한 업무가 없습니다':filter==='archived'?'보관된 업무가 없습니다':'등록된 업무가 없습니다'}</p>{narrowed && <button className="button secondary" onClick={reset}>필터 초기화</button>}</div> : layout==='list' ? (
      <table className="task-manager-table" aria-label="업무 목록" aria-rowcount={visible.length+1}>
        <thead><tr className="task-manager-columns">
          <th scope="col">업무명</th><th scope="col">진행 상황</th><th scope="col">마감</th><th scope="col">{filter === 'archived' ? '보관 관리' : '내 할 일'}</th>
        </tr></thead>
        <WindowedRows kind="table" items={visible} itemKey={taskKey} estimate={68}>{row}</WindowedRows>
      </table>
    ) :
      <div className="task-manager-board">{(Object.keys(workStatusLabels) as WorkStatus[]).map(s => {
        const column = visible.filter(t => visibleStatus(t) === s)
        return <section key={s}>
          <header><StatusBadge status={s}/><span>{column.length}</span></header>
          <WindowedRows kind="board" items={column} itemKey={taskKey} estimate={132}>
            {(t, index, measure) => <article className="task-board-entry" key={t.id} ref={measure} data-index={index}>
              <button className="task-manager-card" onClick={() => onOpen(t.id)} aria-current={selectedId === t.id ? 'true' : undefined}>
                <b>{news.has(t.id) && <i className="task-news-dot" aria-label="읽지 않은 업무 소식"/>}{t.title}</b>
                <small>{assignment(t)}</small>
                {(!!t.pendingCorrections?.length || (t.kind === 'submission' && t.creatorId === userId)) && progress(t)}
                {news.has(t.id) && <span className="task-news-label">{taskNewsLabel(news.get(t.id)!)}</span>}
                <span className={taskOverdue(t,userId) ? 'work-overdue' : ''}>{taskDeadline(t)}{taskOverdue(t,userId) ? ' · 기한 지남' : ''}</span>
              </button>
              {archiveControl(t)}
            </article>}
          </WindowedRows>
        </section>
      })}</div>}
  </section>
}
