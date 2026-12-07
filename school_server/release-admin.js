const $ = id => document.getElementById(id)
if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
  $('environment').textContent = '로컬 시험 서버'
}
$('build-files').addEventListener('change', event => {
  const rows = [...event.target.files].map(file => {
    const item = document.createElement('li')
    item.textContent = file.name
    return item
  })
  $('file-list').replaceChildren(...rows)
})
let token = '', candidate
function message(text, error = false) {
  $('status').textContent = text
  $('status').dataset.error = String(error)
}
function showLogin() {
  token = ''
  candidate = null
  $('workspace').hidden = $('logout').hidden = true
  $('login').hidden = false
}
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(token && { Authorization: 'Bearer ' + token }), ...options.headers } })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) showLogin()
    const data = await response.json().catch(() => ({}))
    throw new Error(data.error || '학교 서버에 연결할 수 없습니다.')
  }
  return response
}
function render(data) {
  candidate = data.candidate
  $('current').textContent = data.current?.version || '첫 배포 전'
  $('published').textContent = data.current ? new Date(data.current.published).toLocaleString('ko-KR') + ' 배포' : ''
  $('current-notes').textContent = data.current?.notes || ''
  $('candidate').textContent = candidate?.version || '등록된 후보 없음'
  $('candidate-notes').textContent = candidate?.notes || ''
  $('candidate-warning').hidden = !candidate || Boolean(candidate.signature)
  $('actions').hidden = !candidate
  $('workspace').hidden = $('logout').hidden = false
  $('login').hidden = true
}
function bind(id, event, fn) {
  $(id).addEventListener(event, async e => {
    e.preventDefault()
    const buttons = [...document.querySelectorAll('button')]
    buttons.forEach(b => { b.disabled = true })
    message('')
    try { await fn(e.currentTarget) }
    catch (error) {
      if (token) {
        try { render(await (await api('/api/releases')).json()) } catch { /* Keep the original error visible. */ }
      }
      message(error.message, true)
    }
    finally {
      buttons.forEach(b => { b.disabled = false })
      $('publish').disabled = Boolean(candidate && !candidate.signature)
    }
  })
}
bind('login', 'submit', async form => {
  const response = await api('/api/releases/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: form.elements.username.value, password: form.elements.password.value }) })
  token = (await response.json()).token
  form.reset()
  render(await (await api('/api/releases')).json())
})
bind('logout', 'click', async () => {
  try { await api('/api/logout', { method: 'POST' }) } finally { showLogin() }
})
bind('upload', 'submit', async form => {
  const file = form.elements.files.files[0]
  if (!file?.name.toLowerCase().endsWith('.ccrelease')) throw new Error('교무.zip 배포 파일(.ccrelease)을 선택하세요.')
  const header = new Uint8Array(await file.slice(0, 4096).arrayBuffer())
  const separator = header.indexOf(10)
  let release
  try {
    if (separator < 1) throw new Error()
    release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(header.subarray(0, separator)))
  } catch { throw new Error('배포 파일의 서명 정보를 읽을 수 없습니다.') }
  const exe = file.slice(separator + 1)
  if (!release || !/^\d+\.\d+\.\d+$/.test(release.version) || typeof release.signature !== 'string' ||
    typeof release.sha512 !== 'string' || release.size !== exe.size) throw new Error('배포 파일이 완전한지 확인해 주세요.')
  message('설치 파일을 올리고 확인하는 중입니다.')
  const response = await api('/api/releases/candidate', { method: 'PUT', headers: {
    'X-Release-Version': release.version, 'X-Release-Sha512': release.sha512, 'X-Release-Signature': release.signature,
    'X-Release-Notes': encodeURIComponent(form.elements.notes.value)
  }, body: exe })
  render(await response.json())
  form.reset()
  $('file-list').replaceChildren()
  message('배포 후보를 등록했습니다. 시험용 다운로드로 설치를 확인할 수 있습니다.')
})
bind('download', 'click', async () => {
  const row = candidate
  const response = await api('/api/releases/candidate?id=' + encodeURIComponent(row.id))
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = `교무.zip-${row.version}-Setup.exe`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
})
bind('publish', 'click', async () => {
  const row = candidate
  if (!window.confirm(`교무.zip ${row.version}을 교직원에게 정식 배포할까요?`)) return
  render(await (await api('/api/releases/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: row.id }) })).json())
  message(`${row.version} 정식 배포를 완료했습니다.`)
})
