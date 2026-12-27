// Run with Electron in dev mode. The fixture has its own Git remote and loopback DB.
const assert = require('node:assert/strict')
const { app, BrowserWindow, dialog } = require('electron')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, cpSync, readdirSync, mkdirSync, readFileSync, writeFileSync, existsSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { createServer } = require('node:net')
const { randomUUID } = require('node:crypto')
const source = resolve(__dirname, '../..')
const temp = mkdtempSync(join(tmpdir(), 'school-update-'))
const dev = join(temp, 'dev'), pc = join(temp, 'pc')
const school = join(pc, 'school_server')
const config = join(school, 'server.json')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe' }).trim()
function commit(message) {
  git(dev, 'add', '.')
  git(dev, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-m', message)
}
async function wait(check, label) {
  for (let i = 0; i < 200; i++) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  throw new Error('Timeout: ' + label)
}
async function verify() {
  app.setPath('appData', temp)
  mkdirSync(join(dev, 'school_server'), { recursive: true })
  git(dev, 'init', '-b', 'main')
  for (const file of ['.gitignore', 'electron_app/server-console', 'electron_app/package.json']) {
    cpSync(join(source, file), join(dev, file), { recursive: true })
  }
  for (const name of readdirSync(join(source, 'school_server')).filter(name => name.endsWith('.mjs') || name === 'New-SchoolCertificate.ps1')) {
    cpSync(join(source, 'school_server', name), join(dev, 'school_server', name))
  }
  commit('initial')
  git(temp, 'clone', dev, pc)
  writeFileSync(join(pc, 'local-note.txt'), 'keep')
  const socket = createServer()
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
  const port = socket.address().port
  await new Promise(resolve => socket.close(resolve))
  const settings = JSON.stringify({ host: '127.0.0.1', port, database: 'data/test.sqlite', allowedNetworks: ['127.0.0.1/32'], loopbackHttp: true })
  writeFileSync(config, settings)
  execFileSync(process.execPath, [join(school, 'server.mjs'), '--config', config, '--init'], {
    windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SCHOOL_ADMIN_USER: 'testadmin', SCHOOL_ADMIN_PASSWORD: randomUUID() }
  })
  process.argv.push('--config=' + config)
  const main = join(pc, 'electron_app/server-console/main.cjs')
  require(main)
  const win = await wait(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('index.html') && !w.webContents.isLoading()), 'window')
  const run = code => win.webContents.executeJavaScript(code)
  const click = () => run("document.getElementById('update-server').click()")
  const notice = () => run("document.getElementById('notice').textContent")
  await wait(() => run("!document.getElementById('update-server').disabled && !document.getElementById('update-server').hidden && document.getElementById('state').textContent === '운영 중'"), 'running')
  await click()
  await wait(async () => (await notice()).includes('최신 버전'), 'up to date')
  writeFileSync(join(dev, 'version.txt'), '2')
  commit('update two')
  const { prepareUpdate } = require('../server-console/git-update.cjs')
  writeFileSync(join(pc, 'version.txt'), 'local')
  await assert.rejects(prepareUpdate(pc), /version\.txt/)
  require('node:fs').unlinkSync(join(pc, 'version.txt'))
  writeFileSync(join(pc, '.gitignore'), 'changed')
  await assert.rejects(prepareUpdate(pc), /\.gitignore/)
  git(pc, 'restore', '.gitignore')
  let accept = false
  dialog.showMessageBox = async (_, options) => {
    assert.match(options.detail, /update two/)
    return { response: accept ? 0 : 1 }
  }
  await click()
  await wait(async () => (await notice()).includes('취소'), 'cancel')
  assert.ok(!existsSync(join(pc, 'version.txt')))
  assert.ok(await run('window.schoolConsole.snapshot().then(s => s.owned && s.status.healthy)'))
  accept = true
  let relaunch
  app.relaunch = options => { relaunch = options }
  const exit = app.exit.bind(app)
  app.exit = code => {
    try {
      assert.equal(code, 0)
      assert.deepEqual(relaunch.args, [main, '--lan', '--config=' + config])
      assert.equal(git(pc, 'rev-parse', 'HEAD'), git(dev, 'rev-parse', 'HEAD'))
      assert.equal(readFileSync(config, 'utf8'), settings)
      assert.equal(readFileSync(join(pc, 'local-note.txt'), 'utf8'), 'keep')
      assert.ok(existsSync(join(school, 'data/test.sqlite')))
      assert.equal(readdirSync(join(school, 'backups')).filter(f => f.endsWith('.sqlite')).length, 1)
      console.log('PASS: current, cancel, backup, fast-forward, retained config and DB, relaunch arguments')
      exit(0)
    } catch (error) { console.error(error); exit(1) }
  }
  await click()
  await wait(async () => {
    if (relaunch) return true
    if (!(await run('window.schoolConsole.snapshot().then(s => s.updateStep)'))) throw new Error(await notice())
  }, 'relaunch')
}
verify().catch(error => { console.error(error); app.exit(1) })
