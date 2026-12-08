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
  const db = new Database(join(directory, digest + '.sqlite'))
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
  } finally { db.close() }
}

async function verify() {
  assert.ok(process.env.ELECTRON_RENDERER_URL, 'Run with the Electron dev server')
  const existingUdb = seedGentooMailbox()
  seedLegacySharedInbox(existingUdb)
  let pageRequests = 0
  let authenticated = false
  const user = { id: 'school-user-fixture', username: 'school-user', name: '교사', department: '', role: 'member', active: true, mustChangePassword: false }
  const connection = () => ({ serverUrl: 'http://127.0.0.1:7443', certificatePath: '', username: user.username, authenticated })
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, handler) => register(channel, (...args) => {
    if (channel === 'school:connection') return connection()
    if (channel === 'school:login') { authenticated = true; return connection() }
    if (channel === 'school:request') return { user, users: [user], tasks: [], notifications: [], capabilities: {}, serverTime: '2026-11-30T00:00:00Z' }
    if (channel === 'message:page') pageRequests++
    return handler(...args)
  })
  await listen(55051, (socket, data) => {
    const plain = Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(key, iv, data, 0, data.length))
    const command = plain.readInt32BE(0)
    if (command === 3) {
      attempts++
      const [, account, hash] = plain.subarray(16).toString('utf16le').split('\0')
      const userKey = hash === createHash('sha256').update(password).digest('base64') ? accounts.get(account) : undefined
      socket.write(frame(3, int(userKey || 0), true))
      if (userKey) {
        active.set(account, socket)
        socket.on('close', () => { if (active.get(account) === socket) active.delete(account) })
        incomingMemo(socket, userKey, `${account} 전용 쪽지`)
      }
    } else if (command === 8) {
      socket.write(frame(56, Buffer.concat([plain.subarray(-16, -12), int(100)]), true))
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
  assert.equal(notices[0].body, '새 쪽지가 도착했습니다.')
  assert.equal(notices[0].silent, false)
  notices[0].emit('click')
  await awaitMail('fixture-one')
  assert.equal(await run("document.querySelector('.message-list').textContent.includes('젠투에서 보관한 쪽지')"), true)
  assert.ok(pageRequests > 0)
  assert.equal(await run("!!document.querySelector('.hub-topbar [aria-label=\"쿨메신저 로그아웃\"]')"), true)
  assert.equal(await run("document.querySelector('#school-account-options').textContent.includes('쿨메신저')"), false)
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).encryptedPassword, undefined)
  const sent = await run(`window.coolcalendar.sendMessage({ clientSendId: 'fixture-send-01', recipientKeys: [72], title: '테스트', body: '계정별 발송', attachmentIds: [] })`)
  assert.equal(sent.memoId, 100)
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
    incomingMemo(active.get('fixture-one'), 71, '교무ZIP 먼저 수신', false, 81)
    const firstCopy = await waitFor(async () => (await inbox()).messages.find(m => m.memoId === 81), 'packet before native insert')
    assert.equal(native.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID = 81').pluck().get(), 0)
    await waitFor(() => notices.length === noticeCount + 1, 'alert on packet delivery')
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
  await click('.hub-profile-trigger')
  await clickText('#school-account-options button', '설정')
  await clickText('.settings-nav button', '알림')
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

  await click('.hub-topbar [aria-label="쿨메신저 로그아웃"]')
  await waitFor(async () => !(await snapshot()).directory.accountActive, 'logged out from mail toolbar')
  assert.equal(await run(`!!document.querySelector('${dialog}')`), false, 'no initial prompt twice in a school session')
  await clickText('.work-empty button', '쿨메신저 로그인')
  await submit('fixture-two', 'wrong-password', true)
  await waitFor(() => run(`document.querySelector('${dialog} [role=alert]')?.textContent.includes('로그인이 거부')`), 'rejected password')
  assert.equal((await snapshot()).config.dbPath, '')
  assert.equal(JSON.parse(readFileSync(settingsPath, 'utf8')).encryptedPassword, undefined)
  await submit('fixture-two', password, true)
  const second = await awaitAccount('fixture-two')
  await awaitMail('fixture-two')
  assert.notEqual(second.config.dbPath, first.config.dbPath)
  assert.equal(second.config.dbPath.endsWith('mail.udb'), true)
  assert.equal(await run("document.body.textContent.includes('fixture-one 전용 쪽지')"), false)
  const saved = readFileSync(settingsPath, 'utf8')
  assert.equal(saved.includes(password), false)
  assert.equal(safeStorage.decryptString(Buffer.from(JSON.parse(saved).encryptedPassword, 'base64')), password)

  // Close the active session before checking the remembered login in a new process.
  await click('.hub-topbar [aria-label="쿨메신저 로그아웃"]')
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
  await click('.hub-topbar [aria-label="쿨메신저 로그아웃"]')
  await waitFor(async () => !(await snapshot()).directory.accountActive, 'logout after password reuse')
  await clickText('.work-empty button', '쿨메신저 로그인')
  await submit('fixture-one', password)
  assert.equal((await awaitAccount('fixture-one')).config.dbPath, first.config.dbPath)
  await awaitMail('fixture-one')
  const sentPage = await run(`window.coolcalendar.getMessagePage({ readFilter: 'sent', messageFilter: 'all', query: '', limit: 20 })`)
  assert.equal(sentPage.messages[0].memoId, 100)
  console.log('PASS: school login, account isolation, sending, restart, 116-recipient live and queued memo delivery, and duplicate protection')
}

(restartProfile ? inspectRestart() : verify()).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
