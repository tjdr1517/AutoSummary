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
    build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `import {join} from 'node:path'; export const dataPath = name => join(globalThis.eventReaderTestRoot, name);` }))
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
    './config': 'import {join} from "node:path"; export const dataPath = name => join(globalThis.eventReaderTestRoot, name)',
    './google-tokens': 'export const readGoogleTokens = () => ({refresh_token: "test-token"}); export const writeGoogleTokens = () => {}',
    'google-auth-library': 'export const CodeChallengeMethod = {}',
    googleapis: `class OAuth2 { setCredentials(credentials) { this.credentials = credentials }; on() {} }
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
  const { syncGoogle } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
  const dir = join(profile, 'events')
  const input = { date: '2030-01-02', description: '', allDay: true, timeText: '' }
  const original = saveEvent(dir, { ...input, title: '00 원본' })
  const originalText = await readFile(original.filePath, 'utf8')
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
