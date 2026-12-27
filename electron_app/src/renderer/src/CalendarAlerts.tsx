import { useState } from 'react'
import { calendarLabels } from './calendar-sources'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'

const verbs = {create:'등록',update:'변경',delete:'취소'}
export function CalendarAlerts({school,open}:{school:SchoolState;open?: (id:string)=>void}) {
  const [error,setError] = useState('')
  const alerts = school.data?.calendarAlerts || []
  async function read(alertId:number) {
    try {
      setError('')
      await window.coolcalendar.school.request('change-calendar',{action:'read',alertId})
      await school.refresh()
    } catch (reason) { setError(schoolError(reason)) }
  }
  return <>
    {error && <p className="form-error" role="alert">{error}</p>}
    {alerts.map(alert=>{
      const group = school.data?.calendar?.groups?.find(g=>g.id===alert.groupId)
      return <button className="calendar-alert" data-activity={'calendar:'+alert.id} key={alert.id} data-calendar={alert.kind} data-group={alert.groupId}
        onClick={()=>{
          if(alert.action!=='delete' && open && school.data?.calendar?.events.some(e=>e.id===alert.eventId))open(alert.eventId)
          else void read(alert.id)
        }}>
        <span className="activity-symbol"><WorkIcon name="calendar" size={18}/></span>
        <span><b>{group?.name || calendarLabels[alert.kind]} 일정 {verbs[alert.action]} · {alert.title}</b>
          <small>{alert.actor} · {new Date(alert.createdAt).toLocaleString('ko-KR')}</small>
          <p>{alert.previous && <s>{alert.previous}</s>}{alert.action==='update' && ' → '}{alert.current}</p>
        </span>
        {alert.action==='delete' ? <small>확인</small> : <WorkIcon name="arrow" size={15}/>}
      </button>
    })}
  </>
}

export function CalendarInvitations({calendar,online,refresh}:{
  calendar:NonNullable<SchoolState['data']>['calendar'];online:boolean;refresh:SchoolState['refresh']
}) {
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  async function reply(inviteId:string,accept:boolean) {
    if (busy || !online) return
    setBusy(inviteId)
    setError('')
    try {
      await window.coolcalendar.school.request('change-calendar',{action:'respond-invite',inviteId,accept})
      await refresh()
    } catch(reason) {setError(schoolError(reason))}
    finally {setBusy('')}
  }
  if (!calendar?.invitations?.length) return null
  return <>
    {calendar.invitations.map(invite=><div key={invite.id} className="calendar-invite" data-activity={'invite:'+invite.id}>
      <div><small>{invite.inviter}님의 캘린더 초대</small><strong>{invite.name}</strong></div>
      <div className="calendar-invite-actions">
        <button type="button" disabled={!online || !!busy} onClick={()=>void reply(invite.id,false)}>거절</button>
        <button type="button" disabled={!online || !!busy} onClick={()=>void reply(invite.id,true)}>수락</button>
      </div>
    </div>)}
    {error && <p role="alert" className="form-error">{error}</p>}
  </>
}
