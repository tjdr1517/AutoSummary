import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isIP } from 'node:net'
import { normalizeSchoolUrl } from './school-address.mjs'

function tlsDirectory(configPath, config) {
  const database = resolve(dirname(configPath), config.database || 'data/school.sqlite')
  return join(dirname(database), 'school-tls')
}

export function schoolOrigin(config, host) {
  const name = config.tls?.hostname || host
  if (config.tls?.hostname && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(name)) throw new Error('학교 DNS에 등록한 서버 이름을 확인하세요.')
  const parsed = new URL(`https://${isIP(name) === 6 ? '[' + name + ']' : name}:${config.port ?? 7443}`)
  return normalizeSchoolUrl(parsed.href, config.tls?.hostname)
}

export function schoolAuthority(configPath, config) {
  if (config.tls?.certFile || config.tls?.keyFile) {
    return config.tls.caFile ? readFileSync(resolve(dirname(configPath), config.tls.caFile), 'utf8') : undefined
  }
  const file = join(tlsDirectory(configPath, config), 'ca.pem')
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined
}

export function schoolTls(configPath, config, host) {
  const tls = config.tls || {}
  if (tls.certFile || tls.keyFile) {
    if (!tls.certFile || !tls.keyFile) throw new Error('학교 서버 인증서와 개인키 경로를 함께 설정하세요.')
    return { cert: readFileSync(resolve(dirname(configPath), tls.certFile)), key: readFileSync(resolve(dirname(configPath), tls.keyFile)), minVersion: 'TLSv1.2' }
  }
  const dir = tlsDirectory(configPath, config)
  const pair = join(dir, 'server.json')
  const ip = host === 'localhost' ? '127.0.0.1' : host
  let stored = existsSync(pair) && JSON.parse(readFileSync(pair, 'utf8'))
  const cert = stored && new X509Certificate(Buffer.from(stored.cert, 'base64'))
  const publicCa = schoolAuthority(configPath, config)
  const issuer = publicCa && new X509Certificate(publicCa)
  if (!cert || !issuer || !cert.verify(issuer.publicKey) || !cert.checkIP(ip) || (tls.hostname && !cert.checkHost(tls.hostname)) || Date.parse(cert.validTo) - Date.now() < 30 * 86400_000) {
    if (process.platform !== 'win32') throw new Error('tls.certFile 및 tls.keyFile에 서버 인증서와 키를 설정하세요.')
    const script = fileURLToPath(new URL('./New-SchoolCertificate.ps1', import.meta.url))
    const dnsArgs = tls.hostname ? ['-DnsName', tls.hostname] : []
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Directory', dir, '-ServerHost', ip, ...dnsArgs], { windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
    stored = JSON.parse(readFileSync(pair, 'utf8'))
  }
  return { pfx: Buffer.from(stored.pfx, 'base64'), minVersion: 'TLSv1.2' }
}
