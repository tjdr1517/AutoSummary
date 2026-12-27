import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { get as getHttps } from 'node:https'
import { schoolAuthority, schoolOrigin } from './school-tls.mjs'
import { isIPv4 } from 'node:net'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { clientVersions } from './client-versions.mjs'
import { isSchoolLanIPv4, isSchoolLoopback } from './school-address.mjs'
import { configureConsoleAdmin, listenAddressIssue, networkAllowlist, openStore, resolveSchoolHost, schoolNetworkAddresses } from './server.mjs'

function probe(url, ca) {
  return new Promise((done) => {
    const request = getHttps(new URL('/health', url), { ca, rejectUnauthorized: true, timeout: 1000 }, (response) => {
      const chunks = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > 4096) request.destroy()
        else chunks.push(chunk)
      })
      response.on('end', () => {
        try { done(response.statusCode === 200 && JSON.parse(Buffer.concat(chunks)).service === 'coolcalendar-school') }
        catch { done(false) }
      })
      response.on('error', () => done(false))
    })
    request.on('timeout', () => request.destroy(new Error('시간 초과')))
    request.on('error', () => done(false))
    request.on('close', () => done(false))
  })
}

function readCounts(path) {
  if (!existsSync(path)) return { admins: [], users: 0, sessions: null }
  const db = new DatabaseSync(path, { readOnly: true, timeout: 500 })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get()) {
      return { admins: [], users: 0, sessions: null }
    }
    return {
      admins: db.prepare("SELECT username FROM users WHERE role='admin' AND active=1 ORDER BY username").all().map((row) => row.username),
      users: db.prepare('SELECT COUNT(*) AS count FROM users WHERE active=1').get().count,
      sessions: db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE expires>?').get(Date.now()).count,
      publishedVersion: db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_releases'").get()
        ? db.prepare('SELECT version FROM app_releases WHERE published IS NOT NULL ORDER BY rowid DESC LIMIT 1').get()?.version : undefined
    }
  } finally { db.close() }
}

function saveNetwork(configPath, config, input) {
  const { host, port } = input
  if (host !== 'auto' && (!isSchoolLanIPv4(host) || !schoolNetworkAddresses().some(row => row.address === host))) {
    throw new Error('서버 IP 목록에서 이 PC에 연결된 학교망 IPv4를 선택해 주세요. 허용 대역만 추가하면 수신 IP는 바뀌지 않습니다.')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('서버 포트는 1~65535 사이의 숫자로 입력하세요.')
  if (!Array.isArray(input.allowedNetworks) || !input.allowedNetworks.length) throw new Error('허용할 학교 IPv4 대역을 입력해 주세요.')
  const allowedNetworks = [...new Set(input.allowedNetworks.map(range => isIPv4(range) ? range + '/32' : range))]
  const allowlist = networkAllowlist(allowedNetworks)
  if (!allowlist) throw new Error('허용할 학교 IPv4 대역을 입력해 주세요.')
  if (config.loopbackHttp && !allowlist.check('127.0.0.1')) allowedNetworks.push('127.0.0.1/32')
  const { tlsCert: _oldCert, tlsKey: _oldKey, ...previous } = config
  const next = { ...previous, host, port, allowedNetworks }
  resolveSchoolHost(next)
  const pending = `${configPath}.${randomUUID()}.tmp`
  try {
    writeFileSync(pending, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    renameSync(pending, configPath)
  } finally { rmSync(pending, { force: true }) }
}

async function main() {
  const [action, path] = process.argv.slice(2)
  const configPath = resolve(path)
  const configured = existsSync(configPath)
  const config = configured ? JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
    : { host: 'auto', port: 17454, database: 'data/school.sqlite', loopbackHttp: true }
  const relative = (file) => resolve(dirname(configPath), file)
  const database = relative(config.database || 'data/school.sqlite')
  if (action === 'versions') {
    if (!existsSync(database)) throw new Error('학교 데이터베이스가 없습니다. 서버를 먼저 실행해 주세요.')
    const db = new DatabaseSync(database, { readOnly: true, timeout: 1500 })
    try {
      const users = db.prepare('SELECT id,name,username,department FROM users WHERE active=1 ORDER BY name,username').all()
      console.log(JSON.stringify({ ...clientVersions(db), users }))
    } finally { db.close() }
    return
  }
  if (action === 'account') {
    if (!configured) throw new Error('먼저 네트워크 설정을 저장해 주세요.')
    const input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''))
    const db = openStore(database)
    try { console.log(JSON.stringify({ username: await configureConsoleAdmin(db, input) })) }
    finally { db.close() }
    return
  }
  if (action === 'network') {
    saveNetwork(configPath, config, JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')))
    return
  }
  if (action !== 'status') throw new Error('서버 콘솔 명령을 확인해 주세요.')
  const addresses = schoolNetworkAddresses()
  const port = config.port ?? 7443
  const network = { host: config.host || '127.0.0.1', port, addresses, allowedNetworks: config.allowedNetworks, loopbackHttp: config.loopbackHttp === true }
  let host, addressIssue
  try {
    host = resolveSchoolHost(config, addresses)
    addressIssue = listenAddressIssue(host)
  } catch (error) { addressIssue = error.message }
  const address = host ? new URL(schoolOrigin(config, host)) : null
  const ca = schoolAuthority(configPath, config)
  const local = isSchoolLoopback(host)
  const checks = []
  const record = (id, level, title, detail) => checks.push({ id, level, title, detail })
  if (addressIssue) record('bind', 'error', '학교망 IP를 사용할 수 없음', addressIssue)
  else record('bind', 'ok', '수신 인터페이스', host)
  record('transport', 'ok', 'HTTPS', '학교 서버의 인증서로 연결을 검증합니다.')
  if (!local) {
    if (Array.isArray(config.allowedNetworks) && config.allowedNetworks.length) record('networks', 'ok', '허용 접속 대역', config.allowedNetworks.join(', '))
    else record('networks', 'warning', '서버의 접속 대역 제한 없음', '교직원 대역을 allowedNetworks에 설정하거나 방화벽에서 제한하세요.')
  }
  const healthy = Boolean(address) && !addressIssue && await probe(address, ca)
  if (!addressIssue && !healthy && config.loopbackHttp === true && !local) {
    const localAddress = new URL(`https://127.0.0.1:${config.port ?? 7443}`)
    if (await probe(localAddress, ca)) record('loopback', 'error', '기존 로컬 서버가 포트를 사용 중', `${localAddress.origin}의 기존 서버를 종료하면 교내망과 로컬 접속을 함께 시작합니다.`)
  }
  record('health', healthy ? 'ok' : 'warning', '서버 응답', healthy ? '상태 요청 정상' : '설정된 주소에서 응답이 없습니다.')
  const counts = readCounts(database)
  record('admin', counts.admins.length ? 'ok' : 'warning', '활성 관리자', counts.admins.length ? `${counts.admins.length}개 계정` : '관리자 계정을 등록하세요.')
  console.log(JSON.stringify({ address: address?.origin || null, healthy, checks, network, database, ...counts }))
}

main().catch((error) => { console.error(error.message); process.exitCode = 1 })
