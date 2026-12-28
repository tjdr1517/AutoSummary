import assert from 'node:assert/strict'
import test from 'node:test'
import { personalCalendar } from '../src/shared/calendar-scope.ts'
import { calendarSections, groupLabel, importDestinations, canEditShared } from '../src/renderer/src/calendar-sources.ts'

test('같은 부서와 쿨메신저만 묶고, 수동 캘린더와 각 일정의 원래 권한은 보존한다',()=>{
  const groups=['department','cool','grade','group',null].map((source,i)=>({
    source,id:String(i),kind:source==='grade'?'grade':'department',name:'정보',members:['a'],role:i===1?'reader':'writer'
  }))
  const data={user:{id:'a',department:'정보'},calendar:{groups,policies:{}}}
  assert.deepEqual(calendarSections(data).map(s=>s.groups.map(g=>g.id)),[['0','2','3'],['4']])
  assert.deepEqual(importDestinations(data).map(d=>d.id),['0','2','3','4'])
  assert.equal(canEditShared(data,{author:'a',kind:'department',groupId:'1'}),false)
  data.calendar.groups=groups.slice(0,2)
  assert.equal(groupLabel(data,groups[0]),'정보')
  assert.equal(groupLabel(data,groups[1]),'정보')
  data.calendar.groups=[groups[1]]
  assert.equal(calendarSections(data)[0].title,'내 소속')
  assert.equal(calendarSections(data)[0].groups[0].id,'1')
})

test('이전 서버에서도 관리자의 평소 일정과 알림은 소속과 직접 참여 기준으로 제한한다',()=>{
  const groups = [
    ['department','교무부'],['department','연구부'],['grade','2학년'],['grade','3학년'],
    ['group','수학'],['cool','축제'],['archive','이전 부서'],[null,'교무부'],[null,'준비팀']
  ].map(([source,name],i)=>({id:String(i),source,name,members:i===8?['me']:[]}))
  const events = [{kind:'official'},...groups.map(g=>({groupId:g.id}))]
  const user = {id:'me',role:'admin',department:'교무부',profile:{grade:2}}
  const data = {user,users:[user],organization:{groups:[{name:'수학',userIds:['me']}]},
    calendar:{groups,events},calendarAlerts:events}
  const mine = personalCalendar(data)
  assert.deepEqual(mine.calendar.groups.map(g=>g.id),['0','2','4','8'])
  assert.deepEqual(mine.calendar.events.map(e=>e.groupId),[undefined,'0','2','4','8'])
  assert.deepEqual(mine.calendarAlerts,mine.calendar.events)
  assert.equal(data.calendar.groups.length,9)
  assert.equal(data.calendar.events.length,10)
  assert.deepEqual(personalCalendar({...data,users:[{...user,calendarPending:true}]}).calendar.groups.map(g=>g.id),['4','8'])
  const scoped = {...data,calendar:{...mine.calendar,memberScope:true}}
  assert.equal(personalCalendar(scoped),scoped)
})
