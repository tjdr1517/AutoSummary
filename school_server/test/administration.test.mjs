import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, initializeAdmin, createSchoolServer } from '../server.mjs'
import { testRequest } from './http.mjs'

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'school-admin-test-')), path = join(root, 'school.sqlite'), db = openStore(path)
  await initializeAdmin(db, 'admin', 'initial-password')
  const server = createSchoolServer({ db }); server.listen(0, '127.0.0.1'); await once(server, 'listening')
  async function api(path, token, input, method = input ? 'POST' : 'GET', headers = {}) {
    const response = await testRequest(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}) }, body: input ? JSON.stringify(input) : undefined })
    return { status: response.status, data: await response.json() }
  }
  const admin = (await api('/api/login', null, { username: 'admin', password: 'initial-password' })).data
  async function person(name) {
    const result = await api('/api/users', admin.token, { username: name, name, department: '교무부', password: 'initial-password' }); assert.equal(result.status, 201)
    const user = (await api('/api/login', null, { username: name, password: 'initial-password' })).data
    assert.equal((await api('/api/password', user.token, { currentPassword: 'initial-password', password: 'changed-password' })).status, 200)
    return user
  }
  const settings = async () => (await api('/api/admin/overview', admin.token)).data.settings
  const update = input => api('/api/admin/items', admin.token, input)
  const items = async kind => (await api(`/api/admin/items?kind=${kind}`, admin.token)).data.items
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections() }); db.close(); rmSync(root, { recursive: true, force: true }) })
  return { root, path, db, api, admin, person, settings, update, items }
}

test('교무.zip 버전은 인증된 계정별로 갱신하며 관리자에게만 공개한다', async t => {
  const f = await fixture(t), member = await f.person('teacher')
  const overview = async () => (await f.api('/api/admin/overview', f.admin.token)).data.clientVersions
  const headers = (version, key = 'a') => ({ 'X-Gyomu-Version': version, 'X-Gyomu-Profile': key.repeat(64) })
  const report = async (version, key) => f.api('/api/snapshot', member.token, null, 'GET', headers(version,key))
  assert.deepEqual(await overview(), { supported: true, reports: [] })
  const credentials = { username: 'teacher', password: 'changed-password' }
  assert.equal((await f.api('/api/login', null, { ...credentials, password: 'wrong' }, 'POST', headers('1.3.9'))).status, 401)
  assert.equal((await report('bogus')).status, 200)
  assert.equal((await report('1.2.3', 'z')).status, 200)
  assert.equal((await overview()).reports.length, 0)
  const login = await f.api('/api/login', null, credentials, 'POST', headers('1.3.9'))
  assert.equal(login.status, 200)
  assert.equal((await overview()).reports[0].status, 'unpublished')
  f.db.exec("CREATE TABLE app_releases(version TEXT,published TEXT); INSERT INTO app_releases VALUES ('1.3.17','2026-12-16'),('1.3.18',NULL)")
  assert.equal((await overview()).reports[0].status, 'outdated')
  const snapshot = await report('1.3.17')
  assert.equal(snapshot.data.clientVersions, undefined)
  assert.equal((await f.api('/api/admin/overview', member.token)).status, 403)
  assert.equal((await overview()).reports.length, 1)
  await report('1.3.16','b')
  await report('1.3.17-dev','c')
  await report('1.3.18','d')
  const { published, reports } = await overview()
  assert.equal(published,'1.3.17')
  assert.deepEqual(reports.map(r => r.status).sort(), ['current','development','newer','outdated'])
  for (const item of reports) {
    assert.equal(item.userId, member.user.id)
    assert.ok(item.seenAt > 0)
    assert.deepEqual(Object.keys(item).sort(), ['seenAt','status','userId','version'])
  }
  await f.api('/api/logout', member.token, {})
  assert.deepEqual((await overview()).reports, reports)
  assert.equal((await report('1.3.10')).status, 401)
  const reopened = openStore(f.path)
  try { assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM client_versions').get().n,4) }
  finally { reopened.close() }
})

test('학교 조직도는 관리자만 부서를 이동하고 겸임 그룹을 관리하며 충돌과 부분 저장을 막는다', async t => {
  const f = await fixture(t), person = await f.person('teacher'), id = person.user.id
  const url = '/api/admin/organization'
  const roster = async () => (await f.api(url, f.admin.token)).data
  const save = (version, units) => f.api(url, f.admin.token, { version, units })
  const before = (await f.api('/api/snapshot', person.token)).data
  const initial = await roster()
  assert.equal((await f.api(url, person.token)).status, 403)
  assert.equal((await f.api(url, person.token, initial)).status, 403)
  const units = initial.units.map(u => u.name === '교무부' ? { ...u, name: '교육연구부' } : u)
  units.push({ kind: 'department', name: '빈 부서', userIds: [] })
  units.push({ kind: 'group', name: '안전위원회', userIds: [id, f.admin.user.id] })
  assert.equal((await save(initial.version, [...units, { kind: 'department', name: '중복 소속', userIds: [id] }])).status, 400)
  assert.equal((await save(initial.version, [...units, { kind: 'group', name: '알 수 없음', userIds: [randomUUID()] }])).status, 400)
  assert.equal((await save(initial.version, [...units, units.at(-1)])).status, 400)
  assert.deepEqual(await roster(), initial)
  const saved = await save(initial.version, units)
  assert.equal(saved.status, 200)
  assert.deepEqual((await roster()).units, units)
  assert.equal((await save(initial.version, initial.units)).status, 409)
  const after = (await f.api('/api/snapshot?sinceDirectory=' + before.directoryRevision, person.token)).data
  assert.equal(after.directoryUnchanged, false)
  assert.equal(after.user.department, '교육연구부')
  assert.ok(after.user.profile.version > before.user.profile.version)
  assert.deepEqual(after.organization.groups, [{ name: '안전위원회', userIds: [id, f.admin.user.id] }])
  assert.ok((await f.items('audit')).some(item => item.action === '학교 조직도 변경'))
  f.db.prepare("UPDATE users SET department='안전위원회' WHERE id=?").run(f.admin.user.id)
  assert.equal((await save(saved.data.version, units)).status, 409)
  assert.equal((await f.api('/api/snapshot', person.token)).data.organization.groups[0].name, '안전위원회 (학교 그룹)')
  f.db.prepare('UPDATE users SET active=0 WHERE id=?').run(id)
  assert.deepEqual((await f.api('/api/snapshot', f.admin.token)).data.organization.groups[0].userIds, [f.admin.user.id])
  const latest = await roster()
  assert.equal((await save(latest.version, latest.units.filter(u => u.kind === 'department' && u.name !== '교육연구부'))).status, 200)
  assert.equal((await roster()).users.find(u => u.id === id).department, '')
  assert.deepEqual((await f.api('/api/snapshot', f.admin.token)).data.organization.groups, [])
})

test('학교 쪽지 참조는 직접 수신과 구분해 한 번씩 전달하고 읽음 정보는 발신자에게만 공유한다', async t => {
  const f = await fixture(t), sender = await f.person('sender'), to = await f.person('direct'), cc = await f.person('copy')
  await f.api('/api/admin/settings', f.admin.token, { ...await f.settings(), noteMode:'school' })
  const payload = {id:randomUUID(),title:'참조 테스트',message:'회의',recipients:[to.user.id],ccRecipients:[cc.user.id,cc.user.id],files:[{name:'a.txt',data:'YWJj'}]}
  const post = input => f.api('/api/notes',sender.token,input)
  for (const invalid of [[sender.user.id],[to.user.id],[randomUUID()], 'invalid']) {
    assert.equal((await post({...payload,ccRecipients:invalid})).status,400)
  }
  assert.equal((await post({...payload,recipients:[]})).status,400)
  assert.equal((await post(payload)).status,200)
  assert.equal((await post(payload)).status,200)
  assert.equal((await post({...payload,ccRecipients:[]})).status,409)
  const path = '/api/notes/' + payload.id
  assert.equal((await f.api(path,f.admin.token)).status,404)
  assert.equal((await f.api(path+'/read',to.token,{})).status,200)
  const copy = (await f.api(path,cc.token)).data
  assert.deepEqual(copy.addresses,[{name:'direct',cc:0},{name:'copy',cc:1}])
  assert.equal(copy.recipients.length,1)
  assert.equal(copy.recipients[0].cc,1)
  assert.equal(copy.files[0].size,3)
  assert.equal((await f.api('/api/notes',cc.token)).data.rows.length,1)
  assert.equal((await f.api('/api/snapshot',cc.token)).data.schoolNotes.unread,1)
  assert.equal((await f.api(path+'/read',cc.token,{})).status,200)
  const sent = (await f.api(path,sender.token)).data
  assert.equal(sent.recipients.length,2)
  assert.ok(sent.recipients.every(r=>r.readAt))
})

test('학교 자체 쪽지는 발신자와 수신자만 조회하고 전환 후에도 기록과 첨부를 보존한다', async t => {
  const f = await fixture(t), sender = await f.person('sender'), receiver = await f.person('receiver')
  const settings = async noteMode => f.api('/api/admin/settings', f.admin.token, { ...await f.settings(), noteMode })
  const post = input => f.api('/api/notes',sender.token,input)
  const payload = { id:randomUUID(),title:'주간 회의',message:'안녕하세요',recipients:[receiver.user.id], files:[{name:'a.txt',data:'YWJj'}] }
  assert.equal((await post(payload)).status,409)
  assert.equal((await settings('school')).status,200)
  assert.equal((await post({...payload,recipients:[receiver.user.id,randomUUID()]})).status,400)
  assert.equal((await post(payload)).status,200)
  assert.equal((await post(payload)).status,200)
  assert.equal((await post({...payload,title:'다른 제목'})).status,409)
  const path = '/api/notes/' + payload.id
  assert.equal((await f.api(path,f.admin.token)).status,404)
  const note = (await f.api(path,receiver.token)).data
  assert.equal(note.senderName,'sender')
  assert.equal(note.files[0].size,3)
  assert.equal((await f.api('/api/notes/' + note.files[0].id + '/file',f.admin.token)).status,404)
  assert.equal((await f.api('/api/notes?box=sent&q=receiver',sender.token)).data.rows.length,1)
  assert.equal((await f.api('/api/notes',receiver.token)).data.rows.length,1)
  assert.equal((await f.api('/api/snapshot',receiver.token)).data.schoolNotes.unread,1)
  assert.equal((await f.api(path+'/read',sender.token,{})).status,404)
  assert.equal((await f.api(path+'/read',receiver.token,{})).status,200)
  assert.ok((await f.api(path,sender.token)).data.recipients[0].readAt)
  assert.equal((await f.api('/api/snapshot',receiver.token)).data.schoolNotes.unread,0)
  assert.equal((await settings('cool')).status,200)
  assert.equal((await post({...payload,id:randomUUID()})).status,409)
  assert.equal((await f.api(path,sender.token)).data.message,'안녕하세요')
})

test('쿨메신저 조직도와 계정 매칭은 관리자 전용이며 중복, 다른 서버, 동시 편집과 부분 저장을 막는다', async t => {
  const f = await fixture(t), member = await f.person('teacher')
  const path = '/api/admin/cool-directory'
  const api = input => f.api(path, f.admin.token, input)
  for (const body of [undefined, {}]) assert.equal((await f.api(path, member.token, body)).status, 403)
  const initial = (await api()).data
  const row = { key: 1, name: 'teacher', displayName: 'teacher 부장', userId: member.user.id, excluded: false, missing: false }
  const other = { ...row, key: 2, name: '전입', displayName: '', userId: null }
  const groups = [{ key: 0, name: '전체', memberKeys: [1,2] }, { key: 2, name: '연구부', memberKeys: [1], published: true }]
  const input = { revision: 0, usersVersion: initial.usersVersion, source: 'test.local', groups, contacts: [row, other], accounts: [], departments: [] }
  for (const invalid of [
    { contacts: [] }, { contacts: [row,row] }, { contacts: [row,{ ...other,userId:row.userId }] },
    { groups: [{...groups[0],memberKeys:[9]}] }, { contacts: [{ ...row,userId:randomUUID() },other] },
    { contacts: [{ ...row,excluded:true },other] }, { departments: [{key:2,groupKey:2}] }
  ]) assert.equal((await api({ ...input,...invalid })).status, 400)
  assert.equal((await api()).data.revision, 0)
  const result = await api({ ...input, accounts: [{ key: 2, username: 'newuser', password: 'temporary-test-pass' }],
    departments: [{key:1,groupKey:2}] })
  assert.equal(result.status, 200)
  assert.deepEqual(result.data.groups, groups)
  const publicSnapshot = (await f.api('/api/snapshot', member.token)).data
  assert.deepEqual(publicSnapshot.organization.groups, [{ name: '연구부', userIds: [row.userId] }])
  // A department move must not leave a former member inside the same-named recipient list.
  f.db.prepare("UPDATE users SET department='연구부' WHERE id=?").run(f.admin.user.id)
  const organization = (await f.api('/api/snapshot', member.token)).data.organization
  const separate = organization.groups
  assert.deepEqual(organization.coolOrder, [{name:'연구부',label:'연구부 (쿨메신저)'}])
  assert.deepEqual(separate, [{ name: '연구부 (쿨메신저)', userIds: [row.userId] }])
  f.db.prepare("UPDATE users SET department='관리' WHERE id=?").run(f.admin.user.id)
  assert.equal(JSON.stringify(publicSnapshot).includes('test.local'),false)
  assert.equal(result.data.users.find(u => u.id === row.userId).department,'연구부')
  assert.equal(result.data.users.find(u => u.username === 'newuser').id, result.data.contacts[1].userId)
  assert.equal(JSON.stringify(result.data).includes('temporary-test-pass'), false)
  assert.equal(f.db.prepare("SELECT must_change FROM users WHERE username='newuser'").get().must_change, 1)
  assert.equal((await api(input)).status, 409)
  const next = { ...result.data, accounts: [], departments: [] }
  assert.equal((await api({ ...next, source: 'other.local' })).status, 409)
  assert.equal((await api({ ...next, contacts: [row], groups: [] })).status, 400)
  const removed = await api({ ...next, groups: [], contacts: [row, { ...next.contacts[1], missing: true }] })
  assert.equal(removed.status, 200)
  assert.equal(removed.data.contacts[1].userId, next.contacts[1].userId)
  assert.equal(removed.data.users.find(u => u.username === 'newuser').active, true)
  await f.person('changed')
  assert.equal((await api({ ...next, revision: 2 })).status, 409)
  const reopened = openStore(f.path)
  try { assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM cool_members').get().n, 2) } finally { reopened.close() }
  assert.ok((await f.items('audit')).some(r => JSON.stringify(r).includes('쿨메신저 조직도')))
})

test('쿨메신저에서 선택한 빈 부서도 등록하고 잘못된 선택은 소속 변경과 함께 취소한다', async t => {
  const f = await fixture(t), member = await f.person('teacher')
  const api = input => f.api('/api/admin/cool-directory', f.admin.token, input)
  const initial = (await api()).data
  assert.equal(initial.supportsDepartmentImport, true)
  const input = { ...initial, source:'test.local', accounts:[],
    groups:[{key:0,name:'신설부',memberKeys:[1]}, {key:2,name:'미배정부',memberKeys:[]}],
    contacts:[{key:1,name:'teacher',displayName:'',userId:member.user.id,excluded:false,missing:false}],
    departments:[{key:1,groupKey:0}], departmentGroups:[0,2] }
  assert.equal((await api({...input,departmentGroups:[0,3]})).status,400)
  assert.deepEqual((await api()).data,initial)
  const result = await api(input)
  assert.equal(result.status,200)
  assert.equal((await api({...input,revision:1,usersVersion:result.data.usersVersion,departments:[]})).status,200)
  const {units} = (await f.api('/api/admin/organization', f.admin.token)).data
  assert.deepEqual(units.filter(u=>u.name==='미배정부'),[{kind:'department',name:'미배정부',userIds:[]}])
  assert.deepEqual(units.find(u=>u.name==='신설부').userIds,[member.user.id])
  const groups = [...input.groups,{...input.groups[0],key:3}].map(g=>({...g,published:true}))
  assert.equal((await api({...input,groups,revision:2,usersVersion:result.data.usersVersion,departments:[]})).status,200)
  const {organization} = (await f.api('/api/snapshot',member.token)).data
  assert.deepEqual(organization.coolOrder,[{name:'신설부',label:'신설부'},{name:'신설부',label:'신설부 (쿨메신저)'}])
})

test('쿨메신저 겸임과 캘린더를 동기화하고 수동 겸임은 재연동 후에도 보존한다', async t => {
  const f = await fixture(t), member = await f.person('teacher'), id = member.user.id
  const api = input => f.api('/api/admin/cool-directory', f.admin.token, input)
  const org = input => f.api('/api/admin/organization', f.admin.token, input)
  const initial = (await org()).data
  initial.units.push({kind:'department',name:'수동부',userIds:[],secondaryIds:[id]})
  assert.equal((await org(initial)).status,200)
  const input = { ...(await api()).data, source:'test.local', accounts:[],syncSecondary:true,keepDepartments:[],
    groups:['교육정보부','정보','1학년담임','수동부'].map((name,key)=>({key,name,memberKeys:[1],published:true})),
    contacts:[{key:1,name:'teacher',displayName:'',userId:id,excluded:false,missing:false}],
    departments:[{key:1,groupKey:0}],departmentGroups:[0,1,2,3] }
  const saved = await api(input)
  assert.equal(saved.status,200)
  const user = result => result.users.find(u=>u.id===id)
  assert.equal(user(saved.data).department,'교육정보부')
  assert.deepEqual(user(saved.data).secondary,['1학년담임','수동부','정보'])
  assert.deepEqual(user(saved.data).importedSecondary,['1학년담임','정보'])
  const calendar = () => JSON.parse(f.db.prepare("SELECT members FROM calendar_directory WHERE name='정보' AND source='department'").get().members)
  assert.deepEqual(calendar(),[id])
  assert.equal((await org((await org()).data)).status,200)
  const next = {...input,...(await api()).data,departments:[]}
  next.groups[1].memberKeys=[]
  const partial = await api({...next,departmentGroups:[0]})
  assert.deepEqual(user(partial.data).secondary,['1학년담임','수동부','정보'])
  next.revision = partial.data.revision
  const updated = await api(next)
  assert.equal(updated.status,200)
  assert.deepEqual(user(updated.data).secondary,['1학년담임','수동부'])
  assert.deepEqual(calendar(),[])
  const moved = await api({...input,...updated.data,departments:[{key:1,groupKey:2}]})
  assert.equal(moved.status,200)
  assert.equal(user(moved.data).department,'1학년담임')
  assert.deepEqual(user(moved.data).secondary,['교육정보부','수동부'])
})

test('부서와 공개 그룹 명단이 같아지면 양쪽 일정과 알림을 보존하고 직접 만든 캘린더는 분리한다',async t=>{
  const f=await fixture(t), a=await f.person('teacher1'), b=await f.person('teacher2')
  const api=input=>f.api('/api/admin/cool-directory',f.admin.token,input)
  const snapshot=async person=>(await f.api('/api/snapshot',person.token)).data
  const change=(person,input)=>f.api('/api/calendar',person.token,{kind:'department',...input})
  const name='교무부'
  const input={...(await api()).data,source:'fixture',accounts:[],departments:[],
    groups:[{key:1,name,memberKeys:[1],published:true}],
    contacts:[a,b].map(({user},i)=>({key:i+1,userId:user.id,name:user.name,displayName:'',missing:false,excluded:false}))}
  assert.equal((await api(input)).status,200)
  const before=(await snapshot(a)).calendar
  const dept=before.groups.find(g=>g.source==='department').id
  const cool=before.groups.find(g=>g.source==='cool').id
  const custom=(await change(f.admin,{action:'group',revision:before.revision,name,members:[a.user.id]})).data.id
  const event={action:'create',date:'2027-08-01',title:'협의',allDay:true}
  const ids=[]
  for(const groupId of [dept,cool,custom]) ids.push((await change(f.admin,{...event,groupId})).data.id)
  assert.deepEqual((await snapshot(b)).calendar.events.map(e=>e.id),[ids[0]])
  const old=(await snapshot(a)).calendar.events.find(e=>e.id===ids[1])
  assert.equal((await change(f.admin,{...old,action:'update',description:'기존 메모'})).status,200)
  await change(a,{action:'mute-group',groupId:dept,muted:true})
  input.groups[0].memberKeys.push(2)
  const sync=async()=>api({...input,revision:(await api()).data.revision})
  assert.equal((await sync()).status,200)
  assert.equal((await sync()).status,200)
  const after=await snapshot(a)
  assert.deepEqual(after.calendar.groups.map(g=>g.id).sort(),[dept,custom].sort())
  assert.equal(after.calendar.groups.find(g=>g.id===dept).muted,true)
  assert.deepEqual(after.calendar.events.map(e=>e.id).sort(),[...ids].sort())
  const moved=after.calendar.events.find(e=>e.id===ids[1])
  assert.equal(moved.groupId,dept)
  assert.equal(moved.version,2)
  assert.equal(moved.description,'기존 메모')
  assert.equal(moved.author,old.author)
  assert.equal(after.calendarAlerts.find(e=>e.eventId===moved.id).groupId,dept)
  assert.equal(f.db.prepare('SELECT group_id FROM calendar_alerts WHERE event_id=? AND recipient=?').get(moved.id,a.user.id).group_id,dept)
  assert.equal(after.calendar.events.find(e=>e.id===ids[2]).groupId,custom)
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM calendar_directory WHERE id=?").get(cool).n,0)
  assert.equal((await change(f.admin,{...moved,action:'update',title:'수정'})).status,200)
})

test('쿨메신저 그룹을 새 부서로 등록할 때 기존 캘린더와 일정, 알림 설정을 유지한다',async t=>{
  const f=await fixture(t), a=await f.person('teacher')
  const api=input=>f.api('/api/admin/cool-directory',f.admin.token,input)
  const input={...(await api()).data,source:'fixture',accounts:[],departments:[],
    groups:[{key:0,name:'교육정보부',memberKeys:[1],published:true}],
    contacts:[{key:1,userId:a.user.id,name:a.user.name,displayName:'',missing:false,excluded:false}]}
  const initial=(await api(input)).data
  const read=async()=>(await f.api('/api/snapshot',a.token)).data.calendar
  const groupId=(await read()).groups.find(g=>g.source==='cool').id
  const post=change=>f.api('/api/calendar',a.token,{kind:'department',groupId,...change})
  const created=await post({action:'create',date:'2027-08-01',title:'회의',allDay:true})
  await post({action:'mute-group',muted:true})
  assert.equal((await api({...input,revision:initial.revision,departments:[{key:1,groupKey:0}],departmentGroups:[0]})).status,200)
  const after=await read()
  const dept=after.groups.find(g=>g.name==='교육정보부')
  assert.equal(dept.source,'department')
  assert.equal(dept.id,groupId)
  assert.equal(dept.muted,true)
  assert.equal(after.events[0].id,created.data.id)
})

test('학교 설정은 관리자만 저장하며 서버 정책·세션 기간·동시 수정 검증에 적용된다', async t => {
  const f = await fixture(t), member = await f.person('teacher')
  for (const path of ['/api/admin/overview', '/api/admin/items?kind=channels']) assert.equal((await f.api(path, member.token)).status, 403)
  for (const path of ['/api/admin/settings', '/api/admin/items', '/api/admin/sessions', '/api/admin/backup']) assert.equal((await f.api(path, member.token, {})).status, 403)
  const before = await f.settings()
  const next = { ...before, name: '함께학교', description: '교직원 안내', memberPrivateChannels: false, memberTasks: false, memberAnnouncements: false, sessionDays: 2 }
  assert.equal((await f.api('/api/admin/settings', f.admin.token, next)).status, 200)
  assert.equal((await f.api('/api/admin/settings', f.admin.token, next)).status, 409)
  for (const path of ['/api/channels', '/api/tasks', '/api/announcements']) assert.equal((await f.api(path, member.token, {})).status, 403)
  const snapshot = (await f.api('/api/snapshot', member.token)).data
  assert.equal(snapshot.organization.name, '함께학교'); assert.equal(snapshot.capabilities.administration, true)
  const login = await f.api('/api/login', null, { username: 'teacher', password: 'changed-password' }); assert.equal(login.status, 200)
  const longest = f.db.prepare('SELECT MAX(expires) n FROM sessions WHERE user_id=?').get(member.user.id).n
  assert.ok(longest > Date.now() + 6 * 86400000, '기존 세션은 유지한다')
  const shortest = f.db.prepare('SELECT MIN(expires) n FROM sessions WHERE user_id=?').get(member.user.id).n
  assert.ok(Math.abs(shortest - Date.now() - 2 * 86400000) < 10000, '새 로그인부터 기간을 적용한다')
  assert.equal((await f.api('/api/admin/settings', f.admin.token, { ...await f.settings(), readOnly: true })).status, 200)
  assert.equal((await f.api('/api/profile', member.token, { name: '바꾸기' }, 'PATCH')).status, 403)
  assert.equal((await f.api('/api/snapshot', member.token)).status, 200)
  assert.equal((await f.api('/api/logout', member.token, {})).status, 200)
  const reopened = openStore(f.path)
  try { assert.equal(JSON.parse(reopened.prepare('SELECT value FROM school_settings').get().value).readOnly, true) } finally { reopened.close() }
})

test('채널 전체 관리: 비공개 그룹 관리, 참여자 변경, 보관·복원과 개인 대화/기본 채널 보호', async t => {
  const f = await fixture(t), a = await f.person('owner'), b = await f.person('member')
  const id = randomUUID()
  assert.equal((await f.api('/api/channels', a.token, { id, name: '정보부', description: '', visibility: 'private', memberIds: [b.user.id] })).status, 201)
  const direct = (await f.api('/api/direct', a.token, { userIds: [b.user.id] })).data.id
  const rows = await f.items('channels'), row = rows.find(c => c.id === id)
  assert.ok(row); assert.ok(!rows.some(c => c.id === direct))
  assert.notEqual((await f.api(`/api/channels/${id}/messages`, f.admin.token)).status, 200, '목록 조회로 대화 열람 권한이 생기지 않는다')
  assert.equal((await f.update({ kind: 'channels', id, operation: 'update', version: row.version, title: '교육정보부', description: '협업 채널' })).status, 200)
  assert.equal((await f.update({ kind: 'channels', id, operation: 'archive', version: row.version, archived: true })).status, 409)
  assert.equal((await f.update({ kind: 'channels', id, operation: 'members', version: 2, memberIds: [a.user.id] })).status, 200)
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM channel_members WHERE channel_id=?').get(id).n, 1)
  assert.equal((await f.update({ kind: 'channels', id, operation: 'members', version: 3, memberIds: [b.user.id] })).status, 400)
  assert.equal((await f.update({ kind: 'channels', id, operation: 'members', version: 3, memberIds: [a.user.id, {}] })).status, 400)
  assert.equal((await f.update({ kind: 'channels', id, operation: 'archive', version: 3, archived: true })).status, 200)
  assert.equal((await f.api(`/api/channels/${id}/messages`, a.token, { id: randomUUID(), body: 'blocked' })).status, 409)
  assert.equal((await f.update({ kind: 'channels', id, operation: 'archive', version: 4, archived: false })).status, 200)
  assert.equal((await f.update({ kind: 'channels', id: direct, operation: 'archive', version: 1, archived: true })).status, 403)
  assert.equal((await f.update({ kind: 'channels', id: '00000000-0000-4000-8000-000000000001', operation: 'archive', version: 1, archived: true })).status, 400)
})

test('업무·공지 기한과 보관을 관리하되 개별 제출 내용은 목록에 노출하지 않는다', async t => {
  const f = await fixture(t), a = await f.person('creator'), b = await f.person('assignee'), taskId = randomUUID(), noticeId = randomUUID()
  assert.equal((await f.api('/api/tasks', a.token, { id: taskId, title: '개별 제출', description: 'private detail', kind: 'submission', assigneeIds: [b.user.id], participantIds: [], dueDate: '2099-01-01', dueTime: '' })).status, 201)
  const task = (await f.items('tasks')).find(row => row.id === taskId)
  assert.equal(task.description, undefined); assert.equal(task.comments, undefined)
  assert.equal((await f.update({ kind: 'tasks', id: taskId, operation: 'update', version: task.version, dueDate: '2099-02-01', dueTime: '16:00' })).status, 200)
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM notifications WHERE task_id=? AND message LIKE ?').get(taskId, '관리자가%').n, 2)
  assert.equal((await f.update({ kind: 'tasks', id: taskId, operation: 'update', version: 2, dueDate: '2099-02-30' })).status, 400)
  assert.equal((await f.update({ kind: 'tasks', id: taskId, operation: 'archive', version: 2, archived: true })).status, 200)
  assert.equal((await f.update({ kind: 'tasks', id: taskId, operation: 'archive', version: 3, archived: false })).status, 200)
  assert.equal((await f.api('/api/announcements', a.token, { id: noticeId, title: '공지', body: '안내', endDate: '2099-01-01' })).status, 201)
  assert.equal((await f.update({ kind: 'announcements', id: noticeId, operation: 'update', version: 1, dueDate: '2099-02-01' })).status, 200)
  assert.equal((await f.update({ kind: 'announcements', id: noticeId, operation: 'archive', version: 2, archived: true })).status, 200)
  assert.equal((await f.update({ kind: 'announcements', id: noticeId, operation: 'archive', version: 3, archived: false })).status, 200)
  assert.equal((await f.api(`/api/announcements/${noticeId}/archive`, a.token, { archived: true })).status, 200)
  assert.equal((await f.update({ kind: 'announcements', id: noticeId, operation: 'update', version: 4, dueDate: '' })).status, 409, '기존 공지 종료 경로와도 버전을 공유한다')
})

test('접속 종료·백업·관리 기록은 실제 데이터에 적용되며 비밀번호와 토큰을 기록하지 않는다', async t => {
  const f = await fixture(t), member = await f.person('teacher')
  assert.equal((await f.api('/api/admin/sessions', f.admin.token, { userId: f.admin.user.id })).status, 400)
  assert.equal((await f.api('/api/admin/sessions', f.admin.token, { userId: member.user.id })).status, 200)
  assert.equal((await f.api('/api/snapshot', member.token)).status, 401)
  assert.equal((await f.api('/api/admin/backup', f.admin.token, {})).status, 200)
  const overview = (await f.api('/api/admin/overview', f.admin.token)).data
  assert.equal(overview.backups.length, 1); assert.ok(overview.storage.databaseBytes > 0)
  const saved = openStore(join(f.root, 'admin-backups', overview.backups[0].name))
  try { assert.equal(saved.prepare('SELECT COUNT(*) n FROM users').get().n, 2); assert.equal(saved.prepare('PRAGMA integrity_check').get().integrity_check, 'ok') } finally { saved.close() }
  const log = await f.items('audit')
  assert.ok(log.some(row => row.action === '계정 등록')); assert.ok(log.some(row => row.action === '계정 접속 종료')); assert.ok(log.some(row => row.action === '서버 백업 생성'))
  const serialized = JSON.stringify(log)
  for (const secret of ['initial-password', 'changed-password', f.admin.token, member.token]) assert.ok(!serialized.includes(secret))
  assert.equal((await f.api('/api/admin/items?kind=tasks&offset=-1', f.admin.token)).status, 400)
  assert.equal((await f.api('/api/admin/items?kind=bad', f.admin.token)).status, 400)
})

test('관리 목록의 상세 필터·정렬·검색·페이지 합계와 읽을 수 있는 관리 이력', async t => {
  const f = await fixture(t), member = await f.person('staff')
  const query = async params => {
    const response = await f.api('/api/admin/items?' + new URLSearchParams(params), f.admin.token)
    assert.equal(response.status, 200)
    return response.data
  }
  const ids = []
  for (const [title, date] of [['가 업무', '2000-01-01'], ['나 업무', '2099-01-01'], ['다 업무', '']]) {
    const id = randomUUID(); ids.push(id)
    assert.equal((await f.api('/api/tasks', f.admin.token, { id, title, description: '', kind: 'shared', assigneeIds: [member.user.id], participantIds: [], dueDate: date, dueTime: '' })).status, 201)
  }
  f.db.prepare("UPDATE tasks SET status='done' WHERE id=?").run(ids[1])
  assert.deepEqual((await query({ kind: 'tasks', filter: 'overdue' })).items.map(x => x.id), [ids[0]])
  assert.equal((await query({ kind: 'tasks', filter: 'done' })).total, 1)
  assert.equal((await query({ kind: 'tasks', filter: 'doing' })).total, 0)
  assert.deepEqual((await query({ kind: 'tasks', sort: 'deadline' })).items.map(x => x.id), ids)
  assert.deepEqual((await query({ kind: 'tasks', sort: 'name' })).items.map(x => x.title), ['가 업무', '나 업무', '다 업무'])
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date())
  f.db.prepare('UPDATE tasks SET due_date=?,due_time=? WHERE id=?').run(today, '00:00', ids[0])
  const expected = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()) > '00:00' ? 1 : 0
  assert.equal((await query({ kind: 'tasks', filter: 'overdue' })).total, expected)
  assert.equal((await f.api('/api/admin/overview', f.admin.token)).data.counts.overdueTasks, expected)
  f.db.prepare('UPDATE tasks SET archived=1 WHERE id=?').run(ids[0])
  assert.equal((await query({ kind: 'tasks', filter: 'overdue' })).total, 0)
  assert.equal((await query({ kind: 'tasks', status: 'archived' })).total, 1)
  const notices = []
  for (const endDate of ['2000-01-01', '2099-01-01', '']) {
    const id = randomUUID(); notices.push(id)
    assert.equal((await f.api('/api/announcements', f.admin.token, { id, title: '확인할 공지', body: '내용', endDate })).status, 201)
  }
  assert.deepEqual((await query({ kind: 'announcements', filter: 'expired' })).items.map(x => x.id), [notices[0]])
  assert.equal((await query({ kind: 'announcements', filter: 'published' })).total, 2)
  const pending = (await query({ kind: 'announcements', filter: 'unconfirmed' })).total
  assert.ok(pending > 0)
  assert.equal((await f.api('/api/admin/overview', f.admin.token)).data.counts.unconfirmedAnnouncements, pending)
  f.db.prepare('UPDATE announcement_recipients SET acknowledged_at=?').run(new Date().toISOString())
  assert.equal((await query({ kind: 'announcements', filter: 'unconfirmed' })).total, 0)
  assert.equal((await f.api('/api/admin/overview', f.admin.token)).data.counts.unconfirmedAnnouncements, 0)
  for (let i = 0; i < 53; i++) {
    const id = randomUUID()
    f.db.prepare('INSERT INTO channels VALUES (?,?,?,?,?,?)').run(id, f.admin.user.id, '필터 채널 ' + String(i).padStart(2, '0'), '', 'private', new Date().toISOString())
  }
  const page1 = await query({ kind: 'channels', filter: 'private', sort: 'name' }), page2 = await query({ kind: 'channels', filter: 'private', sort: 'name', offset: 50 })
  assert.equal(page1.total, 53); assert.equal(page1.items.length, 50); assert.equal(page1.hasMore, true)
  assert.equal(page2.total, 53); assert.equal(page2.items.length, 3); assert.equal(page2.hasMore, false)
  assert.equal(new Set([...page1.items, ...page2.items].map(x => x.id)).size, 53)
  const channel = page1.items[0]
  assert.equal((await f.update({ kind: 'channels', id: channel.id, version: 1, operation: 'update', title: '가독성 점검 채널', description: '' })).status, 200)
  const audit = await query({ kind: 'audit', q: '가독성 점검' })
  assert.equal(audit.total, 1); assert.equal(audit.items[0].targetLabel, '가독성 점검 채널')
  assert.equal((await f.update({ kind: 'channels', id: channel.id, version: 2, operation: 'update', title: '다시 바꾼 채널', description: '' })).status, 200)
  assert.equal((await query({ kind: 'audit', q: '가독성 점검' })).total, 1, '과거 기록은 작업 당시 이름을 유지한다')
  assert.equal((await query({ kind: 'channels', q: '%' })).total, 0, '검색 와일드카드를 문자로 취급한다')
  for (const params of [{ kind: 'tasks', filter: 'private' }, { kind: 'channels', sort: 'deadline' }, { kind: 'tasks', sort: 'title; DROP TABLE tasks' }]) assert.equal((await f.api('/api/admin/items?' + new URLSearchParams(params), f.admin.token)).status, 400)
  const overview = (await f.api('/api/admin/overview', f.admin.token)).data
  assert.ok(overview.recentAudit.some(row => row.targetLabel === '가독성 점검 채널'))
  assert.equal(overview.loginSessions.find(row => row.userId === member.user.id).count, 1)
  assert.ok(!JSON.stringify(overview).includes(member.token))
  await f.api('/api/admin/sessions', f.admin.token, { userId: member.user.id })
  assert.ok(!(await f.api('/api/admin/overview', f.admin.token)).data.loginSessions.some(row => row.userId === member.user.id))
})
test('시간표 일괄 등록, 계정별 조회, 잘못된 교체의 롤백과 버전 충돌', async t => {
  const f = await fixture(t), a = await f.person('teacher'), b = await f.person('colleague')
  const path = '/api/admin/timetables', slots = Array(35).fill('')
  slots[8] = '과학\n203'
  const batch = { revision: 0, source: '주간.xlsm', rows: [
    { number: 1, name: '교사 가', slots, userId:a.user.id },
    { number: 2, name: '교사 나', slots:Array(35).fill('자치'), userId:null }
  ] }
  assert.equal((await f.api(path, a.token)).status,403)
  assert.equal((await f.api(path, a.token, batch)).status,403)
  assert.equal((await f.api(path, f.admin.token, batch)).status,200)
  assert.deepEqual((await f.api('/api/snapshot?compact=1', a.token)).data.myTimetable, slots)
  assert.equal((await f.api('/api/snapshot', b.token)).data.myTimetable,null)
  assert.equal((await f.api(path, f.admin.token, batch)).status,409)
  const saved = (await f.api(path, f.admin.token)).data
  assert.equal(saved.revision,1)
  assert.equal((await f.api(path, f.admin.token, { ...saved, rows:saved.rows.map(row => ({...row,userId:a.user.id})) })).status,400)
  assert.deepEqual((await f.api(path, f.admin.token)).data,saved)
  const next = { ...saved, rows:[{ ...saved.rows[1], userId:b.user.id }] }
  assert.equal((await f.api(path, f.admin.token, next)).status,200)
  assert.equal((await f.api('/api/snapshot', a.token)).data.myTimetable,null)
  assert.deepEqual((await f.api('/api/snapshot', b.token)).data.myTimetable,next.rows[0].slots)
})

test('교사의 시간표 선택은 로그인 계정에만 연결하고 동시 선택과 오래된 일괄 등록을 처리한다', async t => {
  const f = await fixture(t), a = await f.person('alpha'), b = await f.person('beta')
  const choices = '/api/timetables/choices', select = '/api/timetables/select', admin = '/api/admin/timetables'
  const rows = [1,2,3].map(number => ({number, name:'동명이인', slots:Array(35).fill('수업'+number), userId:null}))
  assert.equal((await f.api(admin, f.admin.token, { revision:0, source:'시간표.xlsx', rows })).status,200)
  assert.equal((await f.api(choices, null)).status,401)
  const list = (await f.api(choices,a.token)).data
  assert.deepEqual(list.rows, rows.map(({name,number}) => ({name,number})))
  const pick = number => ({number,name:'동명이인',previousNumber:null})
  const stale = (await f.api(admin, f.admin.token)).data
  const attempts = await Promise.all([a,b].map(person => f.api(select,person.token,{...pick(1),userId:'ignored'})))
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409])
  const [winner,other] = attempts[0].status===200 ? [a,b] : [b,a]
  assert.deepEqual((await f.api('/api/snapshot',winner.token)).data.myTimetable,rows[0].slots)
  assert.deepEqual((await f.api(choices,other.token)).data.rows.map(r=>r.number),[2,3])
  assert.equal((await f.api(admin,f.admin.token,stale)).status,409)
  assert.equal((await f.api(select,other.token,pick(2))).status,200)
  assert.equal((await f.api(select,winner.token,{...pick(2),previousNumber:1})).status,409)
  assert.equal((await f.api(select,winner.token,pick(3))).status,409)
  assert.equal((await f.api(choices,winner.token)).data.current.number,1)
  assert.equal((await f.api(select,winner.token,{...pick(3),previousNumber:1})).status,200)
  assert.deepEqual((await f.api(choices,other.token)).data.rows.map(r=>r.number),[1])
  assert.deepEqual((await f.api('/api/snapshot',winner.token)).data.myTimetable,rows[2].slots)
  assert.deepEqual((await f.api('/api/admin/overview',f.admin.token)).data.timetables,{total:3,linked:2})
})

test('무제한 접속, 기록 보관 만료, 엑셀 계정 일괄 등록과 전체 롤백', async t => {
  const f = await fixture(t)
  f.db.prepare("INSERT INTO admin_audit(actor_id,actor_name,action,target,created_at,target_label) VALUES ('old','old','old','old','2000-01-01','old')").run()
  assert.equal((await f.api('/api/admin/settings', f.admin.token, { ...await f.settings(), sessionDays: 0, auditRetentionDays: 30 })).status, 200)
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE actor_id='old'").get().n, 0)
  const row = { line: 2, username: 'teacher1', name: '박교사', password: 'initial-password' }
  const bulk = rows => f.api('/api/users/bulk', f.admin.token, { rows })
  assert.equal((await bulk([row, { ...row, line: 3 }])).status, 409)
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM users WHERE username='teacher1'").get().n, 0)
  assert.equal((await bulk([row, { ...row, username: 'teacher2', line: 3 }])).data.count, 2)
  const login = (await f.api('/api/login', null, row)).data
  assert.equal(login.user.mustChangePassword, true)
  assert.equal(f.db.prepare('SELECT expires FROM sessions WHERE user_id=?').get(login.user.id).expires, Number.MAX_SAFE_INTEGER)
  assert.equal((await f.api('/api/snapshot', login.token)).status, 200)
  const recent = await f.api('/api/admin/items?kind=audit&filter=access', f.admin.token)
  assert.ok(recent.data.items.some(item => item.action === '로그인' && item.targetLabel === row.username))
  assert.equal((await f.api('/api/admin/sessions', f.admin.token, {userId: login.user.id})).status, 200)
  assert.equal((await f.api('/api/snapshot', login.token)).status, 401)
})

test('학교 기본 채널은 현재·신규 교직원을 자동 연결하고 선택한 나가기 정책을 적용한다', async t => {
  const f = await fixture(t), member = await f.person('before')
  const id = randomUUID(), spec = { id, name: '교직원 안내', visibility: 'school', memberIds: [], defaultChannel: true, lockLeave: true }
  assert.equal((await f.api('/api/channels', member.token, spec)).status, 403)
  assert.equal((await f.api('/api/channels', f.admin.token, spec)).status, 201)
  const newer = await f.person('after')
  const state = async token => (await f.api('/api/snapshot', token)).data.channels.find(row => row.id === id)
  for (const teacher of [member, newer]) {
    assert.equal((await state(teacher.token)).joined, true)
    assert.equal((await state(teacher.token)).lockLeave, true)
    assert.equal((await f.api('/api/channels/' + id + '/leave', teacher.token, {})).status, 400)
  }
  const policy = async (automatic, locked) => f.update({kind:'channels', id, version:(await state(f.admin.token)).version,
    operation:'update', title:spec.name, description:'', defaultChannel:automatic, lockLeave:locked})
  assert.equal((await policy(true, false)).status, 200)
  assert.equal((await f.api('/api/channels/' + id + '/leave', newer.token, {})).status, 200)
  assert.ok(!(await state(newer.token))?.joined)
  assert.equal((await policy(true, true)).status, 200)
  assert.equal((await state(newer.token)).joined, true)
  assert.equal((await policy(false, false)).status, 200)
  assert.equal((await state(member.token)).joined, true)
  const other = await f.person('another')
  assert.ok(!(await state(other.token))?.joined)
})

test('관리자는 내장 채널을 수정하고 보호를 해제해 보관하거나 일반 채널에 보호를 적용한다', async t => {
  const f = await fixture(t), teacher = await f.person('teacher')
  for (const id of ['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002']) {
    const row = (await f.items('channels')).find(c => c.id === id)
    assert.equal(row.protected,true)
    assert.equal(row.memberCount,2)
    assert.ok(row.memberIds.includes(teacher.user.id))
    const edit = {kind:'channels', id, version:row.version, operation:'update', title:row.title+' 수정', description:'소개'}
    assert.equal((await f.update(edit)).status,200)
    assert.equal((await f.update({...edit, version:2, protected:false})).status,200)
    assert.equal((await f.update({kind:'channels', id, version:3, operation:'archive', archived:true})).status,200)
    assert.equal((await f.update({kind:'channels', id, version:4, operation:'archive', archived:false})).status,200)
  }
  const id=randomUUID()
  await f.api('/api/channels', teacher.token, {id,name:'부서',visibility:'school',memberIds:[]})
  assert.equal((await f.update({kind:'channels',id,version:1,operation:'update',title:'부서',protected:true})).status,200)
  assert.equal((await f.api('/api/channels/'+id+'/settings',teacher.token,{name:'이름',version:2})).status,403)
  assert.equal((await f.update({kind:'channels',id,version:2,operation:'archive',archived:true})).status,400)
})
