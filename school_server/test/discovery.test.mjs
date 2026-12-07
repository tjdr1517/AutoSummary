import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:https'
import { schoolTls, schoolAuthority } from '../school-tls.mjs'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BlockList } from 'node:net'
import test from 'node:test'
import { discoverSchoolServers, startSchoolDiscovery } from '../school-discovery.mjs'

const config = join(mkdtempSync(join(tmpdir(), 'school-discovery-tls-')), 'server.json')
const tls = schoolTls(config, {}, '127.0.0.1')
const ca = schoolAuthority(config, {})
async function httpFixture(t, reply) {
  const server = createServer(tls, reply)
  await once(server.listen(0, '127.0.0.1'), 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return `https://127.0.0.1:${server.address().port}`
}

test('검색 응답과 저장된 주소를 합치고 학교 서비스가 확인된 주소만 한 번씩 반환한다', async t => {
  const requests = []
  const url = await httpFixture(t, (req, res) => {
    requests.push([req.method, req.url, req.headers.authorization])
    res.end(JSON.stringify({ service: 'coolcalendar-school', version: 1, name: '테스트 학교' }))
  })
  const other = await httpFixture(t, (_req, res) => res.end('다른 서비스'))
  const old = await httpFixture(t, (_req, res) => res.end('{"service":"coolcalendar-school","version":1}'))
  const redirect = await httpFixture(t, (_req, res) => { res.writeHead(302, { Location: url }); res.end() })
  const socket = await startSchoolDiscovery({ host: '127.0.0.1', port: Number(new URL(url).port), udpPort: 0 })
  t.after(() => socket.close())
  const options = { ca, udpPort: socket.address().port, addresses: ['127.0.0.1'] }
  assert.deepEqual(await discoverSchoolServers([url], { addresses: [] }), [], 'untrusted schools are excluded')
  assert.deepEqual(await discoverSchoolServers([], options), [{ url, name: '테스트 학교' }])
  const results = await discoverSchoolServers([url, old, other, redirect], options)
  assert.deepEqual(new Map(results.map(row => [row.url, row.name])), new Map([[url, '테스트 학교'], [old, '']]))
  assert.deepEqual(requests, [['GET', '/health', undefined], ['GET', '/health', undefined]])
})

test('서버는 허용 대역 밖에서 온 검색 요청에 응답하지 않는다', async t => {
  const allowlist = new BlockList()
  allowlist.addSubnet('10.45.67.0', 24)
  const url = await httpFixture(t, (_req, res) => res.end('{"service":"coolcalendar-school","version":1}'))
  const socket = await startSchoolDiscovery({ host: '127.0.0.1', port: Number(new URL(url).port), allowlist, udpPort: 0 })
  t.after(() => socket.close())
  assert.deepEqual(await discoverSchoolServers([], { udpPort: socket.address().port, addresses: ['127.0.0.1'] }), [])
})
