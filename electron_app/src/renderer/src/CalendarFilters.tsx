import { useEffect, useId, useState } from 'react'
import { requestImport, type Config } from './calendar-import'
import { CalendarImport } from './CalendarImport'
import { CalendarGroups, CalendarPeople } from './CalendarGroups'
import type { PublicCalendar, SchoolCalendar, SchoolSnapshot } from '../../shared/school'
import { calendarLabels, importDestinations, schoolKinds } from './calendar-sources'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import './calendar-filters.css'

export function CalendarTools({school,open}: {school:SchoolState;open:(id:string)=>void}) {
  const {data, online} = school
  const admin=data?.user.role==='admin'
  const hasTarget=!!(online && data?.calendar && data.calendarImports && importDestinations(data).length)
  // Older servers advertise the feature without reporting the user's access.
  // Query once on entry, not on each snapshot (a settings POST triggers a refresh).
  const legacyAccount=hasTarget && !admin && data.calendarDocumentImportEnabled===undefined
    ? JSON.stringify([school.connection?.serverUrl,data.user.id]) : undefined
  const [allowedAccount,setAllowedAccount]=useState<string>()
  useEffect(()=>{
    if(!legacyAccount)return
    let active=true
    const check=()=>requestImport<Config>({action:'settings'}).then(config=>{
      if(active)setAllowedAccount(config.enabled && config.model ? legacyAccount : undefined)
    }).catch(()=>{if(active)setAllowedAccount(undefined)})
    void check()
    window.addEventListener('focus',check)
    return ()=>{active=false;window.removeEventListener('focus',check)}
  },[legacyAccount])
  const allowed=data?.calendarDocumentImportEnabled ?? (!!legacyAccount && allowedAccount===legacyAccount)
  if(!online || !data?.calendar || (!admin && !(hasTarget && allowed)))return null
  return <AvailableTools key={data.user.id} school={school} open={open}/>
}

function AvailableTools({school,open}: {school:SchoolState;open:(id:string)=>void}) {
  const menu=useId()
  const [importing,setImporting] = useState(false)
  const [managing, setManaging] = useState(false)
  const [editing, setEditing] = useState(false)
  const {data, online} = school
  const admin = data?.user.role === 'admin'
  if(!online || !data?.calendar)return null
  return <>
    {admin ? <>
      <button className="view-tool manage-trigger" popoverTarget={menu} aria-label="캘린더 더보기"
        title={data.calendarImports?'일정 가져오기 및 관리':'캘린더 관리'}>
        <WorkIcon name="more" size={20}/>
      </button>
      <div className="manage-menu" popover="auto" id={menu} role="group" aria-label="캘린더 관리" data-handles-escape="true">
        {data.calendarImports && <>
          <button popoverTarget={menu} popoverTargetAction="hide" onClick={()=>setImporting(true)}>
            <WorkIcon name="download" size={16}/>일정 가져오기
          </button>
          <hr/>
        </>}
        <button popoverTarget={menu} popoverTargetAction="hide" onClick={()=>setEditing(true)}>
          <WorkIcon name="lock" size={16}/>등록 권한
        </button>
        {data.calendar.groups && <button popoverTarget={menu} popoverTargetAction="hide" onClick={()=>setManaging(true)}>
          <WorkIcon name="people" size={16}/>전체 캘린더 관리
        </button>}
      </div>
    </> : <button className="view-tool" onClick={()=>setImporting(true)} title="일정 가져오기" aria-label="일정 가져오기">
      <WorkIcon name="download" size={18}/>
    </button>}
    {importing && data.calendarImports && <CalendarImport key={school.connection?.serverUrl+data.user.id} school={school} close={()=>setImporting(false)} open={open}/>}
    {managing && admin && <CalendarManagement school={school} close={() => setManaging(false)} />}
    {editing && admin && <Permissions data={data} refresh={school.refresh} close={() => setEditing(false)} />}
  </>
}

function CalendarManagement({school,close}:{school:SchoolState;close:()=>void}) {
  const {data,legacyAdminCalendar} = school
  const [full,setFull] = useState<SchoolCalendar>()
  const [error,setError] = useState('')
  useEffect(()=>{
    if (legacyAdminCalendar || data?.user.role !== 'admin') return
    let active=true
    void window.coolcalendar.school.request<SchoolCalendar>('admin-calendar')
      .then(result=>{ if(active)setFull(result) })
      .catch(reason=>{ if(active)setError(schoolError(reason)) })
    return ()=>{ active=false }
  },[legacyAdminCalendar,data?.calendar?.revision,data?.user.role])
  if (!data || data.user.role !== 'admin') return null
  const calendar = legacyAdminCalendar ?? full
  if (!calendar || error) return <Modal title="전체 캘린더 관리" onClose={close}>
    <p className="school-control-caption">{error || '전체 캘린더를 불러오는 중입니다.'}</p>
  </Modal>
  return <CalendarGroups data={{...data,calendar}} refresh={school.refresh} close={close} allCalendars/>
}

function Permissions({data, refresh, close}: {data: SchoolSnapshot; refresh: SchoolState['refresh']; close: () => void}) {
  const [initial] = useState(data.calendar!)
  const [staffCanCreate,setStaffCanCreate]=useState(initial.staffCanCreate)
  const [kind, setKind] = useState<PublicCalendar>('official')
  const [writers, setWriters] = useState(initial.policies.official)
  const [previous,setPrevious] = useState<string[]>([])
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const people = data.users.filter(person => person.active && person.role !== 'admin')
  async function save() {
    setBusy(true)
    try {
      await window.coolcalendar.school.request('change-calendar', {action:'policy', kind, revision:initial.revision,staffCanCreate,
        writers: writers === 'all' ? writers : people.filter(person => writers.includes(person.id)).map(person => person.id)})
      await refresh()
      close()
    } catch (reason) { setError(schoolError(reason)); setBusy(false) }
  }
  return <Modal title="학교 일정 등록 권한" subtitle="전 교직원이 열람하며 관리자는 모든 일정을 관리합니다." onClose={close}>
    <section className="calendar-admin">
      <div className="calendar-admin-body">
        <section className="calendar-setup">
          <label>캘린더<select value={kind} onChange={e=>{
            const next=e.target.value as PublicCalendar
            setKind(next); setWriters(initial.policies[next]); setPrevious([]); setError('')
          }}>{schoolKinds.map(key=><option key={key} value={key}>{calendarLabels[key]}</option>)}</select></label>
          <fieldset><legend>등록할 수 있는 사람</legend>
            <label><input type="radio" name="policy" checked={writers!=='all'} onChange={()=>setWriters(previous)}/>관리자와 지정 교직원</label>
            <label><input type="radio" name="policy" checked={writers==='all'} onChange={()=>{
              if(writers!=='all') setPrevious(writers)
              setWriters('all')
            }}/>전 교직원</label>
          </fieldset>
          <small>{writers==='all'?'모든 교직원이 일정을 등록할 수 있습니다.':writers.length?'관리자와 선택한 교직원만 등록할 수 있습니다.':'교직원을 선택하지 않으면 관리자만 등록할 수 있습니다.'}</small>
          {staffCanCreate!==undefined && <fieldset className="calendar-creation-policy">
            <legend>공유 캘린더 생성</legend>
            <label><input type="checkbox" checked={staffCanCreate} onChange={e=>setStaffCanCreate(e.target.checked)}/>교직원도 만들 수 있음</label>
            <small>꺼도 기존 캘린더의 관리 권한은 유지됩니다.</small>
          </fieldset>}
        </section>
        {writers==='all' ? <div className="calendar-everyone"><WorkIcon name="people" size={32}/><strong>전 교직원에게 등록 허용</strong>
          <span>{calendarLabels[kind]}에 개별 지정 없이 등록할 수 있습니다.</span></div> :
          <CalendarPeople organization={data.organization} key={kind} people={people} selected={writers} change={setWriters} title="지정 교직원"/>}
      </div>
      <footer className="modal-actions">
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button secondary" onClick={close}>취소</button>
        <button className="button primary" disabled={busy} onClick={() => void save()}>권한 저장</button></footer>
    </section>
  </Modal>
}
