import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { calendarLabels, calendarOrigin, calendarPairs, calendarSections, groupLabel, type CalendarSource } from './calendar-sources'
import type { CalendarGroup, SchoolSnapshot } from '../../shared/school'
import { schoolError, type SchoolState } from './school-hooks'
import { CalendarInvitations } from './CalendarAlerts'
import { CalendarGroups, canDeleteCalendar, confirmCalendarDeletion } from './CalendarGroups'
import { Modal } from './components'
import { confirmAction } from './confirmation'
import { WorkIcon } from './work-icons'
import './calendar-list.css'

const palette = ['#3573d8','#d43f55','#09846d','#c66a09','#8854ce','#1286a9','#b14b91','#528035','#525cc7','#91603d','#58718a','#bc4831']
const colors = ['파랑','빨강','초록','주황','보라','청록','자주','연두','남색','갈색','회청색','다홍']
const defaults = {personal:0, official:1, staff:2, task:3, grade:4, department:5}
type Item = {id:string;kind:CalendarSource;name:string;info?:string;tag?:string;fallback:number}
type Preference = {hidden?:boolean;color?:number}
type Settings = {items:Record<string,Preference>;folded:string[];pinned?:boolean}
function read(key:string):Settings {
  try {
    const data=JSON.parse(localStorage.getItem(key) || 'null')
    if(data?.items && Array.isArray(data.folded)){
      data.folded=data.folded.map((title:string)=>title==='학교'?'학교 캘린더':title)
      return data
    }
  } catch { /* Recover from invalid local data. */ }
  return {items:{},folded:[]}
}
export function useCalendarList(school:SchoolState,active:boolean) {
  const {data}=school
  const storage='calendar.list.'+JSON.stringify([school.connection?.serverUrl,data?.user.id])
  const [state,setState]=useState(()=>({storage,value:read(storage)}))
  const [revealed,setRevealed]=useState<string[]>([])
  const [host,setHost]=useState<HTMLDivElement|null>(null)
  const [compact,setCompact]=useState(true)
  const [drawer,setDrawer]=useState(false)
  if(state.storage!==storage){
    setState({storage,value:read(storage)})
    setRevealed([])
  }
  const settings=state.value
  function update(change:Partial<Settings>) {
    const value={...settings,...change}
    localStorage.setItem(storage,JSON.stringify(value))
    setState({storage,value})
  }
  useEffect(()=>{
    if(!host)return
    const observer=new ResizeObserver(([{contentRect}])=>{
      if(contentRect.width)setCompact(contentRect.width<1165)
    })
    observer.observe(host)
    return ()=>observer.disconnect()
  },[host])
  useEffect(()=>{setDrawer(false)},[active,compact])
  useEffect(()=>{
    if(!drawer || !host)return
    host.querySelector<HTMLButtonElement>('.calendar-filters header button:last-child')?.focus({preventScroll:true})
    function dismiss(e:PointerEvent){
      if(!(e.target as Element).closest('.calendar-filters,.calendar-list-trigger,.modal-backdrop'))setDrawer(false)
    }
    function esc(e:KeyboardEvent){
      if(e.key==='Escape' && !document.querySelector('.modal-backdrop')){
        setDrawer(false)
        host?.querySelector<HTMLButtonElement>('.calendar-list-trigger')?.focus()
      }
    }
    document.addEventListener('pointerdown',dismiss,true)
    document.addEventListener('keydown',esc)
    return ()=>{document.removeEventListener('pointerdown',dismiss,true);document.removeEventListener('keydown',esc)}
  },[drawer,host])
  const sections=useMemo(()=>{
    function basic(kind:CalendarSource):Item {
      return {kind,id:kind,name:calendarLabels[kind],fallback:defaults[kind]}
    }
    const linked = data ? calendarSections(data).map(({title,groups})=>({
      title, rows:groups.map((g,i):Item=>{
        const origin=calendarOrigin(data,g)
        const access=g.ownerId===data.user.id?'캘린더 관리자':g.source==='archive'||g.role==='reader'?'조회만':g.role==='manager'?'일정 관리':'일정 등록'
        return {id:g.id,kind:g.kind,name:groupLabel(data,g),info:origin+' · '+access,
          tag:g.ownerId===data.user.id?'관리자':origin==='겸임'||origin==='겸임 그룹'?'겸임':undefined,fallback:4+i%8}
      })
    })) : []
    return [
      {title:'내 캘린더',rows:[basic('personal'),basic('task')]},
      {title:'학교 캘린더',rows:data?.calendar?[basic('official'),basic('staff')]:[]},
      ...linked
    ].filter(s=>s.rows.length)
  },[data?.calendar?.groups,!!data?.calendar,data?.user.department,data?.user.role])
  const rows=useMemo(()=>sections.flatMap(s=>s.rows),[sections])
  const pairs=useMemo(()=>calendarPairs(data?.calendar?.groups),[data?.calendar?.groups])
  // Keep assigned colors stable across department renames and roster reordering.
  useEffect(()=>{
    const items={...settings.items}
    let changed=false
    const used=new Set(rows.map(r=>items[r.id]?.color ?? (r.id===r.kind?r.fallback:undefined)))
    for(const r of rows){
      if(r.id===r.kind || items[r.id]?.color!==undefined)continue
      const free=palette.findIndex((_,i)=>i>=4 && !used.has(i))
      const color=free<0?r.fallback:free
      items[r.id]={...items[r.id],color}
      used.add(color)
      changed=true
    }
    if(changed)update({items})
  },[rows,settings.items])
  const hidden=useMemo(()=>new Set(rows.filter(r=>!revealed.includes(r.id) && (settings.items[r.id]?.hidden ??
    (r.id===r.kind && localStorage.getItem('calendar.hidden.'+r.kind)==='true'))).flatMap(r=>{
      const pair=pairs.get(r.id)
      return pair?[r.id,pair.cool.id]:[r.id]
    })),[rows,settings,revealed,pairs])
  function show(ids:string[],visible:boolean,only?:string){
    const items={...settings.items}
    for(const id of ids)items[id]={...items[id],hidden:only?id!==only:!visible}
    setRevealed(prev=>prev.filter(id=>!ids.includes(id)))
    update({items})
  }
  function color(item:Item){
    const choice=settings.items[item.id]?.color
    return typeof choice==='number' && Number.isInteger(choice) && palette[choice]?choice:item.fallback
  }
  const css=useMemo(()=>rows.map(r=>{
    const selector=r.id===r.kind?'[data-calendar="'+r.kind+'"]':'[data-group="'+CSS.escape(r.id)+'"]'
    const pair=pairs.get(r.id)
    const extra=pair?', [data-group="'+CSS.escape(pair.cool.id)+'"][data-calendar]':''
    return selector+'[data-calendar]'+extra+'{--calendar-color:'+palette[color(r)]+'}'
  }).join('\n'),[rows,settings.items,pairs])
  const open=compact?drawer:settings.pinned!==false
  const toggle=()=>compact?setDrawer(!drawer):update({pinned:!open})
  return {data,refresh:school.refresh,sections,pairs,settings,update,show,color,hidden,open,toggle,css,setHost,compact,online:school.online,school:!!data,calendar:!!data?.calendar,
    reveal:(id:string)=>{if(hidden.has(id))setRevealed(prev=>[...prev,pairs.get(id)?.department.id ?? id])}}
}

function CalendarInfo({group,data,close}:{group:CalendarGroup;data:SchoolSnapshot;close:()=>void}) {
  const [query,setQuery]=useState('')
  const [department,setDepartment]=useState('')
  const roster=useRef<HTMLUListElement>(null)
  const members=useMemo(()=>{
    const ids=new Set(group.members)
    return data.users.filter(person=>person.active && ids.has(person.id))
      .sort((a,b)=>a.name.localeCompare(b.name,'ko') || a.username.localeCompare(b.username))
  },[group.members,data.users])
  const departments=[...new Set(members.map(person=>person.department || '소속 미지정'))].sort((a,b)=>a.localeCompare(b,'ko'))
  const searchable=members.length>6
  const selected=searchable && departments.length>1 && departments.includes(department) ? department : ''
  const needle=searchable ? query.trim().toLowerCase() : ''
  const visible=members.filter(person=>(!selected || (person.department || '소속 미지정')===selected) &&
    (!needle || [person.name,person.department,person.username].join(' ').toLowerCase().includes(needle)))
  useLayoutEffect(()=>{roster.current?.scrollTo(0,0)},[needle,selected])
  const count=needle || selected ? visible.length+' / '+members.length : members.length
  return <Modal title={groupLabel(data,group)} onClose={close}
    headerActions={<span className="roster-count" aria-live="polite">참여자 {count}명</span>}>
    <div className="calendar-members" data-wide={members.length>12}>
      {searchable && <div className="roster-tools">
        <label><WorkIcon name="search" size={17}/>
          <input type="search" aria-label="참여자 검색" placeholder="이름, 부서, 아이디 검색" value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
        {departments.length>1 && <select aria-label="부서 필터" value={selected} onChange={e=>setDepartment(e.target.value)}>
          <option value="">전체 부서</option>
          {departments.map(name=><option key={name}>{name}</option>)}
        </select>}
      </div>}
      <ul ref={roster} aria-label="참여자" className={searchable?'searchable':''}>
        {visible.map(person=><li key={person.id}>
          <strong>{person.name}</strong>
          {person.id===data.user.id && <em>나</em>}
          {group.ownerId===person.id && <em>관리자</em>}
          <small>{person.department || '소속 미지정'}</small>
        </li>)}
        {!visible.length && <li className="roster-empty" role="status">{members.length?'검색 결과가 없습니다.':'참여자가 없습니다.'}</li>}
      </ul>
    </div>
  </Modal>
}

export function CalendarList({list}:{list:ReturnType<typeof useCalendarList>}) {
  const {data,open,sections,settings,hidden,show,update}=list
  const [details,setDetails]=useState('')
  const [manage,setManage]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const admin=data?.user.role==='admin'
  const groups=data?.calendar?.groups
  const canCreate=admin || data?.calendar?.staffCanCreate
  const mayManage=manage==='new' ? canCreate : groups?.some(g=>g.id===manage && (admin || g.ownerId===data?.user.id))
  useEffect(()=>{ if (manage && !mayManage) setManage('') },[manage,mayManage])
  const info=groups?.find(g=>g.id===details)
  const [editing,setEditing]=useState('')
  const menu=useRef<HTMLDivElement>(null)
  const [query,setQuery]=useState('')
  const rows=sections.flatMap(s=>s.rows)
  useEffect(()=>{if(!open || rows.length<=9)setQuery('');if(!open)setEditing('')},[open,rows.length])
  useLayoutEffect(()=>{
    if (editing) menu.current?.parentElement?.scrollIntoView({block:'nearest'})
  },[editing,error])
  const group=groups?.find(g=>g.id===editing && g.source!=='archive')
  const paired=list.pairs.get(editing)?.cool
  const muted=group?.muted && (!paired || paired.muted)
  async function change(action:'mute-group'|'leave-group'|'delete-group') {
    if(!group || !list.online || busy)return
    if(action==='delete-group' && (!canDeleteCalendar(group,admin) || !await confirmCalendarDeletion(group)))return
    if(action==='leave-group' && !await confirmAction({
      title:'공유 캘린더에서 나갈까요?',subject:group.name,
      description:'작성한 일정은 다른 참여자에게 남습니다. 내 목록에서 일정과 알림이 사라지며 다시 참여하려면 관리자의 초대가 필요합니다.',
      confirmLabel:'나가기',destructive:true
    }))return
    setBusy(true)
    setError('')
    try {
      const targets=action==='mute-group' && paired ? [group,paired] : [group]
      for (const target of targets) await window.coolcalendar.school.request('change-calendar',{
        action,kind:target.kind,groupId:target.id,...(action==='mute-group' && {muted:!muted}),
        ...(action==='delete-group' && {revision:data?.calendar?.revision})
      })
      await list.refresh()
      if(action!=='mute-group')setEditing('')
    } catch(reason){setError(schoolError(reason))}
    finally{setBusy(false)}
  }
  const needle=query.trim().toLowerCase()
  const results=sections.map(s=>({...s,rows:s.rows.filter(r=>r.name.toLowerCase().includes(needle))})).filter(s=>s.rows.length)
  return <>
    {data && info && <CalendarInfo group={info} data={data} close={()=>setDetails('')}/>}
    {data?.calendar && mayManage && manage && <CalendarGroups data={data} initialId={manage==='new'?'':manage} refresh={list.refresh} close={()=>setManage('')}/>}
    <aside id="calendar-list" className="calendar-filters" hidden={!open} aria-label="캘린더 목록">
    <header><strong>캘린더 목록</strong>
      {!!hidden.size && <button className="show-calendars" onClick={()=>show(rows.map(r=>r.id),true)}>모두 표시</button>}
      <button aria-controls="calendar-list" aria-expanded={open} aria-label="캘린더 목록 닫기" title="캘린더 목록 접기" onClick={list.toggle}><WorkIcon name="sidebarClose" size={18}/></button>
    </header>
    {rows.length>9 && <input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="캘린더 찾기" aria-label="캘린더 찾기"/>}
    <div className="calendar-sources">
      <CalendarInvitations calendar={data?.calendar} online={list.online} refresh={list.refresh}/>
      {results.map(({title,rows:items})=>{
        const expanded=!!needle || !settings.folded.includes(title)
        return <section key={title}>
          <button className="source-section" aria-expanded={expanded} onClick={()=>{
            if(needle)setQuery('')
            update({folded:expanded?[...new Set([...settings.folded,title])]:settings.folded.filter(v=>v!==title)})
          }}><WorkIcon name={expanded?'chevronDown':'chevronRight'} size={14}/>{title}
            {!expanded && <span>{items.filter(r=>!hidden.has(r.id)).length} / {items.length}</span>}
          </button>
          {expanded && items.map(r=><div key={r.id} className="source-row">
            <label data-calendar={r.kind} data-group={r.id} title={[r.name,r.info].filter(Boolean).join(' · ')}>
              <input type="checkbox" checked={!hidden.has(r.id)} onChange={e=>show([r.id],e.target.checked)}/>
              <span>{r.name}</span>{r.tag && <small>{r.tag}</small>}
            </label>
            <button title={r.name+' 표시 설정'} aria-label={r.name+' 표시 설정'} aria-expanded={editing===r.id}
              onClick={()=>{setError('');setEditing(editing===r.id?'':r.id)}}><WorkIcon name="more" size={16}/></button>
            {editing===r.id && <div className="source-settings" ref={menu}>
              {r.info && <small>{r.info}</small>}
              <div role="group" aria-label="캘린더 색상">{palette.map((fill,i)=>
                <button key={fill} title={colors[i]} aria-label={colors[i]} style={{background:fill}} aria-pressed={list.color(r)===i}
                  onClick={()=>update({items:{...settings.items,[r.id]:{...settings.items[r.id],color:i}}})}>
                  {list.color(r)===i?'✓':''}
                </button>)}</div>
              {group && <button onClick={()=>setDetails(group.id)}><WorkIcon name="people" size={15}/>정보 및 참여자</button>}
              {group?.muted!==undefined && <button role="switch" aria-label="일정 알림" aria-checked={!muted} disabled={busy||!list.online}
                onClick={()=>void change('mute-group')}><WorkIcon name="activity" size={15}/>일정 알림<span>{muted?'꺼짐':'켜짐'}</span></button>}
              <button onClick={()=>{show([r.id],hidden.has(r.id));setEditing('')}}><WorkIcon name={hidden.has(r.id)?'eye':'eyeOff'} size={15}/>{hidden.has(r.id)?'캘린더 표시':'캘린더 숨기기'}</button>
              <button onClick={()=>{show(rows.map(i=>i.id),true,r.id);setEditing('')}}><WorkIcon name="calendar" size={15}/>이 캘린더만 표시</button>
              {group && (admin || group.ownerId===data?.user.id) && <button className="manage-calendar" disabled={!list.online} onClick={()=>setManage(group.id)}><WorkIcon name="settings" size={15}/>{group.source?'권한 관리':'참여자 및 권한 관리'}</button>}
              {group && !group.source && !admin && group.ownerId!==data?.user.id && group.muted!==undefined && <button className="leave-calendar" disabled={busy||!list.online}
                onClick={()=>void change('leave-group')}>캘린더 나가기</button>}
              {group && canDeleteCalendar(group,admin) && <button className="delete-calendar" disabled={busy||!list.online}
                onClick={()=>void change('delete-group')}><WorkIcon name="trash" size={15}/>캘린더 삭제</button>}
              {error && <p role="alert">{error}</p>}
            </div>}
          </div>)}
        </section>
      })}
      {!results.length && <p>검색 결과가 없습니다.</p>}
    </div>
    {data?.calendar && canCreate && list.online && <button type="button" className="create-shared-calendar" onClick={()=>{setEditing('');setManage('new')}}>
      <WorkIcon name="plus" size={16}/>공유 캘린더 만들기
    </button>}
    {(!list.school || !list.online || !list.calendar) && <small>{!list.school?'학교 서버 로그인 필요':!list.online?'오프라인 · 읽기 전용':'학교 서버 업데이트 필요'}</small>}
  </aside></>
}
