// Run with: npx electron-vite dev --entry scripts/verify-messenger-account.cjs
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { deflateSync } = require('node:zlib')
const { app, BrowserWindow, ipcMain, safeStorage, Notification } = require('electron')
const Database = require('better-sqlite3')
const { KISA_SEED_CBC } = require('kisa-seed')

const restartProfile = process.env.COOLCALENDAR_ACCOUNT_RESTART_PROFILE
const profile = restartProfile || mkdtempSync(join(tmpdir(), 'coolcalendar-account-ui-'))
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)
writeFileSync(join(profile, 'config.json'), JSON.stringify({ eventDir: profile, dbPath: '', notificationMode: 'windows' }))

const key = Buffer.from('      1197667669')
const iv = Buffer.from('0123456789012345')
const password = 'fixture-password'
const accounts = new Map([['fixture-one', 71], ['fixture-two', 72]])
const active = new Map()
const notices = []
Notification.prototype.show = function () { notices.push(this) }
let attempts = 0

function int(value) {
  const bytes = Buffer.alloc(4)
  bytes.writeInt32BE(value)
  return bytes
}

const wide = (value) => Buffer.from(`${value}\0`, 'utf16le')

function frame(command, payload, encrypted, count = 0) {
  const plain = Buffer.concat([int(command), int(0), int(count), int(0), payload])
  const data = encrypted ? Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(key, iv, plain, 0, plain.length)) : plain
  return Buffer.concat([int(data.length), data])
}

function listen(port, onPacket) {
  const server = createServer(socket => {
    let incoming = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      incoming = Buffer.concat([incoming, chunk])
      while (incoming.length >= 4 && incoming.length >= 4 + incoming.readUInt32BE(0)) {
        const end = 4 + incoming.readUInt32BE(0)
        onPacket(socket, incoming.subarray(4, end))
        incoming = incoming.subarray(end)
      }
    })
  })
  return new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
}

function incomingMemo(socket, userKey, title, group = false, memoId = group ? 43 : 42) {
  const body = deflateSync(Buffer.from('<p>계정별 테스트 쪽지</p>', 'utf16le')).toString('base64')
  const routing = group ? Buffer.concat([int(2), int(userKey), int(72), int(1), int(91)]) : int(userKey)
  const payload = Buffer.concat([routing, int(90), wide('fixture-colleague'), wide('받는 사람'), Buffer.alloc(8),
    Buffer.from(`${body}\0`), wide(title), wide(''), wide(''), int(54), Buffer.alloc(12), int(memoId)])
  socket.write(frame(group ? 9 : 8, payload, true, 1))
}

async function openRenderer() {
  await import(pathToFileURL(join(__dirname, '../out/main/index.js')).href)
  return waitFor(() => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)), 'dev window')
}

async function waitFor(check, label) {
  for (let i = 0; i < 150; i++) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Timed out: ${label}`)
}

async function verifyRestart(settings, expectedAccount) {
  const restarted = mkdtempSync(join(tmpdir(), 'coolcalendar-account-restart-'))
  // Keep the fixture profile's DPAPI-protected encryption key for the next process.
  const localState = join(profile, 'Local State')
  await waitFor(() => existsSync(localState), 'Windows encryption key persisted')
  copyFileSync(localState, join(restarted, 'Local State'))
  writeFileSync(join(restarted, 'messenger-account.json'), settings)
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [__filename], {
      env: { ...process.env, COOLCALENDAR_ACCOUNT_RESTART_PROFILE: restarted, COOLCALENDAR_ACCOUNT_RESTART_EXPECTED: expectedAccount },
      stdio: 'inherit', windowsHide: true
    })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Restart check failed (${code})`)))
  })
}

async function inspectRestart() {
  const win = await openRenderer()
  const expected = process.env.COOLCALENDAR_ACCOUNT_RESTART_EXPECTED
  await waitFor(async () => {
    const state = await win.webContents.executeJavaScript('window.coolcalendar.getSnapshot()')
    return expected ? state.directory.connected && state.directory.account?.officeId === expected : !state.directory.accountActive && !state.config.dbPath
  }, expected || 'still logged out after restart')
}

function seedGentooMailbox() {
  const memoDirectory = join(profile, 'gentoo-memo')
  mkdirSync(memoDirectory)
  const path = join(memoDirectory, 'fixture-one.udb')
  const db = new Database(path)
  db.exec(`
    CREATE TABLE tbl_recv (
      MessageKey INTEGER PRIMARY KEY AUTOINCREMENT, SenderKey TEXT, IsUnRead INTEGER, MemoID INTEGER,
      MessageBody TEXT, Title TEXT, Sender TEXT, MessageType INTEGER, ReceiveDate TEXT, FilePath TEXT,
      CoolFile2SessionID TEXT, MessageText TEXT, IsChecked INTEGER, MessageCategory INTEGER, LinkURL TEXT,
      ReferenceList TEXT, CCList TEXT
    );
    INSERT INTO tbl_recv (MemoID, IsUnRead, Sender, Title, MessageText) VALUES (17, 1, '받는 사람', '젠투에서 보관한 쪽지', '기존 기록');
    CREATE TABLE tbl_send (
      MessageKey INTEGER PRIMARY KEY, MessageBody TEXT, Title TEXT, Receiver TEXT, ReceiverKey TEXT,
      ReferenceList TEXT, CCList TEXT, MessageType INTEGER, SendDate TEXT, FilePath TEXT, FileHost TEXT,
      AnswerBack TEXT, CoolFile2SessionID TEXT, ScheduledDate TEXT, MessageText TEXT, MemoID INTEGER,
      IsChecked INTEGER, IsMoved INTEGER, LinkURL TEXT, MessageCategory INTEGER, DeletedDate TEXT
    );
    CREATE TABLE tbl_member (K_MemberID INTEGER PRIMARY KEY, MemberID TEXT, MemberName TEXT);
    INSERT INTO tbl_member VALUES (71, 'fixture-one', '계정 하나'), (72, 'fixture-two', '계정 둘'), (90, 'fixture-colleague', '받는 사람');
  `)
  db.close()
  return path
}

function seedLegacySharedInbox(source) {
  const directory = join(profile, 'shared-inboxes')
  mkdirSync(directory, { recursive: true })
  const digest = createHash('sha256').update(process.platform === 'win32' ? source.toLowerCase() : source).digest('hex')
  const path = join(directory, digest + '.sqlite')
  const db = new Database(path)
  try {
    db.exec(`
      CREATE TABLE tbl_recv (
        MessageKey INTEGER PRIMARY KEY AUTOINCREMENT, NativeKey INTEGER UNIQUE, SenderKey TEXT, MemoID INTEGER,
        IsUnRead INTEGER, Sender TEXT, Title TEXT, MessageText TEXT, MessageBody TEXT, MessageType INTEGER,
        ReceiveDate TEXT, FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, IsChecked INTEGER,
        ReferenceList TEXT, CCList TEXT
      );
      CREATE UNIQUE INDEX inbox_identity ON tbl_recv (MemoID, SenderKey) WHERE MemoID > 0 AND SenderKey IS NOT NULL;
      CREATE TABLE inbox_cursor (id INTEGER PRIMARY KEY, nativeKey INTEGER);
      INSERT INTO inbox_cursor VALUES (1, 1);
      INSERT INTO tbl_recv (MessageKey, NativeKey, MemoID) VALUES (1, 1, 17);
      INSERT INTO tbl_recv (MessageKey, MemoID, SenderKey, Title, MessageText, IsUnRead)
      VALUES (7, 79, '|1|90|', '이전에 읽은 쪽지', '보존된 본문', 0);
    `)
    return path
  } finally { db.close() }
}

async function verify() {
  assert.ok(process.env.ELECTRON_RENDERER_URL, 'Run with the Electron dev server')
  const existingUdb = seedGentooMailbox()
  const sharedPath = seedLegacySharedInbox(existingUdb)
  let pageRequests = 0
  let holdPage, releasePage
  let authenticated = false
  const user = { id: 'school-user-fixture', username: 'school-user', name: '교사', department: '', role: 'member', active: true, mustChangePassword: false }
  const connection = () => ({ serverUrl: 'http://127.0.0.1:7443', certificatePath: '', username: user.username, authenticated })
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, handler) => register(channel, (...args) => {
    if (channel === 'school:connection') return connection()
    if (channel === 'message:archives') return []
    if (channel === 'message:archived-mailboxes') return []
    if (channel === 'school:login') { authenticated = true; return connection() }
    if (channel === 'school:request') return { user, users: [user], tasks: [], notifications: [], capabilities: {}, serverTime: '2026-11-30T00:00:00Z' }
    if (channel === 'message:page') {
      pageRequests++
      if (holdPage) {
        holdPage = false
        return Promise.resolve(handler(...args)).then(page => new Promise(resolve => { releasePage = () => resolve(page) }))
      }
    }
    return handler(...args)
  })
  const queued = new Map([[71, []], [72, []]])
  let sends = 0
  let releaseAck, resumeLogin
  let holdLogin = false
  let readPackets = 0
  const receiptsOnWire = []
  await listen(55051, (socket, data) => {
    const plain = Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(key, iv, data, 0, data.length))
    const command = plain.readInt32BE(0)
    if (command === 3) {
      attempts++
      const [, account, hash] = plain.subarray(16).toString('utf16le').split('\0')
      const userKey = hash === createHash('sha256').update(password).digest('base64') ? accounts.get(account) : undefined
      const accept = () => socket.write(frame(3, int(userKey || 0), true))
      if (userKey && holdLogin) {
        holdLogin = false
        resumeLogin = accept
        active.set(account, socket)
        socket.on('close', () => { if (active.get(account) === socket) active.delete(account) })
        return
      }
      accept()
      if (userKey) {
        active.set(account, socket)
        socket.on('close', () => { if (active.get(account) === socket) active.delete(account) })
        incomingMemo(socket, userKey, `${account} 전용 쪽지`)
        for (const packet of queued.get(userKey).splice(0)) socket.write(packet)
      }
    } else if (command === 9) {
      assert.deepEqual([16,20,24,28,32].map(offset => plain.readInt32BE(offset)), [1,72,1,90,71])
      const id = 100 + sends++
      const timestamp = Buffer.alloc(8)
      timestamp.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000)))
      const delivery = frame(9, Buffer.concat([plain.subarray(16, -8), timestamp, int(id)]), true, plain.readInt32BE(8))
      queued.get(72).push(delivery, delivery)
      socket.write(frame(56, Buffer.concat([plain.subarray(-16, -12), int(id)]), true))
    } else if (command === 8) {
      const recipient = plain.readInt32BE(16)
      const sender = plain.readInt32BE(20)
      assert.equal(active.get(sender === 71 ? 'fixture-one' : 'fixture-two'), socket)
      assert.equal(recipient, sender === 71 ? 72 : 71)
      assert.equal(plain.readBigInt64LE(plain.length - 8), 0n)
      const id = 100 + sends++
      if (id === 105 || id === 106) {
        const ack = frame(56, Buffer.concat([plain.subarray(-16,-12), int(id)]), true)
        socket.end(id === 105 ? ack.subarray(0,5) : ack)
        return
      }
      if (id === 103 || id === 104) {
        const ack = frame(56, Buffer.concat([plain.subarray(-16,-12), int(id === 103 ? id : 0)]), true)
        if (id === 103) releaseAck = () => socket.write(ack)
        else socket.write(ack)
        return
      }
      if (id === 102) {
        const now = new Date()
        const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0,19)
          .replaceAll('-','/').replace('T',' ') + ' (' + '일월화수목금토'[now.getDay()] + ')'
        const receipt = Buffer.concat([int(sender), int(recipient), wide('fixture-two'), wide('계정 둘'),
          int(id), wide(String(plain.readInt32BE(plain.length - 16))), wide(localTime)])
        socket.write(frame(11, receipt, true))
        setTimeout(() => socket.write(frame(56, Buffer.concat([plain.subarray(-16,-12), int(id)]), true)), 250)
        return
      }
      // Preserve the actual outgoing body, routing and sender's local key.
      // The mock server replaces the delay with delivery time and a memo ID.
      const timestamp = Buffer.alloc(8)
      timestamp.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000)))
      const delivery = frame(8, Buffer.concat([plain.subarray(16, -8), timestamp, int(id)]), true, plain.readInt32BE(8))
      queued.get(recipient).push(delivery, delivery)
      socket.write(frame(56, Buffer.concat([plain.subarray(-16, -12), int(id)]), true))
    } else if (command === 11 && plain.readInt32BE(16) === 90) {
      readPackets++
      let offset = 24
      for (let i=0;i<2;i++) {
        while(offset < plain.length && plain.readUInt16LE(offset)) offset += 2
        offset += 2
      }
      receiptsOnWire.push([plain.readInt32BE(offset), plain.subarray(offset+4).toString('utf16le').split('\0')[0]])
    } else if (command === 11 && plain.readInt32BE(16) === 71) {
      assert.equal(plain.readInt32BE(20), 72)
      queued.get(71).push(frame(11, plain.subarray(16), true))
    }
  })
  await listen(55052, (socket, data) => {
    const command = data.readInt32BE(0)
    if (command === 3000) {
      const contact = (id, name) => Buffer.concat([int(id), wide(name), wide(name), Buffer.alloc(9)])
      const directory = Buffer.concat([Buffer.alloc(12), wide(''), Buffer.alloc(12), wide(''), Buffer.alloc(8),
        int(3), contact(71, '계정 하나'), contact(72, '계정 둘'), contact(90, '받는 사람'), int(0)])
      socket.write(frame(3002, directory, false))
    } else if (command === 3003) {
      socket.write(frame(3003, int(0), false))
    }
  })

  const win = await openRenderer()
  const run = code => win.webContents.executeJavaScript(code)
  const snapshot = () => run('window.coolcalendar.getSnapshot()')
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const clickText = (selector, label) => run(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`)
  const logoutFromMail = async () => {
    await click('.hub-mail-more')
    await waitFor(() => run("!!document.querySelector('#messenger-options:popover-open button')?.clientWidth"), 'open messenger menu')
    await clickText('#messenger-options button', '쿨메신저 로그아웃')
    await waitFor(() => run("!document.querySelector('#messenger-options:popover-open')"), 'close messenger menu')
  }
  const openSettingsTab = async label => {
    await click('.hub-profile-trigger')
    await clickText('#school-account-options button', '설정')
    await waitFor(() => run("!!document.querySelector('.settings-nav button')"), 'settings dialog')
    await clickText('.settings-nav button', label)
    await waitFor(() => run(`document.querySelector('.settings-nav [aria-selected="true"]')?.textContent === ${JSON.stringify(label)}`), `settings tab ${label}`)
  }
  const dialog = '.messenger-account-form'
  async function submit(account, secret, remember = false) {
    await waitFor(() => run(`!!document.querySelector('${dialog}')`), 'login dialog')
    await run(`(() => {
      const form = document.querySelector('${dialog}');
      const [host, account, password, checkbox] = form.querySelectorAll('input');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const [input, value] of [[host, '127.0.0.1'], [account, ${JSON.stringify(account)}], [password, ${JSON.stringify(secret)}]]) {
        setValue.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (checkbox.checked !== ${remember}) checkbox.click();
      if (!${remember} && form.querySelectorAll('input')[4].checked) form.querySelectorAll('input')[4].click();
    })()`)
    await click(`${dialog} button[type=submit]`)
  }
  const awaitAccount = (officeId) => waitFor(async () => {
    const state = await snapshot()
    return state.directory.connected && state.directory.account?.officeId === officeId && state.directory.contacts.length === 3 && state
  }, officeId)
  const awaitMail = (officeId) => waitFor(() => run(`Array.from(document.querySelectorAll('.message-row')).some(row => row.textContent.includes('${officeId} 전용 쪽지'))`), `${officeId} inbox`)
  const settingsPath = join(profile, 'messenger-account.json')

  await waitFor(() => run('!!document.querySelector("form.work-login")'), 'school login')
  const initial = await snapshot()
  assert.equal(initial.directory.accountActive, false)
  assert.equal(initial.directory.account, undefined)
  assert.equal(initial.config.dbPath, '')
  assert.equal(await run(`!!document.querySelector('${dialog}')`), false)
  await run(`(() => {
    const [url, user, password] = document.querySelectorAll('form.work-login input');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, value] of [[url, 'http://127.0.0.1:7443'], [user, 'school-user'], [password, 'school-password']]) {
      setValue.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.querySelector('form.work-login').requestSubmit();
  })()`)
  await waitFor(() => run(`document.querySelector('${dialog}')?.textContent.includes('나중에')`), 'initial messenger login after school login')
  assert.equal(await run(`document.querySelector('${dialog} input').value`), '10.45.67.2')
  assert.equal(await run(`document.querySelector('${dialog} input[type=checkbox]').checked`), true)
  await submit('fixture-one', password)
  const first = await awaitAccount('fixture-one')
  assert.equal(first.config.dbPath, existingUdb)
  assert.equal(pageRequests, 0, 'school home does not request the mailbox page')
  await waitFor(() => notices.length, 'new message notification while inbox is closed')
  assert.equal(notices.length, 1)
  assert.equal(notices[0].title, '교무.zip 새 쪽지')
  assert.equal(notices[0].body, '새 쪽지가 도착했습니다.')
  assert.equal(notices[0].silent, false)
  if (app.commandLine.hasSwitch('popup-only')) {
    const history = new Database(existingUdb)
    history.exec(`INSERT INTO tbl_send (MessageKey,MemoID,ReceiverKey,Title) VALUES
      (1,101,'|1|72|','접수 완료'), (2,102,'|1|72|','반복 발송'), (3,0,'|1|90|','미확인')`)
    history.close()
    await run("window.coolcalendar.saveConfig({mailWindowMode:'popup'}).then(()=>window.coolcalendar.refresh())")
    await clickText('.hub-navigation button','캘린더')
    await waitFor(()=>run("!!document.querySelector('.hub-calendar-slot:not([hidden])')"),'calendar')
    await click('.hub-mail-entry button')
    const popups = () => BrowserWindow.getAllWindows().filter(w => w.webContents.getURL() === 'about:blank')
    const box = await waitFor(()=>popups()[0],'popup mailbox')
    const inside = code => box.webContents.executeJavaScript(code)
    await waitFor(()=>inside("!!document.querySelector('.message-row.unread')"),'popup unread before opening')
    const count = (await snapshot()).messageCounts.unread
    notices[0].emit('click')
    const reader = await waitFor(()=>popups().find(w=>w!==box),'reading from live notification')
    await waitFor(()=>reader.webContents.executeJavaScript("document.body.innerText.includes('fixture-one 전용 쪽지')"),'exact notification target')
    await waitFor(async ()=>(await snapshot()).messageCounts.unread===count-1,'receipt')
    const read = "Array.from(document.querySelectorAll('.message-row:not(.unread)')).some(b=>b.textContent.includes('fixture-one 전용 쪽지'))"
    await waitFor(()=>inside(read),'popup read flag')
    assert.equal(await run("!!document.querySelector('.hub-calendar-slot:not([hidden])')"),true)
    await inside("document.querySelector('.mail-caption .full-inbox').click()")
    await waitFor(()=>run(read),'full mailbox read flag')
    await reader.webContents.executeJavaScript("document.querySelector('.mail-action-group .primary').click()")
    const composers = () => BrowserWindow.getAllWindows().filter(w=>w.isVisible() && w.webContents.getURL().includes('#/compose'))
    const reply = await waitFor(()=>composers()[0],'reply window')
    const toggleDirectory = () => inside("document.querySelector('.directory-trigger').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))")
    await waitFor(()=>inside("document.querySelector('.directory-trigger')?.getAttribute('aria-expanded')==='true'"),'directory starts expanded')
    const zoom = box.webContents.getZoomFactor()
    const extra = Math.round(416 * zoom)
    await waitFor(()=>inside(`document.querySelector('.mail-directory-track').clientWidth===416 && Math.abs(document.querySelector('.mail-inbox-main').clientWidth * ${zoom} - 500) <= 1`),'expanded directory alongside inbox')
    const original = box.getNormalBounds()
    await waitFor(()=>inside("document.querySelectorAll('.org-person input:enabled').length===2"),'directory contacts')
    assert.equal(await inside("document.querySelector('.org-recipients').getClientRects().length"),0)
    assert.equal(await inside("document.querySelector('.directory-trigger').getClientRects().length"),0)
    assert.equal(await inside("document.querySelector('.mail-directory-close').getClientRects().length"),1)
    assert.equal(await inside("!!document.querySelector('.mail-directory .org-heading')"),false)
    assert.equal(await inside("document.querySelector('.org-search').getBoundingClientRect().left === document.querySelector('.recipient-views button').getBoundingClientRect().left"),true)
    assert.equal(await inside("document.querySelector('.org-search').getBoundingClientRect().top === document.querySelector('.search-box').getBoundingClientRect().top"),true)
    console.log('Inbox list starts at',await inside("Math.round(document.querySelector('.message-list').getBoundingClientRect().top * devicePixelRatio)"),'px')
    if (app.commandLine.hasSwitch('capture')) {
      writeFileSync(join(profile,'org-opening.png'),(await box.webContents.capturePage()).toPNG())
    }
    await waitFor(()=>inside("!!document.querySelector('.mail-inbox-layout[data-expanded=true]:not([data-resizing])')"),'directory open')
    const inReply = code => reply.webContents.executeJavaScript(code)
    const view = tab => `document.querySelector('.recipient-views [data-view="${tab}"]').click()`
    const search = (selector, text) => `(() => {
      const el = document.querySelector('${selector} input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, '${text}')
      el.dispatchEvent(new Event('input',{bubbles:true}))
    })()`
    await inside(view('recent'))
    await waitFor(()=>inside("document.querySelector('.org-identity b')?.textContent==='계정 둘'"),'only confirmed recipients')
    assert.equal(await inside("document.querySelectorAll('.org-person').length"),1)
    await inside("document.querySelector('.recipient-star').click()")
    await waitFor(()=>inside("!!document.querySelector('.recipient-star[aria-pressed=true]')"),'favorite saved')
    assert.equal(await inside("document.querySelectorAll('.org-person input:checked').length"),0)
    await waitFor(()=>inReply("!!document.querySelector('.recipient-views')"),'reply has recipient filters')
    await inReply("document.querySelector('.compose-people-toggle[aria-expanded=false]')?.click()")
    await inReply(view('favorites'))
    await waitFor(()=>inReply("document.querySelector('.compose-contact b')?.textContent==='계정 둘'"),'favorite synced to reply')
    await inReply(search('.directory-search','ㄱㅈ'))
    await waitFor(()=>inReply("document.querySelectorAll('.compose-contact').length===1"),'initials in composer')
    if (app.commandLine.hasSwitch('capture')) {
      await new Promise(resolve=>setTimeout(resolve,250))
      writeFileSync(join(profile,'favorites.png'),(await reply.webContents.capturePage()).toPNG())
    }
    await inReply("document.querySelector('.recipient-star').click()")
    await waitFor(()=>inside("!!document.querySelector('.recipient-star[aria-pressed=false]')"),'unstar synced to popup')
    await inside(view('all'))
    await inside(search('.org-search','ㅂㄴ'))
    await waitFor(()=>inside("document.querySelectorAll('.org-person').length===1 && document.querySelector('.org-identity b')?.textContent==='받는 사람'"),'initials in popup')
    await inside("document.querySelector('.recipient-star').click()")
    await waitFor(()=>inside("!!document.querySelector('.recipient-star[aria-pressed=true]')"),'new favorite')
    await inside(search('.org-search',''))
    await waitFor(()=>inside("document.querySelectorAll('.org-person input:enabled').length===2"),'cleared search')
    await inside("document.querySelectorAll('.org-person input:enabled').forEach(input=>input.click())")
    await waitFor(()=>inside("!!document.querySelector('.org-write:enabled')"),'directory recipients')
    assert.equal(await inside("document.querySelector('.org-write').getClientRects().length"),1)
    assert.equal(await inside("document.querySelector('.org-write').textContent"),'2명에게 쓰기')
    await inside(view('favorites'))
    await waitFor(()=>inside("document.querySelectorAll('.org-person input:checked').length===1"),'filtered selection')
    assert.equal(await inside("document.querySelector('.org-recipients h2 small').textContent"), '2명')
    await inside(view('all'))
    if (app.commandLine.hasSwitch('capture')) {
      await new Promise(resolve=>setTimeout(resolve,450))
      writeFileSync(join(profile,'org.png'),(await box.webContents.capturePage()).toPNG())
      console.log('Directory capture',profile)
    }
    await inside("document.querySelector('.mail-directory-close').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}))")
    await waitFor(()=>inside("!!document.querySelector('.mail-inbox-layout[data-expanded=false]:not([data-resizing])')"),'directory closed')
    assert.equal(box.getNormalBounds().width, original.width-extra)
    await click('.hub-mail-entry button')
    await waitFor(()=>box.isFocused(),'refocus existing popup')
    assert.equal(await inside("document.querySelector('.directory-trigger').getAttribute('aria-expanded')"),'false')
    await toggleDirectory()
    await waitFor(()=>inside("!!document.querySelector('.mail-inbox-layout[data-expanded=true]:not([data-resizing])')"),'directory reopened')
    assert.deepEqual(box.getNormalBounds(), original)
    assert.equal(await inside("document.querySelectorAll('.org-person input:checked').length"),2)
    await inside("document.querySelector('.org-write').click()")
    const compose = await waitFor(()=>composers().find(w=>w!==reply),'compose from directory')
    await waitFor(()=>compose.webContents.executeJavaScript("document.querySelectorAll('.compose-recipient-chips button').length===2"),'both recipients prefilled')
    assert.deepEqual(await compose.webContents.executeJavaScript("Array.from(document.querySelectorAll('.compose-recipient-chips button'),b=>b.textContent).sort()"),['계정 둘','받는 사람'])
    box.close()
    await waitFor(()=>box.isDestroyed(),'inbox closed while expanded')
    await click('.hub-mail-entry button')
    const reopened = await waitFor(()=>popups().find(w=>w!==box && w!==reader),'open a new inbox')
    await waitFor(()=>reopened.webContents.executeJavaScript("document.querySelector('.directory-trigger')?.getAttribute('aria-expanded')==='true' && document.querySelector('.mail-directory-track').clientWidth===416"),'new inbox expanded')
    assert.equal(reopened.getNormalBounds().width, original.width, 'saved bounds exclude the directory width')
    await logoutFromMail()
    await waitFor(()=>!popups().length,'account isolation after logout')
    assert.equal((await snapshot()).directory.shortcuts, undefined)
    console.log('PASS: confirmed recipients, initials, selection retention and two-way favorite sync')
    console.log('PASS: notification reader, read synchronization, preserved calendar, reply, directory recipients and logout')
    return
  }
  notices[0].emit('click')
  await awaitMail('fixture-one')
  assert.equal(await run("document.querySelector('.message-list').textContent.includes('젠투에서 보관한 쪽지')"), true)
  assert.ok(pageRequests > 0)
  assert.equal(await run("document.querySelector('#messenger-options p')?.textContent"), 'fixture-one')
  assert.equal(await run("document.querySelector('.hub-sidebar-bottom').textContent.includes('쿨메신저')"), false)
  assert.equal(await run("document.querySelector('#school-account-options').textContent.includes('쿨메신저')"), false)
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).encryptedPassword, undefined)
  const send = `window.coolcalendar.sendMessage({ clientSendId: 'fixture-send-01', recipientKeys: [72], ccKeys: [90], title: '왕복 테스트', body: "희망교실 '테스트' 1번", attachmentIds: [] })`
  const results = await Promise.all([run(send), run(send)])
  assert.deepEqual(results.map(result => result.memoId), [100, 100])
  assert.equal(sends, 1)
  assert.equal(results[0].recipientCount, 2)
  await waitFor(async () => (await snapshot()).messages.some(m => m.direction === 'send' && m.memoId === 100 && m.receipts[0]?.received === false), 'server ACK alone is not a read receipt')
  const lastCheck = async () => (await snapshot()).directory.delivery?.checkedAt
  assert.equal(await lastCheck(), undefined, 'login, receiving and sending do not request a full audit')
  const report = () => run('window.coolcalendar.checkDelivery()')
  const firstReport = await report()
  assert.equal(firstReport.managed, false)
  assert.ok(firstReport.discrepancies.some(row => row.side === 'local' && row.memoId === 79))
  assert.deepEqual(firstReport.events.filter(e => e.memoId === 100).map(e => e.stage).reverse(), ['accepted','sent'])
  assert.ok(!JSON.stringify(firstReport).includes('희망교실'))
  assert.equal(await run("!!document.querySelector('.message-panel .delivery-check')"), false, 'no diagnostic action in inbox')
  await openSettingsTab('일반')
  assert.equal(await run("document.querySelector('.settings-pane > h3:last-of-type')?.textContent"), '문제 해결')
  assert.equal(await run("document.querySelector('.settings-pane .delivery-check')?.textContent"), '진단 실행')
  assert.equal(await lastCheck(), firstReport.checkedAt, 'opening general settings does not run a full audit')
  await run("document.querySelector('.settings-pane .delivery-check').focus()")
  await click('.settings-pane .delivery-check')
  await waitFor(() => run("document.querySelector('.delivery-report')?.textContent.includes('보낸 쪽지함 반영')"), 'delivery history visible in dev')
  assert.equal(await run("document.querySelector('.delivery-report').textContent.includes('마지막 검사')"), true)
  assert.equal(await run("document.querySelector('.delivery-report').textContent.includes('자동 검사')"), false)
  const openedAt = await lastCheck()
  assert.ok(openedAt > firstReport.checkedAt)
  await clickText('.modal-head button', '다시 검사')
  await waitFor(async () => (await lastCheck()) > openedAt, 'manual recheck advances the timestamp')
  await waitFor(() => run("!document.querySelector('.delivery-check').disabled"), 'manual recheck completed')
  await click('.delivery-report summary')
  assert.equal(await run("document.querySelector('.delivery-diffs').textContent.includes('#79')"), true)
  await click('.modal:has(.delivery-report) .modal-head [aria-label="닫기"]')
  await waitFor(() => run("!document.querySelector('.delivery-report') && document.activeElement.matches('.settings-pane .delivery-check')"), 'return focus to diagnostics in general settings')
  await click('.settings-actions .secondary')
  const inbox = () => run("window.coolcalendar.getMessagePage({ readFilter: 'inbox', messageFilter: 'all', query: '', limit: 30 })")
  const before = await inbox()
  const legacy = before.messages.find(m => m.memoId === 79)
  assert.ok(legacy && legacy.key === 7 && !legacy.unread && legacy.body === '보존된 본문')
  assert.equal(await run("document.querySelector('.message-list').textContent.includes('이전에 읽은 쪽지')"), true)
  const noticeCount = notices.length
  const native = new Database(existingUdb)
  try {
    const official = native.prepare('INSERT INTO tbl_recv (MemoID, SenderKey, IsUnRead, Title) VALUES (?, ?, 54, ?)')
    official.run(79, '90', '이전에 읽은 쪽지')
    const copies = (await inbox()).messages.filter(m => m.memoId === 79)
    assert.equal(copies.length, 1)
    assert.ok(copies[0].key === legacy.key && copies[0].inOfficialInbox && !copies[0].unread)
    assert.equal(native.prepare('SELECT IsUnRead FROM tbl_recv WHERE MemoID = 79').pluck().get(), 0)
    assert.ok(!(await report()).discrepancies.some(row => row.memoId === 79))
    holdPage = true
    await click('.message-panel .refresh-button')
    await waitFor(() => releasePage, 'inbox query held before delivery')
    incomingMemo(active.get('fixture-one'), 71, '교무ZIP 먼저 수신', false, 81)
    const firstCopy = await waitFor(async () => (await inbox()).messages.find(m => m.memoId === 81), 'packet before native insert')
    assert.equal(native.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID = 81').pluck().get(), 0)
    await waitFor(() => notices.length === noticeCount + 1, 'alert on packet delivery')
    await new Promise(resolve => setTimeout(resolve, 150))
    releasePage()
    await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('교무ZIP 먼저 수신')"), 'arrival during stale inbox query')
    official.run(81, '1|90|', '교무ZIP 먼저 수신')
    official.run(82, '|1|90|', '젠투 먼저 수신')
    await waitFor(() => notices.length === noticeCount + 2, 'alert on official inbox delivery')
    incomingMemo(active.get('fixture-one'), 71, '젠투 먼저 수신', false, 82)
    const synced = await waitFor(async () => {
      const page = await inbox()
      return page.messages.filter(m => [81,82].includes(m.memoId) && m.inOfficialInbox).length === 2 && page
    }, 'both clients share logical messages')
    assert.equal(synced.counts.unread, before.counts.unread + 2)
    assert.equal(synced.messages.find(m => m.memoId === 81).key, firstCopy.key)
    assert.equal(native.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID IN (81,82)').pluck().get(), 2)
    await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('젠투 먼저 수신')"), 'native delivery in dev inbox')
    assert.equal(await run("Array.from(document.querySelectorAll('.message-row')).filter(r => r.textContent.includes('교무ZIP 먼저 수신')).length"), 1)
    assert.equal(notices.length, noticeCount + 2, 'one desktop alert per logical message')
  } finally { native.close() }
  await openSettingsTab('알림')
  await click('.notice-options summary')
  await waitFor(() => run("!!document.querySelector('.settings-pane [role=switch]')"), 'notification settings')
  await run("const mode=document.querySelector('select[aria-label=\"알림 표시 방식\"]'); mode.value='custom'; mode.dispatchEvent(new Event('change',{bubbles:true}))")
  await run("document.querySelector('.notice-colors [aria-label=하늘색]').click()")
  await run("for (const label of ['알림 소리', '내용 미리보기']) [...document.querySelectorAll('.settings-pane .toggle-row')].find(row => row.querySelector('b').textContent === label).querySelector('button').click()")
  await click('.settings-actions .primary')
  await waitFor(async () => { const { config } = await snapshot(); return config.notificationPreview && !config.notificationSound }, 'saved preferences')
  incomingMemo(active.get('fixture-one'), 71, '단체 수신 검증', true)
  const groupDelivery = await waitFor(async () => (await inbox()).messages.find(m => m.memoId === 43), 'private group delivery')
  assert.deepEqual(groupDelivery.recipients.map(r => r.memberKey), [71, 72])
  assert.deepEqual(groupDelivery.ccRecipients.map(r => r.memberKey), [91])
  const popup = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.isVisible() && w.webContents.getURL().endsWith('/notification.html')), 'custom group memo popup')
  assert.equal(await popup.webContents.executeJavaScript("document.querySelector('.cc-notice-card p').textContent"), '단체 수신 검증')
  assert.equal(await popup.webContents.executeJavaScript("getComputedStyle(document.querySelector('.cc-notice-card')).backgroundColor"), 'rgb(220, 234, 250)')
  await popup.webContents.executeJavaScript("document.querySelector('.cc-notice-dismiss').click()")

  const groupKeys = [...Array.from({ length: 115 }, (_, i) => 1000 + i), 71]
  const group = {
    orgKey: 1, msgIdentity: 44, senderIdentity: 90, senderId: 'fixture-colleague', senderName: '보낸 선생님',
    title: '116명에게 보낸 쪽지', message: '<p>전체 교직원 안내입니다.</p>', recipientType: 0, isRead: 54,
    sendDate: '2026/12/02 08:30:00', recipient: { re: groupKeys.map(k => ({ k })), cc: [{ k: 91 }] },
    fileSessionId: 'fixture-session', filePath: [{ name: '안내.pdf', size: 128 }, { name: '자료.txt', size: 64 }],
    linkURL: 'https://example.com/notice'
  }
  const live = frame(8, Buffer.from(JSON.stringify(group) + '\0'), true)
  const client = active.get('fixture-one')
  client.write(frame(8, Buffer.from('{invalid memo'.padEnd(40)), true))
  const warning = await waitFor(async () => {
    const { directory } = await snapshot()
    return directory.incomingMemoError && directory
  }, 'memo warning published')
  assert.equal(warning.connected, true)
  assert.equal(warning.error, '')
  await clickText('.hub-navigation > button', '조직도')
  await waitFor(() => run("!!document.querySelector('.directory-page')"), 'directory page')
  assert.equal(await run("!!document.querySelector('.directory-page .directory-alert')"), false)
  await clickText('#hub-mail-navigation button', '받은 쪽지')
  await waitFor(() => run("document.querySelector('.message-panel [role=status]')?.textContent.includes('형식')"), 'memo warning in inbox')
  client.write(live.subarray(0, 73))
  await new Promise(resolve => setTimeout(resolve, 20))
  client.write(live.subarray(73))
  const delivered = await waitFor(async () => (await inbox()).messages.find(message => message.memoId === 44), 'JSON group delivery')
  assert.deepEqual(delivered.recipients.map(person => person.memberKey), groupKeys)
  assert.deepEqual(delivered.ccRecipients.map(person => person.memberKey), [91])
  assert.deepEqual(delivered.attachments.map(({ name, size }) => [name, size]), [['안내.pdf', 128], ['자료.txt', 64]])
  assert.equal(delivered.linkUrl, group.linkURL)
  assert.equal(delivered.body, '전체 교직원 안내입니다.')
  assert.equal(delivered.unread, true)
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('116명에게 보낸 쪽지')"), 'group memo visible in inbox')
  const groupPopup = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.isVisible() && w.webContents.getURL().endsWith('/notification.html')), 'JSON group memo popup')
  assert.equal(await groupPopup.webContents.executeJavaScript("document.querySelector('.cc-notice-card p').textContent"), group.title)
  await groupPopup.webContents.executeJavaScript("document.querySelector('.cc-notice-dismiss').click()")

  const pending = { ...group, msgIdentity: 45, title: '대기 중이던 단체 쪽지',
    recipient: { re: [...group.recipient.re.slice(0, -1), { k: 72 }], cc: [{ k: 71 }] } }
  const foreign = { ...pending, msgIdentity: 46, recipient: { re: [{ k: 72 }] } }
  const synced = { ...group, msgIdentity: 47, title: '읽은 단체 쪽지', isRead: 0 }
  client.write(frame(10, deflateSync(Buffer.from(JSON.stringify({ msg: [foreign, {}, pending, group], endList: true }))), true))
  client.write(frame(62, deflateSync(Buffer.from(JSON.stringify([synced]))), true))
  const downloaded = await waitFor(async () => {
    const { messages } = await inbox()
    return messages.some(message => message.memoId === 45) && messages.some(message => message.memoId === 47) && messages
  }, 'compressed memo downloads')
  assert.equal(downloaded.filter(message => message.memoId === 44).length, 1)
  assert.equal(downloaded.some(message => message.memoId === 46), false)
  assert.equal(downloaded.find(message => message.memoId === 47).unread, false)
  const wideQueue = JSON.stringify({ msg: [{ ...pending, msgIdentity: 50, title: '유니코드 대기 쪽지' }, foreign] })
  client.write(frame(10, deflateSync(Buffer.from('\uFEFF' + wideQueue + '\0', 'utf16le')), true))
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('유니코드 대기 쪽지')"), 'UTF-16 queued memo in inbox')
  assert.equal((await inbox()).messages.some(message => message.memoId === 46), false)

  const jsonGroupMemo = { ...pending, msgIdentity: 48, title: '참조로 받은 실시간 단체 쪽지' }
  const groupPayload = Buffer.from(JSON.stringify(jsonGroupMemo) + '\0')
  client.write(frame(9, groupPayload, true))
  client.write(frame(9, deflateSync(groupPayload), true))
  client.write(frame(9, Buffer.from(JSON.stringify(foreign)), true))
  const ccDelivery = await waitFor(async () => (await inbox()).messages.find(message => message.memoId === 48), 'live JSON group command')
  assert.deepEqual(ccDelivery.ccRecipients.map(person => person.memberKey), [71])
  assert.equal(ccDelivery.body, delivered.body)
  assert.deepEqual(ccDelivery.attachments, delivered.attachments)
  const compressedLive = { ...jsonGroupMemo, msgIdentity: 49, title: '압축된 실시간 단체 쪽지' }
  client.write(frame(9, deflateSync(Buffer.from(JSON.stringify(compressedLive))), true))
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('압축된 실시간 단체 쪽지')"), 'compressed live group visible in inbox')
  const receivedGroup = (await inbox()).messages
  assert.equal(receivedGroup.filter(message => message.memoId === 48).length, 1)
  assert.equal(receivedGroup.some(message => message.memoId === 46), false)
  const beforeIdle = await lastCheck()
  assert.ok(beforeIdle)
  const now = Date.now
  try {
    // Span the former minute boundary while the five-second retry loop runs.
    Date.now = () => now() + 65_000
    await new Promise(resolve => setTimeout(resolve, 6000))
    assert.equal(await lastCheck(), beforeIdle, 'idle replay must not schedule a full audit')
    Date.now = () => now() + 160_000
    await waitFor(() => active.get('fixture-one') !== client, 'silent server connection closed')
  } finally { Date.now = now }
  await waitFor(() => active.get('fixture-one'), 'automatic reconnect')
  const delayed = { ...group, msgIdentity: '51', senderIdentity: '90', isRead: '54',
    title: '재연결 후 받은 쪽지', recipient: { re: [{ k: '71' }] } }
  active.get('fixture-one').write(frame(62, deflateSync(Buffer.from(JSON.stringify({ msg: [delayed, delayed, foreign] }))), true))
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('재연결 후 받은 쪽지')"), 'queued delivery after reconnect')
  const recovered = (await inbox()).messages
  assert.equal(recovered.filter(m => m.memoId === 51 && m.unread).length, 1)
  assert.equal(recovered.some(m => m.memoId === 46), false)
  await run("[...document.querySelectorAll('.message-row')].find(row => row.textContent.includes('재연결 후 받은 쪽지')).click()")
  await waitFor(async () => (await inbox()).messages.some(m => m.memoId === 51 && m.inOfficialInbox === true), 'native inbox mirror')
  await waitFor(async () => (await inbox()).messages.some(m => m.memoId === 51 && !m.unread), 'read persisted before logout')
  assert.equal(await lastCheck(), beforeIdle, 'reconnect and delayed mirror do not request a full audit')
  console.log('PASS: manual diagnostics and recheck, no full audit on startup, idle replay, delivery or reconnect')

  const incomplete = id => ({ ...group, msgIdentity:id, isRead:undefined, sendDate:undefined,
    title:'회신 번호 대기 '+id, message:'<p>앞부분</p>', fileSessionId:'', filePath:[] })
  const complete = (id,isRead) => ({...incomplete(id), isRead, sendDate:'2026/12/01 07:41:22', message:'<p>완전한 시험 본문</p>'})
  const inject = rows => active.get('fixture-one').write(frame(62,deflateSync(Buffer.from(JSON.stringify({msg:rows}))),true))
  const deferredRows = async () => (await inbox()).messages.filter(m=>m.memoId>=740 && m.memoId<745)
  const delayedReplies = () => receiptsOnWire.filter(([id])=>id>=740 && id<745).sort((a,b)=>a[0]-b[0])
  inject([740,741,742,743,744].map(incomplete))
  await waitFor(async () => (await deferredRows()).filter(m=>m.unread).length===5, 'unknowns are visible, not presumed read')
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('회신 번호 대기 740')"), 'incomplete item shown')
  await run("[...document.querySelectorAll('.message-row')].find(row=>row.textContent.includes('회신 번호 대기 740')).click()")
  for (const item of (await deferredRows()).filter(m=>[741,742,743].includes(m.memoId))) {
    await run('Promise.all(Array.from({length:12},()=>window.coolcalendar.markMessageRead('+item.key+')))')
  }
  await waitFor(async () => (await deferredRows()).filter(m=>!m.unread).length===4, 'opened before token, locally read')
  assert.deepEqual(delayedReplies(),[])
  inject([complete(740,411),complete(740,411),complete(741,0),incomplete(740),complete(744,415)])
  await waitFor(() => delayedReplies().length>=1, 'first deferred read reaches sender')
  assert.deepEqual(delayedReplies(),[[740,'411']])
  assert.deepEqual((await deferredRows()).filter(m=>m.unread).map(m=>m.memoId),[744])
  console.log('PASS: open before token, valid late token, explicit zero, unread sibling and duplicate replay')

  const favoriteScope = JSON.stringify(first.directory.shortcuts.scope)
  await run(`window.coolcalendar.setRecipientFavorite(${favoriteScope},90,true)`)
  assert.deepEqual((await snapshot()).directory.shortcuts.favoriteKeys,[90])

  await logoutFromMail()
  await waitFor(async () => !(await snapshot()).directory.accountActive, 'logged out from mail menu')
  assert.equal(await run(`!!document.querySelector('${dialog}')`), false, 'no initial prompt twice in a school session')
  await openSettingsTab('일반')
  assert.equal(await run("!!document.querySelector('.delivery-check')"), false, 'no account diagnostics after logout')
  await click('.settings-actions .secondary')
  await click('.hub-mail-more')
  await clickText('#messenger-options button', '쿨메신저 로그인')
  await submit('fixture-two', 'wrong-password', true)
  await waitFor(() => run(`document.querySelector('${dialog} [role=alert]')?.textContent.includes('로그인이 거부')`), 'rejected password')
  assert.equal((await snapshot()).config.dbPath, '')
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).encryptedPassword, undefined)
  await submit('fixture-two', password, true)
  const second = await awaitAccount('fixture-two')
  assert.deepEqual(second.directory.shortcuts.favoriteKeys,[])
  assert.deepEqual(second.directory.shortcuts.recentKeys,[])
  await assert.rejects(run(`window.coolcalendar.setRecipientFavorite(${favoriteScope},90,true)`), /계정/)
  await assert.rejects(run(`window.coolcalendar.sentCopies(${JSON.stringify(first.config.messageStateDbId)}, {action:'list'})`), /계정/)
  assert.deepEqual((await run(`window.coolcalendar.sentCopies(${JSON.stringify(second.config.messageStateDbId)}, {action:'list'})`)).items,[])
  await awaitMail('fixture-two')
  assert.notEqual(second.config.dbPath, first.config.dbPath)
  assert.equal(second.config.dbPath.endsWith('mail.udb'), true)
  const secondReport = await report()
  assert.equal(secondReport.managed, true)
  assert.ok(!secondReport.events.some(e => e.stage === 'accepted' && e.memoId === 100))
  assert.equal(await run("document.body.textContent.includes('fixture-one 전용 쪽지')"), false)
  const deliveredToSecond = (await inbox()).messages.filter(m => m.memoId === 100)
  assert.equal(deliveredToSecond.length, 1)
  assert.equal(deliveredToSecond[0].body.trim(), "희망교실 '테스트' 1번")
  const received = await run(`window.coolcalendar.getMessageContent(${deliveredToSecond[0].key}, 'recv')`)
  assert.ok(received.html.includes("희망교실 '테스트' 1번"), 'plain sends keep literal apostrophes in the HTML delivered to the recipient')
  assert.equal(deliveredToSecond[0].senderKey, 71)
  assert.deepEqual(deliveredToSecond[0].ccRecipients?.map(r => r.memberKey), [90])
  assert.equal(deliveredToSecond[0].unread, true)
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('왕복 테스트')"), 'first message visible on second account')
  await run("[...document.querySelectorAll('.message-row')].find(row => row.textContent.includes('왕복 테스트')).click()")
  await waitFor(async () => (await inbox()).messages.some(m => m.memoId === 100 && !m.unread), 'second account opened the message')
  assert.equal(queued.get(71).length, 1)
  const reply = await run(`window.coolcalendar.sendMessage({ clientSendId: 'fixture-reply-01', recipientKeys: [71], title: '왕복 답장', body: '테스트 1번 확인했습니다.', attachmentIds: [] })`)
  assert.equal(reply.memoId, 101)
  const locked = new Database(second.config.dbPath)
  try {
    locked.exec('BEGIN IMMEDIATE')
    incomingMemo(active.get('fixture-two'), 72, '잠금 해제 후 저장', false, 102)
    await new Promise(resolve => setTimeout(resolve, 5500))
    locked.exec('ROLLBACK')
  } finally { locked.close() }
  await waitFor(async () => (await inbox()).messages.filter(m => m.memoId === 102).length === 1, 'retry local save after database lock')
  await click('.read-filter button[value="unread"]')
  await waitFor(() => run("document.querySelectorAll('.message-list .message-row.unread').length === 2"), 'login memo and lock recovery memo unread')
  const externalReader = new Database(second.config.dbPath)
  try {
    const read = externalReader.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE MemoID=? AND IsUnRead>0')
    assert.equal(read.run(42).changes, 1)
    await waitFor(() => run("document.querySelector('.message-list .message-row.unread')?.textContent.includes('잠금 해제 후 저장') && document.querySelectorAll('.message-list .message-row').length === 1"), 'last unread visible')
    assert.equal(read.run(102).changes, 1)
  } finally { externalReader.close() }
  await waitFor(() => run("document.querySelector('.message-empty')?.textContent.includes('안 읽은 쪽지가 없습니다')"), 'last unread removed by external reader')
  await clickText('.message-empty button', '받은 쪽지 전체 보기')
  await waitFor(() => run("document.querySelector('.message-list .message-row:not(.unread)')?.textContent.includes('잠금 해제 후 저장')"), 'read memo still visible in all messages')
  console.log('PASS: last external read clears unread view and returns to populated inbox')
  {
    const lock = new Database(second.config.dbPath)
    try {
      lock.exec('BEGIN IMMEDIATE')
      incomingMemo(active.get('fixture-two'), 72, '긴 잠금 중 수신', false, 103)
      await new Promise(resolve => setTimeout(resolve, 15000))
    } finally { lock.close() }
    await waitFor(async () => (await inbox()).messages.some(m => m.memoId === 103), 'incoming memo visible after a 15-second mailbox lock')
    console.log('PASS: inbound message survived a 15-second mailbox lock')
    // Exercise the production worker independently of network retransmission.
    // Discard the first worker with two local writes pending, then use a new one.
    const { Worker } = require('node:worker_threads')
    const recoveryPath = join(profile, 'restart-lock-check.udb')
    const source = new Database(second.config.dbPath, { readonly: true })
    try { await source.backup(recoveryPath) } finally { source.close() }
    const recoveryDb = new Database(recoveryPath)
    let worker
    function startWorker() {
      worker = new Worker(join(__dirname, '../out/main/messenger-db-worker.js'), { workerData: { durable: true } })
    }
    function request(operation, ...args) {
      return new Promise((resolve, reject) => {
        const current = worker
        const finish = (error, result) => {
          clearTimeout(timer)
          current.off('message', onMessage)
          current.off('error', onError)
          current.off('exit', onExit)
          if (error) reject(error)
          else resolve(result)
        }
        const onMessage = response => finish(response.error && new Error(response.error), response.result)
        const onError = error => finish(error)
        const onExit = code => finish(new Error(`DB worker exited before ${operation} completed (${code})`))
        const timer = setTimeout(() => finish(new Error(`DB worker timeout: ${operation}`)), 30000)
        current.once('message', onMessage)
        current.once('error', onError)
        current.once('exit', onExit)
        worker.postMessage({ id: 1, operation, args: [recoveryPath, ...args] })
      })
    }
    try {
      startWorker()
      recoveryDb.prepare("INSERT INTO tbl_send(MessageKey,MemoID,ReceiverKey) VALUES(9000,0,'|1|71|')").run()
      await request('saveOutgoingReceipt', {memoId:9001, memberKey:71, memberId:'fixture-one', memberName:'QA', receivedAt:'2026/12/11 10:00:01'})
      recoveryDb.exec('BEGIN IMMEDIATE')
      const memo = {recipientKeys:[72],ccKeys:[],memoId:9033,senderKey:71,senderId:'fixture-one',senderName:'QA',
        title:'restart-lock-test',text:'restart-lock-test',richBody:'restart-lock-test',receivedAt:'2026/12/11 10:00:00',unread:4,filePath:'',fileSessionId:''}
      await request('saveIncomingMemos', [memo, memo], true)
      await request('setOutgoingMemoId', 9000, 9001)
      await worker.terminate()
      recoveryDb.exec('ROLLBACK')
      startWorker()
      await waitFor(async () => {
        await request('replayDelivery')
        const sent = recoveryDb.prepare('SELECT MemoID,AnswerBack FROM tbl_send WHERE MessageKey=9000').get()
        return sent.MemoID === 9001 && sent.AnswerBack?.includes('|71|')
      }, 'durable send ACK and early receipt after worker restart')
      await request('replayDelivery')
      assert.equal(recoveryDb.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID=9033').pluck().get(), 1)
      assert.equal(recoveryDb.prepare('SELECT COUNT(*) FROM tbl_send WHERE MemoID=9001').pluck().get(), 1)
      console.log('PASS: worker restart replayed inbound, send ACK and early receipt once without any network socket')

      // Queue close immediately after the packet, without awaiting the save.
      // No idle timer runs here. Even the last partial batch must be mirrored.
      const batch = Array.from({length:129}, (_,i)=>({...memo, memoId:10000+i}))
      const exit = new Promise((resolve,reject) => {
        worker.once('exit', resolve)
        worker.once('error', reject)
      })
      const posted = request('saveIncomingMemos', [...batch, ...batch].reverse(), false)
      worker.postMessage({operation:'close'})
      assert.equal(await posted, true)
      assert.equal(await exit, 0)
      const written = recoveryDb.prepare('SELECT count(*) AS n, count(DISTINCT MemoID) AS uniqueIds FROM tbl_recv WHERE MemoID>=10000').get()
      assert.deepEqual(written, {n:129, uniqueIds:129})
      console.log('PASS: close queued directly behind 258 arrivals, 129 native copies without another login')
    } finally { await worker?.terminate(); recoveryDb.close() }
  }
  const saved = readFileSync(settingsPath, 'utf8')
  assert.equal(saved.includes(password), false)
  assert.equal(safeStorage.decryptString(Buffer.from(JSON.parse(saved).encryptedPassword, 'base64')), password)

  // Close the active session before checking the remembered login in a new process.
  await logoutFromMail()
  await waitFor(() => active.size === 0, 'remembered session closed for restart test')
  await verifyRestart(saved, 'fixture-two')

  await waitFor(async () => !(await snapshot()).directory.accountActive && active.size === 0, 'logout completes and closes both sessions')
  assert.equal(await run('document.querySelectorAll(".message-row").length'), 0)
  const loggedOut = readFileSync(settingsPath, 'utf8')
  assert.equal(JSON.parse(loggedOut).encryptedPassword, JSON.parse(saved).encryptedPassword)
  assert.equal(JSON.parse(loggedOut).autoLogin, false)
  const logoutAttempts = attempts
  await verifyRestart(loggedOut, '')
  await new Promise(resolve => setTimeout(resolve, 2800))
  assert.equal(attempts, logoutAttempts)

  await clickText('.work-empty button', '쿨메신저 로그인')
  await waitFor(() => run(`document.querySelector('${dialog} input[type=password]')?.placeholder === '저장된 비밀번호 사용'`), 'saved password available')
  await click(`${dialog} button[type=submit]`)
  await awaitAccount('fixture-two')
  await logoutFromMail()
  await waitFor(async () => !(await snapshot()).directory.accountActive, 'logout after password reuse')
  await clickText('.work-empty button', '쿨메신저 로그인')
  await submit('fixture-one', password)
  assert.equal((await awaitAccount('fixture-one')).config.dbPath, first.config.dbPath)
  assert.deepEqual((await snapshot()).directory.shortcuts.favoriteKeys,[90])
  await waitFor(async () => (await snapshot()).directory.shortcuts.recentKeys.includes(72), 'confirmed recipient history after login')
  console.log('PASS: account-specific favorites, stale favorite command rejected and recent recipients restored')
  await awaitMail('fixture-one')
  // A cached inbox row can render before the new session's queued delivery.
  // The fixture relays the read receipt immediately before this new reply.
  await waitFor(async () => (await inbox()).messages.some(item => item.memoId === 101), 'queued reply persisted on reconnect')
  const sentPage = await run(`window.coolcalendar.getMessagePage({ readFilter: 'sent', messageFilter: 'all', query: '', limit: 20 })`)
  assert.equal(sentPage.messages[0].memoId, 100)
  assert.deepEqual(sentPage.messages[0].receipts.map(r => [r.memberKey, !!r.cc]), [[72,false],[90,true]])
  assert.equal(sentPage.messages[0].receipts[0].received, true)
  assert.match(sentPage.messages[0].receipts[0].receivedAt, /\([일월화수목금토]\)$/)
  const replies = (await inbox()).messages.filter(m => m.memoId === 101)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].senderKey, 72)
  assert.equal(replies[0].body.trim(), '테스트 1번 확인했습니다.')
  await waitFor(() => run("document.querySelector('.message-list')?.textContent.includes('왕복 답장')"), 'reply visible on first account')
  assert.equal(sends, 2)
  console.log('PASS: two-way payload relay, duplicate send prevention, actual read receipt, locked mailbox retry')
  console.log('PASS: account isolation, send and read receipt, inbox refresh race, silent reconnect, queued delivery, restart and duplicate protection')
  assert.deepEqual(delayedReplies(),[[740,'411']])
  inject([complete(742,413),complete(743,414),complete(740,411),complete(741,412),incomplete(742)])
  await waitFor(()=>delayedReplies().length>=3, 'deferred reads after switching away and logging back in')
  await waitFor(async()=> (await deferredRows()).every(m=>m.inOfficialInbox), 'deferred copies mirrored')
  assert.deepEqual((await deferredRows()).map(m=>[m.memoId,m.unread,m.body,m.whenText]).sort((a,b)=>a[0]-b[0]),
    [740,741,742,743,744].map(id=>[id,id===744,'완전한 시험 본문','2026/12/01 07:41:22']))
  assert.deepEqual(delayedReplies(),[[740,'411'],[742,'413'],[743,'414']])
  console.log('PASS: deferred receipts survive account switch; no duplicate or false positive on replay')
  {
    const early = await run("window.coolcalendar.sendMessage({clientSendId:'fixture-early-receipt',recipientKeys:[72],title:'먼저 도착한 읽음',body:'순서 검사'})")
    assert.equal(early.memoId, 102)
    await waitFor(async () => {
      const page = await run("window.coolcalendar.getMessagePage({readFilter:'sent',messageFilter:'all',query:'',limit:20})")
      return page.messages.find(m => m.memoId === early.memoId)?.receipts[0]?.received
    }, 'read receipt received before send acknowledgement retained')
    console.log('PASS: early read receipt retained after server send confirmation')
    const history = (await report()).events.filter(e => e.memoId === 102).map(e => e.stage)
    assert.ok(history.includes('early') && history.includes('confirmed') && history.includes('accepted'))
    await clickText('#hub-mail-navigation button', '보낸 쪽지')
    await waitFor(() => run("document.querySelector('.message-list .message-row')?.textContent.includes('먼저 도착한 읽음')"), 'sent view')
    assert.equal(await run("!!document.querySelector('.message-panel .delivery-check')"), false, 'no diagnostic action in sent view')
    await click('.message-list .message-row')
    await waitFor(() => run("!document.querySelector('.receipt-info, .receipt-meta, .receipt-warning') && document.querySelector('.receipt-card')?.textContent.includes('1명 읽음')"), 'confirmed send without delivery metadata')
    console.log('PASS: manual delivery audit, resolved differences, redacted history, account isolation and sent view')
    const copies = request => run(`window.coolcalendar.sentCopies(${JSON.stringify(first.config.messageStateDbId)}, ${JSON.stringify(request)})`)
    const listed = await copies({ action:'list' })
    assert.deepEqual(listed.items.map(r => [r.memoId, r.read]), [[102,1],[100,1]])
    assert.ok(!JSON.stringify(listed).includes('희망교실'))
    assert.equal((await copies({action:'list',memoId:100})).items.length,1)
    await click('.sent-copies-trigger')
    await waitFor(() => run("document.querySelectorAll('.sent-copies .copy-row').length === 2"), 'account scoped backup list')
    assert.ok(await run("[...document.querySelectorAll('.mailbox-heading-actions button')].every(b=>b.getBoundingClientRect().right<=document.querySelector('.message-panel').getBoundingClientRect().right+1)"), 'no clipped sent actions')
    await click('.sent-copies .copy-row')
    await waitFor(() => run("document.querySelector('.sent-copies .message-body')?.textContent.includes('순서 검사') && document.querySelector('.copy-members')?.textContent.includes('읽음 1/1')"), 'backup detail and receipt')
    if (process.env.VERIFY_SENT_CAPTURE) {
      await new Promise(resolve => setTimeout(resolve, 300))
      writeFileSync(join(process.env.VERIFY_SENT_CAPTURE,'sent-copy-dev.png'),(await win.webContents.capturePage()).toPNG())
    }
    await click('.sent-copies .copy-remove')
    await click('.sent-copies .copy-confirm button:first-of-type')
    assert.equal((await copies({action:'list'})).items.length,2)
    await click('.sent-copies .copy-remove')
    await click('.sent-copies .copy-confirm .copy-remove')
    await waitFor(() => run("document.querySelectorAll('.sent-copies .copy-row').length === 1"), 'remove only the backup')
    await click('.modal-head [aria-label="닫기"]')
    assert.equal((await copies({action:'list'})).items[0].memoId,100)
    assert.ok((await run("window.coolcalendar.getMessagePage({readFilter:'sent',messageFilter:'all',query:'',limit:20})")).messages.some(m=>m.memoId===102))
    console.log('PASS: read-only sent copy list, detail, exact receipt, cancel and explicit removal without changing official sent item')
    const late = "window.coolcalendar.sendMessage({clientSendId:'fixture-late-ack',recipientKeys:[72],title:'접수 지연 확인',body:'승인 대기'})"
    await assert.rejects(run(late), /발송 결과 확인 필요/)
    assert.equal((await report()).unconfirmed,1)
    await waitFor(() => run("document.querySelector('.message-list .message-row')?.textContent.includes('접수 미확인')"), 'unconfirmed outbox badge')
    await click('.message-list .message-row')
    await waitFor(() => run("document.querySelector('.receipt-card')?.textContent.includes('서버 접수 미확인')"), 'no false success on timeout')
    assert.equal((await copies({ action:'list' })).items[0].memoId, null)
    releaseAck()
    await waitFor(() => run("!document.querySelector('.receipt-warning') && !!document.querySelector('.recall-button') && document.querySelector('.receipt-card')?.textContent.includes('1명 미확인')"), 'late ACK updates open message without marking it read')
    assert.equal((await run(late)).memoId,103)
    assert.equal(sends,4,'a late ACK does not cause a second network write')
    const bare = Buffer.concat([int(72),wide('fixture-two'),wide('계정 둘'),int(103),wide('3'),wide('2026/12/12 10:45:00 (토)')])
    active.get('fixture-one').write(frame(11,bare,true))
    await waitFor(() => run("!document.querySelector('.receipt-warning, .recall-button') && document.querySelector('.receipt-card')?.textContent.includes('1명 읽음')"), 'bare receipt updates late ACK without re-opening the row')
    console.log('PASS: unprefixed receipt updates the selected sent message after late ACK')
    await assert.rejects(run("window.coolcalendar.sendMessage({clientSendId:'fixture-rejected',recipientKeys:[72],title:'거절 확인',body:'거절'})"), /거부/)
    const checked = await report()
    assert.equal(checked.unconfirmed,0)
    assert.ok(checked.events.some(e=>e.stage==='failed' && e.key))
    assert.ok(checked.events.some(e=>e.stage==='unknown' && e.key))
    assert.equal(sends,5)
    assert.equal((await run("window.coolcalendar.getMessagePage({readFilter:'sent',messageFilter:'all',query:'거절 확인',limit:20})")).messages.length,0)
    assert.deepEqual((await copies({action:'list'})).items.map(r=>[r.memoId,r.read]), [[103,1],[100,1]])
    console.log('PASS: delayed server ACK, no automatic resend, accepted but no read receipt, rejected packet not shown as sent')
  }
  // Exercise the real encrypted transport, worker and UI, using only loopback.
  const nextConnection = async old => {
    await waitFor(() => active.get('fixture-one') && active.get('fixture-one') !== old, 'new socket')
    await awaitAccount('fixture-one')
  }
  const testPacket = memoId => {
    let packet
    incomingMemo({ write: data => { packet = data } }, 71, '전환 ' + memoId, false, memoId)
    return packet
  }
  const acceptedOnce = id => waitFor(async () => {
    const rows = (await inbox()).messages.filter(row => row.memoId === id)
    assert.ok(rows.length <= 1)
    return rows[0]
  }, 'delivery ' + id)
  const officialDb = new Database(existingUdb)
  const copies = id => officialDb.prepare('SELECT IsUnRead FROM tbl_recv WHERE MemoID=?').pluck().all(id)
  try {
    for (const [index, cut] of [2, 19, -1].entries()) {
      const id = 701 + index
      const packet = testPacket(id)
      const old = active.get('fixture-one')
      // One full frame and an interrupted frame coexist in the same TCP chunk.
      old.end(Buffer.concat([testPacket(id + 10), packet.subarray(0,cut)]))
      await waitFor(async () => !(await snapshot()).directory.connected, 'socket disconnected')
      assert.equal((await inbox()).messages.some(m => m.memoId === id), false)
      await acceptedOnce(id + 10)
      queued.get(71).push(packet, testPacket(id + 10), packet)
      await nextConnection(old)
      const row = await acceptedOnce(id)
      assert.equal(row.unread, true)
      const start = readPackets
      await run('Promise.all(Array.from({length:12},()=>window.coolcalendar.markMessageRead(' + row.key + ')))')
      await waitFor(() => readPackets > start, 'receipt delivered')
      assert.equal(readPackets, start + 1)
      await waitFor(() => copies(id).length > 0 && copies(id+10).length > 0, 'paired native copies')
      assert.deepEqual(copies(id),[0])
      assert.deepEqual(copies(id+10),[54])
      assert.equal((await acceptedOnce(id)).unread, false)
    }
    console.log('PASS: 3 disconnect offsets, complete adjacent frames, replay twice on login, 36 read requests, 3 actual receipts')

    // Official read while a UI read waits for authentication. Keep the server
    // handshake blocked until after the external write.
    const held = active.get('fixture-one')
    const opened = await acceptedOnce(711)
    const waiting = await acceptedOnce(713)
    holdLogin = true
    held.end()
    await waitFor(async () => !(await snapshot()).directory.connected, 'read race disconnected')
    const sentBefore = readPackets
    await assert.rejects(run('window.coolcalendar.markMessageRead(' + waiting.key + ',"stale-mailbox")'), /쪽지함이 변경/)
    assert.equal((await acceptedOnce(713)).unread, true)
    await run('Promise.all(Array.from({length:12},()=>window.coolcalendar.markMessageRead(' + opened.key + ')))')
    assert.equal((await acceptedOnce(711)).unread, false)
    const pendingRead = await run('window.coolcalendar.markMessageRead(' + waiting.key + ')')
    assert.equal(pendingRead.marked, true)
    assert.equal((await acceptedOnce(713)).unread, false)
    await waitFor(() => resumeLogin, 'read waiting for authentication')
    assert.equal(readPackets, sentBefore)
    officialDb.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE MemoID=713').run()
    resumeLogin()
    await nextConnection(held)
    active.get('fixture-one').write(Buffer.concat([testPacket(711),testPacket(712),testPacket(713)]))
    const appInbox = new Database(sharedPath, {readonly:true})
    try {
      const pending = appInbox.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID IN (711,713) AND DeferredRead IS NULL AND IsUnRead=0').pluck()
      await waitFor(() => pending.get() === 2, 'cleared deferred desktop receipts')
    } finally { appInbox.close() }
    await waitFor(() => readPackets > sentBefore, 'delivered offline open')
    assert.deepEqual(receiptsOnWire.slice(sentBefore),[[711,'54']])
    assert.equal((await acceptedOnce(711)).unread, false)
    assert.equal((await acceptedOnce(712)).unread, true)
    assert.equal((await acceptedOnce(713)).unread, false)
    console.log('PASS: offline opens, native read during login, stale mailbox and replay yield only the required receipt')

    const old = active.get('fixture-one')
    const uncertain = "window.coolcalendar.sendMessage({clientSendId:'fixture-disconnect-before',recipientKeys:[72],title:'승인 전 끊김',body:'확인'})"
    await assert.rejects(run(uncertain), /발송 결과 확인 필요/)
    await nextConnection(old)
    await assert.rejects(run(uncertain), /발송 결과 확인 필요/)
    assert.equal(sends, 6)
    assert.equal((await report()).unconfirmed,1)
    const acked = "window.coolcalendar.sendMessage({clientSendId:'fixture-disconnect-after',recipientKeys:[72],title:'승인 직후 끊김',body:'확인'})"
    const beforeAck = active.get('fixture-one')
    assert.equal((await run(acked)).memoId, 106)
    await nextConnection(beforeAck)
    assert.equal((await run(acked)).memoId, 106)
    assert.equal(sends, 7)
    assert.equal((await report()).unconfirmed,1)
    console.log('PASS: disconnect before/after ACK leaves exactly one uncertain record, no repeated transmissions')

    // Close the session with pending delayed mirrors and a truncated packet.
    const socket = active.get('fixture-one')
    const partial = testPacket(721)
    socket.write(Buffer.concat([testPacket(720), partial.subarray(0,15)]))
    const last = await acceptedOnce(720)
    await run('window.coolcalendar.markMessageRead(' + last.key + ')')
    await logoutFromMail()
    await waitFor(async () => !(await snapshot()).directory.accountActive && !active.size, 'logout during delivery')
    await waitFor(() => copies(720).length, 'worker closed with pending mirror')
    assert.deepEqual(copies(720), [0])
    assert.deepEqual(copies(721), [])
    const sentKey = officialDb.prepare('SELECT MessageKey FROM tbl_send WHERE MemoID=106').pluck().get()
    const when = officialDb.prepare('SELECT SendDate FROM tbl_send WHERE MemoID=106').pluck().get()
    const offline = (reader, queueId) => Buffer.concat([
      int(reader), wide(''), wide(''), wide(when), wide(String(sentKey)), wide(''), Buffer.from([0xe4]),
      int(0), wide('71;'), int(0), int(queueId), int(0)
    ])
    const body = deflateSync(Buffer.from('<p>부재중에도 도착</p>', 'utf16le')).toString('base64')
    const mixed = frame(10, Buffer.concat([
      int(71), int(3), int(1), offline(73, 722),
      int(72), wide(''), wide(''), wide(when), Buffer.from('{COMP}' + body + '\0'), wide('회신 사이의 쪽지'),
      Buffer.from([133]), int(55), wide('71;'), int(0), int(723), int(0), offline(72, 724)
    ]), true)
    queued.get(71).push(partial, testPacket(720), partial, mixed, mixed)
    await clickText('.work-empty button', '쿨메신저 로그인')
    await submit('fixture-one',password)
    await awaitAccount('fixture-one')
    assert.equal((await acceptedOnce(720)).unread, false)
    assert.equal((await acceptedOnce(721)).unread, true)
    await waitFor(() => copies(721).length, 'replayed packet after explicit login')
    assert.deepEqual(copies(720),[0])
    assert.deepEqual(copies(721),[54])
    console.log('PASS: explicit logout in the middle of a frame, read persisted through worker close, queued login replay')
    assert.equal((await acceptedOnce(723)).title, '회신 사이의 쪽지')
    await waitFor(() => copies(723).length, 'mixed offline memo mirrored')
    assert.deepEqual(copies(723), [55])
    assert.deepEqual(copies(722), [])
    assert.deepEqual(copies(724), [])
    const offlineSent = await run("window.coolcalendar.getMessagePage({readFilter:'sent',messageFilter:'all',query:'승인 직후 끊김',limit:20})")
    assert.equal(offlineSent.messages.find(m => m.memoId === 106)?.receipts[0].received, true)
    assert.equal(officialDb.prepare('SELECT AnswerBack FROM tbl_send WHERE MemoID=106').pluck().get(), '|1|72|' + when + '|')
    assert.equal((await report()).unconfirmed, 1)
    assert.equal(sends, 7)
    const saved = await run(`window.coolcalendar.sentCopies(${JSON.stringify(first.config.messageStateDbId)}, {action:'list'})`)
    assert.deepEqual(saved.items.map(r => [r.memoId,r.read]), [[106,1],[null,0],[103,1],[100,1]])
    console.log('PASS: sent copies after logout, missing acknowledgement, mixed receipts and permanent removal')
    console.log('PASS: two identical mixed login batches, one memo, one confirmed receipt, unrelated reader ignored, no retransmission')
    assert.deepEqual(delayedReplies(),[[740,'411'],[742,'413'],[743,'414']])
  } finally { officialDb.close() }
}

(restartProfile ? inspectRestart() : verify()).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
