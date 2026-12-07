import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { openStore, initializeAdmin, createSchoolServer } from '../server.mjs'
import { testRequest } from './http.mjs'

test('시간표 관리자 권한, 결보강·교환의 원자성, 개인별 날짜 표시와 취소', async t => {
  const db = openStore(':memory:')
  await initializeAdmin(db, 'admin', 'initial-password')
  const server = createSchoolServer({ db }); server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(async () => { await new Promise(resolve => { server.close(resolve); server.closeAllConnections() }); db.close() })
  async function api(path, token, input, method = input ? 'POST' : 'GET') {
    const response = await testRequest(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: input ? JSON.stringify(input) : undefined })
    return { status: response.status, data: await response.json() }
  }
  const admin = (await api('/api/login', '', { username: 'admin', password: 'initial-password' })).data
  async function person(username, role) {
    assert.equal((await api('/api/users', admin.token, { username, name: username, role, password: 'initial-password' })).status, 201)
    const login = (await api('/api/login', '', { username, password: 'initial-password' })).data
    assert.equal((await api('/api/password', login.token, { currentPassword: 'initial-password', password: 'changed-password' })).status, 200)
    return login
  }
  const manager = await person('manager', 'timetable_manager'), a = await person('teacher-a', 'member'), b = await person('teacher-b', 'member')
  for (const path of ['/api/admin/overview', '/api/admin/items', '/api/admin/settings']) assert.equal((await api(path, manager.token)).status, 403)
  assert.equal((await api('/api/users', manager.token, { username: 'bad' })).status, 403)
  assert.equal((await api('/api/admin/timetables', a.token)).status, 403)
  const slotsA = Array(35).fill(''), slotsB = Array(35).fill('')
  slotsA[0] = '국어\n1-1'; slotsA[7] = '국어\n1-2'; slotsB[1] = '수학\n2-1'; slotsB[7] = '수학\n2-2'; slotsB[14] = '수학\n3-1'
  const roster = { revision: 0, source: 'test.xlsx', rows: [{ number: 1, name: 'A', slots: slotsA, userId: a.user.id }, { number: 2, name: 'B', slots: slotsB, userId: b.user.id }] }
  assert.equal((await api('/api/admin/timetables', manager.token, roster)).status, 200)
  async function day(date = '2026-11-23') { return (await api('/api/timetables/day?date=' + date, manager.token)).data }
  async function change(values) { return api('/api/timetables/changes', manager.token, { id: randomUUID(), revision: (await day()).revision, kind: 'cover', number: 1, date: '2026-11-23', period: 1, targetNumber: 2, reason: '출장', ...values }) }
  assert.equal((await api('/api/timetables/changes', a.token, {})).status, 403)
  const cover = await change({}); assert.equal(cover.status, 200)
  let current = await day()
  assert.equal(current.rows[0].slots[0], ''); assert.equal(current.rows[1].slots[0], slotsA[0])
  assert.equal(current.rows[0].annotations[0].label, '결강'); assert.equal(current.rows[1].annotations[0].label, '보강')
  assert.equal((await day('2026-11-30')).rows[0].slots[0], slotsA[0])
  const mine = (await api('/api/timetables/week?date=2026-11-23', b.token)).data
  assert.equal(mine.slots[0], slotsA[0]); assert.equal(mine.annotations[0].peer, 'A')
  assert.equal((await change({})).status, 409)
  assert.equal((await api('/api/admin/timetables', manager.token, { ...roster, revision: current.revision, rows: [] })).status, 400)
  assert.equal((await api('/api/admin/timetables', manager.token, { ...roster, revision: current.revision, rows: roster.rows.map(row => ({ ...row, slots: Array(35).fill('') })) })).status, 409)
  assert.equal((await api('/api/timetables/cancel', manager.token, { id: cover.data.id, revision: 0 })).status, 409)
  assert.equal((await api('/api/timetables/cancel', manager.token, { id: cover.data.id, revision: current.revision })).status, 200)
  current = await day(); assert.equal(current.rows[0].slots[0], slotsA[0]); assert.equal(current.rows[1].slots[0], '')
  assert.ok(current.changes[0].cancelledAt)
  assert.equal((await change({ date: '2026-11-24' })).status, 409, '대체 교사의 기존 수업과 충돌하면 거부')
  assert.equal((await change({ kind: 'exchange', targetDate: '2026-11-24', targetPeriod: 1 })).status, 409, '교환받을 시간의 수업 충돌을 검사')
  const acrossDates = await change({ kind: 'exchange', targetDate: '2026-11-25', targetPeriod: 1 })
  assert.equal(acrossDates.status, 200)
  assert.equal((await day('2026-11-25')).rows[0].slots[0], slotsB[14])
  assert.equal((await day()).rows[1].slots[0], slotsA[0])
  assert.equal((await api('/api/timetables/cancel', manager.token, { id: acrossDates.data.id, revision: (await day()).revision })).status, 200)
  const exchange = await change({ kind: 'exchange', targetDate: '2026-11-23', targetPeriod: 2 }); assert.equal(exchange.status, 200)
  current = await day(); assert.equal(current.rows[0].slots[0], ''); assert.equal(current.rows[0].slots[1], slotsB[1]); assert.equal(current.rows[1].slots[0], slotsA[0]); assert.equal(current.rows[1].slots[1], '')
  assert.equal((await api('/api/timetables/cancel', manager.token, { id: exchange.data.id, revision: current.revision })).status, 200)
  const simultaneous = await change({ kind: 'exchange', date: '2026-11-24', targetDate: '2026-11-24', period: 1, targetPeriod: 1 }); assert.equal(simultaneous.status, 200)
  const tuesday = await day('2026-11-24'); assert.equal(tuesday.rows[0].slots[0], slotsB[7]); assert.equal(tuesday.rows[1].slots[0], slotsA[7])
  assert.equal((await change({ date: '2026-11-28' })).status, 400)
  assert.equal((await change({ date: '2026-02-30' })).status, 400)
  assert.equal((await change({ targetNumber: 1 })).status, 400)
  assert.equal((await change({ revision: 0 })).status, 409)
  const cancel = await change({ kind: 'cancel' }); assert.equal(cancel.status, 200)
  assert.equal((await day()).rows[0].annotations[0].label, '결강')
})
