import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from '../node_modules/esbuild/lib/main.js'
import { defaultSchoolAlerts, newSchoolAlerts } from '../src/renderer/src/school-notifications.ts'

test('학교 PC 알림은 동시에 온 배정·공지·대화방별 메시지를 전달하고 중복을 묶는다', () => {
  const room = { id: 'room', name: '교무실', unread: 0, joined: true, latestUnreadMessage: null }
  const direct = { ...room, id: 'direct', direct: true }
  const previous = { user: { id: 'me' }, serverTime: '2026-12-01', channels: [room, direct], tasks: [], users: [], notifications: [], notificationMessages: [] }
  const post = { id: 'new', seq: 15, authorId: 'sender', body: '대화', createdAt: '2026-12-02' }
  const dm = { messageId: 'dm', channelId: 'direct', rootId: 'dm', kind: 'direct', authorId: 'sender' }
  const announcement = { id: 'notice', authorId: 'sender', title: '공지' }
  const data = { ...previous, channels: [{ ...room, unread: 1, latestUnreadMessage: post }, direct],
    tasks: [{ id: 'task', title: '배정', members: [{ userId: 'me', role: 'assignee' }] }],
    notifications: [{ id: 2, taskId: 'task', message: '변경' }, { id: 1, taskId: 'task', message: '업무' }],
    announcementNotifications: [announcement], pendingAnnouncements: [announcement],
    notificationMessages: [dm, { ...dm, messageId: 'dm2' }] }
  const all = newSchoolAlerts(previous, data, defaultSchoolAlerts)
  assert.deepEqual(all.map(a => a.announcementId || a.taskId || a.channelId), ['notice', 'task', 'direct', 'room'])
  assert.equal(all[1].kind, 'assignment')
  assert.equal(all[2].rootId, undefined)
  assert.deepEqual(newSchoolAlerts(data, data, defaultSchoolAlerts), [])
  assert.deepEqual(newSchoolAlerts(previous, data, { ...defaultSchoolAlerts, enabled: false }), [])
  assert.deepEqual(newSchoolAlerts(previous, data, { ...defaultSchoolAlerts, chats: false, announcements: false }), [all[1]])
  assert.deepEqual(newSchoolAlerts(previous, { ...data, user: { id: 'other' } }, defaultSchoolAlerts), [])
  const mention = { ...dm, kind: 'mention', messageId: 'new', rootId: 'new', channelId: 'room' }
  const mentioned = newSchoolAlerts(previous, { ...data, notificationMessages: [mention] }, defaultSchoolAlerts).filter(a => a.kind === 'chat')
  assert.equal(mentioned.length, 1)
  assert.equal(mentioned[0].rootId, 'new')
  const filtered = modes => newSchoolAlerts(previous, {...data, notificationMessages:[dm,mention]}, {...defaultSchoolAlerts, channels:modes}).filter(a=>a.kind==='chat')
  assert.deepEqual(filtered({room:'mentions',direct:'off'}).map(a=>a.rootId), ['new'])
  assert.deepEqual(filtered({room:'off',direct:'mentions'}), [])
  assert.deepEqual(newSchoolAlerts(previous,data,{...defaultSchoolAlerts,channels:{room:'mentions'}}).filter(a=>a.channelId==='room'), [])
  const older = { ...room, unread: 1, latestUnreadMessage: { ...post, id: 'old', seq: 10 } }
  assert.deepEqual(newSchoolAlerts(data, { ...data, channels: [older] }, defaultSchoolAlerts), [])
  const legacy = { ...room, latestUnreadMessage: undefined, unread: 1, lastMessage: post }
  assert.equal(newSchoolAlerts(previous, { ...previous, channels: [legacy] }, defaultSchoolAlerts)[0].channelId, room.id)
  assert.deepEqual(newSchoolAlerts(previous, { ...previous, channels: [{ ...legacy, joined: false }] }, defaultSchoolAlerts), [])
})

// Run the production hook with controlled hook state and a virtual clock.
// No live school account or server is used.
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/renderer/src/school-hooks.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
  plugins: [{ name: 'hook-clock', setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'test' }))
    build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `
      export const useState = value => globalThis.schoolHookTest.state(value);
      export const useRef = value => ({ current: value });
      export const useCallback = fn => fn;
      export const useEffect = fn => globalThis.schoolHookTest.effects.push(fn);
    ` }))
  } }]
})
const { useSchool } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)

function harness(latency = 6000, snapshotFactory, eventsConnected = false) {
  let now = 0, nextId = 0, calls = 0, concurrent = 0, maxConcurrent = 0, revision = 0, failure = false, focused = true
  const queue = new Map(), values = [], effects = [], applied = [], listeners = new Map()
  const schedule = (fn, delay, repeat = false) => {
    const id = ++nextId
    queue.set(id, { fn, at: now + delay, delay, repeat })
    return id
  }
  globalThis.schoolHookTest = { effects, state(value) {
    const index = values.length
    values.push(value)
    return [value, next => {
      values[index] = typeof next === 'function' ? next(values[index]) : next
      if (index === 1 && next) applied.push(next)
    }]
  } }
  globalThis.window = {
    setInterval: (fn, delay) => schedule(fn, delay, true), clearInterval: id => queue.delete(id),
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
    coolcalendar: { school: {
      connection: async () => ({ authenticated: true, eventsConnected }),
      request: (action, input) => {
        calls++; concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent)
        const snapshot = snapshotFactory ? snapshotFactory(input, calls) : { revision }, fail = failure
        return new Promise((resolve, reject) => schedule(() => {
          concurrent--
          if (fail) reject(new Error('test server timeout'))
          else resolve(snapshot)
        }, latency))
      }
    } }
  }
  globalThis.document = { hasFocus: () => focused }
  const school = useSchool()
  const cleanups = effects.map(fn => fn())
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
  return {
    school, values, applied,
    get calls() { return calls }, get maxConcurrent() { return maxConcurrent },
    mutate() { revision++ }, fail(value) { failure = value },
    focus() { focused = true; listeners.get('focus')?.() },
    reconnect() { listeners.get('online')?.() },
    blur() { focused = false },
    unmount() { cleanups.forEach(fn => fn?.()) },
    async advance(to) {
      await flush()
      while (true) {
        const next = [...queue.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (!next || next[1].at > to) break
        const [id, event] = next
        now = event.at
        if (event.repeat) event.at += event.delay
        else queue.delete(id)
        event.fn()
        await flush()
      }
      now = to
    }
  }
}

test('6-second responses survive 5-second polls and repeated focus events', async () => {
  const h = harness()
  try {
    await h.advance(5000)
    for (let i = 0; i < 10; i++) h.focus()
    await h.advance(6001)
    assert.equal(h.values[3], false)
    assert.equal(h.values[4], true)
    await h.advance(40500)
    assert.equal(h.applied.length, 4)
    assert.equal(h.maxConcurrent, 1)
  } finally { h.unmount() }
})

test('mutation refresh waits for a fresh snapshot and coalesces repeated calls', async () => {
  const h = harness()
  try {
    await h.advance(1000)
    h.mutate()
    const pending = h.school.refresh()
    assert.equal(h.school.refresh(), pending)
    let finished = false
    void pending.then(() => { finished = true })
    await h.advance(6001)
    assert.equal(finished, false)
    assert.equal(h.applied.at(-1).revision, 0)
    await h.advance(12001)
    assert.equal(finished, true)
    assert.equal(h.applied.at(-1).revision, 1)
    assert.equal(h.calls, 2)
    assert.equal(h.maxConcurrent, 1)
  } finally { h.unmount() }
})

test('reset discards an old account response without clearing the new request', async () => {
  const h = harness()
  try {
    await h.advance(1000)
    h.school.reset(); h.mutate()
    void h.school.refresh()
    await h.advance(6001)
    assert.equal(h.applied.length, 0)
    assert.equal(h.values[3], true)
    await h.advance(7001)
    assert.equal(h.applied.length, 1)
    assert.equal(h.applied[0].revision, 1)
    assert.equal(h.values[3], false)
  } finally { h.unmount() }
})

test('slow failures are shown, loading ends, and the next poll recovers', async () => {
  const h = harness()
  try {
    h.fail(true)
    await h.advance(6001)
    assert.match(h.values[2], /timeout/)
    assert.equal(h.values[3], false)
    h.fail(false)
    await h.advance(16001)
    assert.equal(h.values[2], '')
    assert.equal(h.values[4], true)
  } finally { h.unmount() }
})

test('network return during a failed poll fetches the latest calendar without waiting for another poll', async () => {
  const before = { calendar: { revision:'old', events:[{id:'removed'}] }, calendarAlerts:[{eventId:'removed'}] }
  const after = { calendar: { revision:'new', events:[] }, calendarAlerts:[] }
  const h = harness(100, (_,call)=>call===1?before:after)
  try {
    await h.advance(101)
    h.fail(true)
    await h.advance(5050)
    h.fail(false)
    h.reconnect()
    h.reconnect()
    await h.advance(5201)
    assert.deepEqual(h.applied,[before,after])
    assert.equal(h.maxConcurrent,1)
    assert.equal(h.calls,3)
  } finally { h.unmount() }
})

test('a failed calendar snapshot retries even when the event stream is still connected', async () => {
  const h = harness(10,undefined,true)
  try {
    h.fail(true)
    await h.advance(11)
    h.fail(false)
    await h.advance(5011)
    assert.equal(h.values[4],true)
    assert.equal(h.calls,2)
    await h.advance(15000)
    assert.equal(h.calls,2)
  } finally { h.unmount() }
})

test('unmounted hook ignores a late response', async () => {
  const h = harness()
  await h.advance(1000)
  h.unmount()
  await h.advance(10000)
  assert.equal(h.applied.length, 0)
  assert.equal(h.calls, 1)
})

test('background school polling is reduced and focus refreshes immediately', async () => {
  const h = harness(10)
  try {
    await h.advance(11)
    h.blur()
    await h.advance(9_999)
    assert.equal(h.calls, 1)
    await h.advance(10_011)
    assert.equal(h.calls, 2)
    h.focus()
    await h.advance(10_022)
    assert.equal(h.calls, 3)
  } finally { h.unmount() }
})

test('unchanged tasks retain their array while details, changes and reset replace it', async () => {
  const tasks = [{ id: 'first', detailsOmitted: true }], selected = [{ id: 'first', comments: [{ body: 'detail' }] }]
  const users = [{ id: 'user' }], organization = { name: '테스트 학교' }
  const requests = []
  const h = harness(10, (input, call) => {
    requests.push(input)
    const base = { user: { id: 'user' }, capabilities: { taskDeltas: true, taskSummaries: true }, taskRevision: 'rev1' }
    if (call === 1) return { ...base, tasks, users, organization, directoryRevision: 'directory-v1' }
    if (call === 2) return { ...base, tasks: [], tasksUnchanged: true, users: [], directoryUnchanged: true, directoryRevision: 'directory-v1' }
    if (call === 3) return { ...base, tasks: selected, taskRevision: 'detail-revision' }
    return { ...base, tasks: [], taskRevision: 'rev2' }
  })
  try {
    await h.advance(11)
    void h.school.refresh(); await h.advance(22)
    assert.equal(requests[1].sinceTasks, 'rev1')
    assert.equal(requests[1].sinceDirectory, 'directory-v1')
    assert.equal(h.values[1].tasks, tasks)
    assert.equal(h.values[1].users, users)
    assert.equal(h.values[1].organization, organization)
    h.school.selectTask('first'); await h.advance(33)
    assert.equal(requests[2].taskId, 'first')
    assert.equal(h.values[1].tasks, selected)
    h.school.reset(); void h.school.refresh(); await h.advance(44)
    assert.equal(requests[3].sinceTasks, undefined)
    assert.equal(requests[3].sinceDirectory, undefined)
    assert.equal(requests[3].taskId, null)
    assert.deepEqual(h.values[1].tasks, [])
  } finally { h.unmount() }
})

test('calendar desktop alerts respect preferences, suppress duplicates and show changed dates', () => {
  const previous = {user:{id:'a'}, users:[], notifications:[],tasks:[],channels:[]}
  const data = {...previous,calendarAlerts:[{id:9,eventId:'event',action:'update',title:'학년 회의',actor:'교사',previous:'3월 2일',current:'3월 3일'}]}
  const [alert] = newSchoolAlerts(previous,data,defaultSchoolAlerts)
  assert.equal(alert.calendarEventId,'event')
  assert.match(alert.body,/3월 2일 → 3월 3일/)
  assert.deepEqual(newSchoolAlerts(data,data,defaultSchoolAlerts),[])
  assert.deepEqual(newSchoolAlerts(previous,data,{...defaultSchoolAlerts,announcements:false}),[])
})
