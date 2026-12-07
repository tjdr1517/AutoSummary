import { useRef, useState } from 'react'
import type { SchoolUser } from '../../shared/school'
import { Modal } from './components'
import { byDepartment, comparePeople, departmentOf, matchesPerson } from './school-people'
import { WorkIcon } from './work-icons'
import './channel-editor.css'

type Person = Pick<SchoolUser,'id'|'name'|'username'|'department'|'active'>

export function TaskRecipientPicker({ label, users, selected, fixed, readOnly, onClose, onApply }: {
  label:string; users:SchoolUser[]; selected:string[]; fixed:string[]; readOnly:boolean
  onClose:()=>void; onApply:(ids:string[])=>void
}):React.JSX.Element {
  const [draft,setDraft] = useState(() => new Set(selected))
  const [selectedOnly,setSelectedOnly] = useState(readOnly)
  const [query,setQuery] = useState(''), [department,setDepartment] = useState('')
  const [error,setError] = useState('')
  const searchBox = useRef<HTMLInputElement>(null)
  const locked = new Set(fixed)
  const chosen = new Set([...fixed,...draft])
  const people:Person[] = users.filter(p => p.active || chosen.has(p.id))
  const known = new Set(people.map(p => p.id))
  for (const id of chosen) {
    if (!known.has(id)) people.push({id, name:'기존 대상자', username:id, department:'', active:false})
  }
  people.sort(comparePeople)
  const nameCounts = new Map<string,number>()
  for (const p of people) nameCounts.set(p.name, (nameCounts.get(p.name) || 0)+1)
  const current = selectedOnly ? people.filter(p => chosen.has(p.id)) : people
  const departments = [...new Set(current.map(departmentOf))]
  const words = query.trim().toLocaleLowerCase('ko').split(/\s+/).filter(Boolean)
  const visible = current.filter(p => (!department || departmentOf(p)===department) && matchesPerson(p,words))
  const editable = (p:Person):boolean => !locked.has(p.id) && (p.active || chosen.has(p.id))
  const available = visible.filter(editable)
  const allMarked = available.length>0 && available.every(p => chosen.has(p.id))
  const additional = [...chosen].filter(id => !locked.has(id)).length

  function toggle(people:Person[]):void {
    const remove = people.every(p => chosen.has(p.id))
    const next = new Set(chosen)
    for (const p of people) {
      if (!locked.has(p.id)) {
        if (remove) next.delete(p.id)
        else if (p.active) next.add(p.id)
      }
    }
    if (next.size>300 && next.size>=chosen.size) {setError(`최대 300명까지 선택할 수 있어요. 부서나 이름으로 범위를 줄여 주세요.`);return}
    setDraft(next);setError('')
  }
  function resetFilters():void {setQuery('');setDepartment('')}
  function changeList(only:boolean):void {setSelectedOnly(only);resetFilters();setError('')}
  const filtered=Boolean(words.length || department)
  return <Modal title={readOnly?label+' 확인':label+' 선택'} onClose={onClose}>
    <div className="task-recipient-dialog">
      <section className="ce-people" aria-label={label+' 목록'}>
        {!readOnly && <div className="ce-tabs" role="group" aria-label="목록 보기">
          <button type="button" aria-pressed={!selectedOnly} onClick={()=>changeList(false)}>전체 교직원</button>
          <button type="button" aria-pressed={selectedOnly} onClick={()=>changeList(true)}>선택한 사람 <b>{chosen.size}</b></button>
        </div>}
        <div className="ce-filters">
          <label className="ce-search"><WorkIcon name="search" size={16}/><input ref={searchBox} data-autofocus type="search" aria-label={label+' 검색'} placeholder="이름·부서·아이디 검색" value={query} onChange={e=>setQuery(e.target.value)}/></label>
          <select aria-label={label+' 부서'} value={department} onChange={e=>setDepartment(e.target.value)}><option value="">전체 부서</option>{[...new Set([...departments,...(department?[department]:[])])].map(d=><option key={d}>{d}</option>)}</select>
        </div>
        <div className="task-recipient-summary"><span>{filtered?'검색 결과':selectedOnly?'선택한 사람':'전체 교직원'} {visible.length}명</span>
          {!readOnly && available.length>0 && <button type="button" onClick={()=>toggle(available)}>{allMarked ? '표시된 사람 선택 해제' : filtered ? '검색 결과 전체 선택' : '전체 선택'}</button>}
        </div>
        <div className="ce-list task-recipient-list" key={String(selectedOnly)+department+query}>
          {Array.from(byDepartment(visible),([dept,members])=>{
            const group=members.filter(editable)
            return <section key={dept} aria-label={dept}><header className="ce-group">
              <h4>{dept} <small>{members.length}명</small></h4>
              {!readOnly && group.length>0 && <button type="button" aria-label={dept+' '+group.length+'명 '+(group.every(p=>chosen.has(p.id))?'선택 해제':'선택')} onClick={()=>toggle(group)}>{group.every(p=>chosen.has(p.id))?'선택 해제':words.length?'검색 결과 선택':'부서 전체 선택'}</button>}
            </header>
            {members.map(p=><label className="ce-person" key={p.id}>
              <input type="checkbox" checked={chosen.has(p.id)} disabled={readOnly || locked.has(p.id)} onChange={()=>toggle([p])}/>
              <span>{p.name}</span>{(nameCounts.get(p.name)||0)>1 && <small>@{p.username}</small>}
              {locked.has(p.id)?<small>기존 대상</small>:!p.active&&<small>비활성</small>}
            </label>)}</section>
          })}
          {!visible.length && <div className="ce-empty"><p>{filtered?'일치하는 교직원이 없어요.':selectedOnly?'아직 선택한 사람이 없어요.':'표시할 교직원이 없어요.'}</p>
            {filtered?<button type="button" onClick={()=>{resetFilters();searchBox.current?.focus()}}>검색·필터 초기화</button>:selectedOnly&&!readOnly&&<button type="button" onClick={()=>changeList(false)}>전체 교직원 보기</button>}</div>}
        </div>
      </section>
      {error && <p className="ce-error work-form-error" role="alert">{error}</p>}
      <footer className="ce-footer"><span aria-live="polite">{fixed.length ? `기존 ${fixed.length}명 · 추가 ${additional}명` : `${chosen.size}명 선택`}</span>
        <button type="button" className="button secondary" onClick={onClose}>{readOnly?'닫기':'취소'}</button>
        {!readOnly && <button type="button" className="button primary" onClick={()=>onApply([...chosen])}>선택 완료</button>}
      </footer>
    </div>
  </Modal>
}
