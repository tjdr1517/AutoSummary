// Run with the development Electron binary: electron scripts/verify-server-network.cjs
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')

const profile = mkdtempSync(join(tmpdir(), 'school-console-network-'))
const config = join(profile, 'server.json')
app.setPath('appData', profile)
process.argv.push('--config=' + config)
if (process.platform === 'win32') process.env.PATH = process.env.SystemRoot + '\\System32;' + process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0'

async function wait(check, label) {
  for (let attempt = 0; attempt < 180; attempt++) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  throw new Error('Timed out: ' + label)
}

async function verify() {
  const listener = createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  const staleHost = '10.254.252.203'
  writeFileSync(config, JSON.stringify({ host: staleHost, port, allowedNetworks: [staleHost + '/32'], loopbackHttp: true, database: 'data/test.sqlite' }))
  require('../server-console/main.cjs')
  const win = await wait(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('index.html') && !w.webContents.isLoading()), 'console')
  const run = code => win.webContents.executeJavaScript(code)
  await wait(() => run("document.querySelector('#start').textContent === '네트워크 설정'"), 'guided startup for a disconnected IP')
  await run("window.confirm = () => true; document.querySelector('#start').click()")
  const rows = await run('window.schoolConsole.snapshot().then(s => s.status.network.addresses)')
  assert.ok(rows.length, 'connect a LAN adapter to test its address selection')
  if (rows.length > 1) {
    assert.ok(await run("document.querySelector('#use-subnet').disabled"))
    await run(`const host = document.querySelector('#network-host'); host.value = ${JSON.stringify(rows[0].address)}; host.dispatchEvent(new Event('input',{bubbles:true}))`)
  }
  assert.ok(await run("!document.querySelector('#use-subnet').disabled"))
  await run("document.querySelector('#use-subnet').click(); document.querySelector('#use-subnet').click()")
  const draft = await run("const fields=document.querySelector('#network-form').elements; [fields.host.value, fields.allowed.value.split('\\n')]")
  assert.equal(draft[0], rows[0].address)
  assert.ok(draft[1].includes(rows[0].subnet) && draft[1].includes(staleHost + '/32'))
  assert.deepEqual(draft[1], [...new Set(draft[1])])
  assert.equal(JSON.parse(readFileSync(config)).host, staleHost)
  await run("fields.allowed.value=fields.allowed.value.replace('127.0.0.1/32','10.254.252.204'); fields.allowed.dispatchEvent(new Event('input',{bubbles:true}))")
  await run("document.querySelector('#save-network').click()")
  await wait(() => run("document.querySelector('#network-feedback').textContent.includes('저장했습니다')"), 'saved address')
  const network = JSON.parse(readFileSync(config))
  assert.equal(network.host, rows[0].address)
  assert.ok(network.allowedNetworks.includes('10.254.252.204/32') && network.allowedNetworks.includes('127.0.0.1/32'))
  await run("document.querySelector('#network-next').click()")
  assert.ok(await run("!document.querySelector('#accounts').hidden"))
  const secret = randomBytes(20).toString('hex')
  await run(`const account=document.querySelector('#account-form'); account.elements.username.value='testadmin'; account.elements.secret.value=${JSON.stringify(secret)}; account.querySelector('[value=create]').click()`)
  await wait(() => run("!document.querySelector('#overview').hidden && !document.querySelector('#start').disabled && document.querySelector('#start').textContent === '서버 시작'"), 'start enabled after first administrator')

  // Exercise the actual server without opening a test listener on the office LAN.
  const saved = JSON.parse(readFileSync(config))
  writeFileSync(config, JSON.stringify({ ...saved, host: '127.0.0.1' }))
  await run('window.schoolConsole.refresh()')
  await run("document.querySelector('#start').click()")
  await wait(() => run("document.querySelector('#state').textContent === '운영 중'"), 'running')
  const health = await new Promise((resolve, reject) => require('node:https').get('https://127.0.0.1:' + port + '/health', { ca: readFileSync(join(profile, 'data/school-tls/ca.pem')) }, res => {
    let data = ''; res.on('data', chunk => data += chunk); res.on('end', () => resolve(JSON.parse(data)))
  }).on('error', reject))
  assert.equal(health.service, 'coolcalendar-school')
  await run('window.schoolConsole.backup()')
  await run("document.querySelector('#stop').click()")
  await wait(() => run('window.schoolConsole.snapshot().then(s => !s.owned)'), 'stopped')
  console.log('PASS: moved IP, allowed subnets, first admin, start, HTTPS health, backup and stop using the bundled runtime')
}

verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
