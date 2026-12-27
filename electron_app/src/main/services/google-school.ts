import { createHash } from 'node:crypto'
import type { calendar_v3 } from 'googleapis'
import type { AppConfig, CalendarEvent, GoogleSource } from '../../shared/types'
import type { SchoolSnapshot } from '../../shared/school'

const names = {personal:'개인 일정', official:'공식 학사일정', staff:'교직원 공유', grade:'학년', department:'부서', task:'업무 마감'}
export function validSources(value:unknown): value is GoogleSource[] {
  return Array.isArray(value) && value.length>0 && new Set(value).size===value.length &&
    value.every(key=>typeof key==='string' && Object.hasOwn(names,key))
}

export function selectedSources(config:Pick<AppConfig,'googleSources'>,scope:string):GoogleSource[] {
  const saved=config.googleSources
  if (!saved || !validSources(saved.selected)) return ['personal']
  if (saved.scope!==scope) return saved.selected.includes('personal') ? ['personal'] : []
  return saved.selected
}

export function isSchoolCopy(item:calendar_v3.Schema$Event) {
  return Boolean(item.extendedProperties?.private?.gyomu_school)
}

type Feed={scope:string;active:()=>boolean;snapshot:()=>Promise<SchoolSnapshot>}
type Body=(event:CalendarEvent,timezone:string,uid:string)=>calendar_v3.Schema$Event
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

// The school server is authoritative. Never turn a Google copy into a personal ICS file.
export async function syncSchoolCopies(api:calendar_v3.Calendar,calendarId:string,timezone:string,
  feed:Feed,selected:GoogleSource[],bodyFor:Body) {
  const data=await feed.snapshot()
  if(!data.calendar || !Array.isArray(data.calendar.events) || !Array.isArray(data.tasks) ||
    data.calendarUnchanged || data.tasksUnchanged) throw new Error('학교 일정 전체를 불러오지 못했습니다.')
  const desired=new Map<string,calendar_v3.Schema$Event>()
  function add(kind:Exclude<GoogleSource,'personal'>,id:string,event:Pick<CalendarEvent,'date'|'endDate'|'timeText'|'endTimeText'|'title'|'allDay'>) {
    if (!selected.includes(kind)) return
    const key=hash([feed.scope,kind,id])
    const raw=bodyFor({filePath:'',completed:false,description:'',title:event.title,date:event.date,endDate:event.endDate,
      allDay:event.allDay,timeText:event.timeText,endTimeText:event.endTimeText},timezone,'')
    const summary='['+names[kind]+'] '+event.title
    const fields={summary,start:raw.start,end:raw.end}
    desired.set(key,{...fields,visibility:'private',extendedProperties:{private:{
      gyomu_school:feed.scope,gyomu_kind:kind,gyomu_key:key,gyomu_version:hash(fields)
    }}})
  }
  for (const event of data.calendar.events) add(event.kind,event.id,event)
  for (const task of data.tasks) {
    if (task.archived || !task.dueDate || (task.creatorId!==data.user.id && !task.members.some(m=>m.userId===data.user.id))) continue
    add('task',task.id,{title:task.title,date:task.dueDate,endDate:'',timeText:task.dueTime,endTimeText:'',allDay:!task.dueTime})
  }
  const existing=new Map<string,calendar_v3.Schema$Event>()
  const check=()=>{if(!feed.active()) throw new Error('학교 계정이 변경되어 동기화를 중단했습니다.')}
  let pageToken:string|undefined
  const pages=new Set<string>()
  do {
    check()
    const page:calendar_v3.Schema$Events=(await api.events.list({calendarId,pageToken,maxResults:2500,
      privateExtendedProperty:['gyomu_school='+feed.scope],showDeleted:false})).data
    for (const item of page.items??[]) {
      const meta=item.extendedProperties?.private
      if (meta?.gyomu_school!==feed.scope || !meta.gyomu_key || !item.id || item.status==='cancelled' ||
        !selected.includes(meta.gyomu_kind as GoogleSource) || meta.gyomu_kind==='personal') continue
      // A user-duplicated event can carry the same properties. Only manage our own IDs.
      if (item.id!=='cc'+meta.gyomu_key) continue
      existing.set(meta.gyomu_key,item)
    }
    pageToken=page.nextPageToken || undefined
    if(pageToken && pages.has(pageToken))throw new Error('Google 일정 목록을 확인할 수 없습니다.')
    if(pageToken)pages.add(pageToken)
  } while(pageToken)
  let pushed=0,deleted=0
  for (const [key,body] of desired) {
    check()
    const old=existing.get(key)
    if (!old) {
      await api.events.insert({calendarId,requestBody:{...body,id:'cc'+key}})
    } else {
      if(old.extendedProperties?.private?.gyomu_version===body.extendedProperties?.private?.gyomu_version) continue
      if(!old.etag)throw new Error('Google 일정 버전을 확인할 수 없습니다.')
      await api.events.patch({calendarId,eventId:old.id!,requestBody:body},{headers:{'If-Match':old.etag}})
    }
    pushed++
  }
  for(const [key,item] of existing) {
    if(desired.has(key) || !item.etag || item.attendees?.length || item.recurrence?.length)continue
    check()
    await api.events.delete({calendarId,eventId:item.id!},{headers:{'If-Match':item.etag}})
    deleted++
  }
  return {pushed,deleted}
}
