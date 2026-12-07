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
  async function api(path, token, input, method = input ? 'POST' : 'GET') {
    const response = await testRequest(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}) }, body: input ? JSON.stringify(input) : undefined })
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
  f.db.prepare('UPDATE announcement_recipients SET acknowledged_at=?').run(new Date().toISOString())
  assert.equal((await query({ kind: 'announcements', filter: 'unconfirmed' })).total, 0)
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
