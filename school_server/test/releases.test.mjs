import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { get } from 'node:http'
import { createInterface } from 'node:readline'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, initializeAdmin, createSchoolServer } from '../server.mjs'
import { signRelease, verifyRelease } from '../release-signing.mjs'
import { testRequest } from './http.mjs'

test('후보의 접근 권한, 파일 검증, 명시적 공개 및 서버 재시작', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'release-test-'))
  const dbPath = join(directory, 'school.sqlite')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const hash = data => createHash('sha512').update(data).digest('base64')
  let db = openStore(dbPath), server, origin
  const legacyFile = Buffer.from('MZ legacy fixture')
  const legacyId = randomUUID(), legacyCandidate = randomUUID()
  db.exec(`CREATE TABLE app_releases (
    id TEXT PRIMARY KEY, version TEXT NOT NULL, sha512 TEXT NOT NULL, size INTEGER NOT NULL,
    notes TEXT NOT NULL, published TEXT
  )`)
  const seedLegacy = db.prepare('INSERT INTO app_releases VALUES (?,?,?,?,?,?)')
  seedLegacy.run(legacyId, '1.2.0', hash(legacyFile), legacyFile.length, '', new Date().toISOString())
  seedLegacy.run(legacyCandidate, '1.2.1', hash(legacyFile), legacyFile.length, '', null)
  await mkdir(join(directory, 'releases'))
  await writeFile(join(directory, 'releases', legacyId), legacyFile)
  async function start() {
    server = createSchoolServer({ db, releaseDirectory: join(directory, 'releases'), releasePublisher: 'owner', releasePublicKey: publicKey })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = 'http://127.0.0.1:' + server.address().port
  }
  async function stop() {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    db.close()
  }
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }) })
  await initializeAdmin(db, 'owner', 'test-only-password')
  await start()
  const request = (path, options) => testRequest(origin + path, options)
  const post = (path, data, headers = {}) => request(path, { method: 'POST', body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', ...headers } })
  const credentials = { username: 'owner', password: 'test-only-password' }
  assert.equal((await post('/api/releases/login', credentials, { Origin: 'https://other.invalid' })).status, 403)
  const { token } = await (await post('/api/releases/login', credentials, { Origin: origin })).json()
  const auth = { Authorization: 'Bearer ' + token }
  assert.equal((await request('/api/releases')).status, 401)
  assert.equal((await post('/api/users', { username: 'other', name: '담당자2', department: '교무부', password: 'test-only-password' }, auth)).status, 201)
  db.prepare("UPDATE users SET role='admin',must_change=0 WHERE username='other'").run()
  const other = { username: 'other', password: 'test-only-password' }
  assert.equal((await post('/api/releases/login', other, { Origin: origin })).status, 403)
  const otherAuth = { Authorization: 'Bearer ' + (await (await post('/api/login', other)).json()).token }
  async function openEvents() {
    const req = get(origin + '/api/events', { headers: otherAuth, signal: AbortSignal.timeout(10000) })
    const [response] = await once(req, 'response')
    const lines = createInterface({ input: response })[Symbol.asyncIterator]()
    assert.equal((await lines.next()).value, 'data: ready')
    assert.equal((await lines.next()).value, '')
    return { lines, close: () => response.destroy() }
  }
  assert.equal((await request('/api/releases', { headers: otherAuth })).status, 403)
  const signed = (version, data) => signRelease({ version, size: data.length, sha512: hash(data) }, privateKey)
  const upload = (version, data, manifest = signed(version, data)) => request('/api/releases/candidate', { method: 'PUT',
    headers: { ...auth, Origin: origin, 'X-Release-Version': version, 'X-Release-Sha512': manifest.sha512,
      ...(manifest.signature && { 'X-Release-Signature': manifest.signature }) }, body: data })
  const publish = id => post('/api/releases/publish', { id }, { ...auth, Origin: origin })
  const bytes = Buffer.from('MZ test fixture, not an executable')
  const file = '/updates/CoolCalendar-1.3.2-Setup.exe'
  const manifest = signed('1.3.2', bytes)
  assert.equal((await publish(legacyCandidate)).status, 400)
  assert.equal((await upload('1.3.2', bytes, { ...manifest, signature: '' })).status, 400)
  assert.equal((await upload('1.3.3', bytes, manifest)).status, 400)
  const first = (await (await upload('1.3.2', bytes)).json()).candidate
  assert.ok(first.id)
  const changed = Buffer.from(bytes)
  changed[3] ^= 1
  assert.equal((await upload('1.3.2', changed, manifest)).status, 400)
  assert.deepEqual(Buffer.from(await (await request('/api/releases/candidate?id=' + first.id, { headers: auth })).arrayBuffer()), bytes)
  assert.equal((await request(file)).status, 404) // Unpublished paths never serve candidate bytes.
  assert.equal((await (await request('/updates/latest.yml')).json()).version, '1.2.0')
  assert.equal((await request('/updates/latest-signed.json')).status, 404)
  assert.deepEqual(Buffer.from(await (await request('/updates/CoolCalendar-1.2.0-Setup.exe')).arrayBuffer()), legacyFile)
  const replacement = Buffer.from('MZ second test fixture')
  const next = (await (await upload('1.3.2', replacement)).json()).candidate
  const live = await openEvents()
  assert.equal((await publish(first.id)).status, 409)
  assert.equal((await publish(next.id)).status, 200)
  assert.equal((await live.lines.next()).value, 'data: release 1.3.2')
  live.close()
  assert.equal((await publish(next.id)).status, 200)
  assert.equal((await upload('1.3.2', bytes)).status, 409)
  assert.equal((await upload('1.4.0', bytes)).status, 201)
  await stop()
  db = openStore(dbPath)
  await start()
  const reconnected = await openEvents()
  assert.equal((await reconnected.lines.next()).value, 'data: release 1.3.2')
  reconnected.close()
  const feed = await (await request('/updates/latest.yml')).json()
  assert.equal(feed.version, '1.3.2')
  assert.equal(feed.files[0].sha512, hash(replacement))
  const verified = verifyRelease(await (await request('/updates/latest-signed.json')).json(), publicKey)
  assert.equal(verified.version, '1.3.2')
  assert.equal(verified.sha512, hash(replacement))
  assert.deepEqual(Buffer.from(await (await request(file)).arrayBuffer()), replacement)
  const status = await (await request('/api/releases', { headers: auth })).json()
  assert.equal(status.candidate.version, '1.4.0')
})
