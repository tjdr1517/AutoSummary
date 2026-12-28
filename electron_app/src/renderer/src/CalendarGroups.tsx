import { schoolUnits } from './school-units'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CalendarGroup, CalendarRole, SchoolSnapshot } from '../../shared/school'
import { calendarOrigin, calendarPairs, groupLabel } from './calendar-sources'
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
  newInvites?:Set<string>
  locked:boolean; defaultRole:'writer'|'reader'; roles:Record<string,CalendarRole>
  assign:(changes:Record<string,CalendarRole|''>)=>void
}
export function CalendarPeople({people,selected,change,title,access,mode,organization}: {
  organization?:SchoolSnapshot['organization']
  access?:Access; mode?:'create'|'manage'|'transfer'
  people: SchoolSnapshot['users']; selected: string[]; change: (ids:string[])=>void; title:string
}) {
  const [query,setQuery] = useState('')
  const transfer=mode==='transfer'
  const multiple=!access?.locked && !transfer
  const [scope,setScope]=useState('all')
  const [showRoles,setShowRoles]=useState(false)
  const [roleQuery,setRoleQuery]=useState('')
  const previousView=useRef<{scope:string;query:string;scroll:number;name?:string}>({scope:'all',query:'',scroll:0})
  const restoreScroll=useRef<number | null>(null)
  const roleList=useRef<HTMLDivElement>(null)
  const list=useRef<HTMLDivElement>(null)
  const units=useMemo(()=>{
    const groups=schoolUnits(people,organization)
    const grades=new Map<string,Set<string>>()
    for(const {id,profile} of people){
      if(!profile?.grade || !['homeroom','assistant'].includes(profile.assignment))continue
      const name=profile.grade+'학년'
      if(!grades.has(name))grades.set(name,new Set())
      grades.get(name)!.add(id)
    }
    return [groups,grades].map((section,index)=>[...section].sort(([a],[b])=>a.localeCompare(b,'ko',{numeric:true}))
      .map(([name,members])=>({key:index+':'+name,name,members})))
  },[people,organization])
  const ids=new Set(selected)
  const byId=new Map(people.map(u=>[u.id,u]))
  const creator=mode==='create'?access?.ownerId:undefined
  const selectedPeople=selected.filter(id=>id!==creator).flatMap(id=>byId.get(id) ?? []).reverse()
  const count=selectedPeople.length
  const unit=units.flat().find(u=>u.key===scope)
  const only=scope==='selected'
  const active=unit?.key ?? (only?'selected':'all')
  const needle=query.trim().toLowerCase()
  const matchingGroups=needle && active==='all' ? units.flat().filter(u=>u.name.toLowerCase().includes(needle)) : []
  const visible=people.filter(u=>(!only || (ids.has(u.id) && u.id!==creator)) &&
    (!unit || unit.members.has(u.id)) && (!needle ||
      [u.name,u.department,u.username].join(' ').toLowerCase().includes(needle) ||
      matchingGroups.some(group=>group.members.has(u.id))))
  function selection(members:Iterable<string>) {
    const eligible=[...members].filter(id=>id!==access?.ownerId)
    const missing=eligible.filter(id=>!ids.has(id))
    return {eligible,missing,full:missing.length===0}
  }
  const results=selection(visible.map(u=>u.id))
  function toggleGroup(target:ReturnType<typeof selection>) {
    const remove=new Set(target.eligible)
    change(target.full ? selected.filter(id=>!remove.has(id)) : [...selected,...target.missing])
  }
  const roleNeedle=roleQuery.trim().toLowerCase()
  const rolePeople=access?.locked && unit ? selectedPeople.filter(u=>unit.members.has(u.id)) : selectedPeople
  const matches=roleNeedle ? rolePeople.filter(u=>[u.name,u.department,u.username].join(' ').toLowerCase().includes(roleNeedle)) : rolePeople
  const targets=matches.filter(u=>u.id!==access?.ownerId).map(u=>u.id)
  function assignGroup(role:CalendarRole|'',recipients:string[]) {
    if(access && recipients.length)access.assign(Object.fromEntries(recipients.map(id=>[id,role])))
  }
  const selectedLabel=creator?'초대 대상':mode==='manage'?'참여자':'선택한 사람'
  const allLabel=multiple?'전체 교직원':title
  const heading=unit?.name ?? (only?selectedLabel:allLabel)
  const includesCreator=creator && visible.some(person=>person.id===creator)
  useLayoutEffect(()=>{
    list.current?.scrollTo(0,restoreScroll.current ?? 0)
    restoreScroll.current=null
  },[needle,active])
  useLayoutEffect(()=>{roleList.current?.scrollTo(0,0)},[roleNeedle,selectedPeople[0]?.id])
  function browse(key:string) {
    setShowRoles(false)
    if(access?.locked)setRoleQuery('')
    if(key==='selected' && !only)previousView.current={scope:active,query,scroll:list.current?.scrollTop ?? 0,name:heading}
    setScope(key)
    setQuery('')
  }
  function returnToDirectory() {
    const previous=previousView.current
    restoreScroll.current=previous.scroll
    setScope(previous.scope)
    setQuery(previous.query)
  }
  function navigation(key:string,name:string,total:number,icon?:string) {
    return <button key={key} type="button" aria-pressed={active===key} data-unit={key} onClick={()=>browse(key)}>
      {icon && <WorkIcon name={icon} size={16}/>}<span>{name}</span><b>{total}</b>
    </button>
  }
  function unitRow(group:(typeof units)[number][number]) {
    const {key,name,members}=group
    if(!multiple)return navigation(key,name,members.size)
    const target=selection(members)
    const total=creator && members.has(creator)?members.size-1:members.size
    const picked=total-target.missing.length
    const action=target.full?'전체 해제':'전체 선택'
    return <div key={key} className="unit-row" data-picked={picked>0} data-full={target.full} data-active={active===key}>
      <button type="button" data-unit={key} aria-pressed={active===key} onClick={()=>browse(key)}>
        <span>{name}</span>
        {total>0 && <small>{picked ? picked+' / '+total+'명 선택' : total+'명'}</small>}
      </button>
      {target.eligible.length>0 ?
        <button type="button" className="unit-bulk" aria-label={name+' '+action}
          onClick={()=>{toggleGroup(target);browse(key)}}>{action}</button> :
        <small>관리자만</small>}
    </div>
  }
  function rolePicker(u:SchoolSnapshot['users'][number]) {
    if(!access || u.id===access.ownerId)return null
    if(u.role==='admin')return <em>학교 관리자</em>
    const role=access.roles[u.id] ?? ''
    return <select className="picked-role" data-role={role || access.defaultRole}
      aria-label={u.name+' 일정 권한'} value={role}
      onChange={e=>assignGroup(e.target.value as CalendarRole|'',[u.id])}>
      <option value="">기본 · {access.defaultRole==='reader'?'조회':'등록'}</option>
      <option value="reader">조회만</option><option value="writer">일정 등록</option><option value="manager">일정 관리</option>
    </select>
  }
  function removePerson(u:SchoolSnapshot['users'][number]) {
    change(selected.filter(id=>id!==u.id))
  }
  function renderPerson(u:SchoolSnapshot['users'][number]) {
    const picked=ids.has(u.id)
    const owner=access?.ownerId===u.id
    const fixed=access?.locked || owner
    const identity=<span className="member-identity">
      <strong>{u.name}</strong><small>{unit?.name===u.department ? u.username : (u.department || '소속 미지정')+' · '+u.username}</small>
    </span>
    const remove=()=>removePerson(u)
    return <div className="member-row" data-picked={picked && !only && !access?.locked && !owner} key={u.id}>
      {fixed || only ? identity : <button type="button" className="pick-person" aria-pressed={picked}
        title={transfer?'관리자 선택':picked?'선택 해제':'추가'}
        aria-label={u.name+' ('+u.username+') '+(transfer?'관리자 선택':picked?'선택 해제':'추가')}
        onClick={()=>picked && !transfer?remove():change(transfer?[u.id]:[...selected,u.id])}>
        {identity}
        <span className="pick-mark" aria-hidden="true"><WorkIcon name={picked?"check":"plus"} size={17}/>{picked && <span>선택됨</span>}</span>
      </button>}
      {owner && <span className="calendar-owner-label">{creator?'나 · 관리자':'관리자'}</span>}
      {only && !fixed && <button type="button" className="remove-picked" title="선택 해제" aria-label={u.name+' 선택 해제'} onClick={remove}><WorkIcon name="close" size={16}/></button>}
    </div>
  }
  return <section className="calendar-people directory-picker" data-mode={mode}>
    <div className="calendar-directory-layout" data-roles={!!access} data-review={showRoles} data-locked={access?.locked}>
      <nav className="unit-list" aria-label="조직도">
        <h2>조직도</h2>
        {multiple && !access && navigation('selected',selectedLabel,count,'check')}
        {navigation('all',allLabel,people.length,'people')}
        {units.map((section,i)=>section.length>0 && <section key={i}>
          <h3>{i?'학년':'부서 및 그룹'}</h3>
          {section.map(unitRow)}
        </section>)}
      </nav>
      {!access?.locked && <section className="unit-members" aria-label={heading}>
        <div className="unit-heading">
          <strong>{heading} <b aria-live="polite">{includesCreator?'초대 가능 '+results.eligible.length:visible.length}명</b></strong>
          {only && <button type="button" className="back-directory" onClick={returnToDirectory}>
            {previousView.current.name?<><WorkIcon name="chevronLeft" size={15}/>{previousView.current.name} 보기</>:<><WorkIcon name="plus" size={15}/>교직원 추가</>}
          </button>}
          {multiple && !only && (!unit || needle) && results.eligible.length>0 && <button type="button" className="add-results"
            onClick={()=>toggleGroup(results)}>
            {needle ? results.full?'검색 결과 전체 해제':'검색 결과 전체 선택' :
              results.full?'전체 해제':'전체 선택'}
          </button>}
        </div>
        <div className="unit-search">
          <label className="people-find"><WorkIcon name="search" size={17}/>
            <input type="search" aria-label={heading+' 검색'} placeholder={active==='all'?'이름, 아이디, 조직 검색':heading+'에서 검색'} value={query}
              data-handles-escape={query?'true':undefined}
              onKeyDown={e=>{
                if(e.nativeEvent.isComposing)return
                if(e.key==='Enter')e.preventDefault()
                if(e.key==='Escape' && query){e.preventDefault();e.stopPropagation();setQuery('')}
              }} onChange={e=>setQuery(e.target.value)}/>
          </label>
        </div>
        <div className="calendar-writers" data-full={results.full && results.eligible.length>1} ref={list}>
          {visible.map(renderPerson)}
          {!visible.length && <p role="status">{needle?'검색 결과가 없습니다.':transfer?'변경할 수 있는 참여자가 없습니다.':only?'선택한 사람이 없습니다.':'등록된 교직원이 없습니다.'}
            {needle && (unit || only) && multiple && <button type="button" className="search-everyone" onClick={()=>setScope('all')}>전체 교직원에서 검색</button>}
          </p>}
        </div>
      </section>}
      {access && !access.locked && <button className="roles-switch" type="button" onClick={()=>setShowRoles(!showRoles)}>
        <WorkIcon name={showRoles?'chevronLeft':'people'} size={16}/>
        {showRoles?'사람 선택':selectedLabel+' '+count+'명 · 권한 관리'}
        {!showRoles && <WorkIcon name="chevronRight" size={16}/>}
      </button>}
      {(access || (multiple && !only)) && <aside className="picked-people" aria-label={access?'권한 관리':selectedLabel}>
        {access ? <>
          <header className="permissions-head">
            <strong>{access.locked?heading:selectedLabel} <b aria-live="polite">{rolePeople.length}명</b></strong>
            {targets.length>1 && !(access.locked && unit) && <select className="role-batch" aria-label={(roleNeedle?'검색 결과 ':'')+targets.length+'명 권한 일괄 변경'} value="pick"
              onChange={e=>assignGroup(e.target.value as CalendarRole|'',targets)}>
              <option disabled value="pick">{targets.length}명 권한 변경</option>
              <option value="">기본 권한 적용</option>
              <option value="reader">조회만</option>
              <option value="writer">일정 등록</option>
              <option value="manager">일정 관리</option>
            </select>}
          </header>
          <label className="people-find role-search"><WorkIcon name="search" size={17}/>
            <input type="search" placeholder={selectedLabel+' 검색'} aria-label={selectedLabel+' 권한 검색'} value={roleQuery}
              data-handles-escape={roleQuery?'true':undefined} onChange={e=>setRoleQuery(e.target.value)}
              onKeyDown={e=>{
                if(e.nativeEvent.isComposing)return
                if(e.key==='Enter')e.preventDefault()
                if(e.key==='Escape' && roleQuery){e.preventDefault();e.stopPropagation();setRoleQuery('')}
              }}/>
          </label>
        </> : <button type="button" className="review-picked" onClick={()=>browse('selected')}>
          {selectedLabel} <b aria-live="polite">{count}명</b>
          <span>명단 보기<WorkIcon name="chevronRight" size={14}/></span>
        </button>}
        <div ref={roleList}>
          {!matches.length && <p>{roleNeedle?'검색 결과가 없습니다.':creator?'초대 대상 없음':'선택한 사람이 없습니다.'}</p>}
          {matches.map(u=><div className="picked-row" key={u.id} title={u.name+' · '+u.department+' · '+u.username}>
            <span>{u.name}
              {access?.invitedIds?.includes(u.id) && <span className="calendar-invited-label">초대 중</span>}
              {mode==='manage' && access?.newInvites?.has(u.id) && <span className="calendar-invited-label">초대 예정</span>}
              <small>{u.department || '소속 미지정'} · {u.username}</small>
            </span>
            {rolePicker(u)}
            {u.id===access?.ownerId?<em>관리자</em>:!access?.locked && <button type="button" className="remove-picked" title="선택 해제"
              aria-label={u.name+' 선택 해제'} onClick={()=>removePerson(u)}>
              <WorkIcon name="close" size={16}/>
            </button>}
          </div>)}
        </div>
      </aside>}
    </div>
  </section>
}

export function CalendarGroups({data, refresh, close, initialId, allCalendars=false}: {initialId?:string; allCalendars?:boolean; data: SchoolSnapshot; refresh: SchoolState['refresh']; close: () => void}) {
  const [initial,setInitial] = useState(data.calendar!)
  const admin=data.user.role==='admin'
  const people = data.users.filter(person => person.active && (admin || person.role !== 'admin')).sort((a,b)=>a.name.localeCompare(b.name,'ko') || a.username.localeCompare(b.username))
  const pairs = useMemo(()=>calendarPairs(initial.groups),[initial.groups])
  const groups = initial.groups?.filter(g=>(allCalendars || g.source!=='archive') && pairs.get(g.id)?.cool.id!==g.id) ?? []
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
  const pair=pairs.get(id)
  const archived=selected?.source==='archive'
  const [showEvents,setShowEvents]=useState(false)
  const viewingEvents=allCalendars && !!selected && (archived || showEvents)
  const events=useMemo(()=>allCalendars && id ? initial.events.filter(e=>e.groupId===id || (pair && (e.groupId===pair.cool.id || e.groupId===pair.department.id)))
    .sort((a,b)=>b.date.localeCompare(a.date) || a.timeText.localeCompare(b.timeText)) : [],[initial,id,allCalendars,pair])
  const linked=!!selected?.source
  const ownerId=selected?.ownerId ?? (!admin && !id ? data.user.id : undefined)
  const [transferring,setTransferring]=useState(false)
  const candidates=people.filter(p=>p.role!=='admin' && p.id!==ownerId && selected?.members.includes(p.id))
  const newInvites=new Set(ownerId ? members.filter(uid=>uid!==ownerId && !selected?.members.includes(uid) && !selected?.invitedIds?.includes(uid)) : [])
  const inviteCount=newInvites.size
  const originalMembers=new Set(roster(selected))
  const changed=(selected?.name ?? '')!==name || defaultRole!==(selected?.defaultRole ?? 'writer') ||
    members.length!==originalMembers.size || members.some(uid=>!originalMembers.has(uid) || roles[uid]!==selected?.roles?.[uid])
  // Refresh an idle roster when invitations are answered. Preserve unsaved membership edits.
  useEffect(()=>{
    const latest=data.calendar
    if (!latest || latest.revision===initial.revision || busy) return
    if (id) {
      const updated=latest.groups?.find(g=>g.id===id && (allCalendars || g.source!=='archive'))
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
  const access:Access|undefined=initial.groupAccess ? {locked:linked,ownerId,invitedIds:selected?.invitedIds,newInvites,roles,defaultRole,assign(changes){
    setRoles(previous=>{
      const next={...previous}
      const included=new Set(members)
      for(const [uid,role] of Object.entries(changes)){
        if(uid===ownerId || !included.has(uid))continue
        if(role)next[uid]=role
        else delete next[uid]
      }
      return next
    })
  }} : undefined
  function confirmDiscard() {
    return confirmAction({title:'변경 사항을 버릴까요?',subject:name.trim() || selected?.name,
      confirmLabel:'버리기',cancelLabel:'계속 편집',destructive:true})
  }
  async function requestClose() {
    if(busy)return
    if(transferring){setTransferring(false);setNextOwner('');setError('');return}
    if(!changed || await confirmDiscard())close()
  }
  async function select(value:string) {
    if(busy || id===value || (changed && !await confirmDiscard()))return
    const group = initial.groups?.find(g=>g.id===value)
    setRoles(group?.roles ?? {}); setDefaultRole(group?.defaultRole ?? 'writer')
    setId(value); setName(group?.name || '')
    if (!group) setShowEvents(false)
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
  const transferLabel=ownerId?'관리자 변경':'관리자 지정'
  return <Modal headerActions={<span className="shared-calendar-icon"><WorkIcon name={id?'people':'calendar'} size={18}/></span>}
    title={transferring?transferLabel:allCalendars?'전체 캘린더 관리':id?'참여자 및 권한 관리':'공유 캘린더 만들기'} onClose={()=>void requestClose()}>
    <form className="calendar-admin shared-editor" onSubmit={e=>{e.preventDefault();if(transferring)void transfer();else void save()}}>
      <div className="calendar-admin-body" inert={busy}>
      {transferring ? <CalendarPeople organization={data.organization} mode="transfer" key="transfer" people={candidates} selected={nextOwner?[nextOwner]:[]} change={ids=>setNextOwner(ids[0])} title="참여자"/> : <>
      <section className="calendar-setup">
      {admin && <label><span>캘린더</span><select className="calendar-select" value={pair?.department.id ?? id} disabled={busy} onChange={e=>void select(e.target.value)}>
        {(['linked','custom','archive'] as const).map(type=>{
          const choices=groups.filter(g=>type==='archive'?g.source==='archive':g.source!=='archive' && !!g.source===(type==='linked'))
          return choices.length>0 && <optgroup key={type} label={type==='linked'?'자동 연동':type==='archive'?'보관':'직접 생성'}>
            {choices.map(g=><option value={g.id} key={g.id}>{type==='linked'?calendarOrigin(data,g)+' · ':''}{groupLabel(data,g)}</option>)}
          </optgroup>
        })}
        <option value="">＋ 새 공유 캘린더</option>
      </select></label>}
      {admin && pair && !viewingEvents && <label><span>권한 대상</span>
        <select value={id} disabled={busy} onChange={e=>void select(e.target.value)}>
          <option value={pair.department.id}>부서 구성원</option>
          <option value={pair.cool.id}>쿨메신저 구성원</option>
        </select>
      </label>}
      {!linked && <label><span>캘린더 이름</span><input required maxLength={60} placeholder="예) 축제 준비위원회" value={name} onChange={e=>setName(e.target.value)}/>
        {duplicate && <span className="form-error" role="alert">이미 사용 중인 이름입니다.</span>}
      </label>}
      {access && !archived && <label><span>기본 권한</span>
        <select value={defaultRole} onChange={e=>setDefaultRole(e.target.value as 'reader'|'writer')}>
          <option value="reader">조회만</option><option value="writer">일정 등록</option>
        </select>
      </label>}
      {allCalendars && selected && !archived && <button type="button" className="button secondary managed-view-toggle"
        aria-pressed={showEvents} onClick={()=>setShowEvents(!showEvents)}>
        <WorkIcon name={showEvents?'people':'calendar'} size={16}/>{showEvents?'참여자 및 권한':'일정 보기 ('+events.length+')'}
      </button>}
      </section>
      {viewingEvents ? <section key={id} className="managed-calendar-events">
        <strong>{selected.name} · {archived?'보관된 일정':'등록된 일정'} {events.length}건</strong>
        {!events.length && <p>등록된 일정이 없습니다.</p>}
        {events.map(event=><details key={event.id}>
          <summary><small>{event.date} · {event.allDay?'종일':event.timeText}</small> {event.title}</summary>
          {(event.endDate || event.endTimeText) && <small>종료 {event.allDay && event.endDate ? new Date(Date.parse(event.endDate)-86400000).toISOString().slice(0,10) : event.endDate || event.date} {event.endTimeText}</small>}
          <p>{event.description || '상세 설명이 없습니다.'}</p>
        </details>)}
      </section> :
        <CalendarPeople organization={data.organization} key={id+kind} mode={id?'manage':'create'} people={linked?people.filter(u=>members.includes(u.id)):ownerId?people.filter(u=>u.role!=='admin'):people} access={access} selected={members} change={setMembers} title="연동된 참여자"/>}
      </>}
      </div>
      <footer className="modal-actions">
        {!transferring && <div className="calendar-other-actions">
          {selected && !linked && initial.staffCanCreate!==undefined && <button type="button" className="button secondary calendar-transfer" disabled={busy || !!changed} title={changed?'변경 사항을 먼저 저장하세요':undefined} onClick={()=>{setError('');setTransferring(true)}}>{transferLabel}</button>}
          {selected && canDeleteCalendar(selected,admin) && <button type="button" className="button secondary delete-calendar" disabled={busy} onClick={()=>void deleteCalendar()}>캘린더 삭제</button>}
        </div>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button secondary" type="button" disabled={busy} onClick={()=>void requestClose()}>{transferring?'돌아가기':'취소'}</button>
        {transferring ? <button className="button primary" disabled={busy || !nextOwner}>{transferLabel}</button> : <button className="button primary" disabled={busy || duplicate || !name.trim() || (id ? !changed : !members.length)}>{linked?'권한 저장':id?(inviteCount?inviteCount+'명 초대 및 저장':'구성원 저장'):inviteCount?'만들고 '+inviteCount+'명 초대':'캘린더 만들기'}</button>}</footer>
    </form>
  </Modal>
}
