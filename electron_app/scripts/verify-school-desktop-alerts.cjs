// Run with electron-vite dev --entry scripts/verify-school-desktop-alerts.cjs
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, BrowserWindow, nativeImage, Notification, screen, Tray } = require('electron')

const profile = mkdtempSync(join(tmpdir(), 'coolcalendar-school-alerts-'))
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)
const notices = []
const testNotices = []
const trayUpdates = []
const setTrayMenu = Tray.prototype.setContextMenu
Tray.prototype.setContextMenu = function (menu) {
  trayUpdates.push(this)
  return setTrayMenu.call(this, menu)
}
const nativeShow = Notification.prototype.show
const checkWindowsToast = process.env.COOLCALENDAR_TEST_NATIVE_TOAST === '1'
let systemResult = ''
Notification.prototype.show = function () {
  if (this.title.startsWith('[테스트]')) {
    testNotices.push(this)
    if (checkWindowsToast) nativeShow.call(this)
    else this.emit('show')
    return
  }
  notices.push(this)
  if (checkWindowsToast && this.title === '새 업무 배정') {
    this.once('show', () => { systemResult = 'shown' })
    this.once('failed', (_event, error) => { systemResult = error || 'failed' })
    nativeShow.call(this)
  }
}
async function until(check, label) {
  for (let i = 0; i < 250; i++) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out: ' + label)
}

async function verify() {
  const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
  const db = openStore(':memory:')
  await initializeAdmin(db, 'sender', 'sender-password')
  const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
  const config = join(profile, 'server.json')
  const server = createSchoolServer({ db, tls: schoolTls(config, {}, '127.0.0.1') })
  const ca = schoolAuthority(config, {})
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const address = 'https://127.0.0.1:' + server.address().port
  const { writeSchoolDeployment } = await import('../scripts/release-package.mjs')
  writeFileSync(config, JSON.stringify({ host: '127.0.0.1', port: server.address().port }))
  await writeSchoolDeployment(config, join(profile, 'provisioned'))
  process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE = join(profile, 'provisioned', 'school-deployment.json')
  async function post(path, input, token) {
    return new Promise((resolve, reject) => {
      const request = require('node:https').request(address + path, { ca, method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } }, res => {
        let data = ''; res.on('data', part => data += part); res.on('end', () => res.statusCode < 300 ? resolve(JSON.parse(data)) : reject(new Error(path + ' ' + data)))
      })
      request.on('error', reject); request.end(JSON.stringify(input))
    })
  }
  try {
    const sender = await post('/api/login', { username: 'sender', password: 'sender-password' })
    const publish = (path, input) => post(path, input, sender.token)
    await publish('/api/users', { username: 'reader', name: '교사', password: 'initial-password' })
    const reader = await post('/api/login', { username: 'reader', password: 'initial-password' })
    await post('/api/password', { currentPassword: 'initial-password', password: 'reader-password' }, reader.token)
    const slots = Array(35).fill('')
    slots[0] = '오프라인 국어'
    await publish('/api/admin/timetables', {revision:0, source:'test.xlsx', rows:[{number:1, name:'교사', userId:reader.user.id, slots}]})
    const assign = title => publish('/api/tasks', { id: randomUUID(), title, kind: 'shared', assigneeIds: [reader.user.id] })
    const existing = await assign('기존 업무')
    const direct = await publish('/api/direct', { userIds: [reader.user.id] })
    const channelId = randomUUID()
    await publish('/api/channels', { id: channelId, name: '학년 협의', description: '학년 일정과 수업 준비를 논의합니다.', visibility: 'private', memberIds: [reader.user.id] })
    const chat = (id, body) => publish('/api/channels/' + id + '/messages', { id: randomUUID(), body })
    writeFileSync(join(profile, 'school-connection.json'), JSON.stringify({ serverUrl: address, username: 'reader' }))
    writeFileSync(join(profile, 'config.json'), JSON.stringify({ notificationMode: 'windows' }))
    await import('../out/main/index.js')
    const win = await until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#/main')), 'main window')
    const run = code => win.webContents.executeJavaScript(code)
    await until(() => run("document.querySelector('form.work-login input[autocomplete=username]')?.value === 'reader' && document.querySelector('#school-server-address')?.value.startsWith('https://')"), 'login form')
    await run(`(() => { const field = document.querySelector('form.work-login input[autocomplete=current-password]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'reader-password');
      field.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('form.work-login').requestSubmit() })()`)
    await until(() => run("!!document.querySelector('.messenger-account-form .secondary')"), 'school login')
    await run("document.querySelector('.messenger-account-form .secondary').click()")
    await until(() => run('window.coolcalendar.school.connection().then(c => c.eventsConnected)'), 'authenticated HTTPS event stream')
    assert.equal(notices.length, 0)
    win.hide()
    server.closeSchoolEvents()
    await assign('새 담당 업무')
    await publish('/api/announcements', { id: randomUUID(), title: '새 공지 제목', body: '공지 본문', requiresAcknowledgment: false })
    const rootPost = await chat(channelId, '채널에서 도착')
    await chat(direct.id, '대화에서 도착')
    const delivered = Date.now()
    await until(() => notices.length >= 4, 'background notifications after reconnect')
    assert.ok(Date.now() - delivered < 4500, 'reconnect fetches missed changes before the background poll')
    assert.deepEqual(notices.map(n => n.title).sort(), ['새 업무 배정','새 학교 공지','새 대화','새 대화'].sort())
    assert.ok(notices.every(n => n.body === '클릭하여 확인하세요.' && !n.silent))
    notices.find(n => n.title === '새 업무 배정').emit('click')
    await until(() => run("document.querySelector('.task-page')?.textContent.includes('새 담당 업무')"), 'task detail')
    assert.ok(win.isVisible())
    notices.find(n => n.title === '새 학교 공지').emit('click')
    await until(() => run("document.querySelector('.announcement-detail')?.textContent.includes('새 공지 제목')"), 'announcement detail')
    const messages = new Set()
    for (const notice of notices.filter(n => n.title === '새 대화')) {
      notice.emit('click')
      const body = await until(async () => {
        const text = await run("document.querySelector('.channel-conversation')?.textContent || document.querySelector('.channel-main')?.textContent || ''")
        return ['대화에서 도착','채널에서 도착'].find(label => !messages.has(label) && text.includes(label))
      }, 'conversation')
      messages.add(body)
    }
    const openSettings = async () => {
      await run("document.querySelector('.hub-profile-trigger').click(); [...document.querySelectorAll('#school-account-options button')].find(b=>b.textContent.trim()==='설정').click()")
      await run("[...document.querySelectorAll('.settings-nav button')].find(b=>b.textContent==='알림').click()")
      await run("document.querySelector('.notice-options summary').click()")
    }
    const control = (selector, value) => run(`(() => { const el=document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true})) })()`)
    if (process.env.COOLCALENDAR_TEST_OFFLINE === '1') {
      const nav = label => run(`[...document.querySelectorAll('.hub-navigation > button')].find(b=>b.querySelector('span')?.textContent===${JSON.stringify(label)}).click()`)
      await nav('조직도')
      assert.equal(await run("document.querySelector('.directory-page h1')?.textContent"), '조직도')
      assert.equal(await run("[...document.querySelectorAll('.hub-navigation > button span')].map(e=>e.textContent).indexOf('조직도') === [...document.querySelectorAll('.hub-navigation > button span')].map(e=>e.textContent).indexOf('알림')+1"), true)
      const room = async (label, direct = false) => {
        await run(`document.querySelector('.conversation-switch button:${direct ? 'last' : 'first'}-child').click()`)
        await until(() => run(`(() => {
          const target = [...document.querySelectorAll('.conversation-list button')].find(b=>b.textContent.includes(${JSON.stringify(label)}))
          target?.click()
          return !!target
        })()`), 'open ' + label)
      }
      await room('학년 협의')
      await until(() => run("!!document.querySelector('.channel-alert-mode select')"), 'channel header')
      assert.match(await run("document.querySelector('.channel-title-row .channel-members').textContent"), /^\d+명$/)
      const bounds = win.getBounds()
      const toggleMembers = () => run("document.querySelector('.channel-members').click()")
      await toggleMembers()
      await until(() => run("document.querySelectorAll('#channel-members-panel .school-participant-profile').length === 2"), 'channel participants in side panel')
      assert.ok(await run(`Math.abs(document.querySelector('.channel-toolbar').getBoundingClientRect().bottom -
        document.querySelector('.channel-members-panel header').getBoundingClientRect().bottom) < 1`), 'shared header divider')
      const filePaths = ['학년 회의.txt','참고 자료.pdf'].map(name => join(profile, name))
      for (const path of filePaths) writeFileSync(path, 'drop fixture')
      const inspector = win.webContents.debugger
      inspector.attach()
      try {
        await run("const input=document.createElement('input');input.type='file';input.multiple=true;input.hidden=true;input.id='drop-fixture';document.body.append(input)")
        const {root} = await inspector.sendCommand('DOM.getDocument')
        const {nodeId} = await inspector.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector:'#drop-fixture'})
        await inspector.sendCommand('DOM.setFileInputFiles',{nodeId,files:filePaths})
        await run(`(() => {
          const transfer = new DataTransfer()
          const input = document.querySelector('#drop-fixture')
          for (const file of input.files) transfer.items.add(file)
          document.querySelector('#channel-message-input').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}))
        })()`)
        await until(() => run("document.querySelectorAll('.channel-pending-file').length === 2"), 'multiple native files dropped into chat')
        const droppedFiles = "Array.from(document.querySelector('#drop-fixture').files)"
        const taskFiles = await run(`window.coolcalendar.school.chooseTaskFiles(2,${droppedFiles})`)
        assert.deepEqual(taskFiles.map(f=>f.name), ['학년 회의.txt','참고 자료.pdf'])
        await run(`window.coolcalendar.school.discardTaskFiles(${JSON.stringify(taskFiles.map(f=>f.id))})`)
        assert.equal(await run(`window.coolcalendar.school.chooseTaskFiles(1,${droppedFiles}).then(()=>false,e=>String(e).includes('1개'))`), true)
        const assets = await run("window.coolcalendar.chooseMessageAssets('file',Array.from(document.querySelector('#drop-fixture').files))")
        assert.deepEqual(assets.map(f=>f.name), ['학년 회의.txt','참고 자료.pdf'])
        await run(`window.coolcalendar.discardMessageAssets(${JSON.stringify(assets.map(f=>f.id))})`)
      } finally {
        inspector.detach()
        await run("document.querySelector('#drop-fixture')?.remove()")
      }
      await control('#channel-message-input', '작성 중인 메시지')
      assert.ok(await run(`(() => {
        const input = document.querySelector('#channel-message-input')
        const panel = document.querySelector('#channel-members-panel')
        input.focus()
        return input === document.activeElement && input.getBoundingClientRect().right <= panel.getBoundingClientRect().left + 1
      })()`), 'composer remains usable beside participants')
      await toggleMembers()
      await until(() => run("!document.querySelector('#channel-members-panel') && document.querySelector('.channel-members').getAttribute('aria-expanded') === 'false'"), 'same button closes panel')
      assert.equal(await run("document.querySelector('#channel-message-input').value"), '작성 중인 메시지')
      await control('#channel-message-input', '')
      if (process.env.COOLCALENDAR_TEST_CHANNEL_SCREENSHOT) {
        writeFileSync(process.env.COOLCALENDAR_TEST_CHANNEL_SCREENSHOT, (await win.webContents.capturePage()).toPNG())
      }
      const minimum = win.getMinimumSize()
      win.setMinimumSize(760, minimum[1])
      for (const width of [1100, 800]) {
        win.setSize(width, bounds.height)
        await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        assert.ok(await run(`(() => {
          const header = document.querySelector('.compact-channel-header').getBoundingClientRect()
          const items = [...document.querySelectorAll('.channel-header-actions > button, .channel-alert-mode select')].map(el => el.getBoundingClientRect())
          return header.right <= window.innerWidth + 1 && items.every(rect => rect.width >= 32 && rect.height >= 32 && rect.left >= header.left && rect.right <= header.right + 1)
        })()`), 'header controls fit at ' + width)
        const positions = () => run(`[...document.querySelectorAll('.channel-members, .channel-header-actions > button, .channel-alert-mode select')].map(el => {
          const {x,y,width,height} = el.getBoundingClientRect()
          return [x,y,width,height]
        })`)
        // Electron can deliver another viewport resize after the first paint.
        let baseline = await positions()
        await until(async () => {
          await new Promise(resolve => setTimeout(resolve, 150))
          const current = await positions()
          const stable = JSON.stringify(current) === JSON.stringify(baseline)
          baseline = current
          return stable
        }, 'settled header after window resize')
        const icons = new Set()
        for (const mode of ['mentions', 'off', 'all']) {
          await control('.channel-alert-mode select', mode)
          await until(() => run(`document.querySelector('.channel-alert-mode').dataset.mode === '${mode}'`), 'applied ' + mode)
          icons.add(await run("document.querySelector('.channel-alert-mode svg').innerHTML"))
          assert.deepEqual(await positions(), baseline, 'stable header at ' + width + ' for ' + mode)
        }
        assert.equal(icons.size, 3, 'distinct alert icons')
      }
      win.setMinimumSize(...minimum)
      win.setBounds(bounds)
      await run(`document.querySelector('[aria-label="이 채널에서 검색"]').click()`)
      await until(() => run("document.querySelector('.channel-work-tabs button.active')?.textContent==='채널 검색'"), 'channel search')
      await run("document.querySelector('.channel-more-trigger').click(); [...document.querySelectorAll('#channel-header-menu button')].find(b=>b.textContent.includes('학교 전체 검색')).click()")
      await until(() => run("!!document.querySelector('.school-search')"), 'school search')
      await room('학년 협의')
      await control('select[aria-label="이 채널의 알림"]', 'mentions')
      await until(() => run("document.querySelector('.channel-alert-mode select')?.value==='mentions'"), 'channel alert preference')
      await nav('홈')
      await publish('/api/channels/' + channelId + '/messages', {id:randomUUID(), parentId:rootPost.id, body:'저장된 답글'})
      await until(() => run(`window.coolcalendar.school.request('thread-messages',{channelId:'${channelId}',rootId:'${rootPost.id}',offline:true}).then(h=>h.messages.some(m=>m.body==='저장된 답글')).catch(()=>false)`), 'background thread sync')
      const offlineDirect = await run(`window.coolcalendar.school.request('snapshot',{offline:true}).then(s=>s.channels.find(c=>c.id==='${direct.id}').name)`)
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
      const loaded = once(win.webContents, 'did-finish-load')
      win.reload()
      await loaded
      await until(() => run("document.querySelector('.tt-week')?.textContent.includes('오프라인 국어')"), 'offline timetable after reload')
      await run("document.querySelector('.messenger-account-form .secondary')?.click()")
      await room('학년 협의')
      await until(() => run("document.querySelector('.channel-main')?.textContent.includes('채널에서 도착')"), 'offline channel after reload')
      assert.equal(await run("document.querySelector('.channel-alert-mode select').value"), 'mentions')
      await run("document.querySelector('.channel-main .channel-reply-link').click()")
      await until(() => run("document.querySelector('.thread-panel')?.textContent.includes('저장된 답글')"), 'offline thread')
      await room(offlineDirect, true)
      await until(() => run("!document.querySelector('.channel-members') && document.querySelector('#channel-header-menu')?.textContent.includes('참여자 보기')"), 'one-to-one participant menu')
      await until(() => run("document.querySelector('.channel-main')?.textContent.includes('대화에서 도착')"), 'offline direct messages')
      assert.ok(await run("!!document.querySelector('.direct-sidebar-row .active .direct-avatar')"))
      assert.ok(await run("!!document.querySelector('[aria-label=\"이 대화에서 검색\"]')"))
      assert.equal(await run("document.querySelector('.channel-main .channel-composer').textContent.includes('모두에게 알림')"), false)
      await control('.channel-filter', '일치하지않는대화')
      await until(() => run("!!document.querySelector('.channel-group-empty')"), 'empty direct filter')
      await run("document.querySelector('.channel-filter').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
      await until(() => run("!!document.querySelector('.direct-sidebar-row .active')"), 'restore direct list on Escape')
      console.log('PASS: directory navigation, saved channel alert mode and offline timetable, channel and direct history after reload')
      await run('window.coolcalendar.school.logout()')
      assert.equal(await run("window.coolcalendar.school.request('snapshot',{offline:true}).then(()=>true,()=>false)"), false)
      return
    }
    const mode = value => control('select[aria-label="알림 표시 방식"]', value)
    const popups = () => BrowserWindow.getAllWindows().filter(w => w.isVisible() && w.webContents.getURL().endsWith('/notification.html'))
    const popupText = w => w.webContents.executeJavaScript("document.querySelector('.cc-notice-card').textContent")
    const savedStyle = () => run('window.coolcalendar.getSnapshot().then(s => s.config)')
    await run('window.coolcalendar.showMain()')
    assert.ok(trayUpdates.length && !trayUpdates[0].isDestroyed())
    if (process.platform === 'win32') {
      const icon = nativeImage.createFromPath(join(__dirname, '../build/tray.ico'))
      assert.ok(!icon.isEmpty())
      const pixels = icon.resize({ width:16, height:16 }).toBitmap()
      assert.ok(pixels.filter((alpha, i) => i % 4 === 3 && alpha > 200).length > 150, 'visible icon at Windows tray size')
    }
    await openSettings()
    await mode('custom')
    await control('#notification-example', 'chat')
    await control('input[type=color]', '#27475d')
    await control('input[aria-label="알림창 너비"]', '420')
    await control('input[aria-label="알림 표시 시간"]', '15')
    await control('select[aria-label="알림창 위치"]', '0')
    assert.equal(await run("document.querySelector('.cc-notice-card strong').textContent"), '새 대화')
    await run("document.querySelector('.notice-preview-controls button').click()")
    await until(() => run("document.querySelector('.notice-test-status').textContent.includes('표시했습니다')"), 'test toast')
    const testPopup = await until(() => popups()[0], 'custom popup window')
    const bounds = testPopup.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    assert.deepEqual(bounds, { x: area.x + 12, y: area.y + 12, width: 420, height: 127 })
    assert.equal(await testPopup.webContents.executeJavaScript("getComputedStyle(document.querySelector('.cc-notice-card')).backgroundColor"), 'rgb(39, 71, 93)')
    assert.match(await popupText(testPopup), /\[테스트\] 새 대화/)
    assert.ok(!testPopup.isFocused())
    assert.equal((await savedStyle()).notificationMode, 'windows')
    await control('input[type=color]', '#513029')
    await control('input[aria-label="알림창 배경 투명도"]', '40')
    await control('select[aria-label="알림창 글꼴"]', 'malgun')
    await control('input[aria-label="알림창 너비"]', '320')
    await control('select[aria-label="알림창 위치"]', '8')
    await until(() => testPopup.getBounds().width === 320 && testPopup.getBounds().x === area.x + area.width - 12 - 320, 'same sample moved and resized live')
    const cardReadout = `(() => { const card = document.querySelector('.cc-notice-card'); const style = getComputedStyle(card);
      return [style.backgroundColor, style.fontFamily, style.opacity, card.dataset.kind] })()`
    const readout = await run(cardReadout)
    assert.deepEqual(await testPopup.webContents.executeJavaScript(cardReadout), readout)
    assert.deepEqual(readout, ['rgba(81, 48, 41, 0.6)', '"Malgun Gothic", sans-serif', '1', 'chat'])
    const capture = await testPopup.webContents.capturePage()
    const bitmap = capture.toBitmap()
    const pixel = (x, y) => bitmap[(y * capture.getSize().width + x) * 4 + 3]
    assert.equal(pixel(0, 0), 0, 'rounded corner is transparent')
    assert.ok(Math.abs(pixel(12, 12) - 153) <= 1, 'background alpha on the actual popup surface')
    const shown = Date.now()
    await control('input[aria-label="알림 표시 시간"]', '2')
    await until(() => testPopup.isDestroyed(), '2 second timeout')
    assert.ok(Date.now()-shown >= 1400 && Date.now()-shown < 3500)
    await run("document.querySelector('.settings-actions .secondary').click()")
    await openSettings()
    assert.equal(await run("document.querySelector('select[aria-label=\"알림 표시 방식\"]').value"), 'windows')
    await mode('custom')
    await run("document.querySelector('.notice-colors [aria-label=소나무]').click()")
    await control('input[aria-label="알림창 배경 투명도"]', '20')
    await control('select[aria-label="알림창 글꼴"]', 'batang')
    await control('input[aria-label="알림 표시 시간"]', '15')
    await control('select[aria-label="알림창 위치"]', '4')
    await run("document.querySelector('.notice-position-map').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}))")
    await control('select[aria-label="대화와 멘션 수신 방식"]', 'off')
    await run("for (const label of ['알림 소리','내용 미리보기']) [...document.querySelectorAll('.settings-pane .toggle-row')].find(row=>row.querySelector('b').textContent===label).querySelector('button').click()")
    assert.ok(await run("document.querySelector('.cc-notice-card strong').textContent.includes('김선생') && document.querySelector('.notice-tone-field select').disabled"))
    if (process.env.COOLCALENDAR_TEST_SETTINGS_SCREENSHOT) {
      await run("document.querySelector('.notice-appearance').scrollIntoView({block:'start'})")
      await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250))))")
      writeFileSync(process.env.COOLCALENDAR_TEST_SETTINGS_SCREENSHOT, (await win.webContents.capturePage()).toPNG())
    }
    await run("document.querySelector('.settings-actions .primary').click()")
    await until(() => run("!document.querySelector('.settings-actions')"), 'saved settings')
    await chat(direct.id, '음소거 대화')
    await assign('알림 표시 테스트')
    await assign('두 번째 업무')
    await until(() => popups().length === 2, 'two separately clickable popups')
    const cards = popups()
    assert.equal(notices.length, 4)
    assert.equal((await savedStyle()).notificationPositionX, 60)
    assert.equal((await savedStyle()).notificationTransparency, 20)
    assert.equal((await savedStyle()).notificationFont, 'batang')
    assert.ok(trayUpdates.length >= 2 && new Set(trayUpdates).size === 1, 'settings updates reuse the same Windows tray icon')
    assert.ok(Math.abs(cards[0].getBounds().y - cards[1].getBounds().y) >= cards[0].getBounds().height)
    const actual = (await popupText(cards[0])).includes('알림 표시 테스트') ? cards[0] : cards[1]
    const [actualColor, actualFont, actualOpacity, actualKind] = await actual.webContents.executeJavaScript(cardReadout)
    assert.deepEqual([actualColor, actualOpacity, actualKind], ['rgba(36, 70, 61, 0.8)', '1', 'task'])
    assert.match(actualFont, /Batang/)
    await actual.webContents.executeJavaScript("document.querySelector('.cc-notice-open').click()")
    await until(() => run("document.querySelector('.task-page')?.textContent.includes('알림 표시 테스트')"), 'custom popup opens its task')
    if (checkWindowsToast) assert.equal(await until(() => systemResult, 'Windows toast display'), 'shown')
    const { dialog } = require('electron')
    const source = join(profile, 'fixture.bin'), destination = join(profile, 'download.bin')
    const content = Buffer.from([0, 91, 128, 254, 255])
    writeFileSync(source, content)
    const choose = dialog.showOpenDialog, save = dialog.showSaveDialog
    try {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination })
      assert.equal(await run(`window.coolcalendar.school.upload(${JSON.stringify(existing.id)})`), true)
      const file = db.prepare('SELECT id FROM files WHERE task_id=? AND name=?').get(existing.id, 'fixture.bin')
      assert.equal(await run(`window.coolcalendar.school.download(${JSON.stringify(file.id)},'fixture.bin')`), true)
      assert.deepEqual(require('node:fs').readFileSync(destination), content)
    } finally { dialog.showOpenDialog = choose; dialog.showSaveDialog = save }
    await run('window.coolcalendar.school.logout()')
    win.hide()
    await until(() => cards.every(w => w.isDestroyed()), 'logout closes outstanding popups')
    assert.equal(win.isVisible(), false)
    console.log('PASS: HTTPS attachment round trip, SSE reconnect, tray and foreground school alerts, routing, deduplication, privacy, sound, category settings and logout')
    if (checkWindowsToast) console.log('PASS: Windows reported native toast display')
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    db.close()
  }
}

verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
