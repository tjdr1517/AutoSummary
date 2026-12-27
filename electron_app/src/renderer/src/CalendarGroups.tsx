import { useEffect, useState } from 'react'
import type { CalendarGroup, CalendarRole, SchoolSnapshot } from '../../shared/school'
import { calendarOrigin, groupLabel } from './calendar-sources'
import { confirmAction } from './confirmation'
import { WorkIcon } from './work-icons'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'

export function canDeleteCalendar(group:CalendarGroup,admin:boolean) {
  return !group.source && (group.canDelete ?? (admin && group.muted!==undefined))
}

export function confirmCalendarDeletion(group:CalendarGroup) {
  return confirmAction({
    title:'공유 캘린더를 삭제할까요?', subject:group.name,
    description:'모든 참여자의 목록에서 이 캘린더가 사라집니다. 일정과 알림, 대기 중인 초대도 삭제되며 복구할 수 없습니다.',
    confirmLabel:'캘린더 삭제',destructive:true
  })
}

type Access = {
  ownerId?:string
  invitedIds?:string[]
  locked:boolean; defaultRole:'writer'|'reader'; roles:Record<string,CalendarRole>
  assign:(id:string,role:CalendarRole|'')=>void
}
export function CalendarPeople({people,selected,change,title,access}: {
  access?:Access
  people: SchoolSnapshot['users']; selected: string[]; change: (ids:string[])=>void; title:string
}) {
  const [query,setQuery] = useState('')
  const [only,setOnly] = useState(false)
  const ids = new Set(selected)
  const visible = people.filter(u=>(!only || ids.has(u.id)) &&
    [u.name,u.department,u.username].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return <section className="calendar-people">
    <div className="people-heading"><strong>{title} <b>{people.filter(u=>ids.has(u.id)).length}명</b></strong>
      {!access?.locked && <button type="button" aria-pressed={only} onClick={()=>setOnly(!only)}>선택한 사람만</button>}
    </div>
    <label className="people-find"><WorkIcon name="search" size={17}/>
      <input type="search" aria-label="담당자 검색" placeholder="이름, 부서 또는 아이디 검색" value={query}
        onKeyDown={e=>{if(e.key==='Enter')e.preventDefault()}} onChange={e=>setQuery(e.target.value)}/>
    </label>
    <div className="calendar-writers">
      {visible.map(u=><div className="member-row" key={u.id}>
        <label>
          {!access?.locked && <input type="checkbox" disabled={u.id===access?.ownerId} checked={ids.has(u.id)} onChange={e=>change(e.target.checked ? [...selected,u.id] : selected.filter(id=>id!==u.id))}/>}
          <strong>{u.name}</strong><small>{u.department || '소속 미지정'} · {u.username}</small>
        </label>
        {access?.ownerId===u.id && <span className="calendar-owner-label">캘린더 관리자</span>}
        {access?.invitedIds?.includes(u.id) && ids.has(u.id) && <span className="calendar-invited-label">초대 중</span>}
        {access && u.id!==access.ownerId && ids.has(u.id) && <select aria-label={u.name+' 일정 권한'} value={access.roles[u.id] ?? ''}
          onChange={e=>access.assign(u.id,e.target.value as CalendarRole|'')}>
          <option value="">기본 · {access.defaultRole==='reader'?'조회':'등록'}</option>
          <option value="reader">조회만</option><option value="writer">일정 등록</option><option value="manager">일정 관리</option>
        </select>}
      </div>)}
      {!visible.length && <p>{query.trim()?'검색 결과가 없습니다.':only?'선택한 사람이 없습니다.':'등록된 교직원이 없습니다.'}</p>}
    </div>
  </section>
}

export function CalendarGroups({data, refresh, close, initialId}: {initialId?:string; data: SchoolSnapshot; refresh: SchoolState['refresh']; close: () => void}) {
  const [initial,setInitial] = useState(data.calendar!)
  const admin=data.user.role==='admin'
  const people = data.users.filter(person => person.active && person.role !== 'admin')
  const groups = initial.groups?.filter(g=>g.source!=='archive') ?? []
  const first = initialId!==undefined ? groups.find(g=>g.id===initialId) : groups.find(g=>g.source==='department') ?? groups[0]
  function roster(group?:CalendarGroup) {
    if (!group) return admin ? [] : [data.user.id]
    const ids=new Set([...group.members,...(group.invitedIds ?? [])])
    return people.filter(p=>ids.has(p.id)).map(p=>p.id)
  }
  const [nextOwner,setNextOwner]=useState('')
  const [id,setId] = useState(first?.id ?? '')
  const [name,setName] = useState(first?.name ?? '')
  const [members,setMembers] = useState<string[]>(()=>roster(first))
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [roles,setRoles]=useState<Record<string,CalendarRole>>(first?.roles ?? {})
  const [defaultRole,setDefaultRole]=useState<'reader'|'writer'>(first?.defaultRole ?? 'writer')
  const selected=initial.groups?.find(g=>g.id===id)
  const linked=!!selected?.source
  const ownerId=selected?.ownerId ?? (!admin && !id ? data.user.id : undefined)
  const owner=people.find(u=>u.id===ownerId)
  const candidates=people.filter(p=>p.id!==ownerId && selected?.members.includes(p.id))
  const inviteCount=ownerId ? members.filter(uid=>uid!==ownerId && !selected?.members.includes(uid) && !selected?.invitedIds?.includes(uid)).length : 0
  const changed=selected && (selected.name!==name || defaultRole!==(selected.defaultRole ?? 'writer') ||
    JSON.stringify(roles)!==JSON.stringify(selected.roles ?? {}) || JSON.stringify([...members].sort())!==JSON.stringify(roster(selected).sort()))
  // Refresh an idle roster when invitations are answered. Preserve unsaved membership edits.
  useEffect(()=>{
    const latest=data.calendar
    if (!latest || latest.revision===initial.revision || busy) return
    if (id) {
      const updated=latest.groups?.find(g=>g.id===id && g.source!=='archive')
      if (!updated) { close(); return }
      if (changed) {
        // Even a new event advances the global revision. Keep the draft, but
        // don't advance past a concurrent change to this group's membership or roles.
        if (JSON.stringify(updated)===JSON.stringify(selected)) setInitial(latest)
        return
      }
      setMembers(roster(updated))
      setRoles(updated.roles ?? {})
      setDefaultRole(updated.defaultRole ?? 'writer')
      setName(updated.name)
      setNextOwner(uid=>updated.members.includes(uid) && uid!==updated.ownerId ? uid : '')
    }
    setInitial(latest)
  },[data.calendar,initial.revision,id,changed,busy])
  const kind=selected?.kind ?? 'department'
  const duplicate=!linked && selected?.name!==name.trim() && groups.some(g=>g.name===name.trim() && g.id!==id)
  const access:Access|undefined=initial.groupAccess ? {locked:linked,ownerId,invitedIds:selected?.invitedIds,roles,defaultRole,assign(uid,role){
    const next={...roles}
    if(role)next[uid]=role
    else delete next[uid]
    setRoles(next)
  }} : undefined
  function select(value:string) {
    const group = initial.groups?.find(g=>g.id===value)
    setRoles(group?.roles ?? {}); setDefaultRole(group?.defaultRole ?? 'writer')
    setId(value); setName(group?.name || '')
    setMembers(roster(group))
    setNextOwner('')
    setError('')
  }
  async function transfer() {
    const person=candidates.find(p=>p.id===nextOwner)
    if (!person || busy || changed || !selected) return
    if (!await confirmAction({
      title:'캘린더 관리 권한을 '+(ownerId?'양도':'지정')+'할까요?',
      subject:selected.name+' → '+person.name+' (@'+person.username+')',
      description:ownerId ? '참여자 관리와 캘린더 삭제 권한이 새 관리자에게 넘어갑니다. 이전 관리자는 기본 권한으로 참여합니다.' : '선택한 교직원은 참여자와 일정 권한을 관리하고 캘린더를 삭제할 수 있습니다.',
      confirmLabel:ownerId?'관리 권한 양도':'관리자 지정'
    }))return
    setBusy(true)
    try {
      await window.coolcalendar.school.request('change-calendar',{action:'transfer-group',kind,groupId:id,ownerId:person.id,revision:initial.revision})
      await refresh()
      close()
    } catch(reason){setError(schoolError(reason));setBusy(false)}
  }
  async function deleteCalendar() {
    if (!selected || !canDeleteCalendar(selected,admin) || busy) return
    if (!await confirmCalendarDeletion(selected)) return
    setBusy(true)
    try {
      await window.coolcalendar.school.request('change-calendar',{action:'delete-group',kind,groupId:id,revision:initial.revision})
      await refresh()
      close()
    } catch (reason) { setError(schoolError(reason)); setBusy(false) }
  }
  async function save() {
    if (duplicate || busy || !name.trim() || (!id && !members.length)) return
    setBusy(true)
    try {
      await window.coolcalendar.school.request('change-calendar',{action:!admin && !id?'create-shared':'group',revision:initial.revision,
        groupId:id || undefined,kind,name,members,...(access && {defaultRole,
          roles:Object.fromEntries(Object.entries(roles).filter(([uid])=>members.includes(uid)))})})
      await refresh()
      close()
    } catch (reason) { setError(schoolError(reason)); setBusy(false) }
  }
  return <Modal title={admin || id?'공유 캘린더 관리':'공유 캘린더 만들기'} subtitle={admin?'부서와 겸임은 조직도에서, 학년은 담임·부담임 정보에서 자동으로 반영됩니다.':'초대받은 교직원이 수락하면 일정을 함께 볼 수 있습니다.'} onClose={()=>{if(!busy)close()}}>
    <form className="calendar-admin" onSubmit={e=>{e.preventDefault();void save()}}>
      <div className="calendar-admin-body"><section className="calendar-setup">
      {admin && <label><span>캘린더</span><select className="calendar-select" value={id} disabled={busy} onChange={e=>select(e.target.value)}>
        {(['linked','custom'] as const).map(type=>{
          const choices=groups.filter(g=>!!g.source===(type==='linked'))
          return choices.length>0 && <optgroup key={type} label={type==='linked'?'자동 연동':'직접 생성'}>
            {choices.map(g=><option value={g.id} key={g.id}>{type==='linked'?calendarOrigin(data,g)+' · ':''}{groupLabel(data,g)}</option>)}
          </optgroup>
        })}
        <option value="">＋ 새 공유 캘린더</option>
      </select></label>}
      {linked ? <small>구성원은 {selected?.source==='grade'?'담임·부담임 학년 정보':selected?.source==='cool'?'쿨메신저 조직도':'조직도'}에서 관리합니다. 여기서는 일정 권한을 지정하세요.</small> : <>
        <label><span>공유 캘린더 이름</span><input required maxLength={60} placeholder="예) 축제 준비위원회" value={name} onChange={e=>setName(e.target.value)}/></label>
        {duplicate ? <p className="form-error" role="alert">이미 있는 캘린더입니다. 위 목록에서 선택하세요.</p> :
          <small>{ownerId ? '캘린더 관리자 · '+(owner?.name ?? '사용 중지 계정') : '위원회나 TF처럼 따로 운영하는 모임에 사용하세요. 부서가 바뀌어도 구성원은 유지됩니다.'}</small>}
      </>}
      {access && <><label><span>구성원 기본 권한</span>
        <select value={defaultRole} onChange={e=>setDefaultRole(e.target.value as 'reader'|'writer')}>
          <option value="reader">조회만</option><option value="writer">일정 등록</option>
        </select>
      </label>
      <small>등록 권한으로 자신이 만든 일정을 수정·삭제할 수 있습니다. 일정 관리자는 다른 구성원의 일정도 수정·삭제할 수 있습니다.</small></>}
      {selected && !linked && initial.staffCanCreate!==undefined && <div className="calendar-transfer">
        <label>새 캘린더 관리자
          <select value={nextOwner} aria-label="새 캘린더 관리자" disabled={busy || !!changed || !candidates.length} onChange={e=>setNextOwner(e.target.value)}>
            <option value="">참여자 선택</option>
            {candidates.map(p=><option value={p.id} key={p.id}>{p.name} · @{p.username}</option>)}
          </select>
        </label>
        {changed ? <small>변경 사항을 저장한 후 관리자를 변경하세요.</small> : !candidates.length ? <small>초대를 수락한 참여자가 있어야 합니다.</small> :
          <button className="button secondary" type="button" disabled={busy || !nextOwner} onClick={()=>void transfer()}>{ownerId?'관리 권한 양도':'관리자 지정'}</button>}
      </div>}
      </section>
      <CalendarPeople key={id+kind} people={linked?people.filter(u=>members.includes(u.id)):people} access={access} selected={members} change={setMembers} title={linked?"연동된 구성원":ownerId?"참여자 및 초대":"참여할 교직원"}/>
      </div>
      <footer className="modal-actions">
        {selected && canDeleteCalendar(selected,admin) && <button type="button" className="button secondary delete-calendar" disabled={busy} onClick={()=>void deleteCalendar()}>캘린더 삭제</button>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button secondary" type="button" disabled={busy} onClick={close}>취소</button>
        <button className="button primary" disabled={busy || duplicate || !name.trim() || (id ? !changed : !members.length)}>{linked?'권한 저장':id?(inviteCount?inviteCount+'명 초대 및 저장':'구성원 저장'):inviteCount?'만들고 '+inviteCount+'명 초대':'캘린더 만들기'}</button></footer>
    </form>
  </Modal>
}
