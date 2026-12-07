import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { initializeAdmin, listenAddressIssue, openStore, resolveSchoolHost } from '../server.mjs'
import { normalizeSchoolUrl } from '../school-address.mjs'

const runNode = promisify(execFile)
const run = (entry, ...args) => runNode(process.execPath, [
  '--no-warnings', fileURLToPath(new URL(`../${entry}`, import.meta.url)), ...args
], { timeout: 10_000 })

test('관리 창과 서버 시작에서 이 PC에 없는 학교망 IP를 알려 준다', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'school-missing-ip-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const host = ['10.254.253.53', '172.31.254.53', '192.168.254.53'].find(listenAddressIssue)
  assert.ok(host)
  const config = join(directory, 'server.json')
  writeFileSync(config, JSON.stringify({ host, port: 17454, database: 'fixture.sqlite', allowedNetworks: [host + '/32'] }))
  const { stdout } = await run('server-console.mjs', 'status', config)
  const status = JSON.parse(stdout)
  const bind = status.checks.find(check => check.id === 'bind')
  assert.equal(status.healthy, false)
  assert.equal(status.address, `https://${host}:17454`)
  assert.equal(bind.level, 'error')
  assert.ok(bind.detail.includes(host))
  await assert.rejects(run('server.mjs', '--config', config), error =>
    error.code === 1 && error.stderr.trim() === bind.detail)
})

test('학교망 HTTPS 자동 선택은 허용된 연결만 사용한다', () => {
  const config = { host: 'auto', allowedNetworks: ['10.45.67.0/24', '127.0.0.1/32'] }
  const offsite = { address: '172.30.0.175' }
  const school = { address: '10.45.67.128' }
  assert.throws(() => resolveSchoolHost(config, [offsite]), /허용 대역/)
  assert.equal(resolveSchoolHost(config, [offsite, school]), school.address)
  assert.equal(normalizeSchoolUrl('https://10.45.67.128:17454'), 'https://10.45.67.128:17454')
  assert.throws(() => normalizeSchoolUrl('http://127.0.0.1:17454'), /HTTPS/)
  assert.throws(() => normalizeSchoolUrl('https://8.8.8.8:17454'), /HTTPS/)
})

test('사용 중인 포트에서 시작하면 포트 번호와 원인을 출력한다', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'school-occupied-port-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const listener = createServer()
  t.after(() => new Promise(resolve => listener.close(resolve)))
  await once(listener.listen(0, '127.0.0.1'), 'listening')
  const { port } = listener.address()
  const config = join(directory, 'server.json'), database = join(directory, 'fixture.sqlite')
  const db = openStore(database)
  try { await initializeAdmin(db, 'admin', 'fixture-password-only') }
  finally { db.close() }
  writeFileSync(config, JSON.stringify({ host: '127.0.0.1', port, database }))
  await assert.rejects(run('server.mjs', '--config', config), error =>
    error.code === 1 && error.stderr.trim() === `127.0.0.1의 ${port} 포트가 이미 사용 중입니다. 기존 서버를 확인해 주세요.`)
})
