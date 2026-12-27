const api = window.schoolConsole
const byId = (id) => document.getElementById(id)
const number = new Intl.NumberFormat('ko-KR')
const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' })
const stateNames = { checking: '확인 중', setup: '설정 필요', offline: '중지됨', starting: '시작 중', running: '운영 중', stopping: '종료 중' }
const kinds = { history: '기록', system: '운영', server: '서버', error: '오류' }
const priority = { error: 0, warning: 1, ok: 2 }
let current
let page = 'overview'
let feedback = ''
let networkPreferences = ''
let networkAddresses = ''
let release = { username: '', current: null, candidate: null, chosenFile: '' }
let releaseAddress = ''
let releaseBusy = false
const releaseDate = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' })

function actionFeedback(id, text, failed = false) {
  const message = byId(id)
  message.textContent = text
  message.hidden = !text
  message.classList.toggle('failed', failed)
}

function subnetChoice(settings, host) {
  return settings.addresses.find(row => row.address === host)
    || (settings.addresses.length === 1 ? settings.addresses[0] : undefined)
}

function enteredRanges(fields) {
  return [...new Set(fields.allowed.value.split(/[\s,]+/).filter(Boolean))]
}

function renderNetwork(status) {
  const form = byId('network-form')
  const fields = form.elements
  const settings = status?.network
  const locked = current.mode !== 'lan' || !settings || current.owned || status.healthy || current.networkSaving
  const lock = byId('network-lock')
  lock.textContent = current.mode !== 'lan' ? '교내망 운영 창에서 네트워크 설정을 바꿀 수 있습니다.'
    : !settings ? current.issue || '이 PC의 네트워크 연결을 확인하고 있습니다.'
    : current.owned ? '운영 현황에서 서버를 중지한 뒤 네트워크 설정을 바꿀 수 있습니다.'
    : status.healthy ? '다른 관리 창이나 서비스에서 실행한 서버를 먼저 중지해 주세요.' : ''
  lock.hidden = !lock.textContent
  for (const control of fields) if (control.id !== 'open-network-config') control.disabled = locked
  if (!settings) { byId('network-next').hidden = true; return }
  const preference = JSON.stringify([settings.host, settings.port, settings.allowedNetworks])
  const options = JSON.stringify(settings.addresses)
  const saved = preference !== networkPreferences
  if (saved || networkAddresses !== options) {
    const choice = saved ? settings.host : fields.host.value
    const items = [new Option('자동 선택', 'auto')]
    const seen = new Set(['auto'])
    for (const row of settings.addresses) {
      if (seen.has(row.address)) continue
      seen.add(row.address)
      items.push(new Option(`${row.address} · ${row.interfaceName}`, row.address))
    }
    if (!seen.has(settings.host)) items.push(new Option(`${settings.host} · 현재 연결되지 않음`, settings.host))
    fields.host.replaceChildren(...items)
    fields.host.value = items.some(option => option.value === choice) ? choice : settings.host
    networkAddresses = options
  }
  if (saved) {
    fields.port.value = settings.port
    fields.allowed.value = (settings.allowedNetworks || []).join('\n')
    networkPreferences = preference
  }
  const candidate = subnetChoice(settings, fields.host.value)
  byId('use-subnet').disabled = locked || !candidate?.subnet
  byId('use-subnet').textContent = candidate?.subnet ? `${candidate.address} IP·대역 넣기` : '선택한 IP·대역 넣기'
  byId('subnet-help').textContent = !settings.addresses.length ? '연결된 교내망 IPv4가 없습니다. 학교 유선 또는 Wi-Fi 연결을 확인하세요.'
    : !candidate ? '연결된 IP가 여러 개입니다. 위 목록에서 학교망 어댑터의 IP를 선택하세요.'
    : candidate.subnet ? `${candidate.interfaceName} · ${candidate.subnet} 대역을 허용하고 ${candidate.address}에서 접속을 받습니다. 저장하면 적용됩니다.`
    : '어댑터에서 대역을 확인할 수 없습니다. 교내망 대역을 직접 입력하세요.'
  const dirty = fields.host.value !== settings.host || Number(fields.port.value) !== settings.port
    || JSON.stringify(enteredRanges(fields)) !== JSON.stringify(settings.allowedNetworks || [])
  const next = byId('network-next')
  next.hidden = locked || dirty || !current.configured || status.checks.some(check => check.level === 'error')
  next.textContent = status.admins.length ? '운영 현황으로' : '첫 관리자 등록'
}

function renderDeployment(status) {
  const data = current.deployment
  const version = byId('build-form').elements.version
  if (!version.value && data.projectVersion) {
    const parts = data.projectVersion.split('.').map(Number)
    version.value = [parts[0], parts[1], parts[2] + 1].join('.')
  }
  const running = data.state === 'running'
  byId('project-version').textContent = [
    data.projectVersion ? `현재 프로젝트 ${data.projectVersion}` : '클라이언트 프로젝트를 찾지 못했습니다.',
    status?.publishedVersion ? `정식 배포 ${status.publishedVersion}` : '',
    current.mode === 'lan' && !current.configured ? '네트워크 설정 필요' : ''
  ].filter(Boolean).join(' · ')
  byId('build-release').disabled = running || releaseBusy || !data.projectVersion || (current.mode === 'lan' && !current.configured)
  version.disabled = running || releaseBusy
  byId('show-artifact').disabled = !data.artifact
  byId('build-state').textContent = { idle: '대기 중', running: '빌드 중', ready: '완료', error: '실패' }[data.state]
  const output = byId('build-log')
  const text = data.logs.join('\n') || '빌드를 시작하면 이곳에 로그가 표시됩니다.'
  if (output.textContent !== text) {
    const atEnd = output.scrollTop + output.clientHeight >= output.scrollHeight - 18
    output.textContent = text
    if (atEnd) output.scrollTop = output.scrollHeight
  }
  renderRelease(status, data)
}

function renderRelease(status, data) {
  const address = status?.healthy ? status.address : ''
  if (address !== releaseAddress) {
    releaseAddress = address
    release = { ...release, username: '', current: null, candidate: null }
    if (address && !releaseBusy) void runRelease(async () => { release = await api.releaseStatus() })
  }
  const loggedIn = Boolean(address && release.username)
  byId('release-offline').hidden = Boolean(address)
  byId('release-login').hidden = !address || loggedIn
  byId('release-workspace').hidden = !loggedIn
  byId('release-tools').hidden = !loggedIn
  for (const input of byId('release-login').elements) input.disabled = releaseBusy
  if (!loggedIn) return
  const { candidate, current: published } = release
  byId('release-account').textContent = release.username
  byId('release-current').textContent = published?.version || '첫 배포 전'
  byId('release-published').textContent = published?.published ? releaseDate.format(new Date(published.published)) : ''
  byId('release-current-notes').textContent = published?.notes || ''
  byId('release-current-notes').hidden = !published?.notes
  byId('release-candidate').textContent = candidate?.version || '등록된 후보 없음'
  byId('release-candidate-notes').textContent = candidate?.notes || ''
  byId('release-candidate-notes').hidden = !candidate?.notes
  byId('release-unsigned').hidden = !candidate || Boolean(candidate.signature)
  byId('release-candidate-actions').hidden = !candidate
  for (const id of ['release-refresh', 'release-logout', 'release-download', 'release-choose', 'release-use-build']) byId(id).disabled = releaseBusy
  byId('release-publish').disabled = releaseBusy || !candidate?.signature
  byId('release-publish').textContent = candidate ? `${candidate.version} 정식 배포` : '정식 배포'
  const built = data.artifact?.split(/[\\/]/).pop()
  const selection = release.chosenFile || built
  byId('release-selected').textContent = selection || '등록할 .ccrelease 파일을 선택하세요.'
  byId('release-use-build').hidden = !built || !release.chosenFile
  byId('release-register').disabled = releaseBusy || data.state === 'running' || !selection
  byId('release-register').textContent = built && !release.chosenFile ? `${data.projectVersion} 후보로 등록` : '배포 후보 등록'
  byId('release-upload').elements.notes.disabled = releaseBusy
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.textContent = text
  return node
}

function logs(target, entries) {
  if (!entries.length) {
    target.replaceChildren(element('p', '표시할 로그가 없습니다.', 'log-empty'))
    return
  }
  const atEnd = target.scrollTop + target.clientHeight >= target.scrollHeight - 18
  const rows = entries.map(({ at, kind, text }) => {
    const row = element('div', '', 'log-row')
    row.append(element('time', time.format(at)), element('span', kinds[kind] || kind, kind), element('p', text))
    return row
  })
  target.replaceChildren(...rows)
  if (atEnd) target.scrollTop = target.scrollHeight
}

function checksFor(snapshot) {
  if (!snapshot.configured) return [{ level: 'error', title: '운영 설정 필요', detail: snapshot.config }]
  if (snapshot.issue) return [{ level: 'error', title: '설정 또는 서버 확인 실패', detail: snapshot.issue }]
  return snapshot.status?.checks ?? []
}

function startupPage() {
  if (current.mode === 'lan' && (!current.configured || current.status?.checks.some(check => check.id === 'bind' && check.level === 'error'))) return 'network'
  if (current.issue || current.status?.checks.some(check => check.level === 'error')) return 'security'
  if (current.status && !current.status.admins.length) return 'accounts'
  return 'overview'
}

function render() {
  if (!current) return
  const { mode, phase, status, owned, startedAt, configured } = current
  const ready = phase === 'running'
  const checks = checksFor(current).sort((a, b) => priority[a.level] - priority[b.level])
  const nextPage = startupPage()
  const invalidIP = checks.some(check => check.id === 'bind' && check.level === 'error')
  const risks = checks.filter((check) => check.level !== 'ok').length
  const modeLabel = mode === 'local' ? '로컬 시범' : '교내망 운영'
  byId('mode').textContent = modeLabel
  byId('scope').textContent = `${modeLabel} 서버의 연결 상태와 실행 기록`
  byId('state').textContent = byId('side-state').textContent = phase === 'offline' && (nextPage === 'accounts' || nextPage === 'network') ? '설정 필요' : stateNames[phase] ?? phase
  for (const id of ['state', 'side-dot']) byId(id).classList.toggle('running', ready)
  byId('address').textContent = invalidIP ? '학교망 IP 설정 필요' : status?.address || (configured ? '서버 주소 확인 중' : '서버 IP 설정 필요')
  const uptime = startedAt ? `실행 ${Math.floor((Date.now() - startedAt) / 60_000)}분` : ''
  byId('server-meta').textContent = !configured ? current.config : [owned ? '이 창에서 실행' : ready ? '외부 프로세스에서 실행' : '', uptime].filter(Boolean).join(' · ')
  byId('copy').disabled = invalidIP || !status?.address
  byId('start').hidden = owned || ready
  byId('start').disabled = phase === 'checking' || current.networkSaving || current.restarting || (!status && !current.issue && (configured || mode === 'local'))
  byId('start').textContent = { network: '네트워크 설정', accounts: '첫 관리자 등록', security: '시작 오류 확인', overview: '서버 시작' }[nextPage]
  byId('stop').hidden = !owned
  byId('stop').disabled = phase === 'stopping'
  byId('restart').hidden = !owned
  byId('restart').disabled = !ready || current.restarting || phase === 'stopping'
  const update = byId('update-server')
  update.hidden = mode !== 'lan'
  update.disabled = !owned || !ready || !!current.updateStep || current.restarting || current.backingUp || current.deployment.state === 'running'
  update.title = owned ? 'origin/main 변경 사항 확인' : '이 창에서 서버를 시작한 후 업데이트할 수 있습니다.'
  if (current.updateStep) {
    for (const id of ['refresh', 'start', 'stop', 'restart']) byId(id).disabled = true
  } else byId('refresh').disabled = false
  byId('users').textContent = status ? number.format(status.users) : '—'
  byId('sessions').textContent = status?.sessions == null ? '—' : number.format(status.sessions)
  byId('risks').textContent = status || risks ? number.format(risks) : '—'
  byId('risks').classList.toggle('alert', risks > 0)
  byId('risk-count').textContent = risks
  byId('risk-count').hidden = risks === 0
  byId('risk-description').textContent = risks ? '보안 점검에서 세부 항목 확인' : '접속 대역과 방화벽'
  const blocking = checks.find((check) => check.level === 'error')
  const note = current.updateStep || current.issue || (!configured && mode === 'lan' ? '이 PC의 학교망 IP와 포트를 저장하세요.' : blocking?.detail)
    || (nextPage === 'accounts' ? '서버를 처음 시작하려면 학교 관리자 계정 한 개를 등록하세요.' : feedback)
  byId('notice').textContent = note
  byId('notice').hidden = !note
  byId('address-actions').hidden = mode !== 'lan' || owned || ready || !checks.some(check => check.id === 'bind' && check.level === 'error')
  if (page === 'overview') logs(byId('recent-logs'), current.logs.slice(-6))
  if (page === 'network') renderNetwork(status)
  if (page === 'deploy') renderDeployment(status)
  if (page === 'backups') {
    byId('database-location').textContent = status?.database || '서버 업무 데이터를 SQLite 파일로 저장합니다.'
    byId('backup-now').disabled = current.backingUp || !configured
    byId('backup-now').textContent = current.backingUp ? '백업 중…' : '지금 백업'
    byId('backup-list').replaceChildren(...(current.backups.length ? current.backups : ['아직 생성한 백업이 없습니다.']).map(name => element('li', name)))
  }
  if (page === 'logs') logs(byId('all-logs'), current.logs.filter((entry) => byId('log-filter').value === 'all' || entry.kind === 'error'))
  if (page === 'security') {
    const rows = checks.map(({ level, title, detail }) => {
      const row = element('article', '', 'check')
      const description = element('div', '')
      description.append(element('b', title), element('p', detail))
      row.append(element('span', { ok: '정상', warning: '확인', error: '조치 필요' }[level], `check-state ${level}`), description)
      return row
    })
    byId('checks').replaceChildren(...(rows.length ? rows : [element('p', '설정을 확인하고 있습니다.')]))
  }
  if (page === 'accounts') {
    const names = status?.admins.length ? status.admins : ['활성 관리자가 없습니다.']
    byId('admin-list').replaceChildren(...names.map((name) => element('li', name)))
  }
}

const versionLabels = {
  current: '최신', outdated: '업데이트 필요', unknown: '미확인',
  development: '개발 모드', newer: '정식 버전 초과', unpublished: '비교 기준 없음'
}
let versionUsers = [], versionFilter = 'all'

function renderVersions() {
  const words = byId('version-search').value.trim().toLowerCase().split(/\s+/)
  const target = byId('version-select').value
  const rows = versionUsers.filter(user => {
    if (versionFilter !== 'all' && user.status !== versionFilter) return false
    if (target && !user.versions.some(r => r.version === target)) return false
    const text = [user.name, user.username, user.department].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
  const body = document.createDocumentFragment()
  for (const user of rows) {
    const versions = user.versions.length ? user.versions : [{ status: 'unknown' }]
    versions.forEach((item, i) => {
      const tr = element('tr', '')
      if (!i) {
        const person = element('td', user.name)
        person.append(element('small', user.username))
        const department = element('td', user.department || '—')
        person.rowSpan = department.rowSpan = versions.length
        tr.append(person, department)
      }
      const status = element('td', '')
      status.append(element('span', versionLabels[item.status], 'version-state ' + item.status))
      tr.append(element('td', item.version || '—', 'version-number'), status,
        element('td', item.seenAt ? releaseDate.format(item.seenAt) : '—', 'version-date'))
      body.append(tr)
    })
  }
  byId('version-count').textContent = rows.length + '명'
  byId('version-rows').replaceChildren(body)
  byId('version-empty').hidden = !!rows.length
  for (const tab of byId('version-tabs').children) tab.setAttribute('aria-pressed', String(tab.dataset.filter === versionFilter))
}

async function refreshVersions() {
  const button = byId('version-reload')
  if (button.disabled) return
  button.disabled = true
  button.textContent = '조회 중…'
  const message = byId('version-message')
  message.hidden = true
  try {
    const { users, reports, supported, published } = await api.clientVersions()
    const byUser = new Map()
    for (const report of reports) {
      if (!byUser.has(report.userId)) byUser.set(report.userId, [])
      byUser.get(report.userId).push(report)
    }
    const counts = new Map()
    versionUsers = users.map(user => {
      const versions = byUser.get(user.id) || []
      for (const version of new Set(versions.map(item => item.version))) counts.set(version, (counts.get(version) || 0) + 1)
      const status = !versions.length ? 'unknown' : versions.some(v => v.status === 'outdated') ? 'outdated'
        : versions.every(v => v.status === 'current') ? 'current' : 'other'
      return { ...user, versions, status }
    })
    versionUsers.sort((a,b) => a.name.localeCompare(b.name, 'ko'))
    byId('version-reference').textContent = (published ? '정식 배포 버전 ' + published : '정식 배포 내역 없음') + '  ·  ' + releaseDate.format(Date.now()) + ' 기준'
    if (!supported) {
      message.textContent = '버전 수집을 시작하려면 학교 서버를 업데이트한 뒤 실행해 주세요.'
      message.hidden = false
    }
    const select = byId('version-select'), previous = select.value
    select.replaceChildren(new Option('전체 버전', ''))
    for (const version of [...counts.keys()].sort((a,b) => b.localeCompare(a,'en',{numeric:true}))) {
      select.add(new Option(version + ' · ' + counts.get(version) + '명', version))
    }
    if (counts.has(previous)) select.value = previous
    const tabs = byId('version-tabs')
    tabs.replaceChildren()
    for (const [id, label] of [['all','전체'], ['outdated','업데이트 필요'], ['current','최신'], ['unknown','미확인'], ['other','기타']]) {
      const count = versionUsers.filter(user => id === 'all' || user.status === id).length
      if (id === 'other' && !count && versionFilter !== id) continue
      const tab = element('button', label)
      tab.type = 'button'
      tab.dataset.filter = id
      tab.append(element('b', String(count)))
      tab.addEventListener('click', () => { versionFilter = id; renderVersions() })
      tabs.append(tab)
    }
    renderVersions()
    byId('version-panel').hidden = false
  } catch (error) {
    byId('version-panel').hidden = true
    message.textContent = '버전 목록을 불러오지 못했습니다. ' + errorMessage(error)
    message.hidden = false
  } finally {
    button.disabled = false
    button.textContent = '새로고침'
  }
}
byId('version-reload').addEventListener('click', refreshVersions)
byId('version-search').addEventListener('input', renderVersions)
byId('version-select').addEventListener('change', renderVersions)

function navigate(target) {
  page = target
  if (page === 'versions') void refreshVersions()
  document.querySelectorAll('main .page').forEach((section) => { section.hidden = section.id !== page })
  document.querySelectorAll('nav a').forEach((tab) => {
    if (tab.getAttribute('href').slice(1) === page) tab.setAttribute('aria-current', 'page')
    else tab.removeAttribute('aria-current')
  })
  byId('workspace').scrollTop = 0
  render()
}

document.querySelectorAll('a[href^="#"]').forEach((link) => link.addEventListener('click', (event) => {
  event.preventDefault()
  navigate(link.getAttribute('href').slice(1))
}))

function errorMessage(error) {
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

function action(id, run, message = '', target) {
  byId(id).addEventListener('click', async () => {
    try { await run(); if (target) actionFeedback(target, message); else feedback = message }
    catch (error) { if (target) actionFeedback(target, errorMessage(error), true); else feedback = errorMessage(error) }
    render()
  })
}
action('refresh', async () => { current = await api.refresh() })
byId('update-server').addEventListener('click', async () => {
  try { feedback = await api.updateServer() }
  catch (error) { feedback = errorMessage(error) }
  render()
})
action('start', () => {
  const target = startupPage()
  if (target === 'overview') return api.start()
  navigate(target)
})
action('stop', api.stop)
action('restart', async () => { if (window.confirm('서버를 재시작할까요? 접속이 잠시 끊깁니다.')) await api.restart() })
action('copy', api.copy, '접속 주소를 복사했습니다.')
action('show-artifact', api.showArtifact, '', 'build-feedback')
action('backup-now', api.backup, '업무 DB 백업을 저장했습니다.', 'backup-feedback')
action('open-backups', api.openBackups, '', 'backup-feedback')
action('open-logs', api.openLogs)
action('open-config', api.openConfig)
action('open-network-config', api.openConfig, '', 'network-feedback')
action('open-preview', api.openPreview, '로컬 시험 창을 열었습니다.')

byId('network-form').addEventListener('input', () => {
  actionFeedback('network-feedback', '')
  renderNetwork(current.status)
})
byId('network-next').addEventListener('click', () => navigate(startupPage()))
byId('use-subnet').addEventListener('click', () => {
  const settings = current?.status?.network
  const fields = byId('network-form').elements
  const row = settings && subnetChoice(settings, fields.host.value)
  if (!row?.subnet) return
  fields.host.value = row.address
  const ranges = enteredRanges(fields)
  if (!ranges.includes(row.subnet)) ranges.push(row.subnet)
  if (settings.loopbackHttp && !ranges.includes('127.0.0.1/32')) ranges.push('127.0.0.1/32')
  fields.allowed.value = ranges.join('\n')
  renderNetwork(current.status)
  actionFeedback('network-feedback', `서버 IP ${row.address} · 허용 대역 ${row.subnet}. 아래 ‘네트워크 설정 저장’을 눌러 적용하세요.`)
})
byId('network-form').addEventListener('submit', async event => {
  event.preventDefault()
  const fields = event.currentTarget.elements
  const form = { host: fields.host.value, port: Number(fields.port.value),
    allowedNetworks: enteredRanges(fields) }
  if (!window.confirm(`서버 IP: ${form.host === 'auto' ? '자동 선택' : form.host}\n포트: ${form.port}\n허용 대역: ${form.allowedNetworks.join(', ')}\n\n이 설정을 저장할까요?`)) return
  actionFeedback('network-feedback', '저장 중…')
  try {
    await api.setNetwork(form)
    current = await api.snapshot()
    render()
    actionFeedback('network-feedback', '네트워크 설정을 저장했습니다.' + (current.status?.address ? ' 접속 주소 ' + current.status.address : ''))
  }
  catch (error) { actionFeedback('network-feedback', errorMessage(error), true) }
})
byId('build-form').addEventListener('submit', async event => {
  event.preventDefault()
  const version = event.currentTarget.elements.version.value.trim()
  if (!window.confirm(`${version} 버전의 Windows 설치 파일과 배포 파일을 만들까요?`)) return
  actionFeedback('build-feedback', '배포 파일을 만들고 있습니다.')
  try { await api.buildRelease(version); actionFeedback('build-feedback', '배포 파일을 만들었습니다.') }
  catch (error) { actionFeedback('build-feedback', errorMessage(error), true) }
})

async function runRelease(run, pending = '') {
  if (releaseBusy) return
  releaseBusy = true
  actionFeedback('release-feedback', pending)
  render()
  try { actionFeedback('release-feedback', (await run()) || '') }
  catch (error) {
    if (releaseAddress) {
      try { release = await api.releaseStatus() } catch { /* Keep the original error visible. */ }
    }
    actionFeedback('release-feedback', errorMessage(error), true)
  } finally {
    releaseBusy = false
    render()
  }
}

byId('release-login').addEventListener('submit', event => {
  event.preventDefault()
  const { username, password } = event.currentTarget.elements
  const input = { username: username.value, password: password.value }
  password.value = ''
  void runRelease(async () => { release = await api.releaseLogin(input) }, '로그인 중…')
})
byId('release-refresh').addEventListener('click', () => void runRelease(async () => { release = await api.releaseStatus() }))
byId('release-logout').addEventListener('click', () => void runRelease(async () => { release = await api.releaseLogout() }))
byId('release-choose').addEventListener('click', () => void runRelease(async () => { release.chosenFile = await api.releaseChoose() }))
byId('release-use-build').addEventListener('click', () => void runRelease(async () => { release.chosenFile = await api.releaseUseBuild() }))
byId('release-upload').addEventListener('submit', event => {
  event.preventDefault()
  const form = event.currentTarget
  if (release.candidate && !window.confirm(`기존 ${release.candidate.version} 배포 후보를 새 파일로 바꿀까요?`)) return
  void runRelease(async () => {
    release = await api.releaseUpload(form.elements.notes.value)
    form.reset()
    byId('release-notes-field').open = false
    return `${release.candidate?.version || ''} 배포 후보를 등록했습니다.`.trim()
  }, '배포 파일을 올리고 있습니다.')
})
byId('release-download').addEventListener('click', () => {
  const candidate = release.candidate
  if (candidate) void runRelease(async () => await api.releaseDownload(candidate.id) ? '시험용 설치 파일을 저장했습니다.' : '', '시험용 설치 파일을 준비하고 있습니다.')
})
byId('release-publish').addEventListener('click', () => {
  const candidate = release.candidate
  if (!candidate?.signature || !window.confirm(`교무.zip ${candidate.version}을 교직원에게 정식 배포할까요?`)) return
  void runRelease(async () => {
    release = await api.releasePublish(candidate.id)
    return `${candidate.version} 정식 배포를 완료했습니다.`
  }, '정식 배포 중…')
})
byId('log-filter').addEventListener('change', render)

byId('account-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.currentTarget
  const message = byId('account-feedback')
  const username = form.elements.username.value.trim()
  const firstAdmin = current.status?.admins.length === 0
  const reset = event.submitter?.value === 'reset'
  if (reset && !window.confirm(`${username} 계정의 비밀번호를 변경하고 기존 로그인 세션을 종료할까요?`)) return
  const buttons = Array.from(form.querySelectorAll('button'))
  buttons.forEach((button) => { button.disabled = true })
  message.hidden = false
  message.textContent = '저장 중…'
  try {
    await api.account({ username, secret: form.elements.secret.value, reset })
    message.textContent = `${username} 관리자 계정을 저장했습니다.`
    if (firstAdmin && !reset) {
      current = await api.snapshot()
      feedback = '첫 관리자 계정을 등록했습니다.'
      navigate('overview')
    }
  } catch (error) {
    message.textContent = error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  } finally {
    form.elements.secret.value = ''
    buttons.forEach((button) => { button.disabled = false })
  }
})

api.subscribe((snapshot) => { current = snapshot; render() })
api.snapshot().then((snapshot) => { current = snapshot; render() })
