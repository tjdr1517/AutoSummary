import { useState } from 'react'
import type { SchoolTask, TaskNotification } from '../../shared/school'
import { workStatusLabels } from './school-hooks'
import { WorkIcon } from './work-icons'

export function TaskConversationPeople({members,name,notifications,selected,disabled,onSelect}: {
  members: SchoolTask['members']; name: (id: string)=>string; notifications: TaskNotification[]
  selected: string; disabled: boolean; onSelect: (id: string)=>void
}): React.JSX.Element {
  const [query,setQuery]=useState('')
  const visible=members.filter(m=>name(m.userId).includes(query.trim())).sort((a,b)=>name(a.userId).localeCompare(name(b.userId),'ko'))
  return <nav className="task-conversation-people" aria-label="개별 대화 상대">
    <header><h3>제출자 <span>{members.length}</span></h3><label><WorkIcon name="search" size={15}/><input type="search" aria-label="대화할 제출자 검색" placeholder="이름 검색" value={query} onChange={e=>setQuery(e.target.value)}/></label></header>
    <div>{visible.map(m=>{
      const count=notifications.filter(n=>n.conversationId===m.userId).length
      return <button key={m.userId} disabled={disabled} aria-current={selected===m.userId?'true':undefined} aria-label={`${name(m.userId)} 개별 대화${count?` · 새 소식 ${count}`:''}`} onClick={()=>onSelect(m.userId)}><i aria-hidden="true">{name(m.userId).slice(0,1)}</i><span><b>{name(m.userId)}</b><small>{workStatusLabels[m.status]}</small></span>{count>0 && <em>{count}</em>}</button>
    })}{!visible.length && <p className="task-page-empty">검색 결과가 없습니다</p>}</div>
  </nav>
}
