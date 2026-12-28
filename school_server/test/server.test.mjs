import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, initializeAdmin, configureConsoleAdmin, createSchoolServer, backupDatabase } from '../server.mjs'
import { announcementChannelId } from '../announcements.mjs'
import { deflateSync } from 'node:zlib'
import { testRequest } from './http.mjs'
import { syncCalendarDirectory } from '../calendar-directory.mjs'

test('기존 학년 일정은 담임 부서가 생길 때 한 번만 이동하며 명단·알림·가져오기 정보를 보존한다',async t=>{
  const f=await fixture(t), a=await f.createUser('homeroom'), b=await f.createUser('other')
  const db=f.db, id=a.user.id, other=b.user.id
  db.prepare("INSERT OR REPLACE INTO user_profiles(user_id,assignment,grade,classroom) VALUES(?,'homeroom',3,1)").run(id)
  db.prepare("INSERT INTO calendar_directory VALUES('old','grade','3학년',?)").run(JSON.stringify([id,other]))
  db.prepare("INSERT INTO calendar_directory VALUES('empty','grade','2학년','[]')").run()
  db.prepare("INSERT INTO calendar_pending VALUES(?,'grade')").run(id)
  const detail={title:'회의',date:'2027-03-02',allDay:true,description:'장소',groupId:'old',importBatch:'batch'}
  db.prepare("INSERT INTO school_events VALUES('legacy',?,'grade',4,?)").run(id,JSON.stringify(detail))
  db.prepare("INSERT INTO calendar_alerts(recipient,event_id,group_id,payload) VALUES(?,'legacy','old',?)")
    .run(id,JSON.stringify({eventId:'legacy',kind:'grade',groupId:'old'}))
  db.prepare("INSERT INTO calendar_mutes VALUES('old',?)").run(id)
  syncCalendarDirectory(db)
  assert.equal((await f.snapshot(a)).calendar.events[0].groupId,'old')
  assert.equal(db.prepare("SELECT count(*) n FROM calendar_directory WHERE source='grade'").get().n,1)
  assert.equal(db.prepare("SELECT count(*) n FROM calendar_pending WHERE field='grade'").get().n,0)
  db.prepare("UPDATE users SET department='3학년 담임' WHERE id=?").run(id)
  db.prepare("INSERT INTO calendar_directory VALUES('dest','department','3학년 담임',?)").run(JSON.stringify([id]))
  db.prepare("INSERT INTO calendar_access VALUES('dest','reader','{}')").run()
  db.prepare("INSERT INTO school_events VALUES('existing',?,'department',1,?)").run(id,JSON.stringify({...detail,groupId:'dest'}))
  syncCalendarDirectory(db)
  const {calendar,calendarAlerts}=await f.snapshot(a)
  assert.deepEqual(calendar.events.map(e=>e.id).sort(),['existing','legacy'])
  const event=calendar.events.find(e=>e.id==='legacy')
  assert.equal(event.kind,'department')
  assert.equal(event.version,4)
  assert.equal(event.author,id)
  assert.deepEqual(JSON.parse(db.prepare("SELECT details FROM school_events WHERE id='legacy'").get().details),{...detail,groupId:'dest'})
  assert.equal(calendar.groups.find(g=>g.id==='dest').role,'reader')
  assert.equal(calendar.groups.find(g=>g.id==='dest').muted,true)
  assert.equal(calendarAlerts[0].groupId,'dest')
  assert.equal(calendarAlerts[0].kind,'department')
  assert.deepEqual((await f.snapshot(b)).calendar.events,[])
  syncCalendarDirectory(db)
  assert.equal((await f.snapshot(a)).calendar.revision,calendar.revision)
  assert.equal(db.prepare("SELECT count(*) n FROM calendar_directory WHERE source='grade'").get().n,0)
})

test('부서가 없으면 해당 학년의 공개 담임 그룹으로 이동하고 직접 만든 캘린더는 유지한다',async t=>{
  const f=await fixture(t), {db}=f, id=f.admin.user.id
  const members=JSON.stringify([id])
  db.prepare("INSERT INTO cool_directory VALUES(1,'test.local',?,1,'')").run(JSON.stringify(
    ['1학년담임','3학년담임'].map((name,key)=>({key:key+1,name,published:true,memberKeys:[1]}))))
  db.prepare("INSERT INTO cool_members VALUES(1,'teacher','teacher',?,0,0)").run(id)
  db.prepare("INSERT INTO calendar_groups VALUES('manual','grade','3학년',?)").run(members)
  db.prepare("INSERT INTO calendar_directory VALUES('old','grade','3학년',?)").run(members)
  for(const groupId of ['manual','old']) {
    db.prepare("INSERT INTO school_events VALUES(?,?,'grade',1,?)").run(groupId,id,
      JSON.stringify({groupId,title:'협의회',date:'2027-04-02',allDay:true}))
  }
  syncCalendarDirectory(db)
  const {calendar}=await f.snapshot()
  const target=calendar.groups.find(g=>g.source==='cool' && g.name==='3학년담임')
  assert.equal(calendar.events.find(e=>e.id==='manual').groupId,'manual')
  const moved=calendar.events.find(e=>e.id==='old')
  assert.equal(moved.groupId,target.id)
  assert.equal((await f.api('/api/calendar',{token:f.admin.token,method:'POST',input:{...moved,action:'update',title:'변경'}})).status,200)
})

test('조직도 캘린더는 학년 자동 생성 없이 소속·겸임과 개인 권한, 이름 변경과 이동을 반영한다', async t => {
  const f=await fixture(t), a=await f.createUser('roster-a'), b=await f.createUser('roster-b'), c=await f.createUser('roster-c')
  const request=(path,input,person=f.admin,method='POST')=>f.api(path,{method,input,token:person.token})
  const post=(input,person)=>request('/api/calendar',input,person)
  const groups=async person=>(await f.snapshot(person)).calendar.groups
  const patch=(person,input)=>request('/api/users/'+person.user.id,input,f.admin,'PATCH')
  const org='/api/admin/organization'
  async function assign(units) {
    const {result}=await f.api(org,{token:f.admin.token})
    assert.equal((await request(org,{version:result.version,units})).status,200)
  }
  const home={kind:'department',name:'교육정보부',userIds:[a.user.id,b.user.id]}
  const second={kind:'group',name:'정보 교과협의회',userIds:[a.user.id,c.user.id]}
  await assign([home,second])
  assert.equal((await patch(a,{profile:{assignment:'homeroom',grade:3,classroom:2,version:(await f.snapshot(a)).user.profile.version}})).status,200)
  const mine=await groups(a)
  assert.deepEqual(mine.map(g=>g.name).sort(),['교육정보부','정보 교과협의회'].sort())
  const dept=mine.find(g=>g.source==='department'), groupId=dept.id
  const input={kind:'department',groupId,date:'2027-05-10',title:'부서 협의회',allDay:true,action:'create'}
  assert.equal((await post(input,c)).status,403)
  assert.equal((await post(input,b)).status,200)
  const [event]=(await f.snapshot(a)).calendar.events
  async function roles(roles) {
    const revision=(await f.snapshot()).calendar.revision
    assert.equal((await post({action:'group',groupId,kind:'department',defaultRole:'reader',roles,revision,members:[c.user.id]})).status,200)
  }
  await roles({[a.user.id]:'writer'})
  assert.equal((await post(input,b)).status,403)
  assert.equal((await post({...event,action:'update'},a)).status,403)
  await roles({[a.user.id]:'manager'})
  assert.equal((await post({...event,action:'update',title:'변경'},a)).status,200)
  assert.equal((await f.snapshot(b)).calendarAlerts.length,1)
  const renamed={...home,name:'정보과학부',previousName:home.name}
  await assign([renamed,second])
  assert.equal((await groups(a)).find(g=>g.id===groupId).name,renamed.name)
  assert.equal((await f.snapshot(b)).calendar.events[0].title,'변경')
  const prev=(await f.snapshot(b)).calendar.revision
  await assign([{...renamed,previousName:undefined,userIds:[a.user.id]},second])
  const {result}=await f.api('/api/snapshot?sinceCalendar='+prev,{token:b.token})
  assert.deepEqual(result.calendar.events,[])
  assert.deepEqual(result.calendarAlerts,[])
  assert.equal((await post(input,b)).status,403)
  const profile={version:(await f.snapshot(b)).user.profile.version,assignment:'homeroom',grade:3,classroom:1}
  assert.equal((await request('/api/profile',{department:renamed.name,profile},b,'PATCH')).status,200)
  assert.deepEqual(await groups(b),[])
  assert.equal((await f.snapshot()).users.find(u=>u.id===b.user.id).calendarPending,true)
  assert.equal((await f.snapshot(a)).users.find(u=>u.id===b.user.id).calendarPending,undefined)
  await assign([{...renamed,previousName:undefined},second])
  assert.deepEqual(await groups(b),[])
  assert.equal((await post(input,b)).status,403)
  assert.equal((await patch(b,{department:renamed.name})).status,200)
  assert.deepEqual((await groups(b)).map(g=>g.role),['reader'])
  assert.equal((await post(input,b)).status,403)
  assert.equal((await post({...event,version:2,action:'delete'},a)).status,200)
})

test('관리자도 내 소속 일정과 알림만 받고 전체 목록과 일정은 관리 화면에서만 조회한다', async t => {
  const f=await fixture(t), peer=await f.createUser('peer'), id=f.admin.user.id
  const admin=(path,input)=>f.api(path,{token:f.admin.token,method:input?'POST':'GET',input})
  const manage='/api/calendar/management', org='/api/admin/organization'
  assert.equal((await f.api(manage,{token:peer.token})).status,403)
  const units=[
    {kind:'department',name:'교무부',userIds:[peer.user.id]},
    {kind:'department',name:'정보부',userIds:[id]},
    {kind:'department',name:'과학',userIds:[],secondaryIds:[id]},
    {kind:'group',name:'평가팀',userIds:[id,peer.user.id]}
  ]
  const assign=async()=>assert.equal((await admin(org,{version:(await admin(org)).result.version,units})).status,200)
  await assign()
  const full=(await admin(manage)).result
  const post=async name=>{
    const groupId=full.groups.find(g=>g.name===name).id
    const result=await f.api('/api/calendar',{method:'POST',token:peer.token,input:{
      action:'create',kind:'department',groupId,title:name,date:'2027-04-01',allDay:true}})
    assert.equal(result.status,200)
  }
  await post('평가팀')
  await post('교무부')
  const mine=await f.snapshot()
  assert.deepEqual(mine.calendar.groups.map(g=>g.name).sort(),['정보부','과학','평가팀'].sort())
  assert.deepEqual(mine.calendar.events.map(e=>e.title),['평가팀'])
  assert.deepEqual(mine.calendarAlerts.map(e=>e.title),['평가팀'])
  assert.deepEqual((await admin(manage)).result.events.map(e=>e.title).sort(),['평가팀','교무부'].sort())
  units[3].userIds=[peer.user.id]
  await assign()
  const after=await f.snapshot()
  assert.deepEqual(after.calendarAlerts,[])
  assert.deepEqual(after.calendar.events,[])
  assert.ok((await admin(manage)).result.groups.some(g=>g.name==='평가팀'))
})

test('겸임자는 기존 부서의 일정과 권한을 공유하고 해제 시 일정·알림·개별 권한을 잃는다', async t => {
  const f=await fixture(t), teacher=await f.createUser('secondary'), peer=await f.createUser('regular')
  const id=teacher.user.id, org='/api/admin/organization'
  const post=(path,input,person=f.admin)=>f.api(path,{method:'POST',input,token:person.token})
  const save=async units=>{
    const {result}=await f.api(org,{token:f.admin.token})
    return post(org,{version:result.version,units})
  }
  const home={kind:'department',name:'교무부',userIds:[id]}
  const dept={kind:'department',name:'연구부',userIds:[peer.user.id]}
  const both={...dept,secondaryIds:[id]}
  assert.equal((await save([home,dept])).status,200)
  const groupId=(await f.snapshot(peer)).calendar.groups.find(g=>g.name===dept.name).id
  const send=(input,person)=>post('/api/calendar',input,person)
  const event={action:'create',kind:'department',groupId,title:'연구부 회의',date:'2027-05-04',allDay:true}
  const roles=async roles=>{
    const revision=(await f.snapshot()).calendar.revision
    assert.equal((await send({action:'group',groupId,kind:'department',defaultRole:'reader',roles,revision})).status,200)
  }
  await roles({})
  assert.equal((await send(event)).status,200)
  assert.equal((await send(event,teacher)).status,403)
  assert.equal((await save([home,{...dept,secondaryIds:['no-user']}])).status,400)
  assert.equal((await save([home,both])).status,200)
  const joined=await f.snapshot(teacher)
  assert.equal(joined.user.department,home.name)
  assert.equal(joined.calendar.events[0].title,event.title)
  assert.equal(joined.calendar.groups.find(g=>g.id===groupId).role,'reader')
  assert.ok(joined.organization.groups.some(g=>g.name===dept.name && g.userIds.includes(id)))
  assert.equal((await send(event,teacher)).status,403)
  await roles({[id]:'writer'})
  assert.equal((await send(event,teacher)).status,200)
  assert.equal((await send(event)).status,200)
  assert.ok((await f.snapshot(teacher)).calendarAlerts.length)
  const moved={...home,name:'교수학습부'}
  assert.equal((await save([moved,dept])).status,200) // old client omits secondaryIds
  assert.equal((await f.snapshot(teacher)).calendar.groups.find(g=>g.id===groupId).role,'writer')
  assert.equal((await save([moved,{...dept,secondaryIds:[]}])).status,200)
  const left=await f.snapshot(teacher)
  assert.deepEqual(left.calendar.groups.map(g=>g.name),[moved.name])
  assert.deepEqual(left.calendar.events,[])
  assert.deepEqual(left.calendarAlerts,[])
  assert.equal((await send(event,teacher)).status,403)
  assert.equal((await save([moved,both])).status,200)
  assert.equal((await send(event,teacher)).status,403)
  const promoted=await save([{...both,userIds:[...dept.userIds,id]}])
  assert.equal(promoted.status,200)
  assert.equal(promoted.result.units.find(u=>u.name===dept.name).secondaryIds,undefined)
  await save([home,dept])
  assert.deepEqual((await f.snapshot(teacher)).calendar.groups.map(g=>g.name),[home.name])
})

test('교직원 공유 캘린더는 초대 수락 후에만 접근하며 양도 즉시 관리자가 바뀐다',async t=>{
  const f=await fixture(t), a=await f.createUser('planner'), b=await f.createUser('invitee'), c=await f.createUser('other')
  const calendar=async person=>(await f.snapshot(person)).calendar
  const post=async(person,input)=>f.api('/api/calendar',{method:'POST',token:person.token,
    input:{kind:'department',revision:(await calendar(person)).revision,...input}})
  const create={action:'create-shared',name:'연수 준비팀',members:[b.user.id,c.user.id],roles:{[b.user.id]:'manager'}}
  const policy={action:'policy',kind:'staff',writers:'all',staffCanCreate:false}
  assert.equal((await calendar(a)).staffCanCreate,true)
  assert.equal((await post(a,policy)).status,403)
  const created=await post(a,create)
  assert.equal(created.status,200)
  const groupId=created.result.id
  const group=async person=>(await calendar(person)).groups.find(g=>g.id===groupId)
  const remove={action:'delete-group',groupId}
  assert.equal((await group(a)).ownerId,a.user.id)
  assert.equal((await group(a)).canDelete,true)
  assert.deepEqual((await group(a)).members,[a.user.id])
  assert.equal((await post(f.admin,policy)).status,200)
  assert.equal((await post(a,{...create,name:'수업 연구팀'})).status,403)
  const event={action:'create',date:'2027-06-01',title:'연수 회의',allDay:true,groupId}
  assert.equal((await post(a,event)).status,200)
  assert.equal(await group(b),undefined)
  assert.ok(!(await calendar(b)).events.some(e=>e.groupId===groupId))
  assert.equal((await post(b,event)).status,403)
  const manage={action:'group',name:'연수 준비팀',groupId,members:[a.user.id,b.user.id]}
  const transfer={action:'transfer-group',groupId,ownerId:b.user.id}
  assert.equal((await post(a,transfer)).status,400)
  assert.equal((await post(a,{action:'leave-group',groupId})).status,403)
  const accept={action:'respond-invite',inviteId:(await calendar(b)).invitations[0].id,accept:true}
  assert.equal((await post(c,accept)).status,404)
  assert.equal((await post(b,accept)).status,200)
  assert.equal((await post(b,accept)).status,404)
  assert.equal((await group(b)).role,'manager')
  assert.equal((await group(b)).canDelete,false)
  assert.equal((await post(b,{...remove,ownerId:b.user.id,canDelete:true})).status,403)
  assert.equal((await post(b,manage)).status,403)
  assert.equal((await post(b,{...transfer,ownerId:a.user.id})).status,403)
  assert.equal((await post(c,{...accept,inviteId:(await calendar(c)).invitations[0].id,accept:false})).status,200)
  assert.equal(await group(c),undefined)
  const stale=(await calendar(a)).revision
  assert.equal((await post(a,transfer)).status,200)
  assert.equal((await group(b)).ownerId,b.user.id)
  assert.equal((await group(a)).role,'writer')
  assert.equal((await group(a)).canDelete,false)
  assert.equal((await post(a,remove)).status,403)
  assert.equal((await group(b)).canDelete,true)
  assert.equal((await post(b,{...remove,revision:stale})).status,409)
  assert.equal((await post(a,manage)).status,403)
  assert.equal((await post(b,{...manage,revision:stale})).status,409)
  assert.equal((await post(b,{...manage,members:[a.user.id]})).status,400)
  assert.equal((await post(b,{...manage,members:[...manage.members,c.user.id]})).status,200)
  const pending=(await calendar(c)).invitations[0]
  assert.equal(pending.inviter,b.user.name)
  assert.equal((await post(f.admin,manage)).status,200)
  assert.equal((await post(c,{...accept,inviteId:pending.id})).status,404)
  assert.equal((await post(f.admin,{...transfer,ownerId:a.user.id})).status,200)
  assert.equal((await group(a)).ownerId,a.user.id)
  assert.equal((await post(b,remove)).status,403)
  assert.equal((await post(a,remove)).status,200)
  assert.equal(await group(b),undefined)
  assert.ok(!(await calendar(b)).events.some(e=>e.groupId===groupId))
})

test('공유 캘린더 알림 설정과 탈퇴는 본인에게만 적용되고 삭제는 관리자만 가능하다', async t => {
  const f=await fixture(t), a=await f.createUser('group-leaver'), b=await f.createUser('group-peer')
  const post=(person,input)=>f.api('/api/calendar',{token:person.token,method:'POST',input})
  const revision=async ()=>(await f.snapshot()).calendar.revision
  const members=[a.user.id,b.user.id]
  const create={action:'group',kind:'department',name:'축제 준비위원회',members,
    defaultRole:'writer',roles:{[a.user.id]:'manager'},revision:await revision()}
  const groupId=(await post(f.admin,create)).result.id
  const group={groupId,kind:'department'}
  const event={...group,action:'create',title:'협의회',date:'2027-04-07',allDay:true}
  const alerts=async person=>(await f.snapshot(person)).calendarAlerts.filter(x=>x.groupId===groupId)
  const toggle=muted=>post(a,{...group,action:'mute-group',muted})
  const own=(await post(a,event)).result.id
  assert.equal((await post(f.admin,event)).status,200)
  assert.equal((await alerts(a)).length,1)
  assert.equal((await toggle(true)).status,200)
  assert.equal((await post(f.admin,event)).status,200)
  assert.deepEqual(await alerts(a),[])
  assert.equal((await alerts(b)).length,3)
  assert.equal((await f.snapshot(a)).calendar.groups.find(g=>g.id===groupId).muted,true)
  await toggle(false)
  assert.deepEqual(await alerts(a),[])
  await post(b,event)
  assert.equal((await alerts(a)).length,1)
  const stale=await revision()
  const remove={...group,action:'delete-group',revision:stale}
  assert.equal((await post(a,remove)).status,403)
  assert.equal((await post(a,{...group,action:'leave-group',userId:b.user.id})).status,200)
  assert.equal((await post(f.admin,remove)).status,409)
  assert.equal((await post(f.admin,{...create,groupId,revision:stale})).status,409)
  assert.deepEqual(await alerts(a),[])
  assert.ok((await f.snapshot(b)).calendar.events.some(e=>e.id===own))
  assert.equal((await post(a,event)).status,403)
  assert.equal((await toggle(true)).status,403)
  await post(b,event)
  await post(f.admin,{...event,action:'update',id:own,version:1,title:'변경'})
  assert.deepEqual(await alerts(a),[])
  assert.ok(!(await f.snapshot(a)).calendar.events.some(e=>e.groupId===groupId))
  const retained=(await f.api('/api/calendar/management',{token:f.admin.token})).result.groups.find(g=>g.id===groupId)
  assert.deepEqual(retained.members,[b.user.id])
  assert.deepEqual(retained.roles,{})
  assert.equal((await post(f.admin,{...create,roles:{},groupId,revision:await revision()})).status,200)
  assert.deepEqual(await alerts(a),[])
  await post(b,event)
  assert.equal((await alerts(a)).length,1)
  const linked=(await f.snapshot(a)).calendar.groups.find(g=>g.source==='department')
  assert.ok(linked)
  assert.equal((await post(a,{...group,groupId:linked.id,action:'leave-group'})).status,403)
  assert.equal((await post(f.admin,{...remove,groupId:linked.id,revision:await revision()})).status,403)
  assert.equal((await post(f.admin,{...remove,revision:await revision()})).status,200)
  for(const person of [a,b,f.admin]){
    const {calendar}=await f.snapshot(person)
    assert.ok(!calendar.groups.some(g=>g.id===groupId))
    assert.ok(!calendar.events.some(e=>e.groupId===groupId))
    assert.deepEqual(await alerts(person),[])
  }
})

test('학교 캘린더의 공개 범위, 등록 권한, 버전 충돌과 변경분 동기화', async t => {
  const f = await fixture(t)
  const teacher = await f.createUser('calendar-owner'), other = await f.createUser('calendar-reader')
  const post = async (person,input) => f.api('/api/calendar',{token:person.token,method:'POST',input})
  const read = async (suffix='') => (await f.api('/api/snapshot'+suffix,{token:other.token})).result
  const input = {action:'create',kind:'official',title:'개학식',date:'2027-03-02',allDay:true}
  assert.equal((await post(teacher,input)).status,403)
  const {revision} = (await read()).calendar
  assert.equal((await read('?sinceCalendar='+revision)).calendarUnchanged,true)
  const grant = {action:'policy',kind:'official',writers:[teacher.user.id],revision}
  assert.equal((await post(other,grant)).status,403)
  assert.equal((await post(f.admin,grant)).status,200)
  assert.equal((await post(f.admin,grant)).status,409)
  assert.equal((await post(teacher,{...input,date:'2027-02-29'})).status,400)
  assert.equal((await post(teacher,{...input,allDay:false,timeText:'10:00',endTimeText:'09:00'})).status,400)
  assert.equal((await post(teacher,{...input,author:other.user.id})).status,200)
  const [event] = (await read('?sinceCalendar='+revision)).calendar.events
  assert.equal(event.author,teacher.user.id)
  assert.equal((await post(other,{...event,action:'delete',kind:'staff'})).status,404)
  assert.equal((await post(teacher,{...event,action:'update',title:'개학'})).status,200)
  assert.equal((await post(f.admin,{...event,action:'delete'})).status,409)
  assert.equal((await post(f.admin,{...event,action:'delete',version:2})).status,200)
  assert.equal((await post(other,{...input,kind:'staff'})).status,200)
  const [shared] = (await read()).calendar.events
  assert.equal((await post(teacher,{...shared,action:'update'})).status,403)
  assert.equal((await post(other,{...shared,action:'delete'})).status,200)
  assert.deepEqual((await read()).calendar.events,[])
})

test('학년·부서 명단과 알림은 서버에서 제한하고 전출 시 즉시 회수한다', async t => {
  const f = await fixture(t), a = await f.createUser('group-a'), b = await f.createUser('group-b'), c = await f.createUser('group-c')
  const post = (person,input) => f.api('/api/calendar',{token:person.token,method:'POST',input})
  for (const kind of ['grade','department']) {
    const group = {action:'group',kind,name:kind==='grade'?'3학년':'교무부',members:[a.user.id,b.user.id],revision:(await f.snapshot()).calendar.revision}
    assert.equal((await post(c,group)).status,403)
    const groupId = (await post(f.admin,group)).result.id
    const input = {action:'create',kind,groupId,date:'2027-04-01',allDay:true,title:'협의회'}
    assert.equal((await post(c,input)).status,403)
    assert.equal((await post(a,input)).status,200)
    const mine = await f.snapshot(b)
    const event = mine.calendar.events.find(row=>row.groupId===groupId)
    assert.ok(event)
    assert.equal(mine.calendarAlerts[0].action,'create')
    assert.equal((await f.snapshot(c)).calendar.events.length,0)
    assert.equal((await f.snapshot(c)).calendarAlerts.length,0)
    assert.equal((await post(a,{...event,action:'update',date:'2027-04-02'})).status,200)
    const [alert] = (await f.snapshot(b)).calendarAlerts
    assert.match(alert.previous,/04-01/)
    assert.match(alert.current,/04-02/)
    await post(c,{action:'read',alertId:alert.id})
    assert.equal((await f.snapshot(b)).calendarAlerts.length,1)
    await post(b,{action:'read',alertId:alert.id})
    assert.equal((await f.snapshot(b)).calendarAlerts.length,0)
    assert.equal((await post(f.admin,{...group,groupId,revision:(await f.snapshot()).calendar.revision,members:[a.user.id]})).status,200)
    assert.equal((await f.snapshot(b)).calendar.events.length,0)
    assert.equal((await post(f.admin,{...event,action:'delete',version:2})).status,200)
    assert.equal((await f.snapshot(a)).calendarAlerts[0].action,'delete')
    assert.equal((await f.snapshot(b)).calendarAlerts.length,0)
  }
})

test('공지와 일정은 함께 저장하고 선택 공지 대상에게만 일정과 알림을 전달한다', async t => {
  const f = await fixture(t), a = await f.createUser('notice-cal-a'), b = await f.createUser('notice-cal-b'), c = await f.createUser('notice-cal-c')
  const post = input => f.api('/api/announcements',{method:'POST',token:a.token,input})
  const input = {id:randomUUID(),title:'학부모 상담',body:'세부 내용',audienceMode:'selected',recipientIds:[b.user.id],
    calendarEvent:{kind:'staff',date:'2027-03-11',timeText:'14:00'}}
  assert.equal((await post({...input,calendarEvent:{...input.calendarEvent,kind:'official'}})).status,403)
  assert.equal((await f.snapshot()).calendar.events.length,0)
  assert.equal((await post(input)).status,201)
  assert.equal((await post(input)).status,200)
  const mine = await f.snapshot(b)
  assert.equal(mine.calendar.events.length,1)
  assert.equal(mine.calendar.events[0].announcementId,input.id)
  assert.equal(mine.calendarAlerts[0].title,input.title)
  assert.equal((await f.snapshot(c)).calendar.events.length,0)
  assert.equal((await f.snapshot(c)).calendarAlerts.length,0)
  const change = {...mine.calendar.events[0],action:'update',announcementId:null,title:'일정 변경'}
  assert.equal((await f.api('/api/calendar',{method:'POST',token:a.token,input:change})).status,200)
  assert.equal((await f.snapshot(c)).calendar.events.length,0)
  assert.equal((await f.snapshot(c)).calendarAlerts.length,0)
})

test('일정 가져오기 설정, AI 3종과 나이스 조회, 중복 방지 및 수정 보호',async t=>{
  const calls=[]
  const calendarRequest=async (url,options)=>{
    calls.push({url,options})
    if(url.includes('/schoolInfo?')) return Response.json({schoolInfo:[{head:[]},{row:[{SCHUL_NM:'테스트학교',ATPT_OFCDC_SC_CODE:'B10',SD_SCHUL_CODE:'1234567'}]}]})
    if(url.includes('/SchoolSchedule?')) return Response.json({SchoolSchedule:[{head:[]},{row:[{AA_YMD:'20261214',EVENT_NM:'학교행사',EVENT_CNTNT:'운동장 집합<br>체육복 착용',ONE_GRADE_EVENT_YN:'Y',TW_GRADE_EVENT_YN:'Y',SCHUL_NM:'테스트학교'}]}]})
    const text=JSON.stringify({events:[
      {title:'교직원 연수',date:'2026-12-14',evidence:'교직원 연수',description:'강당에서 연수가 열립니다. 개인 노트북을 지참해야 합니다.'},
      {title:'잘못된 날짜',date:'2026-13-32'},
      {title:'참여 신청',description:'희망자는 12. 11.까지 신청할 수 있습니다. 현장 접수는 받지 않습니다.',evidence:'현장 접수는 받지 않습니다.'},
      {title:'학년 회의',description:'학년 회의가 2층 회의실에서 열릴 예정입니다.\n안건은 12. 10.까지 제출해 주세요.'},
      {title:'체육대회',description:'우천 시 취소\n장소 미정'}
    ]})
    return Response.json(url.includes('openai')?{choices:[{message:{content:text}}]}:url.includes('anthropic')?{content:[{type:'text',text}]}:{candidates:[{content:{parts:[{text}]}}]})
  }
  const f=await fixture(t,{calendarRequest}), teacher=await f.createUser('importer')
  const api=(input,user=f.admin)=>f.api('/api/calendar-import',{method:'POST',token:user.token,input})
  const config={action:'save',version:0,keys:{openai:'secret-ai',anthropic:'secret-claude',gemini:'secret-gemini',neis:'secret-neis'},
    models:{openai:'model-1',anthropic:'model-2',gemini:'model-3'},office:'B10',school:'1234567',provider:'openai'}
  assert.equal((await f.snapshot()).calendarDocumentImportEnabled,true)
  assert.equal((await f.snapshot(teacher)).calendarDocumentImportEnabled,false)
  assert.equal((await api(config,teacher)).status,403)
  for(const provider of ['openai','anthropic','gemini']){
    const saved=await api({...config,provider})
    assert.equal(saved.status,200)
    assert.ok(!JSON.stringify(saved.result).includes('secret-'))
    assert.ok(!f.db.prepare('SELECT config FROM calendar_integrations').get().config.includes('secret-'))
    config.version++
    const analysis=await api({action:'analyze',text:'교직원 연수. 현장 접수는 받지 않습니다.'})
    assert.match(calls.at(-1).options.body,/명사형/)
    assert.equal(analysis.result[0].title,'교직원 연수')
    assert.deepEqual(analysis.result.map(e=>e.description),[
      '강당에서 연수가 열릴 예정\n개인 노트북을 지참해야 함','',
      '희망자는 12. 11.까지 신청 가능\n현장 접수는 받지 않음',
      '학년 회의가 2층 회의실에서 열릴 예정\n안건은 12. 10.까지 제출',
      '우천 시 취소\n장소 미정'
    ])
    assert.equal(analysis.result[2].evidence,'현장 접수는 받지 않습니다.')
    assert.ok(analysis.result[1].warning)
    assert.ok(!calls.at(-1).options.body.includes('secret-'))
  }
  assert.equal((await api({action:'analyze',text:'test'},teacher)).status,403)
  assert.equal((await api({action:'schools',name:'테스트'})).result[0].school,'1234567')
  const preview=await api({action:'neis',from:'2026-12',to:'2026-12'})
  assert.equal(preview.result[0].date,'2026-12-14')
  assert.equal(preview.result[0].description,'운동장 집합\n체육복 착용\n대상 학년 · 1·2학년')
  assert.ok(calls.at(-1).url.includes('AA_YMD=202612'))
  assert.equal((await f.snapshot()).calendar.events.length,0)
  const input={action:'commit',kind:'official',source:'neis',rows:[...preview.result,{title:'종업식',date:'2026-12-23'}]}
  assert.equal((await api(input,teacher)).status,403)
  assert.equal((await api({...input,rows:[...input.rows,{title:'오류',date:'2026-12-45'}]})).status,400)
  assert.equal((await f.snapshot()).calendar.events.length,0)
  assert.deepEqual((await api(input)).result,{added:2,skipped:0})
  assert.deepEqual((await api(input)).result,{added:0,skipped:2})
  const [batch]=(await api({action:'history'})).result
  const [event]=(await f.snapshot()).calendar.events
  assert.equal(event.importBatch,batch.id)
  assert.equal(event.importSource,'neis')
  await f.api('/api/calendar',{method:'POST',token:f.admin.token,input:{...event,action:'update',title:'수정됨'}})
  assert.equal((await api({action:'undo',id:batch.id})).result.removed,1)
  assert.equal((await f.snapshot()).calendar.events[0].title,'수정됨')
  const revision=(await f.snapshot(teacher)).calendar.revision
  const delta=async()=> (await f.api('/api/snapshot?sinceCalendar='+revision,{token:teacher.token})).result
  assert.equal((await delta()).calendarDocumentImportEnabled,false)
  assert.equal((await api({...config,allowStaff:true,keys:{neis:null}})).status,200)
  const granted=await delta()
  assert.equal(granted.calendarUnchanged,true)
  assert.equal(granted.calendarDocumentImportEnabled,true)
  assert.equal((await api({action:'analyze',text:'교직원 연수'},teacher)).status,200)
  assert.equal((await api({action:'neis',from:'2026-12',to:'2026-12'})).status,409)
  assert.equal((await api({...config,version:++config.version,allowStaff:true,keys:{openai:null}})).status,200)
  assert.equal((await delta()).calendarDocumentImportEnabled,false)
  assert.equal((await api({...config,version:++config.version,allowStaff:false})).status,200)
  assert.equal((await delta()).calendarDocumentImportEnabled,false)
})

test('API 연결 테스트는 오류 단계를 구분하고 키와 응답 원문을 숨긴다',async t=>{
  let failure
  const f=await fixture(t,{calendarRequest:async()=>{
    if(failure==='invalid') return new Response('<html>private-content</html>')
    if(typeof failure==='number') return new Response('private-content',{status:failure})
    throw new TypeError('private-key',{cause:{code:failure}})
  }})
  const input={action:'test',version:0,provider:'openai',keys:{openai:'private-key'},models:{openai:'test-model'}}
  for(const [code,message] of [['ENOTFOUND',/DNS/],['UND_ERR_CONNECT_TIMEOUT',/시간이 초과/],
    ['CERT_HAS_EXPIRED',/유효 기간.*CERT_HAS_EXPIRED/],['ERR_TLS_CERT_ALTNAME_INVALID',/주소가 API 주소와/],
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY',/신뢰.*UNABLE_TO_GET_ISSUER_CERT_LOCALLY/],
    ['SELF_SIGNED_CERT_IN_CHAIN',/신뢰.*SELF_SIGNED_CERT_IN_CHAIN/],
    ['ECONNRESET',/끊겼습니다/],['invalid',/JSON/],[401,/API 키/],[429,/사용 한도/],[503,/제공사 서버/]]) {
    failure=code
    const {status,result}=await f.api('/api/calendar-import',{method:'POST',token:f.admin.token,input})
    assert.equal(status,502)
    assert.match(result.error,/API 연결 테스트 \(api\.openai\.com\)/)
    assert.match(result.error,message)
    assert.doesNotMatch(result.error,/private-/)
  }
})

test('학교 AI 모델 조회, 캐시, 추론, 지침, 권한과 월별 호출 한도',async t=>{
  const calls=[]
  const calendarRequest=async (url,options)=>{
    if(url.endsWith('/v1/models')) return Response.json({data:[{id:'gpt-6.1-terra'},{id:'gpt-image-1'}]})
    if(url.includes('/models?')) return Response.json({models:[{name:'models/gemini-2.5-flash',supportedGenerationMethods:['generateContent']}],data:[{id:'claude-sonnet-4-6'}]})
    const body=JSON.parse(options.body)
    calls.push(body)
    const text='{"events":[]}'
    if(url.endsWith('/responses')) return Response.json({output:[{content:[{type:'output_text',text}]}],usage:{input_tokens:2000,input_tokens_details:{cached_tokens:1200,cache_write_tokens:100},output_tokens:50}})
    if(url.endsWith('/messages')) return Response.json({content:[{type:'text',text}],usage:{input_tokens:100,cache_read_input_tokens:20,cache_creation_input_tokens:10,output_tokens:8}})
    return Response.json({candidates:[{content:{parts:[{text}]}}],usageMetadata:{promptTokenCount:200,cachedContentTokenCount:50,candidatesTokenCount:30,thoughtsTokenCount:15}})
  }
  const f=await fixture(t,{calendarRequest}), member=await f.createUser('ai-staff')
  const api=(input,user=f.admin)=>f.api('/api/calendar-import',{method:'POST',token:user.token,input})
  const draft={version:0,provider:'openai',keys:{openai:'test-only',anthropic:'claude-test',gemini:'gemini-test'},
    models:{openai:'gpt-6.1-terra',anthropic:'claude-sonnet-4-6',gemini:'gemini-2.5-flash'},allowStaff:true,
    guidance:'장소를 포함하세요.',effort:{openai:'medium',anthropic:'low',gemini:'high'},cache:true,monthlyLimit:4}
  for(const action of ['usage','models','test']) assert.equal((await api({...draft,action},member)).status,403)
  for(const provider of Object.keys(draft.models)) {
    assert.deepEqual((await api({...draft,provider,action:'models'})).result,[draft.models[provider]])
    const test=await api({...draft,provider,action:'test',text:'should never send'})
    assert.equal(test.status,200)
    assert.equal(JSON.stringify(calls.at(-1)).includes('should never send'),false)
  }
  assert.equal(calls[0].reasoning.effort,'medium')
  assert.equal(calls[0].input[0].content[0].prompt_cache_breakpoint.mode,'explicit')
  assert.equal(calls[0].input[1].prompt_cache_breakpoint,undefined)
  assert.match(calls[0].input[0].content[0].text,/장소를 포함/)
  assert.equal(calls[1].output_config.effort,'low')
  assert.equal(calls[1].system[0].cache_control.type,'ephemeral')
  assert.equal(calls[2].generationConfig.thinkingConfig.thinkingBudget,1536)
  assert.equal((await api({action:'settings'})).result.version,0)
  assert.equal((await api({...draft,action:'save',effort:{openai:'extreme'}})).status,400)
  assert.equal((await api({...draft,action:'save'})).status,200)
  assert.equal((await api({action:'analyze',text:'교직원 연수'},member)).status,200)
  assert.equal((await api({action:'analyze',text:'추가 요청'})).status,429)
  assert.equal((await api({...draft,version:1,action:'test',monthlyLimit:0})).status,429)
  const report=(await api({action:'usage'})).result
  assert.equal(report.rows.length,4)
  assert.equal(report.rows.find(row=>row.provider==='anthropic').input,130)
  assert.equal(report.rows.find(row=>row.provider==='gemini').output,45)
  assert.equal(report.rows.find(row=>row.userId===member.user.id).cached,1200)
  assert.equal(JSON.stringify(report).includes('교직원 연수'),false)
  assert.deepEqual((await api({action:'usage',month:'2000-01'})).result.rows,[])
})

function profilePng(width = 1, pixels = Buffer.from([0, 255, 100, 50, 255]), metadata = false) {
  function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]); let crc = 0xffffffff
    for (const byte of body) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0) }
    const out = Buffer.alloc(data.length + 12); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4); return out
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...(metadata ? [chunk('tEXt', Buffer.from('secret-location'))] : []), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]).toString('base64')
}

test('학교 링크 모음은 모두에게 보이고 각 등록자와 관리자만 수정·이동·삭제한다', async t => {
  const f = await fixture(t)
  const teacher = await f.createUser('link-owner'), colleague = await f.createUser('link-reader')
  const path = '/api/work-links'
  const post = (person,input) => f.api(path,{token:person.token,method:'POST',input})
  const read = async person => (await f.api(path,{token:person.token})).result
  const first = randomUUID(), second = randomUUID(), third = randomUUID()
  const create = (id,title) => ({action:'create',requestId:id,title,url:'https://example.org',description:'교직원 공용',color:'teal',icon:'file'})
  const order = state => state.links.map(link => link.id)
  assert.equal((await f.api(path)).status,401)
  const original = create(first,'업무 포털')
  const saved = await post(teacher,{...original,ownerId:colleague.user.id})
  assert.equal(saved.status,200)
  const link = (await read(colleague)).links[0]
  assert.equal(link.ownerId,teacher.user.id)
  assert.equal(link.ownerName,teacher.user.name)
  assert.equal(link.url,'https://example.org/')
  assert.equal((await post(teacher,original)).result.revision,saved.result.revision)
  await post(colleague,create(second,'학년 자료'))
  await post(colleague,create(third,'학교 일정'))
  const state = await read(teacher)
  const arrange = (moves,extra={}) => ({action:'arrange',revision:state.revision,layout:state.layout,moves,...extra})
  const edit = {...original,action:'edit',id:first,version:1,title:'교무 포털'}
  assert.equal((await post(colleague,edit)).status,403)
  assert.equal((await post(colleague,{action:'remove',id:first,version:1})).status,403)
  assert.equal((await post(teacher,arrange([{id:first,before:third},{id:third,before:null}]))).status,403)
  assert.equal((await post(teacher,arrange([],{layout:'wide'}))).status,403)
  assert.deepEqual(order(await read(teacher)),[third,second,first])
  const moved = await post(teacher,arrange([{id:first,before:third}]))
  assert.deepEqual(order(moved.result),[first,third,second])
  assert.equal((await post(f.admin,arrange([{id:second,before:first}]))).status,409)
  const adminMove = await post(f.admin,arrange([{id:second,before:first}],{revision:moved.result.revision,layout:'list'}))
  assert.deepEqual(order(adminMove.result),[second,first,third])
  assert.equal((await read(colleague)).layout,'list')
  assert.equal((await post(teacher,edit)).status,200)
  assert.equal((await post(f.admin,edit)).status,409)
  assert.equal((await post(f.admin,{...edit,version:2,title:'교무실'})).result.links[1].ownerId,teacher.user.id)
  assert.equal((await post(f.admin,{action:'remove',id:first,version:2})).status,409)
  assert.equal((await post(f.admin,{action:'remove',id:first,version:3})).status,200)
  assert.equal((await post(colleague,{action:'remove',id:second,version:1})).status,200)
  assert.deepEqual(order(await read(teacher)),[third])
  assert.equal((await post(teacher,{...create(randomUUID(),'잘못된 링크'),url:'javascript:void(0)'})).status,400)
  assert.equal((await f.snapshot(colleague)).workLinksRevision,(await read(teacher)).revision)
  const backup=join(f.root,'links-backup.sqlite')
  await backupDatabase(f.path,backup)
  const restored=openStore(backup)
  try { assert.equal(restored.prepare('SELECT owner FROM work_links WHERE id=?').get(third).owner,colleague.user.id) } finally { restored.close() }
})

test('쪽지 보관함은 같은 계정의 PC 간 공유되며 다른 계정 격리·동시 수정·기존 보관함 이전을 지원한다', async t => {
  const f = await fixture(t)
  const owner = await f.createUser('mail-owner')
  const otherPC = await f.login('mail-owner', 'changed-password')
  const outsider = await f.createUser('mail-other')
  const root = '/api/mail-archives/' + 'a'.repeat(64)
  const get = (path, session = owner) => f.api(root + path, { token:session.token })
  const post = (path,input,session=owner) => f.api(root+path,{token:session.token,method:'POST',input})
  const ref = 'b'.repeat(64)
  const copy = {ref, message:{direction:'recv',title:'안내문',body:'회의 자료',whenText:'09:00',peer:'교무부',linkUrl:'',
    memoId:12,attachments:[{name:'회의.pdf',size:5,localPath:'private-local-path'}],receipts:[],recipients:[],ccRecipients:[]},
    rich:{html:'<b>회의 자료</b><img data-message-image="0">',images:[profilePng()]} }
  assert.equal((await f.api(root)).status,401)
  const saved = await post('/save',{...copy,mailboxLabel:'교무부',folderIds:['important'],previous:[],newFolderName:'학년 업무'})
  assert.equal(saved.status,200,JSON.stringify(saved.result))
  const folder = saved.result[1].id
  assert.deepEqual((await f.api('/api/mail-archives',{token:otherPC.token})).result,[{id:'a'.repeat(64),label:'교무부'}])
  assert.deepEqual((await f.api('/api/mail-archives',{token:outsider.token})).result,[])
  const page = await get('/folders/important?q='+encodeURIComponent('회의')+'&files=1',otherPC)
  assert.equal(page.result.messages[0].title,'안내문')
  assert.equal(page.result.messages[0].attachments[0].localPath,'')
  const item = -page.result.messages[0].key
  assert.deepEqual((await get('/content/'+item,otherPC)).result,copy.rich)
  assert.deepEqual((await get('',outsider)).result,[{id:'important',name:'중요',items:[]}])
  assert.equal((await get('/content/'+item,outsider)).status,404)
  assert.equal((await f.api('/api/mail-archives/'+'c'.repeat(64)+'/content/'+item,{token:owner.token})).status,404)
  assert.equal((await post('/save',{ref,folderIds:[],previous:['important']},otherPC)).status,409)
  const backupPath = '/api/mail-archives/' + 'e'.repeat(64)
  const batch = items => f.api(backupPath+'/backup-import',{token:owner.token,method:'POST',input:{mailboxLabel:'이전 기록',items}})
  assert.equal((await batch([copy,{}])).status,400)
  assert.equal((await f.api(backupPath,{token:owner.token})).result.length,1)
  assert.equal((await batch([copy])).result.added,1)
  assert.equal((await batch([copy])).result.added,0)
  const backupFolders = (await f.api(backupPath,{token:otherPC.token})).result
  assert.equal(backupFolders[1].name,'가져온 받은 쪽지')
  assert.equal(backupFolders[1].items.length,1)
  assert.equal((await f.api(backupPath+'/content/'+(-backupFolders[1].items[0].key),{token:outsider.token})).status,404)
  const filePath = backupPath+'/backup-files/'+ref+'/0'
  const digest = raw => createHash('sha256').update(raw).digest('hex')
  const attach = (raw,person=owner,checksum=digest(raw)) => f.api(filePath,{token:person.token,method:'POST',raw,headers:{'X-Content-Sha256':checksum}})
  const original = Buffer.from('hello')
  assert.equal((await attach(original,outsider)).status,404)
  assert.equal((await attach(Buffer.from('hi'))).status,400)
  assert.equal((await attach(original,owner,'bad')).status,400)
  assert.equal((await attach(original)).result.added,true)
  assert.equal((await attach(original)).result.added,false)
  assert.equal((await attach(Buffer.from('other'))).status,409)
  assert.equal((await f.api(filePath,{token:outsider.token})).status,404)
  assert.deepEqual((await f.api(filePath,{token:otherPC.token})).result,original)
  const archived = await f.api(backupPath+'/folders/'+backupFolders[1].id,{token:owner.token})
  assert.equal(archived.result.messages[0].attachments[0].backup.digest,digest(original))
  assert.equal((await f.api(backupPath+'/delete-folder',{token:owner.token,method:'POST',input:{id:backupFolders[1].id,previousName:backupFolders[1].name}})).status,200)
  assert.equal((await f.api(filePath,{token:otherPC.token})).status,404)
  const imported = {...copy,folderName:'학년 업무',operation:'d'.repeat(64)}
  assert.equal((await post('/import',imported)).status,200)
  assert.equal((await get('/folders/'+folder)).result.messages.length,1)
  const backup = join(f.root,'mail-backup.sqlite')
  await backupDatabase(f.path,backup)
  const restored=openStore(backup)
  try { assert.equal(restored.prepare('SELECT ref FROM mail_copies').get().ref,ref) } finally { restored.close() }
  assert.equal((await post('/save',{ref,folderIds:[],previous:[folder,'important']},otherPC)).status,200)
  assert.equal((await post('/import',imported)).status,200)
  assert.equal((await get('/content/'+item)).status,404)
  assert.equal((await get('/folders/'+folder)).result.messages.length,0)
  await post('/save',{...copy,folderIds:['important',folder],previous:[]})
  const rename = (id,previousName,name) => post('/rename-folder',{id,previousName,name},otherPC)
  assert.equal((await rename('important','중요','학년 업무')).status,409)
  assert.equal((await rename('important','중요','주요 공문')).status,200)
  assert.equal((await rename('important','중요','이전 이름 충돌')).status,409)
  assert.equal((await post('/delete-folder',{id:'important',previousName:'주요 공문'})).status,400)
  assert.equal((await rename(folder,'학년 업무','교무부')).status,200)
  assert.equal((await post('/delete-folder',{id:folder,previousName:'교무부'},outsider)).status,404)
  assert.equal((await post('/delete-folder',{id:folder,previousName:'교무부'})).status,200)
  const remaining = (await get('',otherPC)).result
  assert.equal(remaining.length,1)
  assert.equal(remaining[0].name,'주요 공문')
  assert.equal(remaining[0].items[0].ref,ref)
  assert.equal((await get('/folders/'+folder)).status,404)
  const style = {icon:'calendar',color:'green'}
  const created = await post('/create-folder',{name:'연수',...style})
  assert.equal(created.status,200)
  const training = created.result[1].id
  assert.deepEqual(created.result[1],{id:training,name:'연수',...style,items:[]})
  const previous = ['important',training], ids = [training,'important']
  assert.equal((await post('/order-folders',{previous,ids:[training,training]})).status,400)
  assert.equal((await post('/order-folders',{previous,ids})).status,200)
  assert.equal((await post('/order-folders',{previous,ids},otherPC)).status,409)
  assert.deepEqual((await get('',otherPC)).result.map(f=>f.id),ids)
  const styleChange = {id:training,name:'연수',previousName:'연수',previousIcon:'calendar',previousColor:'green',icon:'tasks',color:'red'}
  assert.equal((await post('/rename-folder',styleChange)).status,200)
  assert.equal((await post('/rename-folder',styleChange,otherPC)).status,409)
  const appended = (await post('/create-folder',{name:'교무',...style})).result
  assert.deepEqual(appended.map(f=>f.name),['연수','주요 공문','교무'])
  assert.equal((await get('',otherPC)).result[0].color,'red')
  assert.equal((await post('/create-folder',{name:'잘못된 색상',...style,color:'unknown'})).status,400)
  assert.equal((await get('')).result.length,3)

})

test('본인 프로필은 공유되고 충돌을 차단하며 백업과 재실행 후에도 유지된다', async t => {
  const f = await fixture(t), a = await f.createUser('profile-a'), b = await f.createUser('profile-b')
  const initial = await f.snapshot(b)
  const poll = () => f.api(`/api/snapshot?compact=1&sinceDirectory=${initial.directoryRevision}`, { token: b.token })
  const unchanged = (await poll()).result
  assert.equal(unchanged.directoryUnchanged, true)
  assert.deepEqual(unchanged.users, [])
  assert.equal(unchanged.organization, undefined)
  assert.equal(unchanged.user.id, b.user.id)
  const update = input => f.api('/api/profile', { token: a.token, method: 'PATCH', input })
  const input = { name: '김교사', department: '교육정보부', profile: { version: 0, extension: '203', assignment: 'homeroom', grade: 3, classroom: 2, jobTitle: '정보 업무', avatar: profilePng(1, undefined, true) } }
  const saved = await update(input); assert.equal(saved.status, 200, JSON.stringify(saved.result))
  const changed = (await poll()).result
  assert.equal(changed.directoryUnchanged, false)
  assert.notEqual(changed.directoryRevision, initial.directoryRevision)
  assert.equal(changed.users.find(u => u.id === a.user.id).name, '김교사')
  const state = await f.snapshot(b), person = state.users.find(u => u.id === a.user.id)
  assert.equal(state.capabilities.profiles, true); assert.equal(person.name, '김교사'); assert.equal(person.profile.extension, '203'); assert.equal(person.profile.grade, 3); assert.equal(person.profile.version, 1)
  assert.ok(!JSON.stringify(state).includes('data:image')); assert.ok(!JSON.stringify(person).includes('password'))
  const photo = await f.api(`/api/users/${a.user.id}/avatar`, { token: b.token }); assert.equal(photo.status, 200)
  assert.equal(photo.result.dataUrl, profilePng(), '사진 메타데이터를 제거한다')
  assert.equal((await update({ ...input, name: '덮어쓰기' })).status, 409)
  assert.equal((await f.snapshot(a)).user.name, '김교사', '실패한 수정 전체를 되돌린다')
  const destination = join(f.root, 'profile-backup.sqlite'); await backupDatabase(f.path, destination)
  const restored = openStore(destination)
  try { const row = restored.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(a.user.id); assert.equal(row.extension, '203'); assert.ok(row.avatar.length); assert.equal(row.version, 1) } finally { restored.close() }
  assert.equal((await update({ profile: { version: 1, assignment: 'assistant', grade: 2, classroom: 4 } })).status, 200)
  assert.equal((await update({ profile: { version: 2, assignment: 'none', avatar: null } })).status, 200)
  const final = (await f.snapshot(a)).user.profile; assert.equal(final.grade, null); assert.equal(final.classroom, null); assert.equal(final.avatarVersion, '')
  assert.equal((await f.api(`/api/users/${a.user.id}/avatar`, { token: b.token })).result.dataUrl, '')
})

test('일반 계정은 본인 권한을 올리거나 다른 프로필을 수정할 수 없다', async t => {
  const f = await fixture(t), a = await f.createUser('secure-a'), b = await f.createUser('secure-b')
  for (const extra of [{ role: 'admin' }, { active: false }, { id: b.user.id }, { userId: b.user.id }]) assert.equal((await f.api('/api/profile', { token: a.token, method: 'PATCH', input: { profile: { version: 0 }, ...extra } })).status, 403)
  assert.equal((await f.api('/api/profile', { token: a.token, method: 'PATCH', input: { profile: { version: 0, role: 'admin' } } })).status, 400)
  assert.equal((await f.api(`/api/users/${b.user.id}`, { token: a.token, method: 'PATCH', input: { name: '변조' } })).status, 403)
  assert.equal((await f.api('/api/users', { token: a.token, method: 'POST', input: { role: 'admin' } })).status, 403)
  assert.equal((await f.api(`/api/users/${a.user.id}/avatar`)).status, 401)
  assert.equal((await f.api('/api/profile', { method: 'PATCH', input: { profile: { version: 0 } } })).status, 401)
  await f.api(`/api/users/${b.user.id}`, { token: f.admin.token, method: 'PATCH', input: { active: false } })
  assert.equal((await f.api(`/api/users/${b.user.id}/avatar`, { token: a.token })).status, 404)
  assert.equal((await f.api(`/api/users/${b.user.id}/avatar`, { token: f.admin.token })).status, 200)
})

test('잘못된 학급·전화번호·사진과 압축 폭탄을 거부한다', async t => {
  const f = await fixture(t), a = await f.createUser('validate-profile')
  const bad = [{ extension: 'javascript:1' }, { assignment: 'owner' }, { assignment: 'homeroom' }, { assignment: 'assistant', grade: 7, classroom: 1 }, { assignment: 'assistant', grade: 1, classroom: 0 }, { avatar: 'data:image/svg+xml;base64,PHN2Zy8+' }, { avatar: profilePng(257) }, { avatar: profilePng(1, Buffer.alloc(500000)) }, { avatar: profilePng().slice(0, -5) + 'AAAAA' }, { avatar: 'data:image/png;base64,!' }]
  for (const profile of bad) assert.equal((await f.api('/api/profile', { token: a.token, method: 'PATCH', input: { profile: { version: 0, ...profile } } })).status, 400, JSON.stringify(profile).slice(0, 120))
  assert.equal((await f.api('/api/profile', { token: a.token, method: 'PATCH', input: { name: '', profile: { version: 0 } } })).status, 400)
  assert.equal((await f.snapshot(a)).user.profile.version, 0)
})

test('관리자 계정 생성은 첫 비밀번호 변경을 요구하고 프로필 충돌과 세션 폐기를 지킨다', async t => {
  const f = await fixture(t), a = await f.createUser('managed-profile')
  const created = await f.api('/api/users', { token: f.admin.token, method: 'POST', input: { username: 'new-admin', name: '새 관리자', password: 'initial-password', role: 'admin', profile: { assignment: 'none', extension: '100' } } })
  assert.equal(created.status, 201)
  const admin = await f.login('new-admin'); assert.equal(admin.user.role, 'admin'); assert.equal(admin.user.mustChangePassword, true)
  assert.equal((await f.api('/api/profile', { token: admin.token, method: 'PATCH', input: { profile: { version: 1 } } })).status, 403)
  assert.equal((await f.api('/api/password', { token: admin.token, method: 'POST', input: { currentPassword: 'initial-password', password: 'changed-password' } })).status, 200)
  assert.equal((await f.api(`/api/users/${a.user.id}`, { token: admin.token, method: 'PATCH', input: { profile: { version: 0, extension: '304', assignment: 'assistant', grade: 3, classroom: 4 } } })).status, 200)
  assert.equal((await f.api('/api/profile', { token: a.token, method: 'PATCH', input: { profile: { version: 0, extension: '999' } } })).status, 409)
  assert.equal((await f.snapshot(a)).user.profile.extension, '304')
  assert.equal((await f.api(`/api/users/${admin.user.id}`, { token: admin.token, method: 'PATCH', input: { role: 'member' } })).status, 400)
  assert.equal((await f.api(`/api/users/${admin.user.id}`, { token: f.admin.token, method: 'PATCH', input: { role: 'member' } })).status, 200)
  assert.equal((await f.api('/api/snapshot', { token: admin.token })).status, 401)
})

test('로컬 운영 콘솔은 관리자만 재설정하고 해당 계정의 세션을 폐기한다', async t => {
  const f = await fixture(t)
  const member = await f.createUser('console-member')
  const username = '서버관리자'
  const secret = 'admin-01'
  const login = password => f.api('/api/login', { method: 'POST', input: { username, password } })
  await assert.rejects(configureConsoleAdmin(f.db, { username, secret: '1234567' }), /8~128/)
  assert.equal(await configureConsoleAdmin(f.db, { username, secret }), username)
  const first = await login(secret)
  assert.equal(first.status, 200)
  assert.equal(first.result.user.role, 'admin')
  await assert.rejects(configureConsoleAdmin(f.db, { username, secret }), /이미 사용/)
  await assert.rejects(configureConsoleAdmin(f.db, { username: member.user.username, secret, reset: true }), /활성 관리자/)
  const nextSecret = 'admin-02'
  await configureConsoleAdmin(f.db, { username, secret: nextSecret, reset: true })
  assert.equal((await login(secret)).status, 401)
  assert.equal((await login(nextSecret)).status, 200)
  assert.equal((await f.api('/api/snapshot', { token: first.result.token })).status, 401)
  assert.equal((await f.api('/api/snapshot', { token: member.token })).status, 200)
})

test('한글 아이디와 8자 비밀번호로 계정을 등록하고 변경한다', async t => {
  const f = await fixture(t)
  const username = '교무부.Teacher_1'
  const temporaryPassword = 'temp-001'
  const newPassword = 'new-0001'
  const resetPassword = 'reset-01'
  const create = (username, password) => f.api('/api/users', {
    method: 'POST', token: f.admin.token, input: { username, password, name: '교무부 교사' }
  })
  for (const invalid of ['교무 부', '교무부@', '모두', '모두.교무부']) {
    assert.equal((await create(invalid, temporaryPassword)).status, 400)
  }
  for (const invalid of ['1234567', 'a'.repeat(129)]) {
    const rejected = await create(username, invalid)
    assert.equal(rejected.status, 400)
    assert.match(JSON.stringify(rejected.result), /8~128/)
  }

  const created = await create(username, temporaryPassword)
  assert.equal(created.status, 201)
  assert.equal((await create(username.toLowerCase().normalize('NFD'), temporaryPassword)).status, 409)
  const initial = await f.login(username.normalize('NFD'), temporaryPassword)
  assert.equal(initial.user.username, '교무부.teacher_1')
  assert.equal(initial.user.mustChangePassword, true)
  const change = password => f.api('/api/password', {
    method: 'POST', token: initial.token, input: { currentPassword: temporaryPassword, password }
  })
  assert.equal((await change('1234567')).status, 400)
  assert.equal((await change(newPassword)).status, 200)
  const updated = await f.login(username, newPassword)
  assert.equal(updated.user.mustChangePassword, false)

  const reset = password => f.api(`/api/users/${created.result.id}`, {
    method: 'PATCH', token: f.admin.token, input: { password }
  })
  assert.equal((await reset('1234567')).status, 400)
  assert.equal((await reset(resetPassword)).status, 200)
  assert.equal((await f.api('/api/snapshot', { token: updated.token })).status, 401)
  assert.equal((await f.login(username, resetPassword)).user.mustChangePassword, true)
})

test('다른 계정의 로그인 성공으로 대상 계정과 IP의 실패 제한을 초기화할 수 없다', async t => {
  let clock = Date.now()
  const f = await fixture(t, { loginLimit: 2, loginIpLimit: 4, loginClock: () => clock })
  await f.createUser('target')
  const attempt = (username, password = 'wrong') => f.api('/api/login', { method: 'POST', input: { username, password } })
  assert.equal((await attempt('target')).status, 401)
  assert.equal((await attempt('admin', 'initial-password')).status, 200)
  assert.equal((await attempt('TARGET')).status, 401)
  assert.equal((await attempt('target', 'changed-password')).status, 429)
  assert.equal((await attempt('admin', 'initial-password')).status, 200)
  assert.equal((await attempt('unknown-1')).status, 401)
  assert.equal((await attempt('admin', 'initial-password')).status, 200)
  assert.equal((await attempt('unknown-2')).status, 401)
  assert.equal((await attempt('admin', 'initial-password')).status, 429, 'IP 실패 횟수도 성공과 무관하게 누적한다')
  clock += 600_001
  assert.equal((await attempt('target', 'changed-password')).status, 200)
})

test('동시 로그인 요청도 계정 실패 제한을 초과해 암호를 검사하지 않는다', async t => {
  const f = await fixture(t, { loginLimit: 1 })
  const results = await Promise.all(Array.from({ length: 4 }, () => f.api('/api/login', { method: 'POST', input: { username: 'admin', password: 'wrong' } })))
  assert.equal(results.filter(result => result.status === 401).length, 1)
  assert.equal(results.filter(result => result.status === 429).length, 3)
})

test('업무 변경 확인값은 선택·댓글·접근권한·다른 DB 연결의 변경을 반영한다', async t => {
  const f = await fixture(t), a = await f.createUser('delta-a'), b = await f.createUser('delta-b')
  const id = await f.createTask([a.user.id], { kind: 'submission' })
  const snapshot = async (person, revision = '', selected = '') => {
    const r = await f.api(`/api/snapshot?compact=1&sinceTasks=${revision}${selected ? '&taskId=' + selected : ''}`, { token: person.token })
    assert.equal(r.status, 200); return r.result
  }
  const first = await snapshot(a)
  assert.equal(first.tasks.length, 1)
  const unchanged = await snapshot(a, first.taskRevision)
  assert.equal(unchanged.tasksUnchanged, true); assert.deepEqual(unchanged.tasks, [])
  const selected = await snapshot(a, first.taskRevision, id)
  assert.equal(selected.tasksUnchanged, false); assert.equal(selected.tasks[0].detailsOmitted, undefined)
  assert.equal((await f.api(`/api/tasks/${id}/comments`, { token: a.token, method: 'POST', input: { id: randomUUID(), body: 'private delta' } })).status, 201)
  const changed = await snapshot(a, first.taskRevision)
  assert.equal(changed.tasksUnchanged, false); assert.equal(changed.tasks[0].lastComment.body, 'private delta')
  const other = await snapshot(b, changed.taskRevision)
  assert.equal(other.tasksUnchanged, false); assert.deepEqual(other.tasks, [])
  const external = openStore(f.path)
  try { external.prepare('UPDATE tasks SET title=? WHERE id=?').run('external edit', id) } finally { external.close() }
  const updated = await snapshot(a, changed.taskRevision)
  assert.equal(updated.tasksUnchanged, false); assert.equal(updated.tasks[0].title, 'external edit')
  f.db.prepare('DELETE FROM members WHERE task_id=? AND user_id=?').run(id, a.user.id)
  const revoked = await snapshot(a, updated.taskRevision)
  assert.equal(revoked.tasksUnchanged, false); assert.deepEqual(revoked.tasks, [])
})

test('요약 조회는 개별 제출의 댓글 수·최근 댓글 권한을 지키며 선택한 업무만 상세 조회한다', async t => {
  const f = await fixture(t), a = await f.createUser('summary-a'), b = await f.createUser('summary-b'), outsider = await f.createUser('summary-out')
  const id = await f.createTask([a.user.id, b.user.id], { kind: 'submission' })
  const other = await f.createTask([a.user.id])
  for (const [person, body] of [[a, 'A private'], [b, 'B private']]) {
    const response = await f.api(`/api/tasks/${id}/comments`, { token: person.token, method: 'POST', input: { id: randomUUID(), body } })
    assert.equal(response.status, 201)
  }
  const compact = async (person, selected = '') => {
    const response = await f.api(`/api/snapshot?compact=1${selected ? '&taskId=' + selected : ''}`, { token: person.token })
    assert.equal(response.status, 200); return response.result
  }
  const full = await f.snapshot(a), summary = await compact(a)
  const detail = full.tasks.find(task => task.id === id), item = summary.tasks.find(task => task.id === id)
  assert.equal(item.detailsOmitted, true)
  assert.equal(item.commentCount, detail.comments.length)
  assert.equal(item.lastComment.body, 'A private')
  assert.equal(item.participated, true)
  assert.deepEqual(item.comments, []); assert.deepEqual(item.files, [])
  assert.ok(!JSON.stringify(summary).includes('B private'))
  const selected = await compact(a, id)
  assert.deepEqual(selected.tasks.find(task => task.id === id).comments, detail.comments)
  assert.equal(selected.tasks.find(task => task.id === other).detailsOmitted, true)
  assert.ok(!(await compact(outsider, id)).tasks.some(task => task.id === id))
  assert.equal((await compact(f.admin)).tasks.find(task => task.id === id).commentCount, 2)
})

test('메시지 전송 응답은 재조회 없이 표시할 본문을 제공하고 재시도에도 같은 메시지를 반환한다', async t => {
  const f = await fixture(t)
  const input = { id: randomUUID(), body: '전송 확인', fileIds: [] }
  const post = () => f.api('/api/channels/00000000-0000-4000-8000-000000000001/messages', { token: f.admin.token, method: 'POST', input })
  const first = await post(), retry = await post()
  assert.equal(first.status, 201); assert.equal(retry.status, 200)
  assert.equal(first.result.message.body, input.body)
  assert.equal(first.result.message.id, input.id)
  assert.deepEqual(retry.result.message, first.result.message)
})

test('접속 상태는 최근 연결만 반영하고 복수 세션·로그아웃·만료·비활성화를 구분한다', async t => {
  let clock = Date.now()
  const f = await fixture(t, { presenceClock: () => clock })
  const a = await f.createUser('presence-a'), b = await f.createUser('presence-b')
  assert.ok((await f.snapshot()).onlineUserIds.includes(a.user.id))
  clock += 45_001
  assert.ok(!(await f.snapshot()).onlineUserIds.includes(a.user.id), '저장된 로그인만으로 온라인이 되지 않는다')
  assert.equal((await f.api('/api/snapshot',{token:'invalid'})).status,401)
  await f.snapshot(a)
  assert.ok((await f.snapshot()).onlineUserIds.includes(a.user.id))
  const second = await f.login('presence-a','changed-password')
  await f.api('/api/logout',{token:a.token,method:'POST'})
  assert.ok((await f.snapshot()).onlineUserIds.includes(a.user.id), '다른 PC가 연결되어 있으면 온라인 유지')
  await f.api('/api/logout',{token:second.token,method:'POST'})
  assert.ok(!(await f.snapshot()).onlineUserIds.includes(a.user.id))
  await f.snapshot(b)
  f.db.prepare('UPDATE sessions SET expires=0 WHERE user_id=?').run(b.user.id)
  assert.ok(!(await f.snapshot()).onlineUserIds.includes(b.user.id))
  await f.login('presence-b','changed-password')
  f.db.prepare('UPDATE users SET active=0 WHERE id=?').run(b.user.id)
  assert.ok(!(await f.snapshot()).onlineUserIds.includes(b.user.id))
})

test('채널 관리는 만든 사람과 참여 중인 관리자만 가능하고 기본·개인 대화는 보호한다', async t => {
  const f=await fixture(t), owner=await f.createUser('owner'), member=await f.createUser('member'), outsider=await f.createUser('outsider')
  const id=randomUUID(), post=(u,path,input)=>f.api(path,{token:u.token,method:'POST',input})
  assert.equal((await post(owner,'/api/channels',{id,name:'협의',description:'원래 설명',visibility:'private',memberIds:[member.user.id,f.admin.user.id]})).status,201)
  const path=`/api/channels/${id}`
  assert.equal((await f.snapshot(owner)).channels.find(c=>c.id===id).canManage,true)
  assert.equal((await f.snapshot(member)).channels.find(c=>c.id===id).canManage,false)
  for(const [op,input] of [['settings',{name:'변경',description:''}],['archive',{archived:true}],['remove-member',{userId:owner.user.id}]]) {
    assert.equal((await post(member,`${path}/${op}`,{version:1,...input})).status,403)
    assert.equal((await post(outsider,`${path}/${op}`,{version:1,...input})).status,404)
  }
  const changed=await post(owner,`${path}/settings`,{version:1,name:'학년 협의',description:'새 설명'})
  assert.equal(changed.status,200);assert.equal(changed.result.name,'학년 협의');assert.equal(changed.result.version,2)
  assert.equal((await post(owner,`${path}/settings`,{version:1,name:'오래된 수정',description:''})).status,409)
  assert.equal((await post(f.admin,`${path}/settings`,{version:2,name:'관리자 수정',description:''})).status,200)
  assert.equal((await post(owner,`${path}/remove-member`,{version:3,userId:owner.user.id})).status,400)
  const messageId=randomUUID(),fileId=randomUUID()
  assert.equal((await f.api(`${path}/files`,{token:owner.token,method:'POST',raw:Buffer.from('기록'),headers:{'Content-Type':'application/octet-stream','x-file-id':fileId,'x-file-name':'record.txt'}})).status,201)
  assert.equal((await post(owner,`${path}/messages`,{id:messageId,body:'기록 보존',fileIds:[fileId]})).status,201)
  assert.equal((await post(owner,`${path}/remove-member`,{version:3,userId:member.user.id})).status,200)
  assert.equal((await f.api(`${path}/messages`,{token:member.token})).status,404)
  assert.equal((await f.api(`/api/channel-files/${fileId}`,{token:member.token})).status,404)
  assert.equal((await post(member,`${path}/messages`,{id:randomUUID(),body:'차단'})).status,404)
  assert.equal((await f.api(`${path}/messages`,{token:owner.token})).result.messages[0].body,'기록 보존')
  for(const protectedId of ['00000000-0000-4000-8000-000000000001',announcementChannelId]) assert.equal((await post(f.admin,`/api/channels/${protectedId}/archive`,{version:1,archived:true})).status,403)
  const direct=await post(owner,'/api/direct',{userIds:[member.user.id]})
  assert.equal((await post(owner,`/api/channels/${direct.result.id}/settings`,{version:1,name:'변경',description:''})).status,403)
})

test('담당자 위임과 해제, 공개 범위와 비밀번호의 변경이 조회·검색·참여에 함께 적용된다', async t => {
  const f=await fixture(t), owner=f.admin, manager=await f.createUser('delegate'), guest=await f.createUser('visitor')
  const id=randomUUID(), path='/api/channels/'+id
  const post=(u,url,input={})=>f.api(url,{token:u.token,method:'POST',input})
  const get=url=>f.api(url,{token:guest.token})
  assert.equal((await post(owner,'/api/channels',{id,name:'원래 이름',visibility:'private',memberIds:[manager.user.id]})).status,201)
  assert.equal((await post(owner,path+'/messages',{id:randomUUID(),body:'보호된 대화 내용'})).status,201)
  const assign=(enabled,version)=>post(owner,path+'/manager',{userId:manager.user.id,enabled,version})
  assert.equal((await assign(true,1)).status,200)
  const edit=(extra,version)=>post(manager,path+'/settings',{name:'새 이름',description:'',version,...extra})
  assert.equal((await edit({visibility:'school',password:'12345678'},2)).status,400)
  const locked=await edit({visibility:'school',password:'channel-pass-01'},2)
  assert.equal(locked.status,200);assert.equal(locked.result.passwordProtected,true)
  assert.equal((await post(manager,path+'/manager',{version:3,userId:manager.user.id,enabled:false})).status,403)
  const listing=(await get('/api/channels')).result.channels.find(c=>c.id===id)
  assert.equal(listing.lastMessage,null);assert.equal(listing.name,'새 이름')
  assert.equal((await get(path+'/messages')).status,404)
  assert.equal((await get('/api/search?q='+encodeURIComponent('보호된 대화'))).result.results.length,0)
  assert.equal((await post(guest,path+'/join',{password:'wrong'})).status,403)
  assert.equal((await edit({password:'channel-pass-02'},3)).status,200)
  assert.equal((await post(guest,path+'/join',{password:'channel-pass-01'})).status,403)
  assert.equal((await post(guest,path+'/join',{password:'channel-pass-02'})).status,200)
  assert.equal((await get(path+'/messages')).status,200)
  assert.equal((await post(guest,path+'/leave')).status,200)
  assert.equal((await edit({password:''},4)).result.passwordProtected,false)
  assert.equal((await get(path+'/messages')).status,200)
  assert.equal((await edit({visibility:'private'},5)).status,200)
  assert.ok(!(await get('/api/channels')).result.channels.some(c=>c.id===id))
  assert.equal((await post(manager,path+'/invite',{userIds:[guest.user.id]})).status,200)
  assert.equal((await get(path+'/messages')).status,200)
  assert.equal((await assign(false,6)).status,200)
  assert.equal((await edit({},7)).status,403)
})

test('보관한 채널은 메시지·첨부를 보존하고 쓰기를 막으며 복원 후 다시 쓸 수 있다', async t => {
  const f=await fixture(t), member=await f.createUser('reader'), id=randomUUID(), fileId=randomUUID(), messageId=randomUUID()
  const post=(path,input)=>f.api(path,{token:f.admin.token,method:'POST',input}),path=`/api/channels/${id}`
  await post('/api/channels',{id,name:'보관 검증',description:'',visibility:'private',memberIds:[member.user.id]})
  const upload=()=>f.api(`${path}/files`,{token:f.admin.token,method:'POST',raw:Buffer.from('preserved'),headers:{'Content-Type':'application/octet-stream','x-file-id':fileId,'x-file-name':'record.txt'}})
  assert.equal((await upload()).status,201)
  await post(`${path}/messages`,{id:messageId,body:'원본',fileIds:[fileId]})
  assert.equal((await post(`${path}/archive`,{version:1,archived:true})).status,200)
  assert.equal((await post(`${path}/messages`,{id:randomUUID(),body:'차단'})).status,409)
  assert.equal((await post(`${path}/messages`,{id:randomUUID(),parentId:messageId,body:'답글 차단'})).status,409)
  assert.equal((await upload()).status,409)
  for(const [op,input] of [['edit',{body:'변경',version:1}],['delete',{version:1}],['react',{emoji:'👍',active:true}],['pin',{pinned:true}]]) assert.equal((await post(`/api/messages/${messageId}/${op}`,input)).status,409)
  assert.equal((await post(`${path}/invite`,{userIds:[member.user.id]})).status,409)
  assert.equal((await post(`${path}/remove-member`,{version:2,userId:member.user.id})).status,409)
  assert.equal((await post(`${path}/settings`,{version:2,name:'변경',description:''})).status,409)
  assert.equal((await f.api(`/api/channel-files/${fileId}`,{token:member.token})).result.toString(),'preserved')
  assert.equal((await f.api(`${path}/messages`,{token:member.token})).result.messages[0].body,'원본')
  assert.equal((await f.snapshot()).channels.find(c=>c.id===id).archived,true)
  assert.equal((await f.api('/api/channels',{token:member.token})).result.channels.find(c=>c.id===id).archived,true)
  const reopened=openStore(f.path)
  try {assert.equal(reopened.prepare('SELECT archived FROM channel_settings WHERE channel_id=?').get(id).archived,1);assert.equal(reopened.prepare('PRAGMA user_version').get().user_version,10)} finally {reopened.close()}
  assert.equal((await post(`${path}/archive`,{version:2,archived:false})).status,200)
  assert.equal((await post(`${path}/messages`,{id:randomUUID(),body:'복원 후 대화'})).status,201)
})

async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'school-api-test-'))
  const path = join(root, 'school.sqlite')
  const db = openStore(path)
  let server
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  await initializeAdmin(db, 'admin', 'initial-password')
  server = createSchoolServer({ db, ...options })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, { token, method = 'GET', input, raw, headers = {} } = {}) => {
    const response = await testRequest(`${base}${path}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: input ? JSON.stringify(input) : raw
    })
    const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer())
    return { status: response.status, result }
  }
  const login = async (username, password = 'initial-password') => {
    const { status, result } = await api('/api/login', { method: 'POST', input: { username, password } })
    assert.equal(status, 200, JSON.stringify(result)); return result
  }
  const admin = await login('admin')
  const createUser = async (username) => {
    const created = await api('/api/users', { method: 'POST', token: admin.token, input: { username, name: username, department: '교무부', password: 'initial-password' } })
    assert.equal(created.status, 201)
    const person = await login(username)
    const changed = await api('/api/password', { method: 'POST', token: person.token, input: { currentPassword: 'initial-password', password: 'changed-password' } })
    assert.equal(changed.status, 200)
    return person
  }
  const snapshot = async (person = admin) => {
    const response = await api('/api/snapshot', { token: person.token })
    assert.equal(response.status, 200, JSON.stringify(response.result)); return response.result
  }
  const createTask = async (assignees, extra = {}) => {
    const input = { id: randomUUID(), title: '학교 업무', description: '공유할 내용', kind: 'shared', assigneeIds: assignees, participantIds: [], dueDate: '2030-03-02', dueTime: '16:30', ...extra }
    const result = await api('/api/tasks', { token: admin.token, method: 'POST', input })
    assert.equal(result.status, 201, JSON.stringify(result)); return input.id
  }
  return { root, path, db, api, login, admin, createUser, snapshot, createTask }
}

test('배정 정정은 개인별로 마감 알림을 중지하고 요청자 결정과 결과 알림을 한 번만 기록한다', async t => {
  const f = await fixture(t), a = await f.createUser('correct-a'), b = await f.createUser('correct-b')
  const taskId = await f.createTask([a.user.id,b.user.id], {kind:'submission', remindersEnabled:true, dueDate:'2000-01-01'})
  const call = (person, input, resolve = false) => f.api(`/api/tasks/${taskId}/corrections${resolve ? '/resolve' : ''}`, {token:person.token, method:'POST', input})
  const req = {id:randomUUID(), reason:'exempt', note:'다른 학년 업무입니다.'}
  assert.equal((await call(a,req)).status,200)
  assert.equal((await call(a,req)).status,200)
  assert.equal((await call(a,{...req,id:randomUUID()})).status,409)
  const original = (await f.snapshot(f.admin)).tasks.find(t=>t.id===taskId)
  assert.equal(original.pendingCorrections.length,1)
  assert.equal(original.pendingCorrections[0].note,req.note)
  assert.equal(original.status,'todo')
  assert.deepEqual((await f.snapshot(b)).tasks[0].pendingCorrections,[])
  assert.deepEqual(f.db.prepare('SELECT user_id FROM task_reminders WHERE task_id=?').all(taskId).map(r=>r.user_id),[b.user.id])
  assert.equal((await call(b,{id:req.id,decision:'exclude'},true)).status,403)
  assert.equal((await call(f.admin,{id:req.id,decision:'keep',reply:'  '},true)).status,400)
  const other = {id:randomUUID(),reason:'wrong'}
  assert.equal((await call(b,other)).status,200)
  assert.equal((await f.snapshot(f.admin)).tasks[0].pendingCorrections.length,2)
  assert.deepEqual((await f.snapshot(b)).tasks[0].pendingCorrections.map(r=>r.id),[other.id])
  assert.equal((await f.api(`/api/tasks/${taskId}/status`,{token:f.admin.token,method:'POST',input:{status:'done',memberId:b.user.id,version:original.version}})).status,200)
  assert.deepEqual((await f.snapshot(f.admin)).tasks[0].pendingCorrections.map(r=>r.id),[req.id])
  assert.equal((await call(f.admin,{id:req.id,decision:'exclude'},true)).status,200)
  assert.equal((await call(f.admin,{id:req.id,decision:'exclude'},true)).status,200)
  assert.equal((await call(f.admin,{id:req.id,decision:'keep',reply:'유지'},true)).status,409)
  const result = await f.snapshot(a), after = (await f.snapshot(f.admin)).tasks[0]
  assert.equal(result.tasks.length,0)
  assert.equal(result.notifications.length,1)
  assert.match(result.notifications[0].message,/제출 대상에서 제외/)
  assert.deepEqual(after.members.map(m=>m.userId),[b.user.id])
  assert.equal(after.status,'done')
  assert.equal(after.dueDate,original.dueDate)
})

test('배정 유지 사유와 다시 요청한 담당자 변경이 각각 올바른 교직원에게 전달된다', async t => {
  const f = await fixture(t), a = await f.createUser('redirect-a'), b = await f.createUser('redirect-b')
  const taskId = await f.createTask([a.user.id])
  const call = (who,input,resolve=false) => f.api(`/api/tasks/${taskId}/corrections${resolve ? '/resolve' : ''}`,{token:who.token,method:'POST',input})
  const input = {id:randomUUID(),reason:'wrong',suggestedId:b.user.id}
  assert.equal((await call(b,input)).status,403)
  assert.equal((await call(a,input)).status,200)
  assert.equal((await call(f.admin,{id:input.id,decision:'exclude'},true)).status,400)
  assert.equal((await call(f.admin,{id:input.id,decision:'keep',reply:'이번 주 대체 담당입니다.'},true)).status,200)
  const kept = await f.snapshot(a)
  assert.equal(kept.tasks[0].assignmentReply,'이번 주 대체 담당입니다.')
  assert.equal((await f.snapshot(f.admin)).tasks[0].assignmentReply,undefined)
  assert.equal(kept.tasks[0].pendingCorrections.length,0)
  assert.ok(kept.notifications.some(n=>n.message.includes('이번 주 대체 담당입니다.')))
  input.id = randomUUID()
  assert.equal((await call(a,input)).status,200)
  assert.equal((await call(f.admin,{id:input.id,decision:'replace',replacementId:b.user.id},true)).status,200)
  const reassigned = await f.snapshot(b)
  assert.deepEqual(reassigned.tasks[0].members.map(m=>m.userId),[b.user.id])
  assert.ok(reassigned.notifications.some(n=>n.message.includes('새 담당자')))
  assert.deepEqual((await f.snapshot(a)).tasks,[])
})

test('공지 열기·채널 읽음·답글은 명시적인 확인 기록을 대신하지 않는다', async t => {
  const f=await fixture(t), a=await f.createUser('notice-a'), b=await f.createUser('notice-b')
  const input={id:randomUUID(),title:'본관 공사 안내',body:'중앙 계단을 이용해 주세요.',endDate:'2099-12-31'}
  const post=(user,path,input)=>f.api(path,{token:user.token,method:'POST',input})
  const created=await post(f.admin,'/api/announcements',input)
  assert.equal(created.status,201);assert.equal(created.result.targetCount,2);assert.equal(created.result.acknowledgedCount,0)
  assert.equal((await f.snapshot(a)).pendingAnnouncements[0].id,input.id)
  const view=await f.api(`/api/announcements/${input.id}`,{token:a.token})
  assert.equal(view.status,200);assert.equal(view.result.recipients,undefined,'일반 대상자는 다른 사람의 확인 명단을 볼 수 없다')
  const history=await f.api(`/api/channels/${announcementChannelId}/messages`,{token:a.token})
  assert.equal(history.result.messages[0].announcementId,input.id)
  assert.equal(history.result.messages[0].announcement.title,input.title)
  assert.equal(history.result.messages[0].announcement.acknowledgedAt,null)
  assert.equal(history.result.messages[0].announcement.recipients,undefined)
  await post(a,`/api/channels/${announcementChannelId}/read`,{throughSeq:history.result.messages[0].seq})
  assert.equal((await post(a,`/api/channels/${announcementChannelId}/messages`,{id:randomUUID(),parentId:input.id,body:'확인 질문입니다.'})).status,201)
  assert.equal((await f.snapshot(a)).pendingAnnouncements.length,1)
  const ack=await post(a,`/api/announcements/${input.id}/acknowledge`,{userId:b.user.id})
  assert.equal(ack.status,200);assert.ok(ack.result.acknowledgedAt);assert.equal(ack.result.acknowledgedCount,1)
  assert.equal((await f.snapshot(a)).pendingAnnouncements.length,0)
  const confirmedHistory=await f.api(`/api/channels/${announcementChannelId}/messages`,{token:a.token})
  assert.equal(confirmedHistory.result.messages[0].announcement.acknowledgedAt,ack.result.acknowledgedAt)
  const otherThread=await f.api(`/api/channels/${announcementChannelId}/threads/${input.id}`,{token:b.token})
  assert.equal(otherThread.status,200)
  assert.equal(otherThread.result.root.announcement.acknowledgedAt,null,'확인 상태는 조회한 계정 기준이다')
  const noticeList=await f.api('/api/announcements',{token:a.token})
  assert.equal(noticeList.result.announcements[0].replyCount,1)
  assert.equal((await f.snapshot(b)).channels.find(c=>c.id===announcementChannelId).pendingAnnouncements,1)
  const again=await post(a,`/api/announcements/${input.id}/acknowledge`,{})
  assert.equal(again.result.acknowledgedAt,ack.result.acknowledgedAt,'중복 클릭은 최초 확인 시각을 유지한다')
  const authorView=await f.api(`/api/announcements/${input.id}`,{token:f.admin.token})
  assert.equal(authorView.result.recipients.find(r=>r.userId===a.user.id).acknowledgedAt,ack.result.acknowledgedAt)
  assert.equal(authorView.result.recipients.find(r=>r.userId===b.user.id).acknowledgedAt,null)
  assert.equal((await f.api(`/api/announcements/${input.id}`)).status,401)
})

test('공지 재시도는 중복되지 않고 등록 시 대상을 유지하며 원문 변경을 차단한다', async t => {
  const f=await fixture(t), a=await f.createUser('notice-writer'), b=await f.createUser('notice-reader')
  const input={id:randomUUID(),title:'행정실 안내',body:'다음 주 공사 일정입니다.'}
  const post=(user,path,input)=>f.api(path,{token:user.token,method:'POST',input})
  assert.equal((await post(a,'/api/announcements',input)).status,201)
  const late=await f.createUser('notice-new-staff')
  assert.equal((await post(a,'/api/announcements',input)).result.targetCount,2)
  assert.equal((await post(a,'/api/announcements',{...input,body:'몰래 수정'})).status,409)
  assert.equal((await post(b,'/api/announcements',input)).status,409)
  assert.equal((await f.snapshot(late)).pendingAnnouncements.length,0)
  assert.ok((await f.snapshot(late)).channels.some(c=>c.id===announcementChannelId),'나중에 등록된 계정도 학교공지에 참여한다')
  assert.equal((await post(late,`/api/announcements/${input.id}/acknowledge`,{})).status,403)
  for(const op of ['edit','delete']) assert.equal((await post(a,`/api/messages/${input.id}/${op}`,{version:1,body:'변경'})).status,409)
  assert.equal((await post(a,`/api/channels/${announcementChannelId}/leave`,{})).status,400)
  assert.equal((await post(a,`/api/channels/${announcementChannelId}/messages`,{id:randomUUID(),body:'일반 글'})).status,400)
  assert.equal((await f.api('/api/announcements?filter=active',{token:b.token})).result.announcements.length,1)
})

test('공지는 종료·기간 만료 시 미확인에서 제외하고 지난 공지와 확인 기록을 보존한다', async t => {
  const f=await fixture(t), a=await f.createUser('notice-finish'), post=(user,path,input)=>f.api(path,{token:user.token,method:'POST',input})
  const first={id:randomUUID(),title:'완료할 공사',body:'공사 안내'}
  await post(f.admin,'/api/announcements',first)
  assert.equal((await post(a,`/api/announcements/${first.id}/archive`,{archived:true})).status,403)
  await post(a,`/api/announcements/${first.id}/acknowledge`,{})
  assert.equal((await post(f.admin,`/api/announcements/${first.id}/archive`,{archived:true})).status,200)
  await post(f.admin,'/api/announcements',{id:randomUUID(),title:'지난 안내',body:'기간 종료',endDate:'2020-01-01'})
  assert.equal((await f.snapshot(a)).pendingAnnouncements.length,0)
  const archived=await f.api('/api/announcements?filter=archived',{token:a.token})
  assert.equal(archived.result.announcements.length,2);assert.ok(archived.result.announcements.find(n=>n.id===first.id).acknowledgedAt)
  assert.equal((await post(a,`/api/announcements/${first.id}/acknowledge`,{})).status,409)
  assert.equal((await post(f.admin,'/api/announcements',{id:randomUUID(),title:'날짜 오류',body:'본문',endDate:'2026-02-30'})).status,400)
  assert.equal((await f.api('/api/announcements?offset=-1',{token:a.token})).status,400)
})

test('공지 첨부는 게시와 함께 공개되며 확인 기록은 백업·재시작 후에도 유지된다', async t => {
  const f=await fixture(t), a=await f.createUser('notice-file'), id=randomUUID(),fileId=randomUUID(),content=Buffer.from('공사 구역 안내도')
  const upload=await f.api(`/api/channels/${announcementChannelId}/files`,{token:f.admin.token,method:'POST',raw:content,headers:{'X-File-Id':fileId,'X-File-Name':encodeURIComponent('공사구역.txt'),'Content-Type':'application/octet-stream'}})
  assert.equal(upload.status,201)
  const created=await f.api('/api/announcements',{token:f.admin.token,method:'POST',input:{id,title:'첨부 공지',body:'안내도를 확인해 주세요.',fileIds:[fileId]}})
  assert.equal(created.status,201);assert.equal(created.result.files[0].id,fileId)
  assert.deepEqual((await f.api(`/api/channel-files/${fileId}`,{token:a.token})).result,content)
  await f.api(`/api/announcements/${id}/acknowledge`,{token:a.token,method:'POST',input:{}})
  const path=join(f.root,'notice-backup.sqlite');backupDatabase(f.path,path)
  const db=openStore(path)
  try { assert.equal(db.prepare('PRAGMA user_version').get().user_version,10);assert.ok(db.prepare('SELECT acknowledged_at FROM announcement_recipients WHERE announcement_id=? AND user_id=?').get(id,a.user.id).acknowledged_at);assert.deepEqual(Buffer.from(db.prepare('SELECT content FROM channel_files WHERE id=?').get(fileId).content),content);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM announcements').get().n,1) } finally {db.close()}
  const invalid=await f.api('/api/announcements',{token:a.token,method:'POST',input:{id:randomUUID(),title:'도용',body:'불가',fileIds:[fileId]}})
  assert.equal(invalid.status,409);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM announcements').get().n,1)
})

test('일반 안내는 확인 요청 없이 읽음 처리되며 분류와 미확인 필터를 함께 적용한다', async t => {
  const f=await fixture(t), reader=await f.createUser('notice-filter')
  const post=(path,input)=>f.api(path,{token:f.admin.token,method:'POST',input})
  const general={id:randomUUID(),title:'행사 안내',body:'다음 주 행사',category:'event',requiresAcknowledgment:false,audienceMode:'all'}
  const required={id:randomUUID(),title:'시설 점검',body:'점검 구역 확인',category:'safety',requiresAcknowledgment:true}
  assert.equal((await post('/api/announcements',general)).status,201)
  await post('/api/announcements',required)
  let snapshot=await f.snapshot(reader)
  assert.deepEqual(snapshot.pendingAnnouncements.map(a=>a.id),[required.id])
  assert.equal(snapshot.announcementNotifications.length,2)
  const generalView=await f.api(`/api/announcements/${general.id}`,{token:reader.token})
  assert.equal(generalView.result.requiresAcknowledgment,false)
  assert.equal(generalView.result.isRead,false)
  assert.equal(generalView.result.targetCount,0)
  assert.equal((await f.api(`/api/announcements/${general.id}/acknowledge`,{token:reader.token,method:'POST',input:{}})).status,400)
  await f.api(`/api/announcements/${general.id}/read`,{token:reader.token,method:'POST',input:{}})
  await f.api(`/api/announcements/${required.id}/read`,{token:reader.token,method:'POST',input:{}})
  snapshot=await f.snapshot(reader)
  assert.equal(snapshot.announcementNotifications.length,0)
  assert.equal(snapshot.channels.find(c=>c.id===announcementChannelId).unread,0)
  assert.equal(snapshot.pendingAnnouncements.length,1,'열람은 명시적 확인을 대신하지 않는다')
  const list=async query=>(await f.api('/api/announcements?'+query,{token:reader.token})).result.announcements
  assert.ok((await list('')).every(a=>a.isRead),'일반 공지와 확인 요청 공지 모두 열람 상태를 반환한다')
  assert.equal((await list('unreadOnly=true')).length,0)
  assert.equal((await list('unreadOnly=true&pendingOnly=true')).length,0)
  assert.deepEqual((await list('category=event')).map(a=>a.id),[general.id])
  assert.equal((await list('category=event&pendingOnly=true')).length,0)
  assert.deepEqual((await list('category=safety&pendingOnly=true&q=시설')).map(a=>a.id),[required.id])
  await post(`/api/announcements/${required.id}/archive`,{archived:true})
  assert.equal((await list('category=safety')).length,0)
  assert.equal((await list('category=safety&filter=archived')).length,1)
  for(const extra of [{category:'invalid'},{requiresAcknowledgment:'yes'},{audienceMode:'unknown'},{audienceMode:'selected',recipientIds:[]},{audienceMode:'selected',departmentNames:['없는 부서']},{audienceMode:'all',recipientIds:[reader.user.id]}]) {
    assert.equal((await post('/api/announcements',{id:randomUUID(),title:'잘못된 선택',body:'본문',...extra})).status,400)
  }
})

test('내가 쓴 공지는 분류·검색·보관함과 함께 페이지 단위로 조회한다', async t => {
  const f=await fixture(t), writer=await f.createUser('notice-mine'), other=await f.createUser('notice-other')
  const create=async (person,extra={})=>{
    const id=randomUUID()
    const response=await f.api('/api/announcements',{token:person.token,method:'POST',input:{id,title:'분류 검증',body:'안내 본문',category:'academic',requiresAcknowledgment:false,...extra}})
    assert.equal(response.status,201)
    return id
  }
  const ids=[]
  for(let i=0;i<51;i++)ids.push(await create(writer))
  await create(other)
  const adminId=await create(writer,{title:'행정 검색표식',category:'admin'})
  const expired=await create(writer,{endDate:'2000-01-01'})
  const archived=await create(writer)
  await f.api(`/api/announcements/${archived}/archive`,{token:writer.token,method:'POST',input:{archived:true}})
  const list=async(query,person=writer)=>{
    const response=await f.api('/api/announcements?'+query,{token:person.token})
    assert.equal(response.status,200)
    return response.result
  }
  const first=await list('mineOnly=true&category=academic'), second=await list('mineOnly=true&category=academic&offset=50')
  assert.equal(first.announcements.length,50);assert.equal(first.hasMore,true)
  assert.equal(second.announcements.length,1);assert.equal(second.hasMore,false)
  assert.deepEqual(new Set([...first.announcements,...second.announcements].map(a=>a.id)),new Set(ids))
  assert.ok(first.announcements.every(a=>a.authorId===writer.user.id))
  assert.ok(first.announcements.every(a=>a.isRead),'내가 작성한 공지는 안 읽음으로 표시하지 않는다')
  const unreadFirst=await list('unreadOnly=true&category=academic',other), unreadSecond=await list('unreadOnly=true&category=academic&offset=50',other)
  assert.equal(unreadFirst.hasMore,true);assert.equal(unreadSecond.hasMore,false)
  assert.deepEqual(new Set([...unreadFirst.announcements,...unreadSecond.announcements].map(a=>a.id)),new Set(ids),'안 읽음 필터는 페이지를 나누기 전에 적용한다')
  assert.ok(unreadFirst.announcements.every(a=>!a.isRead))
  assert.deepEqual((await list('unreadOnly=true&category=admin&q=검색표식',other)).announcements.map(a=>a.id),[adminId])
  assert.equal((await list('unreadOnly=true&mineOnly=true',other)).announcements.length,0)
  assert.deepEqual((await list('mineOnly=true&category=admin&q=검색표식')).announcements.map(a=>a.id),[adminId])
  assert.deepEqual(new Set((await list('mineOnly=true&filter=archived&category=academic')).announcements.map(a=>a.id)),new Set([expired,archived]))
  assert.equal((await list('mineOnly=true&pendingOnly=true')).announcements.length,0)
  assert.equal((await list('mineOnly=true',other)).announcements.length,1)
  assert.equal((await list('mineOnly=true',f.admin)).announcements.length,0,'관리자라도 내 공지 필터는 본인이 쓴 공지만 반환')
})

test('공지 읽음·확인 필요·확인 완료와 안 읽음 필터는 계정별로 일치한다', async t => {
  const f=await fixture(t), reader=await f.createUser('read-state'), outsider=await f.createUser('read-outsider')
  const post=(user,path,input={})=>f.api(path,{token:user.token,method:'POST',input})
  const create=async extra=>{
    const id=randomUUID()
    assert.equal((await post(f.admin,'/api/announcements',{id,title:'읽음 구분',body:'본문',category:'admin',...extra})).status,201)
    return id
  }
  const unreadRequired=await create({}), readRequired=await create({}), confirmed=await create({}), general=await create({requiresAcknowledgment:false})
  const restricted=await create({audienceMode:'selected',recipientIds:[outsider.user.id]})
  const list=async query=>(await f.api('/api/announcements?'+query,{token:reader.token})).result.announcements
  const ids=rows=>new Set(rows.map(a=>a.id))
  assert.deepEqual(ids(await list('unreadOnly=true')),new Set([unreadRequired,readRequired,confirmed,general]))
  assert.equal((await f.api(`/api/announcements/${restricted}/read`,{token:reader.token,method:'POST',input:{}})).status,403)
  await post(reader,`/api/announcements/${readRequired}/read`)
  await post(reader,`/api/announcements/${general}/read`)
  const ack=await post(reader,`/api/announcements/${confirmed}/acknowledge`)
  assert.equal(ack.result.isRead,true,'명시적인 확인 완료는 읽음도 충족한다')
  assert.ok(ack.result.acknowledgedAt)
  assert.deepEqual(ids(await list('unreadOnly=true')),new Set([unreadRequired]))
  assert.deepEqual(ids(await list('pendingOnly=true')),new Set([unreadRequired,readRequired]))
  assert.deepEqual(ids(await list('unreadOnly=true&pendingOnly=true')),new Set([unreadRequired]))
  const rows=await list('')
  assert.equal(rows.find(a=>a.id===readRequired).isRead,true)
  assert.equal(rows.find(a=>a.id===readRequired).acknowledgedAt,null)
  assert.deepEqual(ids((await f.snapshot(reader)).announcementNotifications),new Set([unreadRequired]))
  assert.equal((await f.api(`/api/announcements/${readRequired}`,{token:outsider.token})).result.isRead,false,'다른 계정의 열람 기록을 공유하지 않는다')
  await post(f.admin,`/api/announcements/${unreadRequired}/archive`,{archived:true})
  assert.equal((await list('unreadOnly=true')).length,0)
  assert.equal((await list('filter=archived&unreadOnly=true'))[0].isRead,false,'지난 공지도 읽음 상태를 유지한다')
})

test('일부 대상 공지는 검색·대화·답글·첨부·알림에서 일관되게 접근을 제한한다', async t => {
  const f=await fixture(t), writer=await f.createUser('notice-owner'), reader=await f.createUser('notice-selected'), outsider=await f.createUser('notice-outside')
  const post=(person,path,input)=>f.api(path,{token:person.token,method:'POST',input})
  const id=randomUUID(), replyId=randomUUID(), fileId=randomUUID(), content=Buffer.from('대상에게만 보이는 첨부')
  await f.api(`/api/channels/${announcementChannelId}/files`,{token:writer.token,method:'POST',raw:content,headers:{'X-File-Id':fileId,'X-File-Name':encodeURIComponent('대상한정.txt'),'Content-Type':'application/octet-stream'}})
  const input={id,title:'대상한정 안내',body:'대상한정 본문',category:'admin',audienceMode:'selected',recipientIds:[reader.user.id],requiresAcknowledgment:true,fileIds:[fileId]}
  assert.equal((await post(writer,'/api/announcements',input)).status,201)
  assert.equal((await post(reader,`/api/channels/${announcementChannelId}/messages`,{id:replyId,parentId:id,body:'대상한정 답글'})).status,201)
  assert.equal((await post(reader,`/api/channels/${announcementChannelId}/messages`,{id:randomUUID(),parentId:id,body:'외부 멘션',mentionIds:[outsider.user.id]})).status,400)
  await post(writer,`/api/messages/${id}/pin`,{pinned:true})
  for(const path of [`/api/announcements/${id}`,`/api/channels/${announcementChannelId}/threads/${id}`,`/api/channel-files/${fileId}`]) assert.equal((await f.api(path,{token:outsider.token})).status,403,path)
  for(const suffix of ['read','acknowledge','archive']) assert.equal((await post(outsider,`/api/announcements/${id}/${suffix}`,{archived:true})).status,403)
  for(const suffix of ['react','pin']) assert.equal((await post(outsider,`/api/messages/${replyId}/${suffix}`,{emoji:'👍',active:true,pinned:true})).status,403)
  assert.equal((await post(outsider,`/api/channels/${announcementChannelId}/messages`,{id:randomUUID(),parentId:id,body:'접근 시도'})).status,403)
  for(const suffix of ['read','follow']) assert.equal((await post(outsider,`/api/channels/${announcementChannelId}/threads/${id}/${suffix}`,{throughSeq:1,followed:true})).status,403)
  for(const query of ['', '?after=0', '?catchup=1', '?before=999999']) assert.equal((await f.api(`/api/channels/${announcementChannelId}/messages${query}`,{token:outsider.token})).result.messages.length,0)
  for(const kind of ['messages','files','pinned']) assert.equal((await f.api(`/api/search?q=대상한정&kind=${kind}`,{token:outsider.token})).result.results.length,0)
  assert.equal((await f.api(`/api/channels/${announcementChannelId}/updates?after=0`,{token:outsider.token})).result.messages.length,0)
  assert.equal((await f.api('/api/announcements',{token:outsider.token})).result.announcements.length,0)
  const snapshot=await f.snapshot(outsider), channel=snapshot.channels.find(c=>c.id===announcementChannelId)
  assert.equal(channel.unread,0);assert.equal(channel.lastMessage,null);assert.equal(snapshot.pendingAnnouncements.length,0);assert.equal(snapshot.announcementNotifications.length,0)
  for(const person of [writer,reader,f.admin]) assert.equal((await f.api(`/api/announcements/${id}`,{token:person.token})).status,200)
  assert.deepEqual((await f.api(`/api/channel-files/${fileId}`,{token:reader.token})).result,content)
  assert.equal((await f.snapshot(reader)).pendingAnnouncements.length,1)
})

test('소속 선택은 중복 없이 게시 시점의 대상을 확정하고 재시도와 백업에서 보존한다', async t => {
  const f=await fixture(t), a=await f.createUser('notice-grade-a'), b=await f.createUser('notice-grade-b'), c=await f.createUser('notice-office')
  f.db.prepare('UPDATE users SET department=? WHERE id IN (?,?)').run('1학년',a.user.id,b.user.id)
  f.db.prepare('UPDATE users SET department=? WHERE id=?').run('행정실',c.user.id)
  const input={id:randomUUID(),title:'학년 협의',body:'협의 안내',category:'academic',audienceMode:'selected',departmentNames:['1학년'],recipientIds:[a.user.id],requiresAcknowledgment:true}
  const post=()=>f.api('/api/announcements',{token:f.admin.token,method:'POST',input})
  const created=await post();assert.equal(created.status,201);assert.equal(created.result.targetCount,2)
  await f.api(`/api/announcements/${input.id}/acknowledge`,{token:a.token,method:'POST',input:{}})
  f.db.prepare('UPDATE users SET department=? WHERE id=?').run('행정실',a.user.id)
  f.db.prepare('UPDATE users SET department=? WHERE id=?').run('1학년',c.user.id)
  const retry=await post();assert.equal(retry.result.targetCount,2);assert.equal(retry.result.acknowledgedCount,1)
  assert.equal((await f.api(`/api/announcements/${input.id}`,{token:a.token})).status,200)
  assert.equal((await f.api(`/api/announcements/${input.id}`,{token:c.token})).status,403)
  const path=join(f.root,'target-backup.sqlite');backupDatabase(f.path,path);const copy=openStore(path)
  try { assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM announcement_audience WHERE announcement_id=?').get(input.id).n,2);assert.equal(copy.prepare('SELECT category FROM announcements WHERE id=?').get(input.id).category,'academic') } finally {copy.close()}
})

test('기존 공지의 분류·대상 기본값을 이전하면서 확인 기록과 재시도 서명을 보존한다', async t => {
  const f=await fixture(t), a=await f.createUser('notice-migration'), input={id:randomUUID(),title:'기존 공지',body:'기존 본문'}
  await f.api('/api/announcements',{token:f.admin.token,method:'POST',input})
  await f.api(`/api/announcements/${input.id}/acknowledge`,{token:a.token,method:'POST',input:{}})
  const signature=f.db.prepare('SELECT signature FROM announcements WHERE id=?').get(input.id).signature
  for(const name of ['category','requires_ack','audience_mode','audience_label','audience_count']) f.db.exec(`ALTER TABLE announcements DROP COLUMN ${name}`)
  f.db.exec('DROP TABLE announcement_audience; DROP TABLE announcement_reads; PRAGMA user_version=7')
  const path=join(f.root,'legacy.sqlite');backupDatabase(f.path,path);const migrated=openStore(path)
  try {
    const row=migrated.prepare('SELECT * FROM announcements WHERE id=?').get(input.id)
    assert.equal(row.category,'other');assert.equal(row.requires_ack,1);assert.equal(row.audience_mode,'all');assert.equal(row.audience_count,1);assert.equal(row.signature,signature)
    assert.ok(migrated.prepare('SELECT acknowledged_at FROM announcement_recipients WHERE announcement_id=? AND user_id=?').get(input.id,a.user.id).acknowledged_at)
  } finally {migrated.close()}
})

test('채널은 공개 범위와 계정 권한을 지키며 재전송을 중복 저장하지 않는다', async (t) => {
  const f = await fixture(t)
  const a = await f.createUser('channel-a'), b = await f.createUser('channel-b'), outsider = await f.createUser('channel-outside')
  const channelId = randomUUID()
  const request = (person, path, input) => f.api(path, { token: person.token, method: 'POST', input })
  const created = await request(a, '/api/channels', { id: channelId, name: '1학년 협의', description: '선택한 교직원 대화', visibility: 'private', memberIds: [b.user.id] })
  assert.equal(created.status, 201)
  assert.equal((await request(a, '/api/channels', { id: channelId })).status, 200)
  assert.equal((await f.snapshot(a)).channels.length, 3)
  assert.equal((await f.snapshot(b)).channels.length, 3)
  assert.equal((await f.snapshot(outsider)).channels.length, 2)
  assert.equal((await f.snapshot()).channels.length, 2, '관리자도 초대되지 않은 채널은 볼 수 없다')
  for (const person of [outsider, f.admin]) {
    assert.equal((await f.api(`/api/channels/${channelId}/messages`, { token: person.token })).status, 404)
    assert.equal((await request(person, `/api/channels/${channelId}/messages`, { id: randomUUID(), body: '비공개 접근' })).status, 404)
    assert.equal((await request(person, `/api/channels/${channelId}/read`, { throughSeq: 1 })).status, 404)
  }
  const publicId = randomUUID()
  assert.equal((await request(a, '/api/channels', { id: publicId, name: '전체', visibility: 'school', memberIds: [] })).status, 201)
  const publicChannel = (await f.snapshot(a)).channels.find(channel => channel.id === publicId)
  assert.equal(publicChannel.visibility, 'school')
  assert.equal(publicChannel.canManage, true)
  assert.deepEqual(publicChannel.memberIds, [a.user.id])
  const message = { id: randomUUID(), body: '회의 자료를 함께 확인해 주세요.\n금요일까지 의견 부탁드립니다.' }
  assert.equal((await request(a, `/api/channels/${channelId}/messages`, message)).status, 201)
  assert.equal((await request(a, `/api/channels/${channelId}/messages`, message)).status, 200)
  assert.equal((await request(b, `/api/channels/${channelId}/messages`, message)).status, 409)
  const history = await f.api(`/api/channels/${channelId}/messages`, { token: b.token })
  assert.equal(history.result.messages.length, 1)
  assert.equal(history.result.messages[0].body, message.body)
  assert.equal((await f.snapshot(b)).channels.find((c) => c.id === channelId).unread, 1)
  assert.equal((await f.snapshot(a)).channels.find((c) => c.id === channelId).unread, 0)
  assert.equal(JSON.stringify(await f.snapshot(outsider)).includes(message.body), false)
  assert.equal((await request(a, `/api/channels/${channelId}/messages`, { id: randomUUID(), body: ' '.repeat(10) })).status, 400)
  assert.equal((await request(a, `/api/channels/${channelId}/messages`, { id: randomUUID(), body: '가'.repeat(5001) })).status, 400)
})

test('채널 대화의 이전·새 메시지 조회와 읽음 위치는 누락·역행 없이 동작한다', async (t) => {
  const f = await fixture(t), teacher = await f.createUser('channel-reader')
  const channelId = (await f.snapshot()).channels[0].id
  const insert = f.db.prepare('INSERT INTO channel_messages(id,channel_id,author_id,body,created_at) VALUES (?,?,?,?,?)')
  for (let i = 0; i < 235; i++) insert.run(randomUUID(), channelId, f.admin.user.id, `대화 ${i}`, new Date().toISOString())
  const history = (query = '') => f.api(`/api/channels/${channelId}/messages${query}`, { token: teacher.token })
  const latest = (await history()).result
  assert.equal(latest.messages.length, 100)
  assert.equal(latest.hasMore, true)
  assert.equal(latest.messages[0].body, '대화 135')
  const older = (await history(`?before=${latest.messages[0].seq}`)).result
  assert.equal(older.messages[0].body, '대화 35')
  const oldest = (await history(`?before=${older.messages[0].seq}`)).result
  assert.equal(oldest.messages.length, 35)
  assert.equal(oldest.hasMore, false)
  const increment = (await history('?after=1')).result
  assert.equal(increment.messages[0].body, '대화 1')
  assert.equal(increment.messages.length, 100)
  assert.equal(increment.hasMore, true)
  assert.equal((await history('?before=bad')).status, 400)
  assert.equal((await history('?after=1&before=5')).status, 400)
  const read = (seq) => f.api(`/api/channels/${channelId}/read`, { token: teacher.token, method: 'POST', input: { throughSeq: seq } })
  assert.equal((await read(99999)).status, 400)
  assert.equal((await read(230)).status, 200)
  assert.equal((await read(100)).status, 200)
  assert.equal((await f.snapshot(teacher)).channels[0].unread, 5)
  assert.equal((await read(235)).status, 200)
  assert.equal((await f.snapshot(teacher)).channels[0].unread, 0)
  await f.api(`/api/users/${teacher.user.id}`, { token: f.admin.token, method: 'PATCH', input: { active: false } })
  assert.equal((await history()).status, 401)
})

test('기존 데이터베이스에 채널을 추가하고 백업에서 대화와 읽음 상태를 복구한다', async (t) => {
  const f = await fixture(t), teacher = await f.createUser('backup-chat')
  const taskId = await f.createTask([teacher.user.id])
  const channelId = (await f.snapshot()).channels[0].id
  const sent = await f.api(`/api/channels/${channelId}/messages`, { token: f.admin.token, method: 'POST', input: { id: randomUUID(), body: '백업되는 대화 내용' } })
  await f.api(`/api/channels/${channelId}/read`, { token: teacher.token, method: 'POST', input: { throughSeq: sent.result.seq } })
  const backup = join(f.root, 'channel-backup.sqlite')
  backupDatabase(f.path, backup)
  const restored = openStore(backup)
  try {
    assert.equal(restored.prepare('SELECT body FROM channel_messages').get().body, '백업되는 대화 내용')
    assert.equal(restored.prepare('SELECT last_seq FROM channel_reads').get().last_seq, sent.result.seq)
    assert.equal(restored.prepare('SELECT id FROM tasks').get().id, taskId)
    assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM channels').get().n, 2)
  } finally { restored.close() }
  // Reopening a pre-channel schema migrates additively without replacing task data.
  const legacyPath = join(f.root, 'legacy.sqlite')
  backupDatabase(f.path, legacyPath)
  const legacy = openStore(legacyPath)
  legacy.exec('DROP TABLE thread_subscriptions; DROP TABLE channel_preferences; DROP TABLE channel_files; DROP TABLE channel_reads; DROP TABLE channel_messages; DROP TABLE channel_members; DROP TABLE channels; PRAGMA user_version=1;')
  legacy.close()
  const upgraded = openStore(legacyPath)
  try { assert.equal(upgraded.prepare('SELECT id FROM tasks').get().id, taskId); assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM channels').get().n, 2) } finally { upgraded.close() }
})

test('학교 계정은 쿨메신저 없이 로그인하며 임시 비밀번호 변경을 강제한다', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.api('/api/snapshot')).status, 401)
  assert.equal((await f.api('/api/users', { method: 'POST', token: f.admin.token, input: { username: 'teacher', name: '담당 교사', department: '1학년', password: 'initial-password' } })).status, 201)
  const teacher = await f.login('teacher')
  const initial = await f.snapshot(teacher)
  assert.equal(initial.user.mustChangePassword, true)
  assert.deepEqual(initial.users, [])
  assert.equal((await f.api('/api/tasks', { method: 'POST', token: teacher.token, input: {} })).status, 403)
  assert.equal((await f.api('/api/password', { method: 'POST', token: teacher.token, input: { currentPassword: 'wrong', password: 'new-password' } })).status, 403)
  assert.equal((await f.api('/api/password', { method: 'POST', token: teacher.token, input: { currentPassword: 'initial-password', password: 'new-password' } })).status, 200)
  assert.equal((await f.snapshot(teacher)).user.mustChangePassword, false)
  const snapshot = await f.snapshot()
  assert.ok(snapshot.channels.every(channel => typeof channel.passwordProtected === 'boolean'))
  const withoutProtectionFlag = JSON.stringify(snapshot, (key, value) =>
    key === 'passwordProtected' && typeof value === 'boolean' ? undefined : value)
  assert.equal(withoutProtectionFlag.includes('password'), false)
  assert.equal((await f.api('/api/users', { method: 'POST', token: teacher.token, input: {} })).status, 403)
})

test('공동 업무 권한, 최종 확인, 충돌 감지, 생성 재시도를 검증한다', async (t) => {
  const f = await fixture(t)
  const teacher = await f.createUser('teacher'), participant = await f.createUser('participant'), outsider = await f.createUser('outsider')
  const id = await f.createTask([teacher.user.id], { participantIds: [participant.user.id] })
  assert.equal((await f.snapshot(teacher)).tasks.length, 1)
  assert.equal((await f.snapshot(participant)).tasks.length, 1)
  assert.equal((await f.snapshot(outsider)).tasks.length, 0)
  const change = (person, status, version = 1) => f.api(`/api/tasks/${id}/status`, { token: person.token, method: 'POST', input: { status, version } })
  assert.equal((await change(outsider, 'doing')).status, 403)
  assert.equal((await change(participant, 'doing')).status, 403)
  assert.equal((await change(teacher, 'done')).status, 403)
  assert.equal((await change(teacher, 'review')).status, 200)
  assert.equal((await change(f.admin, 'done')).status, 409)
  assert.equal((await change(f.admin, 'done', 2)).status, 200)
  assert.equal((await change(teacher, 'doing', 3)).status, 403)
  assert.equal((await change(f.admin, 'todo', 3)).status, 200)
  assert.equal((await f.api('/api/tasks', { method: 'POST', token: f.admin.token, input: { id } })).status, 200)
  assert.equal((await f.snapshot()).tasks.length, 1)
  assert.equal((await f.api(`/api/tasks/${id}`, { token: teacher.token, method: 'PATCH', input: { title: '변경', description: '', dueDate: '', dueTime: '', version: 4 } })).status, 403)
  assert.equal((await f.api(`/api/tasks/${id}`, { token: f.admin.token, method: 'PATCH', input: { title: '기한 변경', description: '', dueDate: '2030-03-05', dueTime: '', version: 4 } })).status, 200)
  assert.equal((await f.snapshot(teacher)).tasks[0].dueDate, '2030-03-05')
})

test('개별 제출은 사람별로 확인하며 다른 제출물과 댓글을 공개하지 않는다', async (t) => {
  const f = await fixture(t)
  const a = await f.createUser('teacher-a'), b = await f.createUser('teacher-b'), outsider = await f.createUser('outside')
  const id = await f.createTask([a.user.id, b.user.id], { kind: 'submission' })
  const status = async (person, memberId, value) => {
    const task = (await f.snapshot()).tasks[0]
    return f.api(`/api/tasks/${id}/status`, { method: 'POST', token: person.token, input: { version: task.version, memberId, status: value } })
  }
  assert.equal((await status(a, b.user.id, 'review')).status, 403)
  assert.equal((await status(a, a.user.id, 'review')).status, 200)
  assert.equal((await status(f.admin, a.user.id, 'done')).status, 200)
  assert.notEqual((await f.snapshot()).tasks[0].status, 'done')
  assert.equal((await status(b, b.user.id, 'review')).status, 200)
  assert.equal((await status(f.admin, b.user.id, 'done')).status, 200)
  assert.equal((await f.snapshot()).tasks[0].status, 'done')
  const commentId = randomUUID()
  const addComment = () => f.api(`/api/tasks/${id}/comments`, { method: 'POST', token: a.token, input: { id: commentId, body: '나의 제출 설명' } })
  assert.equal((await addComment()).status, 201)
  assert.equal((await addComment()).status, 200)
  assert.equal((await f.snapshot(a)).tasks[0].comments.length, 1)
  assert.equal((await f.snapshot(b)).tasks[0].comments.length, 0)
  assert.equal((await f.snapshot()).tasks[0].comments.length, 1)
  const fileId = randomUUID(), content = Buffer.from('학교 제출 자료')
  assert.equal((await f.api(`/api/tasks/${id}/files`, { method: 'POST', token: a.token, raw: content, headers: { 'X-File-Id': fileId, 'X-File-Name': encodeURIComponent('연수 이수증.txt') } })).status, 201)
  assert.equal((await f.snapshot(b)).tasks[0].files.length, 0)
  assert.equal((await f.api(`/api/files/${fileId}`, { token: b.token })).status, 403)
  assert.equal((await f.api(`/api/files/${fileId}`, { token: outsider.token })).status, 403)
  assert.deepEqual((await f.api(`/api/files/${fileId}`, { token: f.admin.token })).result, content)
  assert.deepEqual((await f.api(`/api/files/${fileId}`, { token: a.token })).result, content)
})

test('업무 새 소식은 본인 알림만 읽고 나중에 도착한 답글과 다른 업무를 보존한다', async t => {
  const f=await fixture(t), a=await f.createUser('news-a'), b=await f.createUser('news-b')
  const id=await f.createTask([a.user.id],{participantIds:[b.user.id]})
  const other=await f.createTask([a.user.id])
  const post=(person,path,input)=>f.api(path,{token:person.token,method:'POST',input})
  const first=randomUUID(), second=randomUUID()
  await post(b,`/api/tasks/${id}/comments`,{id:first,body:'첫 답글'})
  const before=(await f.snapshot(a)).notifications.filter(n=>n.taskId===id)
  assert.equal(before.find(n=>n.commentId===first)?.message,'news-b님이 답글을 남겼습니다.')
  assert.equal((await f.snapshot(b)).notifications.some(n=>n.commentId===first),false)
  await post(b,`/api/tasks/${id}/comments`,{id:second,body:'읽는 동안 도착'})
  const foreign=(await f.snapshot(b)).notifications[0].id
  assert.equal((await post(a,'/api/notifications/read',{ids:[...before.map(n=>n.id),foreign]})).status,200)
  const after=(await f.snapshot(a)).notifications
  assert.ok(after.some(n=>n.commentId===second))
  assert.ok(after.some(n=>n.taskId===other))
  assert.ok(!after.some(n=>before.some(old=>old.id===n.id)))
  assert.ok((await f.snapshot(b)).notifications.some(n=>n.id===foreign))
  for(const ids of [[],[0],['1'],Array(501).fill(1)]) assert.equal((await post(a,'/api/notifications/read',{ids})).status,400)
  // Unread counters must include more than the old 100-notification snapshot limit.
  for(let i=0;i<101;i++) f.db.prepare('INSERT INTO notifications(user_id,task_id,message,created_at) VALUES (?,?,?,?)').run(a.user.id,other,'변경 소식',new Date().toISOString())
  assert.equal((await f.snapshot(a)).notifications.length,103)
  const reopened=openStore(f.path)
  try {assert.equal(reopened.prepare('SELECT comment_id FROM notifications WHERE user_id=? AND comment_id=?').get(a.user.id,second).comment_id,second)} finally {reopened.close()}
})

test('개별 제출 답글·첨부·상태 알림은 요청자와 해당 제출자에게만 전달한다', async t => {
  const f=await fixture(t), a=await f.createUser('private-a'), b=await f.createUser('private-b')
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission'})
  const post=(person,path,input)=>f.api(path,{token:person.token,method:'POST',input})
  const commentId=randomUUID()
  await post(a,`/api/tasks/${id}/comments`,{id:commentId,body:'비공개 제출 설명'})
  const state=async(person,memberId,status)=>post(person,`/api/tasks/${id}/status`,{version:(await f.snapshot()).tasks.find(t=>t.id===id).version,memberId,status})
  await state(a,a.user.id,'review')
  await f.api(`/api/tasks/${id}/files`,{token:a.token,method:'POST',raw:Buffer.from('private'),headers:{'X-File-Id':randomUUID(),'X-File-Name':'private.txt'}})
  assert.equal((await f.snapshot(b)).notifications.length,1,'다른 제출자는 새 업무 알림만 유지')
  assert.equal((await f.snapshot()).notifications.length,3)
  assert.ok((await f.snapshot()).notifications.some(n=>n.commentId===commentId))
  await state(f.admin,a.user.id,'done')
  assert.equal((await f.snapshot(b)).notifications.length,1)
  assert.equal((await f.snapshot(a)).notifications.length,2)
  const publicReply=randomUUID()
  await post(f.admin,`/api/tasks/${id}/comments`,{id:publicReply,body:'모두에게 공유하는 답변',conversationId:'all'})
  assert.ok((await f.snapshot(a)).notifications.some(n=>n.commentId===publicReply))
  assert.ok((await f.snapshot(b)).notifications.some(n=>n.commentId===publicReply))
})

test('개별 대화는 요청자의 답글과 파일도 상대에게만 공개하고 전체 안내는 명시적으로 분리한다', async t => {
  const f=await fixture(t), a=await f.createUser('private-a'), b=await f.createUser('private-b'), outsider=await f.createUser('private-outside')
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission'})
  const post=(person,conversationId,commentId=randomUUID())=>f.api(`/api/tasks/${id}/comments`,{method:'POST',token:person.token,input:{id:commentId,body:'개인 답변',conversationId}})
  const upload=(person,conversationId,fileId=randomUUID())=>f.api(`/api/tasks/${id}/files`,{method:'POST',token:person.token,raw:Buffer.from('개인 첨부'),headers:{'x-file-id':fileId,'x-file-name':'private.txt',...(conversationId ? {'x-conversation-id':conversationId} : {})}})
  for(const attempt of [()=>post(f.admin,undefined),()=>upload(f.admin,undefined)]) assert.equal((await attempt()).status,400)
  for(const target of [b.user.id,'all','legacy',randomUUID()]) {
    assert.equal((await post(a,target)).status,403)
    assert.equal((await upload(a,target)).status,403)
  }
  assert.equal((await post(outsider,a.user.id)).status,403)
  assert.equal((await post(f.admin,'legacy')).status,403)
  assert.equal((await post(f.admin,outsider.user.id)).status,403)
  const reply=randomUUID(),file=randomUUID()
  assert.equal((await post(f.admin,a.user.id,reply)).status,201)
  assert.equal((await post(f.admin,a.user.id,reply)).status,200)
  assert.equal((await post(f.admin,b.user.id,reply)).status,409)
  assert.equal((await upload(f.admin,a.user.id,file)).status,201)
  assert.equal((await upload(f.admin,a.user.id,file)).status,200)
  assert.equal((await upload(f.admin,'all',file)).status,409)
  for(const person of [f.admin,a]) {
    const task=(await f.snapshot(person)).tasks.find(t=>t.id===id)
    assert.equal(task.comments[0].conversationId,a.user.id)
    assert.equal(task.files[0].conversationId,a.user.id)
    assert.equal((await f.api(`/api/files/${file}`,{token:person.token})).status,200)
  }
  const hidden=(await f.snapshot(b))
  assert.equal(hidden.tasks[0].comments.length,0)
  assert.equal(hidden.tasks[0].files.length,0)
  assert.equal(hidden.notifications.length,1)
  assert.equal((await f.api(`/api/files/${file}`,{token:b.token})).status,403)
  assert.equal((await f.api(`/api/files/${file}`,{token:outsider.token})).status,403)
  const news=(await f.snapshot(a)).notifications.filter(n=>n.conversationId===a.user.id)
  assert.equal(news.length,2)
  assert.ok(news.some(n=>n.commentId===reply))
  const broadcast=randomUUID(),sharedFile=randomUUID()
  assert.equal((await post(f.admin,'all',broadcast)).status,201)
  assert.equal((await upload(f.admin,'all',sharedFile)).status,201)
  for(const person of [a,b]) {
    const data=await f.snapshot(person),task=data.tasks[0]
    assert.ok(task.comments.some(c=>c.id===broadcast && c.conversationId==='all'))
    assert.ok(task.files.some(c=>c.id===sharedFile && c.conversationId==='all'))
    assert.ok(data.notifications.some(n=>n.commentId===broadcast && n.conversationId==='all'))
    assert.equal((await f.api(`/api/files/${sharedFile}`,{token:person.token})).status,200)
  }
  assert.equal((await post(a,a.user.id)).status,201)
  assert.ok((await f.snapshot()).notifications.some(n=>n.conversationId===a.user.id))
  f.db.prepare('UPDATE tasks SET archived=1 WHERE id=?').run(id)
  assert.equal((await post(f.admin,a.user.id)).status,409)
  assert.equal((await upload(a,a.user.id)).status,409)
})

test('기존 요청자 기록은 상대를 추측하지 않고 비공개 보관하며 재시작 후에도 권한을 유지한다', async t => {
  const f=await fixture(t), a=await f.createUser('migration-a'), b=await f.createUser('migration-b')
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission'}),oldReply=randomUUID(),oldFile=randomUUID(),ownReply=randomUUID()
  f.db.prepare('INSERT INTO comments(id,task_id,author_id,body,created_at) VALUES (?,?,?,?,?)').run(oldReply,id,f.admin.user.id,'이전 개인 답변',new Date().toISOString())
  f.db.prepare('INSERT INTO comments(id,task_id,author_id,body,created_at) VALUES (?,?,?,?,?)').run(ownReply,id,a.user.id,'제출자 답변',new Date().toISOString())
  f.db.prepare('INSERT INTO files(id,task_id,author_id,name,size,content,created_at) VALUES (?,?,?,?,?,?,?)').run(oldFile,id,f.admin.user.id,'old.txt',3,Buffer.from('old'),new Date().toISOString())
  for(const person of [a,b]) f.db.prepare('INSERT INTO notifications(user_id,task_id,message,created_at,comment_id) VALUES (?,?,?,?,?)').run(person.user.id,id,'이전 답변 알림',new Date().toISOString(),oldReply)
  for(let restart=0;restart<2;restart++) {
    const reopened=openStore(f.path);reopened.close()
    const owner=(await f.snapshot()).tasks[0]
    assert.equal(owner.comments.find(c=>c.id===oldReply).conversationId,'legacy')
    assert.equal(owner.files.find(c=>c.id===oldFile).conversationId,'legacy')
    assert.equal(owner.comments.find(c=>c.id===ownReply).conversationId,a.user.id)
    for(const person of [a,b]) {
      const data=await f.snapshot(person)
      assert.ok(!data.tasks[0].comments.some(c=>c.id===oldReply))
      assert.equal(data.tasks[0].files.length,0)
      assert.ok(!data.notifications.some(n=>n.commentId===oldReply))
      assert.equal((await f.api(`/api/files/${oldFile}`,{token:person.token})).status,403)
    }
    assert.ok((await f.snapshot(a)).tasks[0].comments.some(c=>c.id===ownReply))
    assert.equal((await f.api(`/api/files/${oldFile}`,{token:f.admin.token})).status,200)
  }
})

test('알림 읽음은 사용자별이며 오프라인 동안 변경 내용을 유지한다', async (t) => {
  const f = await fixture(t)
  const a = await f.createUser('a'), b = await f.createUser('b')
  await f.createTask([a.user.id], { participantIds: [b.user.id] })
  const before = await f.snapshot(a)
  assert.equal(before.notifications.length, 1)
  assert.equal((await f.api('/api/notifications/read', { method: 'POST', token: a.token, input: { throughId: before.notifications[0].id } })).status, 200)
  assert.equal((await f.snapshot(a)).notifications.length, 0)
  assert.equal((await f.snapshot(b)).notifications.length, 1)
  await f.createTask([a.user.id])
  assert.equal((await f.snapshot(a)).notifications.length, 1)
})

test('계정 비활성화와 비밀번호 초기화가 기존 세션을 폐기한다', async (t) => {
  const f = await fixture(t)
  const a = await f.createUser('a')
  const another = await f.login('a', 'changed-password')
  assert.equal((await f.api(`/api/users/${a.user.id}`, { method: 'PATCH', token: f.admin.token, input: { password: 'reset-password' } })).status, 200)
  assert.equal((await f.api('/api/snapshot', { token: a.token })).status, 401)
  assert.equal((await f.api('/api/snapshot', { token: another.token })).status, 401)
  const reset = await f.login('a', 'reset-password')
  assert.equal((await f.snapshot(reset)).user.mustChangePassword, true)
  assert.equal((await f.api(`/api/users/${a.user.id}`, { method: 'PATCH', token: f.admin.token, input: { active: false } })).status, 200)
  assert.equal((await f.api('/api/snapshot', { token: reset.token })).status, 401)
  assert.equal((await f.api(`/api/users/${f.admin.user.id}`, { method: 'PATCH', token: f.admin.token, input: { active: false } })).status, 400)
})

test('잘못된 날짜, 첨부 경로, 브라우저 요청과 반복 로그인을 차단한다', async (t) => {
  const f = await fixture(t, { loginLimit: 2 })
  const create = (extra) => f.api('/api/tasks', { token: f.admin.token, method: 'POST', input: { id: randomUUID(), title: '업무', description: '', kind: 'shared', assigneeIds: [f.admin.user.id], dueDate: '', dueTime: '', ...extra } })
  assert.equal((await create({ dueDate: '2030-02-30' })).status, 400)
  assert.equal((await create({ dueTime: '12:00' })).status, 400)
  assert.equal((await create({ assigneeIds: [randomUUID()] })).status, 400)
  assert.equal((await create({ kind: 'submission', participantIds: [f.admin.user.id], assigneeIds: [randomUUID()] })).status, 400)
  const id = await f.createTask([f.admin.user.id])
  assert.equal((await f.api(`/api/tasks/${id}/files`, { method: 'POST', token: f.admin.token, raw: Buffer.from('x'), headers: { 'X-File-Id': randomUUID(), 'X-File-Name': encodeURIComponent('../../outside.txt') } })).status, 400)
  assert.equal((await f.api('/api/snapshot', { token: f.admin.token, headers: { Origin: 'https://untrusted.example' } })).status, 403)
  for (let i = 0; i < 2; i++) assert.equal((await f.api('/api/login', { method: 'POST', input: { username: 'admin', password: 'wrong' } })).status, 401)
  assert.equal((await f.api('/api/login', { method: 'POST', input: { username: 'admin', password: 'initial-password' } })).status, 429)
})

test('백업에 업무·댓글·첨부가 함께 보존되며 다시 열 수 있다', async (t) => {
  const f = await fixture(t)
  const id = await f.createTask([f.admin.user.id])
  await f.api(`/api/tasks/${id}/comments`, { method: 'POST', token: f.admin.token, input: { id: randomUUID(), body: '백업할 댓글' } })
  const content = Buffer.from('복구할 첨부'), fileId = randomUUID()
  await f.api(`/api/tasks/${id}/files`, { method: 'POST', token: f.admin.token, raw: content, headers: { 'X-File-Id': fileId, 'X-File-Name': 'backup.txt' } })
  const destination = join(f.root, 'backup', 'school.sqlite')
  backupDatabase(f.path, destination)
  const restored = openStore(destination)
  try {
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(restored.prepare('SELECT title FROM tasks WHERE id=?').get(id).title, '학교 업무')
    assert.equal(restored.prepare('SELECT body FROM comments WHERE task_id=?').get(id).body, '백업할 댓글')
    assert.deepEqual(Buffer.from(restored.prepare('SELECT content FROM files WHERE id=?').get(fileId).content), content)
  } finally { restored.close() }
  assert.throws(() => backupDatabase(f.path, destination), /이미 존재/)
})

test('130개 계정의 동시 조회에서 서로 다른 업무 접근 권한을 유지한다', async (t) => {
  const f = await fixture(t)
  const adminRow = f.db.prepare('SELECT * FROM users WHERE id=?').get(f.admin.user.id)
  const sessions = []
  const { createHash } = await import('node:crypto')
  f.db.exec('BEGIN')
  for (let i = 0; i < 130; i++) {
    const id = randomUUID(), token = randomUUID()
    f.db.prepare('INSERT INTO users VALUES (?,?,?,?,?,1,0,?)').run(id, `teacher-${i}`, `교사 ${i}`, `${i % 6 + 1}학년`, 'member', adminRow.password)
    f.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(createHash('sha256').update(token).digest('hex'), id, Date.now() + 60_000)
    sessions.push({ id, token })
  }
  f.db.exec('COMMIT')
  await f.createTask([sessions[0].id])
  const start = performance.now()
  const results = await Promise.all(sessions.map((person) => f.api('/api/snapshot', { token: person.token })))
  assert.equal(results.filter((result) => result.status === 200).length, 130)
  assert.equal(results[0].result.tasks.length, 1)
  assert.ok(results.slice(1).every((result) => result.result.tasks.length === 0))
  t.diagnostic(`130 simultaneous local snapshot reads: ${Math.round(performance.now() - start)} ms (not a school-network load guarantee)`)
})

test('채널 첨부는 전송 전 비공개이며 메시지와 함께 공개되고 참여자만 다운로드한다', async (t) => {
  const f = await fixture(t), a = await f.createUser('file-a'), b = await f.createUser('file-b'), outsider = await f.createUser('file-out')
  const channelId = randomUUID(), fileId = randomUUID(), content = Buffer.from('한글 자료\n학교 회의 자료입니다.')
  assert.equal((await f.api('/api/channels', { token: a.token, method: 'POST', input: { id: channelId, name: '첨부 시험', visibility: 'private', memberIds: [b.user.id] } })).status, 201)
  const upload = (person, id = fileId) => f.api(`/api/channels/${channelId}/files`, { token: person.token, method: 'POST', raw: content, headers: { 'X-File-Id': id, 'X-File-Name': encodeURIComponent('교직원 회의 자료.txt') } })
  for (const person of [outsider, f.admin]) assert.equal((await upload(person)).status, 404)
  const staged = await upload(a)
  assert.equal(staged.status, 201); assert.equal(staged.result.name, '교직원 회의 자료.txt'); assert.equal(staged.result.size, content.length)
  assert.equal((await upload(a)).status, 200)
  assert.equal((await upload(b)).status, 409)
  for (const person of [a, b]) assert.equal((await f.api(`/api/channel-files/${fileId}`, { token: person.token })).status, 404)
  assert.equal((await f.api(`/api/channels/${channelId}/messages`, { token: b.token })).result.messages.length, 0)
  assert.equal((await f.snapshot(b)).channels.find(c => c.id === channelId).unread, 0)
  const message = { id: randomUUID(), body: '회의 자료를 확인해 주세요.', fileIds: [fileId] }
  const post = (person, input = message) => f.api(`/api/channels/${channelId}/messages`, { token: person.token, method: 'POST', input })
  assert.equal((await post(b)).status, 409)
  assert.equal((await post(a)).status, 201); assert.equal((await post(a)).status, 200)
  const history = (await f.api(`/api/channels/${channelId}/messages`, { token: b.token })).result
  assert.equal(history.messages.length, 1); assert.equal(history.messages[0].files[0].id, fileId)
  assert.equal(history.messages[0].files[0].content, undefined)
  assert.equal((await f.snapshot(b)).channels.find(c => c.id === channelId).unread, 1)
  for (const person of [a, b]) assert.deepEqual((await f.api(`/api/channel-files/${fileId}`, { token: person.token })).result, content)
  for (const person of [outsider, f.admin]) assert.equal((await f.api(`/api/channel-files/${fileId}`, { token: person.token })).status, 404)
  assert.equal((await f.api(`/api/channel-files/${fileId}`, { token: a.token, method: 'DELETE' })).status, 403)
  assert.equal((await post(a, { ...message, id: randomUUID() })).status, 409)
  const backup = join(f.root, 'channel-files-backup.sqlite'); backupDatabase(f.path, backup)
  const restored = openStore(backup)
  try { assert.deepEqual(Buffer.from(restored.prepare('SELECT content FROM channel_files WHERE id=?').get(fileId).content), content); assert.equal(restored.prepare('PRAGMA user_version').get().user_version, 10) } finally { restored.close() }
})

test('파일만 전송·임시 첨부 제거·다른 채널 도용·첨부 개수·원자적 저장을 검증한다', async (t) => {
  const f = await fixture(t), other = await f.createUser('file-member'), channelId = (await f.snapshot()).channels[0].id
  const upload = async () => { const id = randomUUID(); assert.equal((await f.api(`/api/channels/${channelId}/files`, { token: f.admin.token, method: 'POST', raw: Buffer.from('fixture'), headers: { 'X-File-Id': id, 'X-File-Name': 'only.txt' } })).status, 201); return id }
  const fileId = await upload()
  assert.equal((await f.api(`/api/channel-files/${fileId}`, { token: other.token, method: 'DELETE' })).status, 403)
  const post = (fileIds, id = randomUUID(), channel = channelId) => f.api(`/api/channels/${channel}/messages`, { token: f.admin.token, method: 'POST', input: { id, body: '', fileIds } })
  assert.equal((await post([fileId, fileId])).status, 400)
  assert.equal((await post(Array.from({length:6}, () => randomUUID()))).status, 400)
  assert.equal((await post([fileId, randomUUID()])).status, 409)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM channel_messages').get().n, 0)
  assert.equal(f.db.prepare('SELECT message_id FROM channel_files WHERE id=?').get(fileId).message_id, null)
  const otherChannel = randomUUID()
  assert.equal((await f.api('/api/channels', { token: f.admin.token, method: 'POST', input: { id: otherChannel, name: '다른 채널', visibility: 'school', memberIds: [] } })).status, 201)
  assert.equal((await post([fileId], randomUUID(), otherChannel)).status, 409)
  const sent = await post([fileId]); assert.equal(sent.status, 201)
  assert.equal((await f.snapshot()).channels.find(c => c.id === channelId).lastMessage.body, '첨부파일')
  const latest = (await f.api(`/api/channels/${channelId}/messages?after=0`, { token: f.admin.token })).result.messages[0]
  assert.equal(latest.body, ''); assert.equal(latest.files.length, 1)
  const discarded = await upload()
  assert.equal((await f.api(`/api/channel-files/${discarded}`, { token: f.admin.token, method: 'DELETE' })).status, 200)
  assert.equal((await post([discarded])).status, 409)
  const expired = await upload()
  f.db.prepare('UPDATE channel_files SET created_at=? WHERE id=?').run('2000-01-01T00:00:00.000Z', expired)
  await upload()
  assert.equal(f.db.prepare('SELECT id FROM channel_files WHERE id=?').get(expired), undefined)
  assert.ok(f.db.prepare('SELECT id FROM channel_files WHERE id=?').get(fileId), '전송된 파일은 정리하지 않는다')
})

test('채널 첨부는 빈 파일·잘못된 이름·20 MB 초과를 차단하고 크기 경계를 보존한다', async (t) => {
  const f = await fixture(t), channelId = (await f.snapshot()).channels[0].id
  const upload = (raw, name = 'safe.bin') => f.api(`/api/channels/${channelId}/files`, { token: f.admin.token, method: 'POST', raw, headers: { 'X-File-Id': randomUUID(), 'X-File-Name': name } })
  assert.equal((await upload(Buffer.alloc(0))).status, 400)
  assert.equal((await upload(Buffer.from('x'), encodeURIComponent('../outside.txt'))).status, 400)
  assert.equal((await upload(Buffer.from('x'), '%not-encoding')).status, 400)
  assert.equal((await upload(Buffer.alloc(20 * 1024 * 1024 + 1))).status, 413)
  const limit = Buffer.alloc(20 * 1024 * 1024, 7)
  const accepted = await upload(limit); assert.equal(accepted.status, 201); assert.equal(accepted.result.size, limit.length)
})


test('공개 채널 탐색·참여·즐겨찾기·나가기와 비공개 초대 권한을 검증한다', async (t) => {
  const f = await fixture(t), a = await f.createUser('join-a'), b = await f.createUser('join-b')
  const post = (person,path,input={}) => f.api(path,{token:person.token,method:'POST',input})
  const id=randomUUID(), general=(await f.snapshot()).channels[0].id
  assert.equal((await post(f.admin,'/api/channels',{id,name:'행정실 문의',visibility:'school',memberIds:[]})).status,201)
  assert.equal((await f.snapshot(a)).channels.some(c=>c.id===id),false)
  const directory=await f.api('/api/channels',{token:a.token})
  assert.equal(directory.result.channels.find(c=>c.id===id).joined,false)
  assert.equal((await post(a,`/api/channels/${id}/messages`,{id:randomUUID(),body:'참여 전'})).status,403)
  assert.equal((await post(a,`/api/channels/${id}/star`,{starred:true})).status,403)
  assert.equal((await f.api(`/api/channels/${id}/files`,{method:'POST',token:a.token,raw:Buffer.from('x'),headers:{'X-File-Id':randomUUID(),'X-File-Name':'test.txt'}})).status,403)
  assert.equal((await post(a,`/api/channels/${id}/join`)).status,200)
  assert.equal((await post(a,`/api/channels/${id}/join`)).status,200)
  assert.equal((await post(a,`/api/channels/${id}/star`,{starred:true})).status,200)
  assert.equal((await f.snapshot(a)).channels.find(c=>c.id===id).starred,true)
  assert.equal((await f.snapshot()).channels.find(c=>c.id===id).starred,false)
  assert.equal((await post(a,`/api/channels/${id}/leave`)).status,200)
  assert.equal((await f.snapshot(a)).channels.some(c=>c.id===id),false)
  assert.equal((await f.api(`/api/channels/${id}/messages`,{token:a.token})).status,200,'공개 대화는 조회 가능')
  assert.equal((await post(a,`/api/channels/${id}/join`)).status,200)
  assert.equal((await f.snapshot(a)).channels.find(c=>c.id===id).starred,false)
  assert.equal((await post(a,`/api/channels/${general}/leave`)).status,400)
  const privateId=randomUUID()
  assert.equal((await post(a,'/api/channels',{id:privateId,name:'협의',visibility:'private',memberIds:[]})).status,201)
  assert.equal((await post(a,`/api/channels/${privateId}/leave`)).status,400)
  assert.equal((await post(b,`/api/channels/${privateId}/join`)).status,404)
  assert.equal((await post(f.admin,`/api/channels/${privateId}/invite`,{userIds:[b.user.id]})).status,404)
  assert.equal((await post(a,`/api/channels/${privateId}/invite`,{userIds:[b.user.id]})).status,200)
  assert.equal((await f.snapshot(b)).channels.some(c=>c.id===privateId),true)
  assert.equal((await post(a,`/api/channels/${privateId}/leave`)).status,200)
  assert.equal((await f.api(`/api/channels/${privateId}/messages`,{token:a.token})).status,404)
  assert.equal((await f.api('/api/channels',{token:a.token})).result.channels.some(c=>c.id===privateId),false)
})

test('질문별 답글은 채널 목록과 분리되며 첨부·페이지 이동·재전송을 보존한다', async (t) => {
  const f=await fixture(t), teacher=await f.createUser('reply-teacher')
  const id=(await f.snapshot()).channels[0].id
  const post=(person,input,cid=id)=>f.api(`/api/channels/${cid}/messages`,{token:person.token,method:'POST',input})
  const root=randomUUID(), other=randomUUID(), reply=randomUUID(), file=randomUUID()
  const first=await post(f.admin,{id:root,body:'문의드립니다'})
  assert.equal(first.result.message.authorId,f.admin.user.id)
  assert.equal(first.result.message.parentId,null)
  assert.ok(Number.isFinite(Date.parse(first.result.message.createdAt)))
  await post(f.admin,{id:other,body:'다른 질문'})
  assert.equal((await f.api(`/api/channels/${id}/files`,{method:'POST',token:teacher.token,raw:Buffer.from('답변 자료'),headers:{'X-File-Id':file,'X-File-Name':'answer.txt'}})).status,201)
  const input={id:reply,parentId:root,body:'자료를 확인해 주세요',fileIds:[file]}
  const sent=await post(teacher,input), retried=await post(teacher,input)
  assert.equal(sent.status,201)
  assert.equal(retried.status,200)
  assert.equal((await post(teacher,{...input,parentId:other})).status,409)
  assert.equal((await post(teacher,{id:randomUUID(),parentId:reply,body:'중첩 답글'})).status,404)
  const wrongChannel=randomUUID()
  await f.api('/api/channels',{token:f.admin.token,method:'POST',input:{id:wrongChannel,name:'다른 방',visibility:'school',memberIds:[]}})
  assert.equal((await post(f.admin,{id:randomUUID(),parentId:root,body:'다른 채널'},wrongChannel)).status,404)
  let history=(await f.api(`/api/channels/${id}/messages`,{token:teacher.token})).result
  assert.equal(history.messages.length,2)
  assert.equal(history.messages.find(m=>m.id===root).replyCount,1)
  let thread=(await f.api(`/api/channels/${id}/threads/${root}`,{token:teacher.token})).result
  assert.equal(thread.messages.length,1); assert.equal(thread.messages[0].files[0].id,file)
  assert.deepEqual(sent.result.message,thread.messages[0])
  assert.deepEqual(retried.result.message,thread.messages[0])
  assert.equal(thread.messages[0].parentId,root)
  assert.equal((await f.api(`/api/channel-files/${file}`,{token:f.admin.token})).result.toString(),'답변 자료')
  const insert=f.db.prepare('INSERT INTO channel_messages(id,channel_id,author_id,body,created_at,parent_id) VALUES (?,?,?,?,?,?)')
  for(let i=0;i<205;i++) insert.run(randomUUID(),id,teacher.user.id,`추가 답글 ${i}`,new Date().toISOString(),root)
  const tail=await post(f.admin,{id:randomUUID(),body:'답글 뒤의 새 질문'})
  let after=first.result.seq, roots=[], updated=false
  for(let i=0;i<4;i++) {
    const page=(await f.api(`/api/channels/${id}/messages?after=${after}`,{token:teacher.token})).result
    roots.push(...page.messages); updated ||= page.threadUpdates.some(m=>m.id===root&&m.replyCount===206)
    assert.ok(page.nextAfter>=after); after=page.nextAfter
    if(!page.hasMore) break
  }
  assert.equal(after,tail.result.seq); assert.equal(roots.length,2); assert.equal(updated,true)
  let replies=[], cursor=0
  for(let i=0;i<3;i++) {
    const page=(await f.api(`/api/channels/${id}/threads/${root}?after=${cursor}`,{token:teacher.token})).result
    replies.push(...page.messages); cursor=page.messages.at(-1).seq
    if(!page.hasMore) break
  }
  assert.equal(replies.length,206); assert.equal(new Set(replies.map(m=>m.id)).size,206)
  assert.equal((await f.snapshot(teacher)).channels[0].unread,3,'답글은 채널 새 질문 수에 합산하지 않는다')
})

test('내 답글 알림·읽음·구독 해제와 비공개 채널 나가기 권한을 검증한다', async(t)=>{
  const f=await fixture(t), a=await f.createUser('thread-a'), b=await f.createUser('thread-b'), outsider=await f.createUser('thread-out')
  const id=randomUUID(), root=randomUUID()
  const post=(person,path,input={})=>f.api(path,{token:person.token,method:'POST',input})
  await post(a,'/api/channels',{id,name:'학년 질문',visibility:'private',memberIds:[b.user.id]})
  const rootResult=await post(a,`/api/channels/${id}/messages`,{id:root,body:'회의 일정?'})
  const reply=await post(b,`/api/channels/${id}/messages`,{id:randomUUID(),parentId:root,body:'금요일입니다'})
  assert.equal((await f.snapshot(a)).threadActivity[0].unread,1)
  assert.equal((await f.snapshot(b)).threadActivity[0].unread,0)
  assert.equal((await f.snapshot(outsider)).threadActivity.length,0)
  assert.equal((await post(a,`/api/channels/${id}/threads/${root}/read`,{throughSeq:reply.result.seq})).status,200)
  await post(a,`/api/channels/${id}/threads/${root}/read`,{throughSeq:rootResult.result.seq})
  assert.equal((await f.snapshot(a)).threadActivity[0].unread,0)
  assert.equal((await post(a,`/api/channels/${id}/threads/${root}/read`,{throughSeq:99999})).status,400)
  await post(a,`/api/channels/${id}/threads/${root}/follow`,{followed:false})
  await post(b,`/api/channels/${id}/messages`,{id:randomUUID(),parentId:root,body:'오후 3시입니다'})
  assert.equal((await f.snapshot(a)).threadActivity.length,0)
  await post(a,`/api/channels/${id}/threads/${root}/follow`,{followed:true})
  assert.equal((await f.snapshot(a)).threadActivity[0].unread,1)
  const file=randomUUID()
  await f.api(`/api/channels/${id}/files`,{token:b.token,method:'POST',raw:Buffer.from('private reply'),headers:{'X-File-Id':file,'X-File-Name':'reply.txt'}})
  await post(b,`/api/channels/${id}/messages`,{id:randomUUID(),parentId:root,body:'',fileIds:[file]})
  await post(a,`/api/channels/${id}/leave`)
  assert.equal((await f.snapshot(a)).threadActivity.length,0)
  assert.equal((await f.api(`/api/channels/${id}/threads/${root}`,{token:a.token})).status,404)
  assert.equal((await f.api(`/api/channel-files/${file}`,{token:a.token})).status,404)
  assert.equal((await post(a,`/api/channels/${id}/threads/${root}/follow`,{followed:true})).status,404)
})

test('스키마 3 공개 채널 참여를 한 번만 이전하고 답글·즐겨찾기를 백업한다',async(t)=>{
  const f=await fixture(t), person=await f.createUser('migrate-thread'), id=randomUUID(), root=randomUUID()
  const post=(path,input)=>f.api(path,{token:f.admin.token,method:'POST',input})
  await post('/api/channels',{id,name:'기존 공개 채널',visibility:'school',memberIds:[]})
  await post(`/api/channels/${id}/messages`,{id:root,body:'기존 질문'})
  const legacyPath=join(f.root,'v3.sqlite'); backupDatabase(f.path,legacyPath)
  const legacy=openStore(legacyPath)
  legacy.exec('DROP TABLE thread_subscriptions; DROP TABLE channel_preferences; DROP INDEX channel_messages_parent; ALTER TABLE channel_messages DROP COLUMN parent_id; PRAGMA user_version=3')
  legacy.close()
  let migrated=openStore(legacyPath)
  assert.ok(migrated.prepare('SELECT 1 FROM channel_members WHERE channel_id=? AND user_id=?').get(id,person.user.id))
  assert.ok(migrated.prepare('SELECT 1 FROM thread_subscriptions WHERE message_id=? AND user_id=?').get(root,f.admin.user.id))
  migrated.prepare('DELETE FROM channel_members WHERE channel_id=? AND user_id=?').run(id,person.user.id)
  migrated.close(); migrated=openStore(legacyPath)
  assert.equal(migrated.prepare('SELECT 1 FROM channel_members WHERE channel_id=? AND user_id=?').get(id,person.user.id),undefined,'재시작 때 나간 사람을 재가입시키지 않는다')
  migrated.close()
  await post(`/api/channels/${id}/star`,{starred:true})
  const reply=randomUUID()
  await post(`/api/channels/${id}/messages`,{id:reply,parentId:root,body:'답글 백업'})
  const backup=join(f.root,'v4.sqlite'); backupDatabase(f.path,backup)
  const restored=openStore(backup)
  try {
    assert.equal(restored.prepare('SELECT starred FROM channel_preferences WHERE channel_id=?').get(id).starred,1)
    assert.equal(restored.prepare('SELECT parent_id FROM channel_messages WHERE id=?').get(reply).parent_id,root)
    assert.equal(restored.prepare('SELECT followed FROM thread_subscriptions WHERE message_id=?').get(root).followed,1)
  } finally { restored.close() }
})


test('채널 업무 공유는 참여 여부를 따르며 지정 업무와 제출물 권한을 유지한다',async(t)=>{
  const f=await fixture(t), assigned=await f.createUser('list-assigned'), reader=await f.createUser('list-reader'), outside=await f.createUser('list-outside')
  const cid=randomUUID(), post=(person,path,input={})=>f.api(path,{token:person.token,method:'POST',input})
  assert.equal((await post(f.admin,'/api/channels',{id:cid,name:'부서 업무',visibility:'private',memberIds:[reader.user.id]})).status,201)
  const task=await f.createTask([assigned.user.id],{sharedChannelId:cid})
  assert.equal((await f.snapshot(reader)).tasks[0].id,task)
  assert.equal((await f.snapshot(assigned)).tasks[0].id,task,'지정 담당자는 채널 외부여도 접근한다')
  assert.equal((await f.snapshot(outside)).tasks.length,0)
  assert.equal((await post(reader,`/api/tasks/${task}/status`,{version:1,status:'doing'})).status,403)
  assert.equal((await post(reader,`/api/tasks/${task}/comments`,{id:randomUUID(),body:'부서 의견'})).status,201)
  const file=randomUUID()
  assert.equal((await f.api(`/api/tasks/${task}/files`,{token:reader.token,method:'POST',raw:Buffer.from('shared file'),headers:{'X-File-Id':file,'X-File-Name':'shared.txt'}})).status,201)
  assert.equal((await f.api(`/api/files/${file}`,{token:assigned.token})).status,200)
  assert.equal((await f.api(`/api/files/${file}`,{token:outside.token})).status,403)
  await post(reader,`/api/channels/${cid}/leave`)
  assert.equal((await f.snapshot(reader)).tasks.length,0)
  assert.equal((await f.api(`/api/files/${file}`,{token:reader.token})).status,403)
  assert.equal((await post(reader,`/api/tasks/${task}/comments`,{id:randomUUID(),body:'퇴장 뒤 접근'})).status,403)
  assert.equal((await post(f.admin,'/api/tasks',{id:randomUUID(),title:'개별 제출',kind:'submission',assigneeIds:[assigned.user.id],sharedChannelId:cid})).status,400)
  assert.equal((await post(outside,'/api/tasks',{id:randomUUID(),title:'무단 공유',kind:'shared',assigneeIds:[outside.user.id],sharedChannelId:cid})).status,404)
  const publicId=randomUUID()
  await post(f.admin,'/api/channels',{id:publicId,name:'공개 업무',visibility:'school',memberIds:[]})
  const publicTask=await f.createTask([assigned.user.id],{sharedChannelId:publicId})
  assert.equal((await f.snapshot(reader)).tasks.some(item=>item.id===publicTask),false)
  await post(reader,`/api/channels/${publicId}/join`)
  assert.equal((await f.snapshot(reader)).tasks.some(item=>item.id===publicTask),true)
  await post(reader,`/api/channels/${publicId}/leave`)
  assert.equal((await f.snapshot(reader)).tasks.some(item=>item.id===publicTask),false)
})

test('원본 대화 연결은 접근 권한을 확인하고 비공개 채널 정보를 숨긴다',async(t)=>{
  const f=await fixture(t), member=await f.createUser('source-member'), outside=await f.createUser('source-outside')
  const cid=randomUUID(), root=randomUUID(), reply=randomUUID()
  const post=(person,path,input)=>f.api(path,{token:person.token,method:'POST',input})
  await post(f.admin,'/api/channels',{id:cid,name:'비공개 협의 이름',visibility:'private',memberIds:[member.user.id]})
  await post(f.admin,`/api/channels/${cid}/messages`,{id:root,body:'원래 질문'})
  await post(member,`/api/channels/${cid}/messages`,{id:reply,parentId:root,body:'업무로 만들 답변'})
  const task=await f.createTask([outside.user.id],{sourceMessageId:reply,sharedChannelId:cid})
  const own=(await f.snapshot()).tasks.find(item=>item.id===task)
  assert.deepEqual(own.source,{channelId:cid,messageId:reply,rootId:root,channelName:'비공개 협의 이름'})
  assert.equal((await f.snapshot(outside)).tasks[0].source,null)
  assert.equal(JSON.stringify(await f.snapshot(outside)).includes('비공개 협의 이름'),false)
  assert.equal((await post(outside,'/api/tasks',{id:randomUUID(),title:'도용',kind:'shared',assigneeIds:[outside.user.id],sourceMessageId:root})).status,404)
  assert.equal((await post(f.admin,'/api/tasks',{id:randomUUID(),title:'없는 원본',kind:'shared',assigneeIds:[member.user.id],sourceMessageId:randomUUID()})).status,404)
  const path=join(f.root,'source-backup.sqlite');backupDatabase(f.path,path)
  const restored=openStore(path)
  try { const saved=restored.prepare('SELECT * FROM tasks WHERE id=?').get(task); assert.equal(saved.source_message_id,reply);assert.equal(saved.shared_channel_id,cid) } finally {restored.close()}
})

test('담당자 재지정은 등록자와 최신 버전만 허용하고 이전 담당자는 참여자로 남긴다',async(t)=>{
  const f=await fixture(t), a=await f.createUser('reassign-a'), b=await f.createUser('reassign-b'), inactive=await f.createUser('reassign-off')
  const task=await f.createTask([a.user.id])
  const edit=(person,assigneeId,version)=>f.api(`/api/tasks/${task}`,{token:person.token,method:'PATCH',input:{title:'재지정 업무',description:'',dueDate:'2030-03-02',dueTime:'16:30',assigneeId,version,remindersEnabled:true}})
  assert.equal((await edit(a,b.user.id,1)).status,403)
  assert.equal((await edit(f.admin,b.user.id,1)).status,200)
  assert.equal((await edit(f.admin,a.user.id,1)).status,409)
  const changed=(await f.snapshot(b)).tasks[0]
  assert.equal(changed.members.find(m=>m.userId===a.user.id).role,'participant')
  assert.equal(changed.members.find(m=>m.userId===b.user.id).role,'assignee')
  assert.equal(changed.remindersEnabled,true)
  const status=(person,value,version)=>f.api(`/api/tasks/${task}/status`,{token:person.token,method:'POST',input:{status:value,version}})
  assert.equal((await status(a,'doing',2)).status,403)
  assert.equal((await status(b,'review',2)).status,200)
  assert.equal((await status(b,'done',3)).status,403)
  assert.equal((await status(f.admin,'done',3)).status,200)
  assert.equal((await edit(f.admin,a.user.id,4)).status,400)
  assert.equal((await status(f.admin,'doing',4)).status,200)
  await f.api(`/api/users/${inactive.user.id}`,{token:f.admin.token,method:'PATCH',input:{active:false}})
  assert.equal((await edit(f.admin,inactive.user.id,5)).status,400)
  assert.equal((await edit(f.admin,a.user.id,5)).status,200)
  const members=(await f.snapshot()).tasks[0].members
  assert.equal(members.filter(m=>m.role==='assignee').length,1)
})

test('마감 알림은 한국 시간 경계·중복 방지·변경·완료·비활성 계정을 처리한다',async(t)=>{
  let clock=Date.parse('2030-03-01T15:00:00+09:00')
  const f=await fixture(t,{reminderClock:()=>clock}), person=await f.createUser('deadline-person'), off=await f.createUser('deadline-off')
  const task=await f.createTask([person.user.id],{dueDate:'2030-03-02',dueTime:'16:30',remindersEnabled:true})
  const reminders=()=>f.db.prepare("SELECT * FROM notifications WHERE task_id=? AND message LIKE '%마감까지%'").all(task)
  await f.snapshot(person); assert.equal(reminders().length,0)
  clock=Date.parse('2030-03-01T16:30:59+09:00'); await f.snapshot(person)
  assert.equal(reminders().length,1)
  await f.api('/api/notifications/read',{token:person.token,method:'POST',input:{throughId:reminders()[0].id}})
  await f.snapshot(person);await f.snapshot();assert.equal(reminders().length,1)
  clock=Date.parse('2030-03-02T16:31:00+09:00');await f.snapshot(person);await f.snapshot(person)
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE task_id=? AND message LIKE '%기한이 지났%' ").get(task).n,1)
  await f.api(`/api/tasks/${task}`,{token:f.admin.token,method:'PATCH',input:{title:'변경 기한',description:'',dueDate:'2030-03-03',dueTime:'16:30',version:1,remindersEnabled:true}})
  await f.snapshot(person);assert.equal(reminders().length,2)
  await f.api(`/api/tasks/${task}/status`,{token:f.admin.token,method:'POST',input:{status:'done',version:2}})
  clock=Date.parse('2030-03-04T01:00:00+09:00');await f.snapshot(person)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM task_reminders WHERE task_id=?').get(task).n,3)
  const disabled=await f.createTask([person.user.id],{dueDate:'2030-03-01',remindersEnabled:false})
  const inactive=await f.createTask([off.user.id],{dueDate:'2030-03-01',remindersEnabled:true})
  await f.api(`/api/users/${off.user.id}`,{token:f.admin.token,method:'PATCH',input:{active:false}})
  await f.snapshot()
  for(const id of [disabled,inactive]) assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM task_reminders WHERE task_id=?').get(id).n,0)
  const path=join(f.root,'reminder-backup.sqlite');backupDatabase(f.path,path)
  const restored=openStore(path);try{assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM task_reminders WHERE task_id=?').get(task).n,3)}finally{restored.close()}
})

test('개별 제출 마감 알림은 완료자를 제외하고 날짜만 있는 기한은 자정 직전까지다',async(t)=>{
  let clock=Date.parse('2030-03-02T23:59:59+09:00')
  const f=await fixture(t,{reminderClock:()=>clock}), a=await f.createUser('due-submit-a'), b=await f.createUser('due-submit-b')
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission',dueDate:'2030-03-02',dueTime:'',remindersEnabled:true})
  await f.api(`/api/tasks/${id}/status`,{token:f.admin.token,method:'POST',input:{version:1,memberId:a.user.id,status:'done'}})
  await f.snapshot()
  let rows=f.db.prepare('SELECT user_id,phase FROM task_reminders WHERE task_id=?').all(id)
  assert.equal(rows.length,1);assert.equal(rows[0].user_id,b.user.id);assert.equal(rows[0].phase,'upcoming')
  clock++;await f.snapshot()
  rows=f.db.prepare('SELECT user_id,phase FROM task_reminders WHERE task_id=?').all(id)
  assert.equal(rows.length,2);assert.ok(rows.every(row=>row.user_id===b.user.id))
})

test('스키마 4 업무는 내용·권한을 유지하고 기존 업무의 자동 알림은 꺼진 상태로 이전한다',async(t)=>{
  const f=await fixture(t), id=await f.createTask([f.admin.user.id])
  const path=join(f.root,'v4-tasks.sqlite');backupDatabase(f.path,path)
  let db=openStore(path)
  db.exec('DROP TABLE task_reminders; DROP INDEX tasks_channel; ALTER TABLE tasks DROP COLUMN shared_channel_id; ALTER TABLE tasks DROP COLUMN source_message_id; ALTER TABLE tasks DROP COLUMN reminders_enabled; PRAGMA user_version=4')
  db.close();db=openStore(path)
  try {
    const task=db.prepare('SELECT * FROM tasks WHERE id=?').get(id)
    assert.equal(task.title,'학교 업무');assert.equal(task.shared_channel_id,null);assert.equal(task.source_message_id,null);assert.equal(task.reminders_enabled,0)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,10)
  }finally{db.close()}
})

test('마감 알림은 재시작 후에도 중복되지 않고 새 담당자에게 따로 전달된다',async(t)=>{
  const clock=Date.parse('2030-03-04T12:00:00+09:00')
  const f=await fixture(t,{reminderClock:()=>clock}), a=await f.createUser('restart-due-a'), b=await f.createUser('restart-due-b')
  const id=await f.createTask([a.user.id],{dueDate:'2030-03-02',dueTime:'',remindersEnabled:true})
  await f.snapshot()
  const path=join(f.root,'restart-due.sqlite');backupDatabase(f.path,path)
  const restored=openStore(path), server=createSchoolServer({db:restored,reminderClock:()=>clock})
  try {
    server.listen(0,'127.0.0.1');await once(server,'listening')
    assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM task_reminders WHERE task_id=?').get(id).n,1)
    assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM notifications WHERE task_id=? AND message LIKE '%기한이 지났%'").get(id).n,1)
  } finally {await new Promise(resolve=>server.close(resolve));restored.close()}
  assert.equal((await f.api(`/api/tasks/${id}`,{token:f.admin.token,method:'PATCH',input:{title:'인수인계',description:'',dueDate:'2030-03-02',dueTime:'',version:1,assigneeId:b.user.id}})).status,200)
  await f.snapshot(b)
  const rows=f.db.prepare('SELECT user_id FROM task_reminders WHERE task_id=?').all(id)
  assert.deepEqual(new Set(rows.map(row=>row.user_id)),new Set([a.user.id,b.user.id]))
})
test('개인 대화 숨기기는 각 참여자에게만 적용되고 다시 열거나 새 메시지가 오면 해제된다', async t => {
  const f = await fixture(t)
  const a = await f.createUser('hide-a'), b = await f.createUser('hide-b'), c = await f.createUser('hide-c')
  const post = (who, path, input) => f.api(path, {token: who.token, method: 'POST', input})
  const open = () => post(a, '/api/direct', {userIds: [b.user.id, c.user.id]})
  const {result: {id}} = await open()
  const path = '/api/channels/' + id
  const room = async who => (await f.snapshot(who)).channels.find(channel => channel.id === id)
  const hide = who => post(who, path + '/hidden', {hidden: true})
  const root = randomUUID()
  assert.equal((await post(b, path + '/messages', {id: root, body: '이전 대화'})).status, 201)
  assert.equal((await post(a, path + '/star', {starred: true})).status, 200)
  assert.equal((await hide(a)).status, 200)
  assert.equal((await hide(a)).status, 200)
  assert.equal((await room(a)).hidden, true)
  assert.equal((await room(a)).starred, true)
  assert.equal((await room(a)).lastMessage.body, '이전 대화')
  assert.equal((await room(b)).hidden, false)
  assert.equal((await hide(f.admin)).status, 404)
  assert.equal((await post(a, '/api/channels/00000000-0000-4000-8000-000000000001/hidden', {hidden: true})).status, 400)
  assert.equal((await hide(c)).status, 200)
  assert.equal((await open()).result.id, id)
  assert.equal((await room(a)).hidden, false)
  assert.equal((await room(c)).hidden, true)
  assert.equal((await hide(a)).status, 200)
  assert.equal((await post(b, path + '/messages', {id: randomUUID(), parentId: root, body: '새 답글'})).status, 201)
  assert.equal((await room(a)).hidden, false)
  assert.equal((await room(c)).hidden, false)
  assert.equal((await room(a)).starred, true)
})

test('개인 대화는 같은 참여자 구성을 재사용하며 관리자와 외부인의 검색·첨부 접근을 막는다',async t=>{
  const f=await fixture(t),a=await f.createUser('dm-a'),b=await f.createUser('dm-b'),c=await f.createUser('dm-c')
  const post=(who,path,input)=>f.api(path,{token:who.token,method:'POST',input})
  const created=await post(a,'/api/direct',{userIds:[b.user.id]});assert.equal(created.status,200)
  const id=created.result.id
  assert.equal((await post(b,'/api/direct',{userIds:[a.user.id]})).result.id,id)
  assert.equal((await f.snapshot(a)).channels.find(x=>x.id===id).name,'dm-b')
  assert.equal((await post(a,`/api/channels/${id}/invite`,{userIds:[c.user.id]})).status,400)
  const mid=randomUUID();assert.equal((await post(a,`/api/channels/${id}/messages`,{id:mid,body:'비밀 예산 검토',mentionIds:[b.user.id]})).status,201)
  const fileId=randomUUID();await f.api(`/api/channels/${id}/files`,{token:a.token,method:'POST',raw:Buffer.from('private'),headers:{'X-File-Id':fileId,'X-File-Name':encodeURIComponent('비밀.pdf'),'Content-Type':'application/octet-stream'}})
  await post(a,`/api/channels/${id}/messages`,{id:randomUUID(),body:'',fileIds:[fileId]})
  for(const who of [c,f.admin]){
    assert.equal((await f.api(`/api/channels/${id}/messages`,{token:who.token})).status,404)
    assert.equal((await f.api(`/api/channel-files/${fileId}`,{token:who.token})).status,404)
    for(const kind of ['messages','files']){const search=await f.api('/api/search?q='+encodeURIComponent('비밀')+'&kind='+kind,{token:who.token});assert.equal(search.status,200);assert.equal(search.result.results.length,0)}
  }
  assert.equal((await f.api('/api/search?q='+encodeURIComponent('비밀')+'&kind=files',{token:b.token})).result.results.length,1)
  assert.equal((await f.snapshot(b)).mentions.length,1)
  assert.equal((await f.snapshot(c)).mentions.length,0)
  await post(a,'/api/mentions/read',{messageId:mid});assert.equal((await f.snapshot(b)).mentions.length,1)
  await post(b,'/api/mentions/read',{messageId:mid});assert.equal((await f.snapshot(b)).mentions.length,0)
  assert.equal((await post(a,`/api/channels/${id}/messages`,{id:randomUUID(),body:'외부인 멘션',mentionIds:[c.user.id]})).status,400)
})

test('검색은 권한 적용 후 페이지를 나누고 와일드카드를 문자 그대로 검색한다',async t=>{
  const f=await fixture(t),a=await f.createUser('search-a'),b=await f.createUser('search-b')
  const id=(await f.snapshot()).channels[0].id
  for(let i=0;i<65;i++)f.db.prepare('INSERT INTO channel_messages(id,channel_id,author_id,body,created_at) VALUES (?,?,?,?,?)').run(randomUUID(),id,a.user.id,'자료 '+i,new Date().toISOString())
  const get=q=>f.api('/api/search?'+q,{token:a.token})
  const first=await get('q='+encodeURIComponent('자료'));assert.equal(first.status,200);assert.equal(first.result.results.length,50);assert.equal(first.result.hasMore,true)
  const second=await get('q='+encodeURIComponent('자료')+'&offset=50');assert.equal(second.result.results.length,15);assert.equal(second.result.hasMore,false)
  assert.equal(new Set([...first.result.results,...second.result.results].map(r=>r.id)).size,65)
  assert.equal((await get('q=%25')).result.results.length,0)
  const task=await f.createTask([b.user.id],{title:'검색 비공개 업무'})
  assert.equal((await get('q='+encodeURIComponent('검색 비공개')+'&kind=tasks')).result.results.length,0)
  assert.equal((await f.api('/api/search?q='+encodeURIComponent('검색 비공개')+'&kind=tasks',{token:b.token})).result.results[0].taskId,task)
})

test('대화 수정·삭제·반응·고정은 권한·버전을 검사하고 변경 조회에 반영된다',async t=>{
  const f=await fixture(t),a=await f.createUser('edit-a'),b=await f.createUser('edit-b'),id=(await f.snapshot()).channels[0].id
  const mid=randomUUID(),post=(who,path,input)=>f.api(path,{token:who.token,method:'POST',input})
  await post(a,`/api/channels/${id}/messages`,{id:mid,body:'원본',mentionIds:[b.user.id]})
  assert.equal((await post(b,`/api/messages/${mid}/edit`,{version:1,body:'수정'})).status,403)
  assert.equal((await post(a,`/api/messages/${mid}/edit`,{version:1,body:'수정'})).status,200)
  assert.equal((await post(a,`/api/messages/${mid}/delete`,{version:1})).status,409)
  await post(b,`/api/messages/${mid}/react`,{emoji:'✅',active:true});await post(b,`/api/messages/${mid}/react`,{emoji:'✅',active:true})
  await post(a,`/api/messages/${mid}/pin`,{pinned:true})
  const updates=await f.api(`/api/channels/${id}/updates?after=0`,{token:b.token});assert.equal(updates.status,200);assert.equal(updates.result.messages[0].body,'수정');assert.equal(updates.result.messages[0].reactions.length,1)
  for (let attempt=0;attempt<2;attempt++) assert.equal((await post(b,`/api/messages/${mid}/react`,{emoji:'넵!',active:true})).status,200)
  const yes=(await f.api(`/api/channels/${id}/updates?after=${updates.result.nextAfter}`,{token:b.token})).result
  assert.equal(yes.messages[0].reactions.filter(r=>r.emoji==='넵!').length,1)
  assert.equal((await post(b,`/api/messages/${mid}/react`,{emoji:'넵!',active:false})).status,200)
  const removed=(await f.api(`/api/channels/${id}/updates?after=${yes.nextAfter}`,{token:b.token})).result
  assert.equal(removed.messages[0].reactions.some(r=>r.emoji==='넵!'),false)
  assert.equal((await f.api('/api/search?kind=pinned',{token:b.token})).result.results.length,1)
  await post(a,`/api/messages/${mid}/delete`,{version:3})
  assert.equal((await f.api('/api/search?q='+encodeURIComponent('수정'),{token:b.token})).result.results.length,0)
  assert.equal((await f.snapshot(b)).mentions.length,0)
  const deleted=(await f.api(`/api/channels/${id}/updates?after=${updates.result.nextAfter}`,{token:b.token})).result.messages[0];assert.equal(deleted.deleted,1);assert.equal(deleted.body,'')
})

test('읽지 않은 대화는 처음 미확인 메시지부터 가져오고 개별 업무 알림은 다른 알림을 지우지 않는다',async t=>{
  const f=await fixture(t),a=await f.createUser('catchup-a'),id=(await f.snapshot()).channels[0].id
  for(let i=0;i<120;i++)f.db.prepare('INSERT INTO channel_messages(id,channel_id,author_id,body,created_at) VALUES (?,?,?,?,?)').run(randomUUID(),id,f.admin.user.id,'새 대화 '+i,new Date().toISOString())
  const history=(await f.api(`/api/channels/${id}/messages?catchup=1`,{token:a.token})).result
  assert.equal(history.messages[0].body,'새 대화 0');assert.equal(history.messages.length,100);assert.equal(history.moreNewer,true)
  await f.api(`/api/channels/${id}/read`,{token:a.token,method:'POST',input:{throughSeq:history.nextAfter}})
  assert.equal((await f.snapshot(a)).channels[0].unread,20)
  await f.createTask([a.user.id]);await f.createTask([a.user.id])
  const notes=(await f.snapshot(a)).notifications
  await f.api('/api/notifications/read',{token:a.token,method:'POST',input:{id:notes[0].id}})
  assert.deepEqual((await f.snapshot(a)).notifications.map(n=>n.id),[notes[1].id])
})

test('담당자 직접 완료와 보관·복원은 권한을 지키며 보관 업무의 마감 알림을 멈춘다',async t=>{
  const f=await fixture(t),a=await f.createUser('complete-a'),b=await f.createUser('complete-b')
  const id=await f.createTask([a.user.id],{approvalRequired:false,remindersEnabled:true,dueDate:'2000-01-01'})
  const task=()=>f.snapshot(a).then(s=>s.tasks.find(t=>t.id===id))
  let current=await task()
  assert.equal((await f.api(`/api/tasks/${id}/status`,{token:a.token,method:'POST',input:{version:current.version,status:'done'}})).status,200)
  current=await task()
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:a.token,method:'POST',input:{version:current.version,archived:true}})).status,403)
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:f.admin.token,method:'POST',input:{version:current.version,archived:true}})).status,200)
  current=await task();assert.equal(current.archived,true)
  assert.equal((await f.api(`/api/tasks/${id}/status`,{token:f.admin.token,method:'POST',input:{version:current.version,status:'todo'}})).status,409)
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:b.token,method:'POST',input:{version:current.version,archived:false}})).status,403)
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:f.admin.token,method:'POST',input:{version:current.version,archived:false}})).status,200)
  assert.equal((await task()).archived,false)
  const pending=await f.createTask([a.user.id],{remindersEnabled:true,dueDate:'2000-01-01'})
  await f.api(`/api/tasks/${pending}/archive`,{token:f.admin.token,method:'POST',input:{version:1,archived:true}})
  await f.snapshot(a)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM task_reminders WHERE task_id=?').get(pending).n,0)
})

test('스키마 5 데이터를 보존해 스키마 6으로 이전하고 재실행해도 설정을 유지한다',async t=>{
  const f=await fixture(t),id=await f.createTask([f.admin.user.id])
  const backup=join(f.root,'version-five.sqlite');await backupDatabase(f.path,backup)
  let db=openStore(backup)
  db.exec('DROP TABLE direct_conversations; DROP TABLE mentions; DROP TABLE reactions; DROP TABLE message_changes; ALTER TABLE tasks DROP COLUMN archived; ALTER TABLE tasks DROP COLUMN approval_required; ALTER TABLE channel_messages DROP COLUMN edited_at; ALTER TABLE channel_messages DROP COLUMN deleted; ALTER TABLE channel_messages DROP COLUMN pinned; ALTER TABLE channel_messages DROP COLUMN version; PRAGMA user_version=5')
  db.close();db=openStore(backup)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,10)
  assert.equal(db.prepare('SELECT approval_required FROM tasks WHERE id=?').get(id).approval_required,1)
  assert.equal(db.prepare('SELECT title FROM tasks WHERE id=?').get(id).title,'학교 업무')
  db.prepare('UPDATE tasks SET archived=1,approval_required=0 WHERE id=?').run(id);db.close();db=openStore(backup)
  assert.equal(db.prepare('SELECT archived FROM tasks WHERE id=?').get(id).archived,1)
  assert.equal(db.prepare('SELECT approval_required FROM tasks WHERE id=?').get(id).approval_required,0)
  db.close()
})


test('알림은 일반 채널 글과 구분하고 답글·멘션 중복 및 읽음 범위를 처리한다', async t => {
  const f=await fixture(t), a=await f.createUser('notify-a'), b=await f.createUser('notify-b'), outsider=await f.createUser('notify-out');
  const post=(u,path,input)=>f.api(path,{token:u.token,method:'POST',input});
  const channel=randomUUID();
  assert.equal((await post(a,'/api/channels',{id:channel,name:'알림 검증',description:'',visibility:'private',memberIds:[b.user.id]})).status,201);
  const root=randomUUID();
  const original=await post(a,'/api/channels/'+channel+'/messages',{id:root,body:'질문'});
  let state=await f.snapshot(b);
  assert.equal(state.channels.find(c=>c.id===channel).unread,1);
  assert.equal(state.channels.find(c=>c.id===channel).latestUnreadMessage.id,root);
  assert.equal((await f.snapshot(a)).channels.find(c=>c.id===channel).latestUnreadMessage,null);
  assert.equal(state.notificationMessages.length,0,'일반 채널 글은 숫자 알림이 아니다');
  const reply=randomUUID();
  const sent=await post(b,'/api/channels/'+channel+'/messages',{id:reply,parentId:root,body:'답글과 멘션',mentionIds:[a.user.id]});
  state=await f.snapshot(a);
  assert.equal(state.threadActivity[0].unread,1);
  assert.deepEqual(state.notificationMessages.map(n=>[n.messageId,n.kind]),[[reply,'mention']],'한 답글의 멘션은 중복 집계하지 않는다');
  assert.equal((await f.snapshot(outsider)).notificationMessages.length,0,'비참여자는 알림 본문도 볼 수 없다');
  await post(a,'/api/channels/'+channel+'/read',{throughSeq:original.result.seq});
  assert.equal((await f.snapshot(a)).notificationMessages.length,1,'채널 읽음은 답글 읽음을 대신하지 않는다');
  await post(a,'/api/channels/'+channel+'/threads/'+root+'/read',{throughSeq:sent.result.seq});
  state=await f.snapshot(a);
  assert.equal(state.notificationMessages.length,0); assert.equal(state.mentions.length,0); assert.equal(state.threadActivity[0].unread,0);
  const second=await post(b,'/api/channels/'+channel+'/messages',{id:randomUUID(),parentId:root,body:'두 번째 답글'});
  assert.equal((await f.snapshot(a)).notificationMessages[0].kind,'reply','새 답글은 다시 알린다');
  await post(a,'/api/channels/'+channel+'/threads/'+root+'/follow',{followed:false});
  assert.equal((await f.snapshot(a)).notificationMessages.length,0,'구독 해제는 답글 알림을 없앤다');
  const mentionRoot=randomUUID();
  const mentioned=await post(b,'/api/channels/'+channel+'/messages',{id:mentionRoot,body:'새 멘션',mentionIds:[a.user.id]});
  assert.equal((await f.snapshot(a)).notificationMessages.length,1);
  await post(a,'/api/channels/'+channel+'/threads/'+mentionRoot+'/read',{throughSeq:mentioned.result.seq});
  assert.equal((await f.snapshot(a)).notificationMessages.length,0,'답글이 없는 원문도 열어 읽을 수 있다');
  await post(b,'/api/channels/'+channel+'/messages',{id:randomUUID(),parentId:mentionRoot,body:'멘션한 대화의 후속 답글'});
  assert.equal((await f.snapshot(a)).notificationMessages[0].kind,'reply','멘션한 대화는 자동 구독한다');
});

test('개인 대화 알림은 본인 메시지와 삭제된 메시지를 제외하고 읽으면 지워진다', async t => {
  const f=await fixture(t), a=await f.createUser('dm-notify-a'), b=await f.createUser('dm-notify-b');
  const post=(u,path,input)=>f.api(path,{token:u.token,method:'POST',input});
  const dm=await post(a,'/api/direct',{userIds:[b.user.id]}); const channel=dm.result.id;
  const id=randomUUID(); const sent=await post(a,'/api/channels/'+channel+'/messages',{id,body:'개인 대화',mentionIds:[b.user.id]});
  assert.equal((await f.snapshot(a)).notificationMessages.length,0);
  assert.equal((await f.snapshot(b)).notificationMessages.length,1,'개인 대화와 멘션도 한 번만 센다');
  await post(b,'/api/channels/'+channel+'/read',{throughSeq:sent.result.seq});
  assert.equal((await f.snapshot(b)).notificationMessages.length,0);
  assert.equal((await f.snapshot(b)).mentions.length,0);
  const removed=randomUUID(); await post(a,'/api/channels/'+channel+'/messages',{id:removed,body:'삭제할 메시지'});
  const deletion=await post(a,'/api/messages/'+removed+'/delete',{version:1});
  assert.equal(deletion.status,200);
  assert.equal((await f.snapshot(b)).notificationMessages.length,0);
  assert.equal((await f.snapshot(b)).channels.find(c=>c.id===channel).unread,0);
  const reply=await post(a,'/api/channels/'+channel+'/messages',{id:randomUUID(),parentId:id,body:'개인 대화의 후속 답글'});
  assert.equal((await f.snapshot(b)).notificationMessages[0].kind,'reply','개인 대화는 답글도 기본 구독한다');
  await post(b,'/api/channels/'+channel+'/threads/'+id+'/read',{throughSeq:reply.result.seq});
  assert.equal((await f.snapshot(b)).notificationMessages.length,0);
});


test('모두에게 알림은 활성 참여자만 대상으로 삼고 재전송·개별 멘션을 중복시키지 않는다', async t => {
  const f=await fixture(t), a=await f.createUser('all-a'), b=await f.createUser('all-b'), c=await f.createUser('all-c'), inactive=await f.createUser('all-inactive'), outsider=await f.createUser('all-outside');
  const post=(u,path,input)=>f.api(path,{token:u.token,method:'POST',input});
  const channel=randomUUID();
  assert.equal((await post(a,'/api/channels',{id:channel,name:'전체 알림',description:'',visibility:'private',memberIds:[b.user.id,c.user.id,inactive.user.id]})).status,201);
  await f.api('/api/users/'+inactive.user.id,{token:f.admin.token,method:'PATCH',input:{active:false}});
  const id=randomUUID(), input={id,body:'@모두 내일 회의는 3시입니다.',notifyAll:true,mentionIds:[b.user.id]};
  const sent=await post(a,'/api/channels/'+channel+'/messages',input);assert.equal(sent.status,201,JSON.stringify(sent.result));
  for (const person of [b,c]) {
    const s=await f.snapshot(person);assert.equal(s.notificationMessages.filter(n=>n.messageId===id).length,1);
    assert.equal(s.mentions.filter(n=>n.messageId===id).length,1);
  }
  assert.equal((await f.snapshot(a)).notificationMessages.length,0);
  assert.equal((await f.snapshot(outsider)).notificationMessages.length,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM mentions WHERE message_id=? AND user_id=?').get(id,inactive.user.id).n,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM thread_subscriptions WHERE message_id=? AND user_id=?').get(id,c.user.id).n,0,'전체 알림만으로 후속 답글을 강제 구독시키지 않는다');
  assert.equal(f.db.prepare('SELECT followed FROM thread_subscriptions WHERE message_id=? AND user_id=?').get(id,b.user.id).followed,1,'명시한 개인 멘션은 자동 구독을 유지한다');
  await post(b,'/api/channels/'+channel+'/read',{throughSeq:sent.result.seq});
  assert.equal((await f.snapshot(b)).notificationMessages.length,0);
  const retry=await post(a,'/api/channels/'+channel+'/messages',input);assert.equal(retry.status,200);
  assert.equal((await f.snapshot(b)).notificationMessages.length,0,'재전송은 읽은 알림을 되살리지 않는다');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM mentions WHERE message_id=?').get(id).n,2);
  assert.equal((await post(outsider,'/api/channels/'+channel+'/messages',{...input,id:randomUUID()})).status,404);
});

test('모두에게 알림은 전송 시 참여자를 확인하고 일반 대화·그룹 대화에 적용한다', async t => {
  const f=await fixture(t), a=await f.createUser('audience-a'), b=await f.createUser('audience-b'), c=await f.createUser('audience-c');
  const post=(u,path,input)=>f.api(path,{token:u.token,method:'POST',input});
  const channel=randomUUID();assert.equal((await post(f.admin,'/api/channels',{id:channel,name:'공개 대화방',description:'',visibility:'school',memberIds:[]})).status,201);
  await post(a,'/api/channels/'+channel+'/join',{});
  await post(b,'/api/channels/'+channel+'/join',{});
  await post(b,'/api/channels/'+channel+'/leave',{});
  await post(c,'/api/channels/'+channel+'/join',{});
  const id=randomUUID();assert.equal((await post(a,'/api/channels/'+channel+'/messages',{id,body:'@모두 참여자 확인',notifyAll:true})).status,201);
  assert.equal((await f.snapshot(b)).notificationMessages.length,0);
  assert.equal((await f.snapshot(c)).notificationMessages[0].messageId,id);
  assert.equal((await post(a,'/api/channels/'+channel+'/messages',{id:randomUUID(),body:'@모두 외부인 포함 불가',notifyAll:true,mentionIds:[b.user.id]})).status,400);
  const dm=await post(a,'/api/direct',{userIds:[b.user.id,c.user.id]});
  const directId=randomUUID();await post(a,'/api/channels/'+dm.result.id+'/messages',{id:directId,body:'@모두, 그룹 대화 안내',notifyAll:true});
  for(const person of [b,c])assert.equal((await f.snapshot(person)).notificationMessages.filter(n=>n.messageId===directId).length,1);
  const generalId='00000000-0000-4000-8000-000000000001', schoolId=randomUUID();
  assert.equal((await post(a,'/api/channels/'+generalId+'/messages',{id:schoolId,body:'@모두 교무실 안내',notifyAll:true})).status,201);
  assert.equal((await f.snapshot(f.admin)).notificationMessages.filter(n=>n.messageId===schoolId).length,1);
});

test('모두에게 알림은 불일치 요청·빈 내용·답글 전송을 거부한다', async t => {
  const f=await fixture(t); const channel='00000000-0000-4000-8000-000000000001';
  const post=input=>f.api('/api/channels/'+channel+'/messages',{token:f.admin.token,method:'POST',input:{id:randomUUID(),...input}});
  for (const input of [{body:'@모두 안내'}, {body:'일반 안내',notifyAll:true}, {body:'@모두 안내',notifyAll:'true'}, {body:'@모두 ',notifyAll:true}]) assert.equal((await post(input)).status,400);
  assert.equal((await post({body:'모두에게 알림 버튼을 설명합니다.'})).status,201,'단순한 안내 문장은 전체 알림이 아니다');
  const root=randomUUID();await post({id:root,body:'원문'});
  assert.equal((await post({body:'@모두 답글',parentId:root,notifyAll:true})).status,400);
});


test('서식 공지는 크기·색상·중간 사진을 보존하고 사진 접근 권한과 재시도를 지킨다', async t => {
  const f=await fixture(t), reader=await f.createUser('rich-reader'), outsider=await f.createUser('rich-outside')
  const fileId=randomUUID(), png=Buffer.from(profilePng().split(',')[1],'base64')
  const upload=await f.api(`/api/channels/${announcementChannelId}/files`,{token:f.admin.token,method:'POST',raw:png,headers:{'X-File-Id':fileId,'X-File-Name':'photo.png'}})
  assert.equal(upload.status,201)
  const richBody={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'큰 빨간 글씨',marks:[{type:'bold'},{type:'textStyle',attrs:{fontSize:'24px',color:'#c43d3d'}}]}]},{type:'image',attrs:{fileId,alt:'사진'}},{type:'paragraph',content:[{type:'text',text:'사진 아래 문장'}]},{type:'paragraph'}]}
  const input={id:randomUUID(),title:'서식 테스트',body:'검색용 내용은 서버에서 생성',richBody,fileIds:[fileId],audienceMode:'selected',recipientIds:[reader.user.id],requiresAcknowledgment:false}
  const post=input=>f.api('/api/announcements',{token:f.admin.token,method:'POST',input})
  const saved=await post(input);assert.equal(saved.status,201,JSON.stringify(saved.result))
  assert.equal(saved.result.richBody.content[0].content[0].marks[1].attrs.fontSize,'24px')
  assert.equal(saved.result.richBody.content[1].attrs.fileId,fileId)
  assert.match(saved.result.body,/큰 빨간 글씨\n\[사진\]\n사진 아래 문장/)
  assert.equal((await post(input)).status,200)
  assert.equal((await post({...input,richBody:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'다른 내용'}]}]}})).status,409)
  assert.equal((await f.api(`/api/announcements/${input.id}`,{token:reader.token})).result.richBody.content[2].content[0].text,'사진 아래 문장')
  assert.equal((await f.api(`/api/channel-files/${fileId}`,{token:reader.token})).status,200)
  assert.equal((await f.api(`/api/channel-files/${fileId}`,{token:outsider.token})).status,403)
  assert.equal((await f.api(`/api/announcements/${input.id}`,{token:outsider.token})).status,403)
  const row=f.db.prepare('SELECT rich_body FROM announcements WHERE id=?').get(input.id)
  assert.equal(JSON.parse(row.rich_body).content[1].attrs.fileId,fileId)
  const search=await f.api('/api/announcements?q='+encodeURIComponent('사진 아래'),{token:reader.token})
  assert.equal(search.result.announcements[0].id,input.id)
})

test('서식 공지는 외부 이미지·잘못된 스타일·과도한 본문을 거부한다', async t => {
  const f=await fixture(t)
  const post=richBody=>f.api('/api/announcements',{token:f.admin.token,method:'POST',input:{id:randomUUID(),title:'검증',body:'내용',richBody}})
  for(const node of [
    {type:'image',attrs:{src:'https://example.com/tracker.png',fileId:randomUUID()}},
    {type:'script',text:'alert(1)'},
    {type:'paragraph',content:[{type:'text',text:'서식',marks:[{type:'textStyle',attrs:{color:'url(https://example.com)'}}]}]},
    {type:'paragraph',content:[{type:'text',text:'가'.repeat(5001)}]},
    {type:'paragraph',content:[{type:'text',text:'서식',marks:[{type:'textStyle',attrs:{fontSize:'999px'}}]}]}
  ]) assert.equal((await post({type:'doc',content:[node]})).status,400)
})

test('바로 입력 자료는 본인만 수정하고 요청자만 전체 취합·내려받기하며 동시에 제출해도 보존된다', async t => {
  const f=await fixture(t), a=await f.createUser('table-a'), b=await f.createUser('table-b'), outsider=await f.createUser('table-outsider')
  const columns=[{example:'예시 전용 물품',label:'물품',type:'text',required:true,options:[]},{label:'수량',type:'number',required:true,options:[]},{label:'신청일',type:'date',required:false,options:[]},{label:'종류',type:'select',required:true,options:['학급','부서']}]
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission',collectionColumns:columns})
  const path=`/api/tasks/${id}/collection`
  const post=(person,rows,responseVersion=0)=>f.api(path,{token:person.token,method:'POST',input:{rows,responseVersion,userId:b.user.id}})
  const get=person=>f.api(path,{token:person.token})
  const before=(await f.snapshot(a)).tasks.find(t=>t.id===id)
  assert.deepEqual(before.collectionColumns,columns)
  assert.equal((await get(a)).result.responses.length,0)
  assert.equal((await f.api(`/api/tasks/${id}/status`,{token:a.token,method:'POST',input:{version:before.version,memberId:a.user.id,status:'review'}})).status,400)
  const saves=await Promise.all([post(a,[['색연필','25','2026-11-09','학급']]),post(b,[['도화지','100','','부서'],['=1+1','2','','학급']])])
  assert.deepEqual(saves.map(r=>r.status),[200,200])
  const own=(await get(a)).result
  assert.equal(own.responses.length,1);assert.equal(own.responses[0].userId,a.user.id)
  assert.equal(own.members.length,1);assert.equal(own.members[0].status,'review')
  const all=(await get(f.admin)).result
  assert.equal(all.responses.length,2);assert.equal(all.responses.reduce((n,r)=>n+r.rows.length,0),3)
  assert.equal((await get(outsider)).status,403)
  assert.equal((await post(f.admin,[['임의 수정','1','','학급']])).status,403)
  assert.equal((await f.api(path+'/export',{token:a.token})).status,403)
  assert.equal((await f.api(path+'/export',{token:outsider.token})).status,403)
  assert.equal((await f.api(path+'/export',{token:f.admin.token})).result.responses.length,2)
  assert.equal((await post(a,[['덮어쓰기','1','','학급']])).status,409)
  assert.equal((await post(a,[['색연필','30','','학급']],1)).status,200)
  let task=(await f.snapshot()).tasks.find(t=>t.id===id)
  assert.equal((await f.api(`/api/tasks/${id}/status`,{token:f.admin.token,method:'POST',input:{version:task.version,memberId:a.user.id,status:'done'}})).status,200)
  assert.equal((await post(a,[['수정','1','','학급']],2)).status,409)
  task=(await f.snapshot()).tasks.find(t=>t.id===id)
  assert.equal((await f.api(`/api/tasks/${id}/status`,{token:f.admin.token,method:'POST',input:{version:task.version,memberId:a.user.id,status:'doing'}})).status,200)
  assert.equal((await post(a,[['재제출','31','','학급']],2)).status,200)
  task=(await f.snapshot()).tasks.find(t=>t.id===id)
  assert.equal((await f.api(`/api/tasks/${id}`,{token:f.admin.token,method:'PATCH',input:{version:task.version,title:'변조',collectionColumns:[]}})).status,400)
  const destination=join(f.root,'collection-backup.sqlite');await backupDatabase(f.path,destination)
  const restored=openStore(destination)
  try { assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM task_responses WHERE task_id=?').get(id).n,2);assert.equal(restored.prepare('SELECT columns_json FROM task_forms WHERE task_id=?').get(id).columns_json,JSON.stringify(columns)) } finally {restored.close()}
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:f.admin.token,method:'POST',input:{version:task.version,archived:true}})).status,200)
  assert.equal((await post(b,[['보관 수정','1','','학급']],1)).status,409)
})

test('바로 입력형은 잘못된 양식·빈 자료·숫자·날짜·선택지·대용량을 거부한다', async t => {
  const f=await fixture(t), a=await f.createUser('table-validation')
  const columns=[{label:'필수',type:'text',required:true,options:[]},{label:'숫자',type:'number',required:false,options:[]},{label:'날짜',type:'date',required:false,options:[]},{label:'선택',type:'select',required:false,options:['예','아니오']}]
  for(const fields of [[],[...columns,columns[0]],[{...columns[0],type:'formula'}],[{...columns[3],options:[]}],Array(21).fill(columns[0]),[{...columns[0],example:123}],[{...columns[0],example:'x'.repeat(121)}],[{...columns[0],example:'줄\n바꿈'}]]) {
    assert.equal((await f.api('/api/tasks',{token:f.admin.token,method:'POST',input:{id:randomUUID(),title:'잘못된 양식',kind:'submission',assigneeIds:[a.user.id],collectionColumns:fields}})).status,400)
  }
  assert.equal((await f.api('/api/tasks',{token:f.admin.token,method:'POST',input:{id:randomUUID(),title:'공동 업무',kind:'shared',assigneeIds:[a.user.id],collectionColumns:columns}})).status,400)
  const id=await f.createTask([a.user.id],{kind:'submission',collectionColumns:columns})
  for(const rows of [[],[['','','','']],[['값','NaN','','']],[['값','1e100','','']],[['값','','2026-02-30','']],[['값','','','없는 선택']],[['값']],Array(101).fill(['값','','','']),[['x'.repeat(501),'','','']],[['값\u0000','','','']]]) {
    const r=await f.api(`/api/tasks/${id}/collection`,{token:a.token,method:'POST',input:{rows,responseVersion:0}})
    assert.equal(r.status,400,JSON.stringify(r.result))
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM task_responses').get().n,0)
})

test('업무 수정에서 제출 대상을 추가해도 기존 대상의 자료와 확인 상태가 보존된다', async t => {
  const f = await fixture(t), first = await f.createUser('existing-assignee'), added = await f.createUser('added-assignee')
  const id = await f.createTask([first.user.id], { kind: 'submission', collectionColumns: [{label:'반',type:'text',required:true,options:[]}] })
  const path = `/api/tasks/${id}`
  const task = async () => (await f.snapshot()).tasks.find(item=>item.id===id)
  assert.equal((await f.api(path+'/collection',{token:first.token,method:'POST',input:{rows:[['1반']],responseVersion:0}})).status,200)
  assert.equal((await f.api(path+'/status',{token:f.admin.token,method:'POST',input:{version:(await task()).version,memberId:first.user.id,status:'done'}})).status,200)
  const input = { title:'수정한 업무', description:'새 제출 안내', version:(await task()).version, additionalAssigneeIds:[first.user.id,added.user.id,added.user.id] }
  const patch = (token,data) => f.api(path,{token,method:'PATCH',input:data})
  assert.equal((await patch(first.token,input)).status,403)
  assert.equal((await patch(f.admin.token,{...input,additionalAssigneeIds:[added.user.id,randomUUID()]})).status,400)
  assert.equal((await task()).members.length,1)
  assert.equal((await patch(f.admin.token,input)).status,200)
  assert.equal((await patch(f.admin.token,input)).status,409)
  const result=await task()
  assert.equal(result.title,input.title)
  assert.equal(result.description,input.description)
  assert.equal(result.status,'doing')
  assert.equal(result.members.length,2)
  assert.equal(result.members.find(m=>m.userId===first.user.id).status,'done')
  assert.equal(result.members.find(m=>m.userId===added.user.id).status,'todo')
  assert.deepEqual((await f.api(path+'/collection',{token:first.token})).result.responses[0].rows,[['1반']])
  assert.deepEqual((await f.api(path+'/collection',{token:added.token})).result.responses,[])
})

test('등록된 표의 예시만 등록자가 버전 확인 후 수정하고 응답·항목은 보존한다', async t => {
  const f=await fixture(t), a=await f.createUser('example-editor')
  const columns=[{label:'학급',type:'text',required:true,options:[]},{label:'선택',type:'select',required:false,options:['예','아니오']}]
  const id=await f.createTask([a.user.id],{kind:'submission',collectionColumns:columns})
  const path=`/api/tasks/${id}`
  assert.equal((await f.api(path+'/collection',{token:a.token,method:'POST',input:{rows:[['실제 응답','예']],responseVersion:0}})).status,200)
  const task=(await f.snapshot()).tasks.find(t=>t.id===id)
  const input={version:task.version,title:task.title,collectionExamples:['1학년 1반','예']}
  const patch=(token,value)=>f.api(path,{token,method:'PATCH',input:value})
  assert.equal((await patch(a.token,input)).status,403)
  for(const examples of [[],['하나'],['하나',3],['x'.repeat(121),''],['줄\n바꿈','']]) assert.equal((await patch(f.admin.token,{...input,collectionExamples:examples})).status,400)
  assert.equal((await patch(f.admin.token,{...input,collectionColumns:columns})).status,400)
  assert.equal((await patch(f.admin.token,input)).status,200)
  assert.equal((await patch(f.admin.token,input)).status,409)
  let data=(await f.api(path+'/collection',{token:a.token})).result
  assert.equal(data.columns[0].example,'1학년 1반')
  assert.deepEqual(data.columns.map(({example,...c})=>c),columns)
  assert.deepEqual(data.responses[0].rows,[['실제 응답','예']]);assert.equal(data.responses[0].version,1)
  const updated=(await f.snapshot()).tasks.find(t=>t.id===id)
  assert.equal((await patch(f.admin.token,{...input,version:updated.version,collectionExamples:['','새 안내']})).status,200)
  data=(await f.api(path+'/collection',{token:a.token})).result
  assert.equal(data.columns[0].example,undefined);assert.equal(data.columns[1].example,'새 안내')
  assert.deepEqual(data.responses[0].rows,[['실제 응답','예']])
})

test('제출 확인은 본인이 완료·취소하고 요청자는 전체 현황을 확인하며 기존 제출 권한은 유지된다', async t => {
  const f=await fixture(t), a=await f.createUser('check-a'), b=await f.createUser('check-b'), outsider=await f.createUser('check-outside')
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission',submissionCheck:true})
  const current=async()=> (await f.snapshot()).tasks.find(t=>t.id===id)
  const change=async(person,memberId,status,version)=>(await f.api(`/api/tasks/${id}/status`,{token:person.token,method:'POST',input:{memberId,status,version:version??(await current()).version}}))
  let task=await current();assert.equal(task.submissionCheck,true);assert.equal(task.approvalRequired,false)
  assert.equal((await f.snapshot()).capabilities.submissionCheck,true)
  assert.equal((await change(a,b.user.id,'done')).status,403)
  assert.equal((await change(outsider,a.user.id,'done')).status,403)
  assert.equal((await change(a,a.user.id,'review')).status,400)
  assert.equal((await change(a,a.user.id,'done',task.version)).status,200)
  assert.equal((await change(a,a.user.id,'todo',task.version)).status,409)
  task=await current();assert.equal(task.status,'doing');assert.equal(task.members.find(m=>m.userId===a.user.id).status,'done')
  const own=(await f.snapshot(a)).tasks.find(t=>t.id===id);assert.equal(own.members.find(m=>m.userId===a.user.id).status,'done');assert.equal(own.submissionCheck,true)
  assert.equal((await change(b,b.user.id,'done')).status,200);assert.equal((await current()).status,'done')
  assert.equal((await change(a,a.user.id,'todo')).status,200);assert.equal((await current()).status,'doing')
  assert.equal((await change(f.admin,a.user.id,'done')).status,200)
  task=await current()
  assert.equal((await f.api(`/api/tasks/${id}`,{token:f.admin.token,method:'PATCH',input:{version:task.version,title:'변경',submissionCheck:false}})).status,400)
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:f.admin.token,method:'POST',input:{version:task.version,archived:true}})).status,200)
  assert.equal((await change(a,a.user.id,'todo')).status,409)
  const restored=openStore(f.path);try{assert.equal(restored.prepare('SELECT submission_check FROM tasks WHERE id=?').get(id).submission_check,1)}finally{restored.close()}
  const normal=await f.createTask([a.user.id],{kind:'submission'})
  const normalTask=(await f.snapshot()).tasks.find(t=>t.id===normal)
  assert.equal((await f.api(`/api/tasks/${normal}/status`,{token:a.token,method:'POST',input:{version:normalTask.version,memberId:a.user.id,status:'done'}})).status,403)
  for(const extra of [{kind:'shared',submissionCheck:true},{kind:'submission',submissionCheck:'yes'},{kind:'submission',submissionCheck:true,collectionColumns:[{label:'항목',type:'text',required:true,options:[]}]}]) {
    assert.equal((await f.api('/api/tasks',{token:f.admin.token,method:'POST',input:{id:randomUUID(),title:'잘못된 설정',assigneeIds:[a.user.id],...extra}})).status,400)
  }
})

test('업무 제출 안내의 서식과 사진은 저장·수정·재실행 후 유지되고 외부 이미지와 잘못된 서식은 거부된다', async t => {
  const f=await fixture(t),a=await f.createUser('rich-task-a'),other=await f.createUser('rich-task-other')
  const photo=profilePng()
  const doc={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'종이 원본은 교무실로 제출해 주세요.',marks:[{type:'bold'},{type:'textStyle',attrs:{fontSize:'24px',fontFamily:'바탕',color:'#2563b0'}}]}]},{type:'image',attrs:{src:photo,alt:'제출 장소'}},{type:'bulletList',content:[{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'서명 확인'}]}]}]}]}
  const id=await f.createTask([a.user.id],{kind:'submission',submissionCheck:true,richDescription:doc})
  let task=(await f.snapshot(a)).tasks.find(t=>t.id===id)
  assert.deepEqual(task.richDescription,doc);assert.ok(task.description.includes('종이 원본'));assert.ok(task.description.includes('[사진]'))
  assert.equal((await f.snapshot()).capabilities.taskRichText,true)
  assert.equal((await f.snapshot(other)).tasks.some(t=>t.id===id),false)
  const patch=input=>f.api(`/api/tasks/${id}`,{token:f.admin.token,method:'PATCH',input:{version:task.version,title:'제출 안내 수정',...input}})
  const edited={type:'doc',content:[...doc.content,{type:'paragraph',content:[{type:'text',text:'금요일까지'}]}]}
  assert.equal((await patch({richDescription:edited})).status,200)
  task=(await f.snapshot(a)).tasks.find(t=>t.id===id);assert.deepEqual(task.richDescription,edited)
  const reopened=openStore(f.path);try{assert.deepEqual(JSON.parse(reopened.prepare('SELECT rich_description FROM tasks WHERE id=?').get(id).rich_description),edited)}finally{reopened.close()}
  for(const node of [{type:'image',attrs:{src:'https://example.com/tracking.png'}},{type:'image',attrs:{src:'data:image/svg+xml;base64,PHN2Zz4='}},{type:'script',text:'bad'},{type:'paragraph',content:[{type:'text',text:'bad',marks:[{type:'textStyle',attrs:{fontFamily:'url(evil)'}}]}]}])assert.equal((await patch({richDescription:{type:'doc',content:[node]}})).status,400)
  assert.equal((await patch({richDescription:{type:'doc',content:Array.from({length:6},()=>doc.content[1])}})).status,400)
  assert.equal((await patch({description:task.description})).status,200,'구버전의 기한 수정은 서식을 보존한다')
  task=(await f.snapshot()).tasks.find(t=>t.id===id);assert.deepEqual(task.richDescription,edited)
  assert.equal((await patch({description:'일반 텍스트로 수정',richDescription:null})).status,200)
  task=(await f.snapshot()).tasks.find(t=>t.id===id);assert.equal(task.richDescription,undefined);assert.equal(task.description,'일반 텍스트로 수정')
})

test('전체 안내의 서식·사진을 보존하고 대상자에게 공개하며 작성 권한과 중복 전송을 검증한다', async t => {
  const f=await fixture(t),a=await f.createUser('broadcast-rich-a'),other=await f.createUser('broadcast-rich-other')
  const id=await f.createTask([a.user.id],{kind:'submission'})
  const doc={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'제출 장소 안내',marks:[{type:'bold'},{type:'textStyle',attrs:{fontFamily:'바탕',fontSize:'24px',color:'#2563b0'}}]}]},{type:'image',attrs:{src:profilePng(),alt:'제출 장소'}}]}
  const input={id:randomUUID(),body:'제출 장소 안내',conversationId:'all',richBody:doc}
  const post=(person,body=input)=>f.api(`/api/tasks/${id}/comments`,{token:person.token,method:'POST',input:body})
  assert.equal((await post(a)).status,403)
  assert.equal((await post(other)).status,403)
  assert.equal((await post(f.admin)).status,201)
  assert.equal((await post(f.admin)).status,200)
  let task=(await f.snapshot(a)).tasks.find(t=>t.id===id)
  assert.equal(task.comments.length,1);assert.deepEqual(task.comments[0].richBody,doc);assert.ok(task.comments[0].body.includes('[사진]'))
  assert.equal((await f.snapshot()).capabilities.taskRichComments,true)
  assert.equal((await f.snapshot(other)).tasks.some(t=>t.id===id),false)
  assert.equal((await post(f.admin,{...input,id:randomUUID(),conversationId:a.user.id})).status,400)
  assert.equal((await post(f.admin,{...input,id:randomUUID(),richBody:{type:'doc',content:[{type:'image',attrs:{src:'https://example.com/tracker'}}]}})).status,400)
  assert.equal((await post(f.admin,{...input,id:randomUUID(),richBody:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'가'.repeat(5001)}]}]}})).status,400)
  assert.equal((await post(f.admin,{...input,id:randomUUID(),body:'',richBody:{type:'doc',content:[doc.content[1]]}})).status,201)
  assert.equal((await post(a,{id:randomUUID(),body:'개별 질문',conversationId:a.user.id})).status,201)
  const reopened=openStore(f.path);try{assert.deepEqual(JSON.parse(reopened.prepare('SELECT rich_body FROM comments WHERE id=?').get(input.id).rich_body),doc)}finally{reopened.close()}
  task=(await f.snapshot()).tasks.find(t=>t.id===id)
  assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:f.admin.token,method:'POST',input:{version:task.version,archived:true}})).status,200)
  assert.equal((await post(f.admin,{...input,id:randomUUID()})).status,409)
})

test('고정 안내와 전체 대화는 분리되며 참여자 채팅·파일·알림과 개별 제출 비공개를 유지한다', async t => {
 const f=await fixture(t),a=await f.createUser('group-a'),b=await f.createUser('group-b'),outsider=await f.createUser('group-outside')
 const id=await f.createTask([a.user.id,b.user.id],{kind:'submission'})
 const post=(person,conversationId,body,extra={})=>f.api(`/api/tasks/${id}/comments`,{method:'POST',token:person.token,input:{id:randomUUID(),body,conversationId,...extra}})
 const pinned=await post(f.admin,'all','고정 안내');assert.equal(pinned.status,201)
 assert.equal((await post(a,'all','요청자 안내를 도용')).status,403)
 const message=await post(a,'group','다같이 질문합니다');assert.equal(message.status,201)
 assert.equal((await post(b,'group','답변합니다')).status,201)
 assert.equal((await post(f.admin,'group','요청자도 답변')).status,201)
 assert.equal((await post(outsider,'group','외부인')).status,403)
 assert.equal((await post(a,'group','서식 채팅',{richBody:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'금지'}]}]}})).status,400)
 const fileId=randomUUID()
 assert.equal((await f.api(`/api/tasks/${id}/files`,{method:'POST',token:a.token,raw:Buffer.from('공유 파일'),headers:{'x-file-id':fileId,'x-file-name':'group.txt','x-conversation-id':'group'}})).status,201)
 assert.equal((await post(a,a.user.id,'나만의 제출 내용')).status,201)
 for(const person of [b,f.admin]){
  const snap=await f.snapshot(person),task=snap.tasks.find(t=>t.id===id)
  assert.equal(snap.capabilities.taskGroupChat,true)
  assert.ok(task.comments.some(c=>c.conversationId==='all'&&c.body==='고정 안내'))
  assert.ok(task.comments.some(c=>c.conversationId==='group'&&c.body==='다같이 질문합니다'))
  assert.ok(snap.notifications.some(n=>n.conversationId==='group'&&n.commentId===message.result.id))
  assert.equal((await f.api(`/api/files/${fileId}`,{token:person.token})).status,200)
 }
 const visible=(await f.snapshot(b)).tasks.find(t=>t.id===id)
 assert.ok(!visible.comments.some(c=>c.body==='나만의 제출 내용'))
 const compact=await f.api('/api/snapshot?compact=1',{token:b.token})
 assert.equal(compact.result.tasks.find(t=>t.id===id).commentCount,4)
 assert.equal((await f.api(`/api/files/${fileId}`,{token:outsider.token})).status,403)
 const task=(await f.snapshot()).tasks.find(t=>t.id===id)
 assert.equal((await f.api(`/api/tasks/${id}/archive`,{token:f.admin.token,method:'POST',input:{version:task.version,archived:true}})).status,200)
 assert.equal((await post(a,'group','보관 후 대화')).status,409)
})

test('대화 투표는 익명과 마감 후 공개를 지키고 선택 변경·수동 및 자동 마감을 반영한다', async t => {
  const f=await fixture(t), a=await f.createUser('poll-a'), b=await f.createUser('poll-b')
  const post=(who,path,input)=>f.api(path,{token:who.token,method:'POST',input})
  const room=(await post(a,'/api/direct',{userIds:[b.user.id]})).result.id
  const path='/api/channels/'+room
  const make=(id,extra={})=>post(a,path+'/messages',{id,body:'회의 날짜',poll:{options:['월','화'],multiple:false,anonymous:true,resultsAfterClose:true,...extra}})
  const vote=(id,choices,who=b)=>post(who,'/api/messages/'+id+'/vote',{choices})
  const close=(id,who)=>post(who,'/api/messages/'+id+'/close-poll',{})
  const read=async(id,who)=>(await f.api(path+'/messages',{token:who.token})).result.messages.find(m=>m.id===id).poll
  const id=randomUUID()
  assert.equal((await make(randomUUID(),{options:['월','월']})).status,400)
  assert.equal((await make(id)).status,201)
  assert.equal((await make(id)).status,200)
  assert.equal((await vote(id,[0,1])).status,400)
  assert.equal((await vote(id,[0],f.admin)).status,404)
  assert.equal((await vote(id,[0])).status,200)
  assert.equal((await vote(id,[1])).status,200)
  assert.deepEqual((await read(id,b)).mine,[1])
  assert.deepEqual((await read(id,a)).mine,[])
  assert.equal((await read(id,a)).results,null)
  assert.equal((await close(id,b)).status,403)
  assert.equal((await close(id,a)).status,200)
  assert.deepEqual((await read(id,b)).results,[{count:0},{count:1}])
  assert.equal((await vote(id,[0])).status,409)
  const channelId=randomUUID()
  await post(a,'/api/channels',{id:channelId,name:'투표 채널',visibility:'private',memberIds:[b.user.id]})
  const channelPoll=randomUUID()
  assert.equal((await post(a,'/api/channels/'+channelId+'/messages',{id:channelPoll,body:'@모두 회의에 참여할까요?',poll:{options:['예','아니요'],multiple:false,anonymous:false,resultsAfterClose:false}})).status,201)
  assert.equal((await vote(channelPoll,[1])).status,200)
  assert.equal((await post(a,'/api/messages/'+channelPoll+'/delete',{version:1})).status,200)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM poll_votes WHERE message_id=?').get(channelPoll).n,0)
  const timed=randomUUID()
  assert.equal((await make(timed,{anonymous:false,multiple:true,resultsAfterClose:false,closesAt:new Date(Date.now()+60000).toISOString()})).status,201)
  assert.equal((await vote(timed,[0,1])).status,200)
  assert.deepEqual((await read(timed,a)).results.map(r=>r.voterIds),[[b.user.id],[b.user.id]])
  f.db.prepare('UPDATE polls SET closes_at=? WHERE message_id=?').run(new Date(0).toISOString(),timed)
  assert.equal((await vote(timed,[1])).status,409)
  const changes=await f.api(path+'/updates',{token:b.token})
  assert.equal(changes.result.messages.find(m=>m.id===timed).poll.closed,true)
})

test('단답형과 선택형 업무는 한 응답만 제출하며 다른 대상자의 답변을 감춘다', async t => {
  const f=await fixture(t), a=await f.createUser('answer-a'), b=await f.createUser('answer-b')
  for(const type of ['text','select']){
    const field={answerField:true,label:'참여 의사',required:true,type,options:type==='select'?['예','아니요']:[]}
    const id=await f.createTask([a.user.id,b.user.id],{kind:'submission',collectionColumns:[field]})
    const path='/api/tasks/'+id+'/collection'
    const submit=rows=>f.api(path,{token:a.token,method:'POST',input:{rows,responseVersion:0}})
    assert.equal((await submit([['예'],['예']])).status,400)
    assert.equal((await submit([['']])).status,400)
    if(type==='select') assert.equal((await submit([['미등록 선택지']])).status,400)
    assert.equal((await submit([['예']])).status,200)
    const own=(await f.api(path,{token:a.token})).result
    assert.equal(own.columns[0].answerField,true)
    assert.deepEqual(own.responses[0].rows,[['예']])
    assert.deepEqual((await f.api(path,{token:b.token})).result.responses,[])
    assert.deepEqual((await f.api(path,{token:f.admin.token})).result.responses[0].rows,[['예']])
  }
})

test('단답형 양식은 여러 질문의 순서와 예시를 보존하고 필수 응답만 강제한다',async t=>{
  const f=await fixture(t), a=await f.createUser('short-form-a'), b=await f.createUser('short-form-b')
  const fields=['신청할 도서명','요청 사항'].map((label,i)=>({answerField:true,type:'text',label,example:i?'배송 요청':'어린 왕자',required:i===0,options:[]}))
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission',collectionColumns:fields})
  const path='/api/tasks/'+id+'/collection'
  const submit=(rows,responseVersion=0)=>f.api(path,{token:a.token,method:'POST',input:{rows,responseVersion}})
  assert.equal((await submit([['','선택 답변']])).status,400)
  assert.equal((await submit([['한 칸만']])).status,400)
  assert.equal((await submit([['어린 왕자','']])).status,200)
  assert.equal((await submit([['어린 왕자','배송 요청']],1)).status,200)
  const collected=(await f.api(path,{token:f.admin.token})).result
  assert.deepEqual(collected.columns,fields)
  assert.deepEqual(collected.responses[0].rows,[['어린 왕자','배송 요청']])
  assert.deepEqual((await f.api(path,{token:b.token})).result.responses,[])
})

test('혼합 응답 양식은 질문별 선택지를 검증하고 응답과 내보내기의 순서를 유지한다',async t=>{
  const f=await fixture(t), a=await f.createUser('mixed-a'), b=await f.createUser('mixed-b')
  const field=(type,label,required,options=[])=>({type,label,required,options,answerField:true})
  const fields=[field('select','요일',true,['월','화']),field('text','이름',true),field('select','시간',false,['오전','오후'])]
  const id=await f.createTask([a.user.id,b.user.id],{kind:'submission',collectionColumns:fields})
  const path='/api/tasks/'+id+'/collection'
  const submit=(row,version=0)=>f.api(path,{token:a.token,method:'POST',input:{rows:[row],responseVersion:version}})
  for(const row of [['월','',''],['','이름',''],['오전','이름',''],['월','이름','화']]) assert.equal((await submit(row)).status,400)
  assert.equal((await submit(['월','김교사',''])).status,200)
  assert.equal((await submit(['화','김교사','오후'],1)).status,200)
  assert.deepEqual((await f.api(path,{token:b.token})).result.responses,[])
  const collected=(await f.api(path+'/export',{token:f.admin.token})).result
  assert.deepEqual(collected.columns,fields)
  assert.deepEqual(collected.responses[0].rows,[['화','김교사','오후']])
})

test('문서 양식은 개인별 사본을 원자적으로 제출하고 원본·권한·버전을 유지한다', async t => {
  const f = await fixture(t), a = await f.createUser('doc-a'), b = await f.createUser('doc-b')
  const doc = {name:'학교 양식.docx',data:readFileSync(new URL('./fixtures/task-form.docx',import.meta.url)).toString('base64')}
  const id = await f.createTask([a.user.id,b.user.id], {kind:'submission',documentTemplate:doc})
  const base = '/api/tasks/'+id+'/document/'
  const read = (actor,target) => f.api(base+target,{token:actor.token})
  const save = (actor,target,input) => f.api(base+target,{token:actor.token,method:'PUT',input})
  const blank = (await read(a,a.user.id)).result
  assert.equal(blank.data,doc.data); assert.equal(blank.revision,0)
  const original = (await read(f.admin,'template')).result
  assert.equal((await save(b,'template',{...original,operation:randomUUID()})).status,403)
  const templateChange={...original,operation:randomUUID()}
  assert.equal((await save(f.admin,'template',templateChange)).status,200)
  const request = {...blank,operation:randomUUID(),data:readFileSync(new URL('./fixtures/task-filled.docx',import.meta.url)).toString('base64')}
  assert.equal((await save(a,a.user.id,request)).status,409)
  request.templateRevision=2
  assert.equal((await save(a,a.user.id,{...request,data:'aW52YWxpZA=='})).status,400)
  const before=f.db.prepare('SELECT version FROM tasks WHERE id=?').get(id).version
  assert.equal((await save(a,a.user.id,request)).status,200)
  assert.equal((await save(a,a.user.id,request)).status,200)
  assert.equal(f.db.prepare('SELECT version FROM tasks WHERE id=?').get(id).version,before+1)
  const task=(await f.snapshot(a)).tasks.find(t=>t.id===id)
  assert.equal(task.documentName,doc.name); assert.equal(task.members.find(m=>m.userId===a.user.id).status,'review')
  assert.equal((await read(b,a.user.id)).status,403)
  assert.equal((await save(b,a.user.id,request)).status,403)
  assert.equal((await read(f.admin,a.user.id)).result.data,request.data)
  assert.equal((await read(b,b.user.id)).result.data,doc.data)
  assert.equal((await save(a,a.user.id,{...request,operation:randomUUID()})).status,409)
  assert.equal((await f.api('/api/tasks/'+id+'/status',{method:'POST',token:b.token,input:{memberId:b.user.id,status:'review',version:task.version}})).status,400)
  assert.equal((await f.api('/api/tasks/'+id+'/status',{method:'POST',token:f.admin.token,input:{memberId:a.user.id,status:'done',version:task.version}})).status,200)
  assert.equal((await save(a,a.user.id,{...request,operation:randomUUID(),revision:1})).status,409)
})
