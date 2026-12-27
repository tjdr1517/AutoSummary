// With the dev server running: electron scripts/verify-app-updates.cjs
// Uses a temporary school and replaces only the updater IPC. No download, installation or restart.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')

const profile = mkdtempSync(join(tmpdir(), 'app-update-qa-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)
process.env.ELECTRON_RENDERER_URL ||= 'http://localhost:5173'
async function until(check, label) {
  for (let attempt = 0; attempt < 140; attempt++) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out: ' + label)
}
async function verify() {
  const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
  const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
  const db = openStore(':memory:')
  await initializeAdmin(db, 'admin', 'fixture-password')
  const config = join(profile, 'server.json')
  const server = createSchoolServer({ db, tls: schoolTls(config, {}, '127.0.0.1') })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  try {
    const serverUrl = 'https://127.0.0.1:' + server.address().port
    process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE = join(profile, 'deployment.json')
    writeFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE, JSON.stringify({ serverUrl, certificateAuthority: schoolAuthority(config, {}) }))
    writeFileSync(join(profile, 'school-connection.json'), JSON.stringify({ serverUrl, username: 'admin' }))
    const version = '1.3.17'
    let state = { phase: 'current', installed: '1.3.16' }, installs = 0, checks = 0
    const handle = ipcMain.handle.bind(ipcMain)
    const mock = {
      'updates:status': () => state,
      'updates:remind-later': (_, requested) => {
        assert.equal(requested, version)
        change('ready', { version, remindAt: Date.now() + 3600000 })
      },
      'updates:install': () => { installs++ },
      'updates:check': () => { checks++ }
    }
    ipcMain.handle = (channel, listener) => handle(channel, mock[channel] ?? listener)
    await import('../out/main/index.js')
    const win = await until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)), 'dev window')
    const run = code => win.webContents.executeJavaScript(code)
    const wait = selector => until(() => run(`!!document.querySelector(${JSON.stringify(selector)})`), selector)
    const click = async selector => {
      await wait(selector)
      await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
    }
    function change(phase, details = {}) {
      state = { phase, installed: '1.3.16', ...details }
      win.webContents.send('updates:changed', state)
    }
    async function capture(label, selector) {
      await wait(selector)
      await run('document.fonts.ready.then(() => true)')
      await new Promise(resolve => setTimeout(resolve, 350))
      const overflow = await run(`[...document.querySelectorAll('.titlebar,.app-update-banner,.app-update-card,.app-update-actions,.app-update-heading,.update-chip,.app-update-status')].filter(n=>n.scrollWidth>n.clientWidth+2 || n.getBoundingClientRect().right>innerWidth+1).map(n=>n.className)`)
      if (process.env.UPDATE_SHOTS) {
        const { top, bottom } = await run(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`)
        const [width, height] = win.getContentSize()
        const zoom = win.webContents.getZoomFactor()
        const y = selector === '.app-update-settings' ? Math.max(0, Math.floor(top * zoom) - 16) : 0
        const crop = { x: 0, y, width, height: Math.min(height, Math.ceil(bottom * zoom) + 16) - y }
        writeFileSync(process.env.UPDATE_SHOTS + '-' + label + '.png', (await win.webContents.capturePage(crop)).toPNG())
      }
      assert.deepEqual(overflow, [], label)
    }
    await until(() => run("document.querySelector('form.work-login input[autocomplete=username]')?.value==='admin'"), 'login')
    await run(`const field = document.querySelector('form.work-login input[type=password]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'fixture-password'); field.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('form.work-login').requestSubmit()`)
    await until(() => run(`(() => { const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='나중에'); b?.click();return !!b })()`), 'skip setup')
    await wait('.home-edit-entry')
    win.setIgnoreMouseEvents(true)
    win.showInactive()
    win.setContentSize(1220, 740)
    assert.equal(await run("!!document.querySelector('.app-update-banner,.update-chip')"), false)
    change('downloading', { version, progress: 63 })
    await capture('progress', '.update-chip')
    assert.equal(await run("document.querySelector('.update-chip progress').value"), 63)
    change('ready', { version })
    await capture('ready', '.app-update-banner')
    await click('.app-update-banner .update-later')
    await capture('later', '.update-chip')
    assert.equal(await run("!!document.querySelector('.app-update-banner')"), false)
    assert.equal(installs, 0)
    await click('.update-chip')
    await until(() => installs === 1, 'install via deferred chip')
    win.setContentSize(960, 600)
    await run("document.documentElement.dataset.theme='dark'")
    change('ready', { version })
    await capture('dark', '.app-update-banner')
    await click('.app-update-banner .update-install')
    await until(() => installs === 2, 'install via banner')
    change('error', { message: '교내망 연결을 확인한 뒤 다시 시도해 주세요.' })
    await click('.update-chip[data-phase=error]')
    await until(() => checks === 1, 'retry via title bar')
    await run("document.documentElement.dataset.theme='light'")
    await click('.hub-profile-trigger')
    await click('#school-account-options button')
    await click('.settings-nav [id$="-general-tab"]')
    await capture('error', '.app-update-settings')
    await click('.app-update-settings .secondary')
    await until(() => checks === 2, 'retry in settings')
    change('downloading', { version, progress: 63 })
    await capture('settings-progress', '.app-update-settings')
    change('ready', { version })
    await capture('settings-ready', '.app-update-settings')
    await click('.app-update-settings .update-install')
    await until(() => installs === 3, 'install via settings')
    change('current')
    await wait('.app-update-settings [data-phase=current]')
    assert.equal(await run("!!document.querySelector('.app-update-banner,.update-chip,.update-install')"), false)
    console.log('PASS: download, ready, defer, retry, settings and install actions at two sizes and in both themes')
  } finally {
    server.closeSchoolEvents()
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    db.close()
  }
}
verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
