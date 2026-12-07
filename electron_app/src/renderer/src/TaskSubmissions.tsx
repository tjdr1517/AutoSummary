import { TaskDocumentButton } from './TaskDocuments'
import { TaskPanelHeading, TaskSubmissionPanel } from './TaskSubmissionPanel'
import { useId, useState, type ReactNode } from 'react'
import { WorkIcon } from './work-icons'
import type { SchoolTask, WorkStatus, TaskCollection as CollectionData } from '../../shared/school'

import { submissionLabels } from './school-hooks'

export function TaskSubmissions({ task, userId, name, disabled, onStatus, onOpenConversation, collection, collectionError, onDownload, attachments, showOwnStatusOnly = false, initialFilter = 'all' }: {
  attachments?: ReactNode
  task: SchoolTask; userId: string; name: (id: string) => string; disabled: boolean
  onOpenConversation?: (userId: string) => void; showOwnStatusOnly?: boolean; initialFilter?: 'all' | 'review'
  collection?: CollectionData | null; collectionError?: string
  onDownload?: (file: SchoolTask['files'][number]) => void
  onStatus: (status: WorkStatus, memberId: string) => void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<string | null>(null)
  const previewId = useId()
  const creator = task.creatorId === userId
  const members = task.members.filter(m=>m.role==='assignee' && (creator || m.userId===userId))
  const [query,setQuery] = useState(''), [filter,setFilter] = useState<string>(initialFilter)
  const counts = {
    all: members.length,
    open: members.filter(m=>m.status==='todo'||m.status==='doing').length,
    review: members.filter(m=>m.status==='review').length,
    done: members.filter(m=>m.status==='done').length
  }
  const visible = members.filter(m=>name(m.userId).includes(query.trim()) && (filter==='all' || (filter==='open' ? m.status==='todo'||m.status==='doing' : m.status===filter)))
    .sort((a,b)=>Number(b.status==='review')-Number(a.status==='review') || name(a.userId).localeCompare(name(b.userId),'ko'))
  if (creator) {
    const filters = [
      {key: 'all', label: '전체', count: counts.all},
      {key: 'open', label: '미제출', count: task.submissionCheck ? counts.all - counts.done : counts.open},
      ...(!task.submissionCheck ? [{key: 'review', label: '확인 대기', count: counts.review}] : []),
      {key: 'done', label: task.submissionCheck ? '제출 완료' : '확인 완료', count: counts.done}
    ]
    const roster = !task.submissionCheck ? visible : members.filter(member => name(member.userId).includes(query.trim())
      && (filter === 'all' || (member.status === 'done') === (filter === 'done')))
    return <section className="task-submission-section task-check-roster" aria-label={task.submissionCheck ? '제출 확인 현황' : '제출 현황'}>
      <TaskPanelHeading title="제출 현황" icon="people" meta={`대상 ${members.length}명`}/>
      <div className="task-check-toolbar">
        <nav aria-label={task.submissionCheck ? '제출 확인 필터' : '제출 현황 필터'}>{filters.map(item =>
          <button key={item.key} type="button" aria-pressed={filter === item.key} onClick={()=>setFilter(item.key)}>
            {item.label}<span>{item.count}</span>
          </button>
        )}</nav>
        <label className="task-check-search"><WorkIcon name="search" size={15}/>
          <input type="search" aria-label="제출자 검색" placeholder="이름 검색" value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
      </div>
      <ul className="task-submission-list task-check-list">{roster.map(member => {
        const done = member.status === 'done'
        const person = name(member.userId)
        const open = expanded === member.userId
        return <li key={member.userId}><div className="task-check-row">
          <button type="button" className="task-submitter-name" aria-label={`${person} 제출 자료`} aria-expanded={open}
            aria-controls={open ? previewId : undefined} onClick={()=>setExpanded(open ? null : member.userId)}>
            {person}<WorkIcon name="chevronDown" size={14}/>
          </button>
          {task.submissionCheck ? <label className="task-check-state">
            <input type="checkbox" checked={done} disabled={disabled} aria-label={`${person} 제출 완료`}
              onChange={e=>onStatus(e.target.checked ? 'done' : 'todo', member.userId)}/>
            <span>{done ? '제출 완료' : '미제출'}</span>
          </label> : <select className={`task-submission-state work-status ${member.status}`} aria-label={`${person} 제출 상태`}
            value={member.status} disabled={disabled} onChange={e=>onStatus(e.target.value as WorkStatus, member.userId)}>
            {Object.entries(submissionLabels).map(([status,label])=><option key={status} value={status}>{label}</option>)}
          </select>}
          {onOpenConversation && <button type="button" className="task-check-chat" aria-label={`${person} 개별 대화`}
            title={`${person} 개별 대화`} onClick={()=>onOpenConversation(member.userId)}><WorkIcon name="chat" size={16}/>대화</button>}
        </div>{open && <div id={previewId} className="task-member-materials" role="region" aria-label={`${person} 제출 자료`}>
          <MemberMaterials task={task} memberId={member.userId} collection={collection} collectionError={collectionError} onDownload={onDownload}/>
        </div>}</li>
      })}</ul>
      {!roster.length && <p className="task-submission-empty" role="status">{query.trim() ? '이름과 일치하는 대상자가 없습니다.' : filter === 'open' ? '미제출자가 없습니다.' : filter === 'review' ? '확인할 제출이 없습니다' : filter === 'done' ? (task.submissionCheck ? '아직 제출한 사람이 없습니다.' : '확인 완료된 제출이 없습니다.') : '제출 대상자가 없습니다.'}</p>}
    </section>
  }
  if (!members.length && (task.submissionCheck || showOwnStatusOnly)) return <><p className="task-page-empty">이 업무의 제출 대상이 아닙니다.</p>{attachments}</>
  if (task.submissionCheck) {
    const member = members[0]
    const done = member.status === 'done'
    return <TaskSubmissionPanel task={task} status={member.status} requester={name(task.creatorId)}>
      {attachments}
      <div className="task-panel-actions"><button type="button" className={`button ${done ? 'secondary' : 'primary'}`}
        disabled={disabled} onClick={() => onStatus(done ? 'todo' : 'done', member.userId)}>
        {!done && <WorkIcon name="check" size={16}/>}
        {done ? '제출 표시 취소' : '제출 완료'}
      </button></div>
    </TaskSubmissionPanel>
  }
  if(showOwnStatusOnly) {
    const status=members[0]?.status || 'todo'
    return <div className="task-my-submission-status" role="status"><b>{status==='review'?'제출 완료 · 요청자 확인 대기':status==='done'?'요청자 확인 완료':'제출 준비'}</b><span>{status==='review'?'요청자가 확인하면 완료됩니다.':status==='done'?'제출 자료 확인이 끝났습니다.':task.documentName?'양식을 작성하고 제출하기를 눌러 주세요.':task.collectionColumns?.[0]?.answerField?'아래 질문에 답한 뒤 제출하기를 눌러 주세요.':task.collectionColumns?'표에 자료를 입력한 뒤 입력 자료 제출을 눌러 주세요.':'파일과 설명을 확인한 뒤 아래의 제출하기를 눌러 주세요.'}</span></div>
  }
  return <section className="task-submission-section" aria-label="내 제출">
    <div className="task-submission-heading"><h3>내 제출</h3></div>
    <div className="task-submission-list">
      {visible.map(member=><div className="task-submission-person" key={member.userId}>
        <b className="task-submission-name">{name(member.userId)}</b>
        <div className="task-submission-controls">
          {onOpenConversation && <button className="task-person-chat" aria-label={`${name(member.userId)} 개별 대화`} onClick={()=>onOpenConversation(member.userId)}>대화</button>}
          <select className={`task-submission-state work-status ${member.status}`} aria-label={`${name(member.userId)} 제출 상태`} value={member.status} disabled={disabled || member.status==='done'} onChange={e=>onStatus(e.target.value as WorkStatus,member.userId)}>
            {Object.entries(submissionLabels).map(([state,label])=><option key={state} value={state} disabled={state==='done'}>{label}</option>)}
          </select>
        </div>
      </div>)}
      {!visible.length && <p className="task-submission-empty">{query?'검색 결과가 없습니다':filter==='review'?'확인할 제출이 없습니다':'해당하는 대상자가 없습니다'}</p>}
    </div>
  </section>
}

function MemberMaterials({task, memberId, collection, collectionError, onDownload}: {
  task: SchoolTask; memberId: string; collection?: CollectionData | null; collectionError?: string
  onDownload?: (file: SchoolTask['files'][number]) => void
}): React.JSX.Element {
  // Older individual tasks may have participant uploads without a conversation ID.
  const fromMember = (item: {authorId: string; conversationId?: string | null}): boolean =>
    item.authorId === memberId && (item.conversationId === memberId || (!item.conversationId && memberId !== task.creatorId))
  const files = task.files.filter(fromMember)
  const response = collection?.responses.find(item=>item.userId === memberId)
  const columns = collection?.columns ?? task.collectionColumns ?? []
  return <>
    {task.documentName && files.some(f=>f.isDocument) && <TaskDocumentButton taskId={task.id} memberId={memberId} label="제출 문서 보기"/>}
    {task.collectionColumns && !collection && <p role="status">{collectionError || '입력 자료를 불러오는 중…'}</p>}
    {response && response.rows.length > 0 && <div className="task-response-scroll"><table aria-label={columns[0]?.answerField?"제출한 응답":"제출한 입력표"}>
      <thead><tr>{columns.map((column,i)=><th key={i} scope="col">{column.label}</th>)}</tr></thead>
      <tbody>{response.rows.map((row,i)=><tr key={i}>{columns.map((_,j)=><td key={j}>{row[j]}</td>)}</tr>)}</tbody>
    </table></div>}
    {files.length > 0 && <div className="task-member-files">{files.map(file=><button type="button" key={file.id}
      disabled={!onDownload} onClick={()=>onDownload?.(file)} aria-label={`${file.name} 다운로드`}>
      <WorkIcon name="file" size={16}/><span>{file.name}</span><WorkIcon name="download" size={15}/>
    </button>)}</div>}
    {(!task.collectionColumns || collection) && !response?.rows.length && !files.length &&
      <p>{columns[0]?.answerField ? '아직 제출한 응답이 없습니다.' : task.collectionColumns ? '제출된 표나 첨부파일이 없습니다.' : '첨부된 파일이 없습니다.'}</p>}
  </>
}
