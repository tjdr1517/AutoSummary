// Run with electron-vite dev --entry scripts/verify-school-discovery.cjs
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const os = require('node:os')
const { syncBuiltinESMExports } = require('node:module')
const { app, BrowserWindow, session } = require('electron')

const restartProfile = process.env.COOLCALENDAR_DISCOVERY_RESTART_PROFILE
const profile = restartProfile || mkdtempSync(join(os.tmpdir(), 'coolcalendar-school-discovery-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)
// Keep the discovery request inside this PC while exercising the real IPC and UDP sockets.
os.networkInterfaces = () => ({})
syncBuiltinESMExports()

async function until(read, label) {
  for (let i = 0; i < 150; i++) {
    const result = await read()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out: ' + label)
}

async function loginWindow() {
  await import('../out/main/index.js')
  return until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)), 'dev window')
}

async function verifyRestart() {
  const expected = JSON.parse(readFileSync(join(profile, 'school-connection.json'), 'utf8')).serverUrl
  const win = await loginWindow()
  await until(async () => await win.webContents.executeJavaScript("document.querySelector('#school-server-address')?.value") === expected, 'last successful address after restart')
  assert.equal(await win.webContents.executeJavaScript("document.querySelector('.school-address-status').textContent"), '최근 로그인한 서버입니다.')
  assert.equal(await win.webContents.executeJavaScript("document.querySelector('form.work-login input[type=password]').placeholder"), '저장된 비밀번호 사용')
  await win.webContents.executeJavaScript("document.querySelector('form.work-login').requestSubmit()")
  await until(() => win.webContents.executeJavaScript('window.coolcalendar.school.connection().then(c => c.authenticated)'), 'login with remembered password after restart')

}

async function verify() {
  const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
  const { startSchoolDiscovery } = await import('../../school_server/school-discovery.mjs')
  const db = openStore(':memory:')
  const password = 'local-fixture-password'
  await initializeAdmin(db, 'fixture', password)
  const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
  const config = join(profile, 'server.json')
  const server = createSchoolServer({ db, tls: schoolTls(config, {}, '127.0.0.1') })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const port = server.address().port
  const address = `https://127.0.0.1:${port}`
  process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE = join(profile, 'deployment.json')
  writeFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE, JSON.stringify({ serverUrl: address, certificateAuthority: schoolAuthority(config, {}) }))
  const discovery = await startSchoolDiscovery({ host: '127.0.0.1', port })
  try {
    const win = await loginWindow()
    const { verifySchoolUpdatePeer } = await import('../src/main/services/school-update-tls.mjs')
    const foreign = join(profile, 'other-school/server.json')
    schoolTls(foreign, {}, '127.0.0.1')
    const verifyUpdate = async (partition, ca) => {
      const client = session.fromPartition(partition)
      client.setCertificateVerifyProc((request, callback) => verifySchoolUpdatePeer(new URL(address), ca, request, callback))
      return (await client.fetch(address + '/health')).json()
    }
    assert.equal((await verifyUpdate('trusted-school-update', schoolAuthority(config, {}))).service, 'coolcalendar-school')
    await assert.rejects(verifyUpdate('other-school-update', schoolAuthority(foreign, {})))
    const run = code => win.webContents.executeJavaScript(code)
    const urlValue = () => run("document.querySelector('#school-server-address')?.value")
    const setInput = (selector, value) => run(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)})
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await until(() => run("document.querySelector('.school-address-option')?.textContent.includes('우리 학교')"), 'first-run automatic discovery')
    assert.equal(await urlValue(), 'https://10.45.67.2:17454')
    await run("document.querySelector('.school-address-option').click()")
    assert.equal(await urlValue(), address)
    await run("document.querySelector('.school-address-entry button').click()")
    await setInput('#school-server-address', `127.0.0.1:${port}`)
    await until(() => run("document.querySelector('.school-address-option') && !document.querySelector('.school-address-entry button').disabled"), 'search finished during manual entry')
    assert.equal(await urlValue(), `127.0.0.1:${port}`)
    await setInput('input[autocomplete=username]', 'fixture')
    await setInput('input[autocomplete=current-password]', password)
    await run("document.querySelector('form.work-login').requestSubmit()")
    await until(() => run('window.coolcalendar.school.connection().then(c => c.authenticated)'), 'successful login')
    const saved = () => JSON.parse(readFileSync(join(profile, 'school-connection.json'), 'utf8'))
    assert.equal(saved().serverUrl, address)
    await run('window.coolcalendar.school.logout()')
    await assert.rejects(run(`window.coolcalendar.school.login({serverUrl:'http://localhost:${port}',username:'fixture',password:'incorrect'})`))
    assert.equal(saved().serverUrl, address)
    assert.ok(saved().encryptedPassword)
    await assert.rejects(run(`window.coolcalendar.school.login({serverUrl:${JSON.stringify(address)}, username:'other', password:'', useSavedPassword:true})`))
    const nextProfile = mkdtempSync(join(os.tmpdir(), 'coolcalendar-discovery-restart-'))
    copyFileSync(join(profile, 'school-connection.json'), join(nextProfile, 'school-connection.json'))
    await until(() => existsSync(join(profile, 'Local State')), 'persisted encryption key')
    copyFileSync(join(profile, 'Local State'), join(nextProfile, 'Local State'))
    const child = spawn(process.execPath, [__filename], {
      env: { ...process.env, COOLCALENDAR_DISCOVERY_RESTART_PROFILE: nextProfile }, windowsHide: true, stdio: 'inherit'
    })
    const [exitCode] = await once(child, 'exit')
    assert.equal(exitCode, 0)
    console.log('PASS: first-run discovery, server selection, manual entry during rescan, successful login, saved address after logout, failed login and app restart')
  } finally {
    discovery.close()
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    db.close()
  }
}
;(restartProfile ? verifyRestart() : verify()).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
