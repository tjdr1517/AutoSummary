import { groupTaskNews, taskNewsLabel } from '../../shared/task-notifications'
import { useState } from 'react'
import type { SchoolChannel, SchoolTask, WorkStatus, TaskNotification } from '../../shared/school'
import { StatusBadge } from './SchoolWorkspace'
import { taskDeadline, taskOverdue, workStatusLabels } from './school-hooks'
import { WorkIcon } from './work-icons'

export function ChannelTasks({ channel, tasks, notifications, userId, name, online, onCreate, onOpen, onStatus }: {
  notifications: TaskNotification[]; channel: SchoolChannel; tasks: SchoolTask[]; userId: string; name: (id: string) => string; online: boolean
  onStatus?: (task:SchoolTask,status:WorkStatus)=>void; onCreate: () => void; onOpen: (id: string) => void
}): React.JSX.Element {
  const news=groupTaskNews(notifications)
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('open')
  const visible = tasks.filter(task => (filter === 'all' || (filter === 'done' ? task.status === 'done' : task.status !== 'done')) && `${task.title} ${task.members.map(member => name(member.userId)).join(' ')}`.toLocaleLowerCase('ko').includes(query.trim().toLocaleLowerCase('ko')))
    .sort((a,b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || b.updatedAt.localeCompare(a.updatedAt))
  return <div className="hub-page channel-task-page"><div className="hub-page-title"><div><span className="eyebrow">대화에서 실행까지</span><h1>{channel.name} 업무</h1><p>이 채널에 공유한 업무의 담당자와 기한, 진행 상황을 함께 확인하세요.</p></div><button className="button primary" disabled={!online || channel.archived} onClick={onCreate}><WorkIcon name="plus" size={17} />채널 업무 등록</button></div>
    <div className="channel-task-summary"><span><b>{tasks.filter(task => task.status !== 'done').length}</b> 진행할 업무</span><span><b>{tasks.filter(task => task.status === 'done').length}</b> 완료</span><span className={tasks.some(task => taskOverdue(task,userId)) ? 'work-overdue' : ''}><b>{tasks.filter(task => taskOverdue(task,userId)).length}</b> 기한 지남</span></div>
    <div className="hub-task-toolbar"><label className="work-search"><WorkIcon name="search" size={17} /><input aria-label="채널 업무 검색" placeholder="업무 제목 또는 담당자 검색" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="채널 업무 상태 필터" value={filter} onChange={event => setFilter(event.target.value)}><option value="open">진행할 업무</option><option value="done">완료한 업무</option><option value="all">모든 업무</option></select></div>
    {visible.length ? <div className="channel-task-table"><div className="channel-task-columns" aria-hidden="true"><span>업무</span><span>담당자</span><span>마감</span><span>상태</span></div>{visible.map(task => <div key={task.id} className="channel-task-row"><button className="channel-task-title" onClick={() => onOpen(task.id)}><b>{news.has(task.id) && <i className="task-news-dot" aria-label="읽지 않은 업무 소식"/>}{task.title}</b>{news.has(task.id) ? <small className="task-news-label">{taskNewsLabel(news.get(task.id)!)}</small> : (task.commentCount ?? task.comments.length)>0 && <small>답글 {(task.commentCount ?? task.comments.length)}</small>}</button><span className="channel-task-assignee"><WorkIcon name="people" size={15} />{name(task.members.find(member => member.role === 'assignee')?.userId || '')}</span><span className={`channel-task-due ${taskOverdue(task,userId) ? 'work-overdue' : ''}`}>{taskDeadline(task)}{taskOverdue(task,userId) && <small className="task-late-label">기한 지남</small>}</span>{onStatus && (task.creatorId===userId || task.members.some(m=>m.userId===userId&&m.role==='assignee')) ? <select aria-label={task.title+' 진행 상태'} value={task.status} disabled={!online} onChange={e=>onStatus(task,e.target.value as WorkStatus)}>{(Object.keys(workStatusLabels) as WorkStatus[]).map(s=><option key={s} value={s} disabled={task.creatorId!==userId && task.approvalRequired!==false && (s==='done'||task.status==='done')}>{workStatusLabels[s]}</option>)}</select> : <StatusBadge status={task.status} />}</div>)}</div> : <div className="hub-quiet"><span className="hub-quiet-icon"><WorkIcon name="tasks" size={28} /></span><h3>{query || filter !== 'open' ? '조건에 맞는 업무가 없습니다' : '함께할 업무를 등록해 보세요'}</h3><p>대화의 ‘업무로 등록’에서 이 채널에 공유하거나 새 업무를 만들 수 있습니다.</p></div>}
    <p className="work-scope-note"><WorkIcon name="people" size={13} />채널 참여자는 업무와 댓글·첨부를 볼 수 있습니다. 상태 변경은 담당자와 등록자가 처리합니다.</p>
  </div>
}
