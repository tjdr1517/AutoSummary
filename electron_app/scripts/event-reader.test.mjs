import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from '../node_modules/esbuild/lib/main.js'

const root = await mkdtemp(join(tmpdir(), 'calendar-reader-test-'))
globalThis.eventReaderTestRoot = root
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/main/services/events.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
  plugins: [{ name: 'isolated-calendar-config', setup(build) {
    build.onResolve({ filter: /^\.\/config$/ }, () => ({ path: 'config', namespace: 'test' }))
    build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `import {join} from 'node:path'; export const dataPath = (...parts) => join(globalThis.eventReaderTestRoot, ...parts);` }))
  } }]
})
const { EventReader, saveEvent, setEventCompleted } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)

test('비동기 일정 조회는 수정·완료 변경·삭제·잘못된 파일·폴더 변경을 보존한다', async () => {
  try {
    const reader = new EventReader(), dir = join(root, 'events')
    const event = saveEvent(dir, { date: '2030-01-02', title: '원본', description: '', allDay: true, timeText: '' })
    assert.equal((await reader.read(dir))[0].title, '원본')
    setEventCompleted(event.filePath, true)
    assert.equal((await reader.read(dir))[0].completed, true, '캐시된 일정도 완료 기록을 갱신한다')
    const changed = saveEvent(dir, { ...event, title: '수정한 일정' })
    const refreshed = await reader.read(dir)
    assert.equal(refreshed.length, 1); assert.equal(refreshed[0].title, '수정한 일정')
    await writeFile(join(dir, 'broken.ics'), 'invalid calendar')
    assert.equal((await reader.read(dir)).length, 1)
    await rm(changed.filePath)
    assert.equal((await reader.read(dir)).length, 0)
    assert.equal((await reader.read(join(root, 'other'))).length, 0)
    await writeFile(join(root, 'not-a-folder'), 'blocked')
    await assert.rejects(reader.read(join(root, 'not-a-folder')))
    assert.equal((await reader.read(dir)).length, 0, '폴더 오류 후 다시 조회할 수 있다')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('Google 일정 동기화는 UID가 중복되어도 폴더를 일정마다 다시 검색하지 않는다', async t => {
  const profile = await mkdtemp(join(tmpdir(), 'google-calendar-uid-test-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  globalThis.eventReaderTestRoot = profile
  const stubs = {
    electron: 'export const shell = {}',
    './config': 'import {join} from "node:path"; export const dataPath = (...parts) => join(globalThis.eventReaderTestRoot, ...parts)',
    './google-tokens': 'export const readGoogleTokens = () => ({refresh_token: "test-token"}); export const writeGoogleTokens = () => {}',
    './oauth-loopback': 'export const authorizeLoopback = async ({ exchange }) => exchange("http://127.0.0.1", "fixture", "verifier")',
    'google-auth-library': 'export const CodeChallengeMethod = {}',
    googleapis: `class OAuth2 {
      async getToken() { return { tokens: {id_token:'fixture', refresh_token:'fixture', scope:globalThis.testScope} } }
      async verifyIdToken() { return { getPayload: () => ({sub:'teacher-a', email_verified:true, email:'teacher@example.com'}) } }
      setCredentials(credentials) { this.credentials = credentials }; on() {} }
      export const google = {auth: {OAuth2}, calendar: () => ({events: {list: () => { throw Error("UID 준비 완료") }}})}`,
    'node:fs': `export * from "node:fs"; import {readdirSync as readDir} from "node:fs";
      export function readdirSync(...args) { globalThis.googleUidSyncScans++; return readDir(...args) }`
  }
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/main/services/google.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{ name: 'offline-google-calendar', setup(context) {
      context.onResolve({ filter: /.*/ }, args => args.namespace !== 'calendar-test' && Object.hasOwn(stubs, args.path)
        ? { path: args.path, namespace: 'calendar-test' }
        : undefined)
      context.onLoad({ filter: /.*/, namespace: 'calendar-test' }, args => ({ contents: stubs[args.path] }))
    } }]
  })
  const { syncGoogle, prepareGoogleFolder, googleStatus, connectGoogle, moveSyncMappingToTrash } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
  const dir = join(profile, 'events')
  const input = { date: '2030-01-02', description: '', allDay: true, timeText: '' }
  const original = saveEvent(dir, { ...input, title: '00 원본' })
  const originalText = await readFile(original.filePath, 'utf8')
  const first = await prepareGoogleFolder('teacher-a', dir)
  const second = await prepareGoogleFolder('teacher-b')
  assert.notEqual(first, second)
  const { readdir } = await import('node:fs/promises')
  assert.equal((await readdir(first)).length, 1)
  assert.equal(await prepareGoogleFolder('teacher-b', dir), second)
  assert.deepEqual(await readdir(second), [])
  assert.equal(googleStatus({ googleCalendarEnabled: false }).connected, false)
  await assert.rejects(syncGoogle({ googleCalendarEnabled: true, googleLocalDir: dir }, second), /폴더가 변경/)
  const client = { eventDir: dir, googleOauthClientId: 'fixture', googleOauthClientSecret: 'fixture' }
  globalThis.testScope = 'email'
  await assert.rejects(connectGoogle(client, false), /권한/)
  globalThis.testScope = 'https://www.googleapis.com/auth/calendar.events'
  const linked = await connectGoogle(client, false)
  assert.equal(linked.eventDir, first)
  assert.equal(linked.googleLocalDir, dir)
  assert.equal(linked.googleCalendarId, 'primary')
  delete globalThis.testScope
  const targetA = 'a'.repeat(64), targetB = 'b'.repeat(64)
  const storePath = target => join(profile, 'google_sync_store_' + target + '.json')
  await writeFile(join(profile, 'google_sync_target.json'), JSON.stringify({ target: targetA, targets: [targetA, targetB] }))
  const old = join(first, 'example.ics'), trash = join(first, '.coolcalendar-trash', 'example.ics')
  for (const [target, eventDir] of [[targetA, first], [targetB, second]]) {
    await writeFile(storePath(target), JSON.stringify({ target, version: 2, eventDir, map: { [old]: 'remote' }, state: {} }))
  }
  moveSyncMappingToTrash(old, trash)
  assert.equal(JSON.parse(await readFile(storePath(targetA))).state.tombstones[trash], 'remote')
  assert.equal(JSON.parse(await readFile(storePath(targetB))).state.tombstones, undefined)
  const duplicate = join(dir, '2030-01-02-90-copy.ics')
  const missing = join(dir, '2030-01-02-91-missing.ics')
  await writeFile(duplicate, originalText.replace('SUMMARY:00 원본', 'SUMMARY:90 사본'))
  await writeFile(missing, originalText.replace('SUMMARY:00 원본', 'SUMMARY:91 UID 없는 일정').replace(/^UID:[^\r\n]*\r?\n/m, ''))
  for (let i = 0; i < 24; i++) saveEvent(dir, { ...input, title: `일정 ${i}` })
  const googleTokenPath = join(profile, 'token.json')
  await writeFile(googleTokenPath, '{}')
  globalThis.googleUidSyncScans = 0
  await assert.rejects(syncGoogle({
    googleCalendarEnabled: true, googleCalendarId: 'primary',
    googleOauthClientId: 'test-client', googleOauthClientSecret: 'test-secret', googleTokenPath
  }, dir), /UID 준비 완료/)
  assert.equal(globalThis.googleUidSyncScans, 0)
  assert.equal(await readFile(original.filePath, 'utf8'), originalText)
  const uid = text => /^UID:([^\r\n]+)/m.exec(text)?.[1]
  const uids = [uid(originalText), uid(await readFile(duplicate, 'utf8')), uid(await readFile(missing, 'utf8'))]
  assert.ok(uids.every(Boolean))
  assert.equal(new Set(uids).size, 3)
})
