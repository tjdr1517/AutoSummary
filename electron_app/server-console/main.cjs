const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron')
const { spawn, execFile } = require('node:child_process')
const { existsSync, createWriteStream, mkdirSync, readFileSync } = require('node:fs')
const { open, readdir, rename, rm } = require('node:fs/promises')
const { join, resolve, dirname } = require('node:path')
const { randomUUID } = require('node:crypto')
const { fileURLToPath, pathToFileURL } = require('node:url')
const { promisify } = require('node:util')
const { createInterface } = require('node:readline')
const { createReleaseManager } = require('./release-manager.cjs')
const { prepareUpdate } = require('./git-update.cjs')

const school = resolve(__dirname, '../../school_server')
const desktop = resolve(__dirname, '..')
const mode = process.argv.includes('--local') ? 'local' : 'lan'
const configArgument = process.argv.find((part) => part.startsWith('--config='))
const config = configArgument ? resolve(configArgument.slice(9)) : join(school, mode === 'local' ? 'local-server.json' : 'server.json')
const logDirectory = join(dirname(config), 'data', 'logs')
const backupDirectory = join(dirname(config), 'backups')
const windowUrl = pathToFileURL(join(__dirname, 'index.html')).href
const probe = promisify(execFile)
// Use the Node runtime shipped with the console on the server PC.
const serverProcessOptions = { windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
const logs = []
let logWriter
let window
let server
let polling
let pollTimer
let startedAt
let stopping = false
let updateStep = ''
let applyingUpdate = false
let autoStart = !process.argv.includes('--no-start')
let phase = 'checking'
let status = null
let issue = ''
let firewall
let firewallCheckAt = 0
let networkSaving = false
let backingUp = false
let restarting = false
let backups = []
const releaseVersion = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const deployment = { version: '', projectVersion: '', state: 'idle', logs: [], artifact: '' }

app.setName('교무.zip 학교 서버')
app.setPath('userData', join(app.getPath('appData'), 'coolcalendar-school-console'))

function snapshot() {
  return { mode, phase, status, logs, issue, startedAt, owned: Boolean(server), configured: existsSync(config), config,
    deployment, backups, backingUp, restarting, networkSaving, updateStep }
}

function emit() {
  if (window && !window.isDestroyed()) window.webContents.send('console:snapshot', snapshot())
}

function redact(line) {
  return line.replace(/(\b(?:password|passwd|secret|token|authorization|SCHOOL_ADMIN_PASSWORD)\b["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|Bearer\s+[^\s,}]+|[^\s,}]+)/gi, '$1[가림]')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[가림]')
}

function append(kind, value, save = true) {
  const text = redact(String(value)).slice(0, 2600)
  logs.push({ at: Date.now(), kind, text })
  if (logs.length > 400) logs.shift()
  if (save && logWriter) logWriter.write(`${new Date().toISOString()} [${kind}] ${text}\n`)
}

async function readOldLogs() {
  if (!existsSync(logDirectory)) return
  const prefix = `${mode}-`
  const files = (await readdir(logDirectory)).filter((name) => name.startsWith(prefix) && name.endsWith('-console.log')).sort()
  const paths = files.length ? [files.at(-1)] : mode === 'local' ? ['local-server.log', 'local-server-error.log'] : []
  for (const name of paths) {
    let file
    try {
      file = await open(join(logDirectory, name), 'r')
      const { size } = await file.stat()
      const bytes = Buffer.alloc(Math.min(size, 48_000))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, size - bytes.length)
      const lines = bytes.subarray(0, bytesRead).toString('utf8').split(/\r?\n/).filter(Boolean).slice(-150)
      for (const line of lines) append(name.endsWith('-error.log') ? 'error' : 'history', line, false)
    } catch { /* A service can rotate logs while the console opens. */ }
    finally { await file?.close() }
  }
}

function refresh() {
  if (applyingUpdate) return
  if (polling) return polling
  polling = (async () => {
    const configured = existsSync(config)
    if (!configured && mode === 'local') {
      status = null
      phase = 'setup'
      return
    }
    try {
      const { stdout } = await probe(process.execPath, ['--no-warnings', join(school, 'server-console.mjs'), 'status', config], { ...serverProcessOptions, timeout: 10000 })
      status = JSON.parse(stdout)
      if (mode === 'lan' && process.platform === 'win32') {
        if (Date.now() - firewallCheckAt > 60_000) {
          firewallCheckAt = Date.now()
          try {
            const { stdout: profiles } = await probe('powershell.exe', ['-NoProfile', '-Command', '@(Get-NetFirewallProfile -ErrorAction Stop | Select-Object Name,Enabled) | ConvertTo-Json -Compress'], { windowsHide: true, timeout: 6500 })
            firewall = JSON.parse(profiles).filter((profile) => !profile.Enabled).map((profile) => profile.Name)
          } catch { firewall = undefined }
        }
        if (firewall?.length) status.checks.push({ id: 'firewall', level: 'warning', title: 'Windows 방화벽이 꺼진 프로필', detail: firewall.join(', ') })
      }
      issue = ''
      phase = !configured ? 'setup' : stopping ? 'stopping' : status.healthy ? 'running' : server ? 'starting' : 'offline'
      if (autoStart) {
        autoStart = false
        if (configured && !networkSaving && !status.healthy && status.admins.length && !status.checks.some(check => check.level === 'error')) start()
      }
    } catch (error) {
      status = null
      phase = 'offline'
      issue = redact(error.stderr?.trim() || error.message || '설정과 서버 응답을 확인하지 못했습니다.')
    }
  })().finally(() => { polling = undefined; emit() })
  return polling
}

function start() {
  if (server || status?.healthy || !existsSync(config)) return
  if (networkSaving) throw new Error('네트워크 설정을 처리 중입니다.')
  const blocking = status?.checks.find(check => check.level === 'error')
  if (blocking) throw new Error(blocking.detail)
  if (!status?.admins.length) throw new Error('관리자 계정과 서버 설정을 확인하세요.')
  mkdirSync(logDirectory, { recursive: true })
  logWriter = createWriteStream(join(logDirectory, `${mode}-${new Date().toISOString().replaceAll(':', '-')}-console.log`), { flags: 'a' })
  logWriter.on('error', () => { append('error', '로그 파일에 쓸 수 없습니다.', false); emit() })
  const worker = spawn(process.execPath, ['--no-warnings', join(school, 'server.mjs'), '--config', config, '--console-worker'], { ...serverProcessOptions, stdio: ['pipe', 'pipe', 'pipe'] })
  server = worker
  phase = 'starting'
  startedAt = Date.now()
  append('system', `서버 시작 · ${worker.pid ?? '대기 중'}`)
  for (const [stream, kind] of [[worker.stdout, 'server'], [worker.stderr, 'error']]) {
    createInterface({ input: stream }).on('line', (line) => { append(kind, line); emit() })
  }
  worker.stdin.on('error', () => undefined)
  worker.on('error', (error) => { append('error', error.message); emit() })
  worker.on('close', (code) => {
    append(code === 0 ? 'system' : 'error', `서버 종료 · 코드 ${code ?? '없음'}`)
    logWriter?.end()
    logWriter = undefined
    server = undefined
    startedAt = undefined
    stopping = false
    phase = 'offline'
    emit()
    void refresh()
  })
  emit()
}

function stop() {
  if (!server || stopping) return
  stopping = true
  phase = 'stopping'
  server.stdin.end()
  emit()
}

function configAction(action, payload, failure) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--no-warnings', join(school, 'server-console.mjs'), action, config], serverProcessOptions)
    let result = ''
    child.stderr.setEncoding('utf8').on('data', (data) => { result += data })
    child.stdout.resume()
    child.stdin.on('error', () => undefined)
    child.on('error', fail)
    child.on('close', (code) => {
      if (code !== 0) fail(new Error(redact(result.trim() || failure)))
      else done()
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

async function account({ username, secret, reset } = {}) {
  const { schoolUsernameError, schoolUsernameMaxLength, schoolPasswordMinLength, schoolPasswordMaxLength } = await import(pathToFileURL(join(school, 'account-policy.mjs')).href)
  if (typeof username !== 'string' || username.trim().length > schoolUsernameMaxLength) throw new Error('아이디를 확인하세요.')
  const usernameError = schoolUsernameError(username)
  if (usernameError) throw new Error(usernameError)
  if (typeof secret !== 'string' || secret.length < schoolPasswordMinLength || secret.length > schoolPasswordMaxLength) {
    throw new Error(`비밀번호는 ${schoolPasswordMinLength}~${schoolPasswordMaxLength}자로 입력해 주세요.`)
  }
  await configAction('account', { username, secret, reset: reset === true }, '관리자 계정을 저장하지 못했습니다.')
  await polling
  await refresh()
}

async function setNetwork({ host, port, allowedNetworks } = {}) {
  if (mode !== 'lan') throw new Error('교내망 운영 창에서 네트워크를 설정해 주세요.')
  if (networkSaving || restarting || deployment.state === 'running') throw new Error('진행 중인 설정이나 빌드 작업을 완료해 주세요.')
  if (server || status?.healthy) throw new Error('서버를 중지한 뒤 네트워크 설정을 저장해 주세요.')
  networkSaving = true
  emit()
  try {
    await configAction('network', { host, port, allowedNetworks }, '네트워크 설정을 저장하지 못했습니다.')
    append('system', '학교망 IP 설정을 저장했습니다.', false)
    await polling
    await refresh()
  } finally { networkSaving = false; emit() }
}

async function restart() {
  if (!server || stopping || networkSaving || restarting) throw new Error('이 창에서 실행 중인 서버를 확인해 주세요.')
  const current = server
  restarting = true
  const closed = new Promise(resolve => current.once('close', resolve))
  try {
    stop()
    await closed
    await refresh()
    if (status?.healthy) await refresh()
    if (status?.healthy) throw new Error('다른 프로세스에서 서버 주소가 사용 중입니다.')
    start()
  } finally { restarting = false; emit() }
}

async function readBackups() {
  backups = existsSync(backupDirectory)
    ? (await readdir(backupDirectory)).filter(name => /^school-[\dTZ-]+-[a-f0-9]+\.sqlite$/.test(name)).sort().reverse().slice(0, 10)
    : []
}

async function backup() {
  if (backingUp || !existsSync(config)) throw new Error('백업 중이거나 서버 설정을 찾을 수 없습니다.')
  backingUp = true
  emit()
  const filename = `school-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 6)}.sqlite`
  const destination = join(backupDirectory, filename), pending = destination + '.partial'
  try {
    mkdirSync(backupDirectory, { recursive: true })
    await probe(process.execPath, ['--no-warnings', join(school, 'server.mjs'), '--config', config, '--backup', pending], { ...serverProcessOptions, timeout: 600_000 })
    await rename(pending, destination)
    await readBackups()
    append('system', `업무 DB 백업 완료 · ${filename}`)
  } catch (error) { throw new Error(redact(error.stderr?.trim() || '업무 DB 백업을 완료하지 못했습니다.')) }
  finally { await rm(pending, { force: true }).catch(() => {}); backingUp = false; emit() }
}

function refreshBuildFile() {
  const version = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version
  if (!releaseVersion.test(version)) throw new Error('클라이언트 package.json의 버전 번호를 확인하세요.')
  deployment.projectVersion = version
  const directory = join(desktop, 'release', 'current', version)
  deployment.artifact = ['교무.zip', 'CoolCalendar'].map(name => join(directory, `${name}-${version}.ccrelease`)).find(existsSync) || ''
}

function runNpm(args, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: desktop, windowsHide: true, shell: process.platform === 'win32', env })
    let update
    for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', line => {
      deployment.logs.push(redact(line).slice(0, 2000))
      if (deployment.logs.length > 240) deployment.logs.shift()
      update ||= setTimeout(() => { update = undefined; emit() }, 120)
    })
    child.once('error', fail)
    child.once('close', code => {
      clearTimeout(update)
      if (code === 0) done()
      else fail(new Error(`npm 명령을 완료하지 못했습니다. 종료 코드 ${code ?? '없음'}`))
    })
  })
}

function compareVersions(a, b) {
  const [left, right] = [a, b].map(value => value.split('.').map(Number))
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

async function buildRelease(version) {
  if (typeof version !== 'string' || !releaseVersion.test(version)) throw new Error('버전 번호를 1.2.3 형식으로 입력해 주세요.')
  if (mode === 'lan' && !existsSync(config)) throw new Error('먼저 교내망 네트워크 설정을 저장해 주세요.')
  if (deployment.state === 'running' || networkSaving || releaseManager.isWorking()) throw new Error('진행 중인 배포 또는 네트워크 작업을 마쳐 주세요.')
  refreshBuildFile()
  if (compareVersions(version, deployment.projectVersion) < 0) throw new Error('현재 프로젝트 버전보다 낮은 버전은 이 창에서 만들 수 없습니다.')
  if (releaseVersion.test(status?.publishedVersion) && compareVersions(version, status.publishedVersion) <= 0) throw new Error('서버에 정식 배포된 버전보다 높은 버전을 입력해 주세요.')
  deployment.version = version
  deployment.state = 'running'
  deployment.logs = []
  deployment.artifact = ''
  emit()
  try {
    if (version !== deployment.projectVersion) await runNpm(['version', version, '--no-git-tag-version', '--ignore-scripts'])
    await runNpm(['run', 'dist'], { ...process.env, ...(mode === 'lan' && existsSync(config) && { COOLCALENDAR_SCHOOL_CONFIG: config }) })
    refreshBuildFile()
    if (!deployment.artifact) throw new Error('빌드한 .ccrelease 파일을 찾을 수 없습니다.')
    deployment.state = 'ready'
    append('system', `클라이언트 배포 파일 생성 완료 · ${version}`)
  } catch (error) {
    deployment.state = 'error'
    deployment.logs.push(redact(error.message))
    deployment.artifact = ''
    throw error
  } finally { emit() }
}

async function openFolder(path) {
  mkdirSync(path, { recursive: true })
  const error = await shell.openPath(path)
  if (error) throw new Error(error)
}

async function releaseOrigin() {
  if (!status?.healthy || !status.address) throw new Error('서버를 실행한 뒤 배포 담당자 계정으로 로그인해 주세요.')
  return status.address
}

const releaseManager = createReleaseManager({
  getOrigin: releaseOrigin,
  getCA: async () => {
    const { schoolAuthority } = await import(pathToFileURL(join(school, 'school-tls.mjs')).href)
    return schoolAuthority(config, JSON.parse(readFileSync(config, 'utf8').replace(/^\uFEFF/, '')))
  },
  getArtifact: () => deployment.artifact,
  chooseFile: async () => {
    const selected = await dialog.showOpenDialog(window, {
      title: '배포 파일 선택', properties: ['openFile'], filters: [{ name: '교무.zip 배포 파일', extensions: ['ccrelease'] }]
    })
    return selected.canceled ? '' : selected.filePaths[0]
  },
  saveFile: async (defaultPath) => {
    const selected = await dialog.showSaveDialog(window, {
      title: '시험용 설치 파일 저장', defaultPath, filters: [{ name: 'Windows 설치 파일', extensions: ['exe'] }]
    })
    return selected.canceled ? '' : selected.filePath
  },
  getSigning: async () => {
    const signing = await import(pathToFileURL(join(school, 'release-signing.mjs')).href)
    try { return { ...signing, publicKey: signing.readReleasePublicKey(readFileSync(join(school, 'release-signing-public.pem'))) } }
    catch { throw new Error('이 서버 관리 프로그램에서 사용할 배포 공개키를 찾을 수 없습니다.') }
  }
})

async function updateServer() {
  if (mode !== 'lan' || !server || phase !== 'running' || stopping || restarting || backingUp ||
      networkSaving || deployment.state === 'running' || releaseManager.isWorking()) {
    throw new Error('이 창에서 시작한 교내망 서버가 운영 중이고 다른 작업이 끝난 뒤 업데이트할 수 있습니다.')
  }
  const worker = server
  function progress(message) {
    updateStep = message
    emit()
  }
  let relaunching = false
  try {
    progress('origin/main 확인 중…')
    const plan = await prepareUpdate(resolve(school, '..'))
    if (!plan) return '이미 origin/main 최신 버전입니다.'
    progress('업데이트 적용 대기 중')
    const { response } = await dialog.showMessageBox(window, {
      type: 'question', message: 'main의 변경 사항을 적용할까요?',
      detail: [plan.before.slice(0, 10) + ' → ' + plan.target.slice(0, 10), plan.subject, '',
        '접속이 잠시 끊깁니다. 서버를 중지하고 업무 DB를 백업한 뒤 관리 창과 서버를 다시 시작합니다.'].join('\n'),
      buttons: ['업데이트 적용', '취소'], defaultId: 1, cancelId: 1
    })
    if (response !== 0) return '업데이트를 취소했습니다.'
    if (server !== worker || phase !== 'running') throw new Error('서버 상태가 변경되었습니다. 다시 확인하세요.')
    applyingUpdate = true
    progress('서버 중지 중…')
    const closed = new Promise(resolve => worker.once('close', resolve))
    stop()
    if (await closed !== 0) throw new Error('서버 종료 상태를 확인하세요. 업데이트를 중단했습니다.')
    await polling
    progress('업무 DB 백업 중…')
    try {
      await backup()
    } catch (error) {
      applyingUpdate = false
      await refresh()
      start()
      throw error
    }
    progress('main 적용 후 다시 시작 중…')
    await plan.apply()
    app.relaunch({ args: [__filename, '--lan', '--config=' + config] })
    relaunching = true
    app.exit(0)
  } catch (error) {
    append('error', error.message)
    throw error
  } finally {
    if (!relaunching) {
      applyingUpdate = false
      progress('')
      void refresh()
    }
  }
}

const actions = {
  'update-server': updateServer,
  snapshot,
  'client-versions': async () => {
    const { stdout } = await probe(process.execPath, ['--no-warnings', join(school, 'server-console.mjs'), 'versions', config],
      { ...serverProcessOptions, timeout: 10000, maxBuffer: 8 * 1024 * 1024 })
    return JSON.parse(stdout)
  },
  refresh: async () => { await refresh(); return snapshot() },
  start,
  stop,
  restart,
  account,
  backup,
  'open-backups': () => openFolder(backupDirectory),
  'set-network': setNetwork,
  'open-preview': () => {
    if (mode !== 'lan' || server || status?.healthy || !status?.checks.some(check => check.id === 'bind' && check.level === 'error')) {
      throw new Error('교내망 서버가 중지된 상태에서 로컬 시험 창을 열 수 있습니다.')
    }
    if (!existsSync(join(school, 'local-server.json'))) throw new Error('로컬 시험 설정 파일을 찾을 수 없습니다.')
    return new Promise((resolve, reject) => {
      const preview = spawn(process.execPath, [__filename, '--local'], { detached: true, stdio: 'ignore', windowsHide: true })
      preview.once('error', reject)
      preview.once('spawn', () => { preview.unref(); resolve() })
    })
  },
  'build-release': buildRelease,
  'show-artifact': () => {
    if (!deployment.artifact || !existsSync(deployment.artifact)) throw new Error('만들어진 배포 파일을 찾을 수 없습니다.')
    shell.showItemInFolder(deployment.artifact)
  },
  copy: () => { if (status?.address) clipboard.writeText(status.address) },
  'release-status': releaseManager.status,
  'release-login': releaseManager.login,
  'release-logout': releaseManager.logout,
  'release-choose': releaseManager.choose,
  'release-use-build': releaseManager.useBuild,
  'release-upload': notes => {
    if (deployment.state === 'running') throw new Error('빌드가 끝나면 배포 파일을 등록할 수 있습니다.')
    return releaseManager.upload(notes)
  },
  'release-download': releaseManager.download,
  'release-publish': releaseManager.publish,
  'open-logs': async () => { mkdirSync(logDirectory, { recursive: true }); const error = await shell.openPath(logDirectory); if (error) throw new Error(error) },
  'open-config': async () => { const error = await shell.openPath(existsSync(config) ? config : dirname(config)); if (error) throw new Error(error) }
}
for (const [name, action] of Object.entries(actions)) {
  ipcMain.handle(`console:${name}`, (event, payload) => {
    if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== windowUrl) throw new Error('서버 관리 창에서만 사용할 수 있습니다.')
    if (updateStep && name !== 'snapshot') throw new Error('서버 업데이트가 진행 중입니다.')
    return action(payload)
  })
}

app.whenReady().then(async () => {
  window = new BrowserWindow({
    icon: join(desktop, 'build', 'icon.ico'),
    width: 1150, height: 790, minWidth: 880, minHeight: 640,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#111722', symbolColor: '#c9d3df', height: 39 },
    backgroundColor: '#111722',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.on('close', (event) => {
    if (updateStep || deployment.state === 'running' || backingUp || restarting || networkSaving || releaseManager.isWorking()) {
      event.preventDefault()
      void dialog.showMessageBox(window, { type: 'info', message: '진행 중인 작업을 마친 후 창을 닫을 수 있습니다.' })
      return
    }
    if (!server) return
    event.preventDefault()
    dialog.showMessageBox(window, { type: 'question', message: '서버를 종료하고 관리 창을 닫을까요?', buttons: ['서버 종료', '취소'], defaultId: 1, cancelId: 1 }).then(({ response }) => {
      if (response !== 0) return
      if (!server) window.close()
      else { server.once('close', () => window.close()); stop() }
    })
  })
  await window.loadFile(fileURLToPath(windowUrl))
  await readOldLogs()
  try { refreshBuildFile() } catch { /* Building is unavailable until the project is installed. */ }
  await readBackups().catch(() => {})
  void refresh()
  pollTimer = setInterval(() => void refresh(), 3500)
})
app.on('window-all-closed', () => { clearInterval(pollTimer); app.quit() })
