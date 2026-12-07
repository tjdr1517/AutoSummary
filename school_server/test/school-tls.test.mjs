import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { schoolOrigin, schoolTls, schoolAuthority } from '../school-tls.mjs'

test('학교 IP와 DNS 변경 시 같은 학교 인증기관으로 새 서버 인증서를 발급한다', { skip: process.platform !== 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'school-tls-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = join(dir, 'server.json')
  const leaf = () => new X509Certificate(Buffer.from(JSON.parse(readFileSync(join(dir, 'data/school-tls/server.json'), 'utf8')).cert, 'base64'))
  schoolTls(config, {}, '10.45.67.128')
  const publicCa = schoolAuthority(config, {})
  assert.ok(new X509Certificate(publicCa).ca)
  const original = leaf()
  assert.equal(original.checkIP('10.45.67.128'), '10.45.67.128')
  assert.equal(original.checkIP('10.45.67.129'), undefined)
  const dns = { tls: { hostname: 'messenger.school.example' }, port: 17454 }
  assert.equal(schoolOrigin(dns, '10.45.67.129'), 'https://messenger.school.example:17454')
  schoolTls(config, dns, '10.45.67.129')
  const renewed = leaf()
  assert.equal(schoolAuthority(config, dns), publicCa)
  assert.notEqual(original.fingerprint256, renewed.fingerprint256)
  assert.ok(renewed.verify(new X509Certificate(publicCa).publicKey))
  assert.ok(renewed.checkIP('10.45.67.129'))
  assert.ok(renewed.checkHost(dns.tls.hostname))
  schoolTls(config, dns, '10.45.67.129')
  assert.equal(leaf().fingerprint256, renewed.fingerprint256)
})
