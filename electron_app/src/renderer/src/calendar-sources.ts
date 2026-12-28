import type { CalendarGroup, CalendarKind, PublicCalendar, SchoolSnapshot } from '../../shared/school'
import type { CalendarEvent } from '../../shared/types'

export const calendarLabels = { personal: '개인 일정', official: '공식 학사일정', staff: '교직원 공유', grade: '학년', department: '부서', task: '업무 마감' }
export type CalendarSource = keyof typeof calendarLabels
export const schoolKinds: PublicCalendar[] = ['official', 'staff']
export function calendarSource(event: CalendarEvent): CalendarSource {
  return event.schoolEvent?.kind ?? (event.filePath.startsWith('school-task:') ? 'task' : 'personal')
}
export function canWrite(data: SchoolSnapshot | null, kind: CalendarKind, groupId?: string): boolean {
  if (kind === 'grade' || kind === 'department') return !!data?.calendar?.groups?.some(group => group.kind === kind && group.id === groupId && group.role !== 'reader' && group.source !== 'archive')
  const writers = data?.calendar?.policies[kind]
  return !!writers && (data?.user.role === 'admin' || writers === 'all' || writers.includes(data!.user.id))
}

// Keep original IDs for edits and permissions. Only pair calendars this user can read.
export function calendarPairs(groups:CalendarGroup[] = []) {
  const departments = new Map(groups.filter(g=>g.source==='department').map(g=>[g.name,g]))
  const pairs = new Map<string,{department:CalendarGroup;cool:CalendarGroup}>()
  for (const cool of groups) {
    if (cool.source!=='cool') continue
    const department = departments.get(cool.name)
    if (!department) continue
    const pair={department,cool}
    pairs.set(department.id,pair)
    pairs.set(cool.id,pair)
  }
  return pairs
}

export function calendarSections(data:SchoolSnapshot) {
  const pairs = calendarPairs(data.calendar?.groups)
  const groups = (data.calendar?.groups ?? []).filter(g=>pairs.get(g.id)?.cool.id!==g.id)
  const rank = (g:CalendarGroup) => {
    if (g.source === 'department') return g.name === data.user.department ? 0 : 1
    if (g.source === 'grade') return 2
    if (g.source === 'group' || g.source === 'cool') return 3
    return 4
  }
  return [
    {title:'내 소속', groups:groups.filter(g=>rank(g)<4).sort((a,b)=>rank(a)-rank(b))},
    {title:'기타 공유 캘린더', groups:groups.filter(g=>!g.source)},
    {title:'보관', groups:groups.filter(g=>g.source==='archive')}
  ].filter(section=>section.groups.length)
}

export function calendarOrigin(data:SchoolSnapshot, group:CalendarGroup) {
  if (!group.source) return '직접 생성'
  if (group.source === 'department') return data.user.role === 'admin' ? '부서' :
    data.user.department === group.name ? '주 소속' : '겸임'
  return {grade:'학년',group:'겸임 그룹',cool:'쿨메신저',archive:'보관'}[group.source]
}

export function importDestinations(data:SchoolSnapshot) {
  return [
    ...schoolKinds.filter(kind=>canWrite(data,kind)).map(kind=>({id:kind as string,kind,name:calendarLabels[kind]})),
    ...calendarSections(data).flatMap(section=>section.groups).filter(g=>canWrite(data,g.kind,g.id)).map(g=>({...g,name:groupLabel(data,g)}))
  ]
}

export function groupLabel(data:SchoolSnapshot, group:CalendarGroup) {
  const duplicate=data.calendar?.groups?.some(g=>g.id!==group.id && g.name===group.name &&
    !(group.source==='department' && g.source==='cool' || group.source==='cool' && g.source==='department'))
  if(group.source==='archive')return group.name+' (보관)'
  if(!duplicate)return group.name
  const origin=group.source ? {group:'겸임',department:'부서',grade:'학년',cool:'쿨메신저'}[group.source] : '직접 생성'
  return group.name+' ('+origin+')'
}
export function canEditShared(data:SchoolSnapshot | null,item:import('../../shared/school').SchoolEvent) {
  return canWrite(data,item.kind,item.groupId) && (data?.user.role==='admin' || item.author===data?.user.id ||
    data?.calendar?.groups?.some(g=>g.id===item.groupId && g.role==='manager')===true)
}
export function calendarKey(event:CalendarEvent) {
  return event.schoolEvent?.groupId || calendarSource(event)
}
export function calendarName(event:CalendarEvent) {
  return event.calendarName || calendarLabels[calendarSource(event)]
}
