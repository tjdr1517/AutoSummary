const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync, readFileSync, existsSync } = require('node:fs')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, safeStorage, nativeImage } = require('electron')
const Database = require('better-sqlite3')

const profile = mkdtempSync(join(tmpdir(), 'message-archives-'))
app.setPath('userData',profile)
const second = process.argv.includes('--archive-second-pc')
const schoolOnly = process.argv.includes('--archive-school-only')
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)
const delay = () => new Promise(resolve => setTimeout(resolve, 80))
async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    const value = await check()
    if (value) return value
    await delay()
  }
  throw new Error('Timed out: ' + label)
}

async function verify() {
  if (!second && !schoolOnly) {
    const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
    const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
    const store = openStore(join(profile, 'school.sqlite'))
    await initializeAdmin(store,'tester','archive-fixture-password')
    const config = join(profile,'server.json')
    const server = createSchoolServer({ db:store, tls:schoolTls(config,{},'127.0.0.1') })
    await once(server.listen(0,'127.0.0.1'),'listening')
    process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE = join(profile,'deployment.json')
    writeFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE,JSON.stringify({serverUrl:'https://127.0.0.1:'+server.address().port,certificateAuthority:schoolAuthority(config,{})}))
  }
  const {serverUrl,certificateAuthority} = JSON.parse(readFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE,'utf8'))
  const token = await new Promise((resolve,reject) => {
    const req = require('node:https').request(serverUrl+'/api/login',{ca:certificateAuthority,method:'POST',headers:{'Content-Type':'application/json'}},res=>{
      let body=''; res.on('data',chunk=>body+=chunk); res.on('end',()=>res.statusCode===200 ? resolve(JSON.parse(body).token) : reject(new Error(body)))
    })
    req.on('error',reject); req.end(JSON.stringify({username:'tester',password:'archive-fixture-password'}))
  })
  await app.whenReady()
  writeFileSync(join(profile,'school-connection.json'),JSON.stringify({serverUrl,username:'tester',encryptedToken:safeStorage.encryptString(token).toString('base64')}))
  const dbPath = join(profile, 'archive.udb')
  const dbId = createHash('sha256').update(dbPath.toLowerCase()).digest('hex').slice(0,16)
  const legacyPath = join(profile,'message-archives-'+dbId+'.json')
  writeFileSync(join(profile, 'config.json'), JSON.stringify({ dbPath, eventDir: profile, overlayEnabled: false }))
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE tbl_member (K_MemberID INTEGER, MemberName TEXT);
    CREATE TABLE tbl_recv (MessageKey INTEGER PRIMARY KEY, MemoID INTEGER, IsUnRead INTEGER, Sender TEXT, SenderKey TEXT, Title TEXT, ReceiveDate TEXT, MessageText TEXT, FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, MessageBody TEXT);
    CREATE TABLE tbl_send (MessageKey INTEGER PRIMARY KEY, MemoID INTEGER, Receiver TEXT, ReceiverKey TEXT, Title TEXT, SendDate TEXT, MessageText TEXT, FilePath TEXT, LinkURL TEXT, AnswerBack TEXT, MessageBody TEXT);
    INSERT INTO tbl_send (MessageKey, Receiver, Title, MessageText) VALUES (140, '동료', '보낸 공문', '보낸 본문');
  `)
  const insert = db.prepare("INSERT INTO tbl_recv (MessageKey, Sender, Title, MessageText) VALUES (?, '동료', ?, '받은 본문')")
  for (let i = 1; i <= 140; i++) insert.run(i, '받은 공문 ' + i)
  if (second) {
    db.exec("UPDATE tbl_recv SET Title='다른 PC 원본 '||MessageKey; DELETE FROM tbl_send;")
    writeFileSync(legacyPath,JSON.stringify([{id:'important',name:'중요',items:[]},{id:'legacy-folder',name:'학년 업무',items:[{key:139,direction:'recv',sequence:1}]}]))
  } else {
    const picture = nativeImage.createFromBitmap(Buffer.from([64,128,0,255]),{width:1,height:1}).toDataURL()
    db.prepare("UPDATE tbl_recv SET MessageBody=?, Sender='교무부 학년 업무 담당자', ReceiveDate='2026/12/04 14:47:00' WHERE MessageKey=140").run('<html><body><b>서버 보관 본문</b><img src="'+picture+'"></body></html>')
  }
  db.close()
  if (schoolOnly) {
    writeFileSync(join(profile,'messenger-account.json'),JSON.stringify({account:{host:'',officeId:''}}))
    writeFileSync(join(profile,'config.json'),JSON.stringify({dbPath:'',eventDir:profile,overlayEnabled:false}))
  }
  await import(pathToFileURL(join(__dirname, '../out/main/index.js')).href)
  const win = await until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http')), 'dev window')
  const run = script => win.webContents.executeJavaScript(script)
  const wait = script => until(() => run(script), script)
  const click = selector => wait(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.disabled) return false; el.click(); return true })()`)
  const nav = name => run(`[...document.querySelectorAll('#hub-mail-navigation button')].find(b => b.textContent === ${JSON.stringify(name)}).click()`)
  const heading = text => wait(`document.querySelector('.message-detail-body h3')?.textContent === ${JSON.stringify(text)}`)
  const listLayout = () => run(`(async () => {
    await document.fonts.ready
    const panel = document.querySelector('.message-panel')
    const selectors = ['h1', '.mailbox-shortcut', '.refresh-button', '.search-box', '.mailbox-filter-row', '.segmented', '.message-list-meta', '.message-row']
    return Object.fromEntries(selectors.map(selector => {
      const { x, y } = panel.querySelector(selector).getBoundingClientRect()
      return [selector, [x, y]]
    }))
  })()`)
  const row = title => wait(`(() => {const row=[...document.querySelectorAll('.message-row')].find(row => row.querySelector('strong').textContent === ${JSON.stringify(title)}); if (!row) return false; row.click(); return true})()`)
  const submit = () => click('.mail-archive-form [type=submit]')
  const closePicker = () => wait("!document.querySelector('.mail-archive-form')")
  const nameInput = '.mail-archive-name input'
  const type = async (selector, value) => {
    await wait(`!!document.querySelector('${selector}')`)
    await run(`(() => { const el=document.querySelector('${selector}'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})) })()`)
  }
  await click('.messenger-account-form .secondary')
  await click('[aria-controls=hub-mail-navigation]')
  const shortcut = '.message-panel .panel-head .mailbox-shortcut'
  if (schoolOnly) {
    assert.equal(await run('window.coolcalendar.getSnapshot().then(s => s.config.dbPath)'),'')
    await click('.work-empty .mailbox-shortcut')
    await row('받은 공문 140')
    await wait("document.querySelector('.message-detail-body b')?.textContent === '서버 보관 본문'")
    await wait("document.querySelector('.message-detail-body img')?.naturalWidth === 1")
    await row('보낸 공문')
    await heading('보낸 공문')
    await click('.message-archive-trigger')
    await click('.mail-archive-option input')
    await submit()
    await closePicker()
    console.log('PASS: a school login alone opens archived messages with no local messenger account or mailbox')
    return
  }
  if (second) {
    await click(shortcut)
    await row('받은 공문 140')
    await heading('받은 공문 140')
    await wait("document.querySelector('.message-detail-body b, .message-detail-body strong')?.textContent === '서버 보관 본문'")
    await click('.message-archive-trigger')
    assert.deepEqual(await run("Array.from(document.querySelectorAll('.mail-archive-option input'), e => e.checked)"),[true,true])
    await click('.mail-archive-form .modal-actions .secondary')
    await row('보낸 공문')
    await heading('보낸 공문')
    await wait("document.querySelector('.message-detail-body')?.textContent.includes('보낸 본문')")
    await run("const select=document.querySelector('.mail-folder-select select'); select.selectedIndex=1; select.dispatchEvent(new Event('change',{bubbles:true}))")
    await row('다른 PC 원본 139')
    await heading('다른 PC 원본 139')
    assert.ok(existsSync(legacyPath+'.migrated'))
    console.log('PASS: fresh PC reads original rich text and sent mail without the original database; its legacy folder merged into the existing server folder')
    return
  }
  assert.equal(await run("[...document.querySelectorAll('#hub-mail-navigation button')].some(button => button.textContent === '쪽지 보관함')"), false)
  await click('.read-filter button:nth-child(2)')
  await type('#message-search', '140')
  await wait("document.querySelectorAll('.message-row').length === 1")
  assert.ok(await run(`document.querySelector('${shortcut}').getClientRects().length > 0 && document.querySelector('${shortcut}').textContent === '보관함'`))
  await click(shortcut)
  await wait("document.querySelector('.mail-folder-select option')?.textContent === '중요' && document.querySelector('.message-empty')?.textContent.includes('아직 보관한 쪽지')")
  assert.equal(await run("document.querySelector('#message-search').value"), '')
  assert.equal(await run(`document.querySelector('${shortcut}').textContent`), '받은 쪽지')
  assert.equal(await run("document.querySelector('#hub-mail-navigation [aria-current=location]')?.textContent"), '받은 쪽지')
  await click(shortcut)
  await wait("document.querySelector('.message-panel h1').textContent === '받은 쪽지' && document.querySelectorAll('.message-row').length === 1")
  assert.equal(await run("document.querySelector('#message-search').value"), '140')
  assert.ok(await run("document.querySelector('.read-filter button[aria-pressed=true]').textContent.startsWith('읽음')"))
  await row('받은 공문 140')
  await heading('받은 공문 140')
  const actionLabels = () => run("Array.from(document.querySelectorAll('.mail-action-bar button'), button => button.textContent)")
  assert.deepEqual(await actionLabels(), ['답장', '전달', '보관', '일정 등록', '인쇄'])
  assert.ok(await run(`(() => {
    const bar = document.querySelector('.mail-action-bar')
    bar.style.maxWidth = '220px'
    try {
      const [reply, forward, archive, calendar, print] = Array.from(bar.querySelectorAll('button'), b => b.getBoundingClientRect())
      return forward.top === reply.top && archive.top === forward.top && calendar.top >= archive.top && print.top > reply.top && print.top >= calendar.top && bar.scrollWidth <= bar.clientWidth
    } finally { bar.style.removeProperty('max-width') }
  })()`))
  await click('.message-archive-trigger')
  await click('.mail-archive-option input')
  await click('.mail-archive-new')
  await type(nameInput, '중요')
  await submit()
  await wait("document.querySelector('.mail-archive-form [role=alert]')?.textContent.includes('같은 이름')")
  await type(nameInput, '학년 업무')
  await submit()
  await closePicker()
  assert.ok(await run("document.querySelector('.message-row.selected strong').textContent === '받은 공문 140'"))
  assert.equal(await run("document.querySelector('.message-row.selected .mail-filing-mark').title"), '보관됨 · 중요, 학년 업무')
  await nav('보낸 쪽지')
  await row('보낸 공문')
  await heading('보낸 공문')
  await click('.message-archive-trigger')
  assert.deepEqual(await actionLabels(), ['전달', '보관', '일정 등록', '인쇄'])
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.mail-archive-option input'), e => e.checked)"), [false, false])
  await click('.mail-archive-option input')
  await submit()
  await closePicker()
  await nav('받은 쪽지')
  const otherPC = spawn(process.execPath,[__filename,'--archive-second-pc'],{env:process.env,stdio:'inherit',windowsHide:true})
  assert.equal((await once(otherPC,'exit'))[0],0,'Second PC archive verification')
  await click(shortcut)
  await wait("document.querySelectorAll('.message-row').length === 2")
  await row('보낸 공문')
  const schoolPC = spawn(process.execPath,[__filename,'--archive-school-only'],{env:process.env,stdio:'inherit',windowsHide:true})
  assert.equal((await once(schoolPC,'exit'))[0],0,'School login without local messenger')
  await wait("document.querySelectorAll('.message-row').length === 1 && !document.querySelector('.message-detail-body')")
  await nav('보낸 쪽지')
  await row('보낸 공문')
  await click('.message-archive-trigger')
  await click('.mail-archive-option input')
  await submit()
  await closePicker()
  await nav('받은 쪽지')
  for (const width of ['default', 'minimum']) {
    if (width === 'minimum') {
      await run("document.querySelector('.mail-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'Home', bubbles:true}))")
      await wait("document.querySelector('.mail-resizer').getAttribute('aria-valuenow') === '270'")
    }
    await wait("document.querySelector('.message-row strong')?.textContent === '받은 공문 140'")
    const inboxLayout = await listLayout()
    await wait(`(() => {
      const first = document.querySelector('.message-row')
      const mark = first.querySelector('.mail-filing-mark')?.getBoundingClientRect()
      const time = first.querySelector('time').getBoundingClientRect()
      const title = first.querySelector('strong').getBoundingClientRect()
      const sender = first.querySelector('.message-meta b').getBoundingClientRect()
      return mark && sender.right <= mark.left && mark.right <= time.left && mark.top < time.bottom &&
        time.top < mark.bottom && mark.bottom <= title.top && sender.left === title.left
    })()`)
    await click(shortcut)
    await wait("document.querySelector('.message-row strong')?.textContent === '보낸 공문'")
    assert.deepEqual(await listLayout(), inboxLayout, 'Stable mailbox positions at ' + width + ' list width')
    await click(shortcut)
    await wait("document.querySelector('.message-row strong')?.textContent === '받은 공문 140'")
    assert.deepEqual(await listLayout(), inboxLayout, 'Stable inbox positions on return')
  }
  await run("document.querySelector('.mail-resizer').dispatchEvent(new MouseEvent('dblclick', {bubbles:true}))")
  await click(shortcut)
  await wait("document.querySelectorAll('.message-row').length === 2 && document.querySelector('.message-row strong').textContent === '보낸 공문'")
  await type('#message-search', '140')
  await wait("document.querySelectorAll('.message-row').length === 1 && document.querySelector('.message-row strong').textContent === '받은 공문 140'")
  await row('받은 공문 140')
  await click('.message-archive-trigger')
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.mail-archive-option input'), e => e.checked)"), [true, true])
  await click('.mail-archive-option input')
  await submit()
  await closePicker()
  await wait("!document.querySelector('.message-row') && !document.querySelector('.message-detail-body')")
  await run("const select=document.querySelector('.mail-folder-select select'); select.selectedIndex=1; select.dispatchEvent(new Event('change',{bubbles:true}))")
  await row('받은 공문 140')
  await heading('받은 공문 140')
  win.webContents.reload()
  await until(() => !win.webContents.isLoading() && run("!!document.querySelector('[aria-controls=hub-mail-navigation]')"), 'reload')
  await click('[aria-controls=hub-mail-navigation]')
  await click(shortcut)
  await wait("document.querySelectorAll('.mail-folder-select option').length === 2 && document.querySelectorAll('.message-row').length === 1 && document.querySelector('.message-row strong').textContent === '보낸 공문'")
  await nav('받은 쪽지')
  await row('받은 공문 140')
  await nav('보낸 쪽지')
  await row('보낸 공문')
  await heading('보낸 공문')
  const result = await run(`(async () => {
    const api = window.coolcalendar, connection = await api.school.connection()
    const scope = JSON.stringify([(await api.getSnapshot()).config.messageStateDbId,connection.serverUrl,connection.username.toLowerCase()])
    const request = { readFilter:'inbox', messageFilter:'all', query:'' }
    await api.getMessagePage({...request, beforeKey:25})
    for (let key=1; key<=24; key++) await api.saveMessageArchives(scope, key, 'recv', {folderIds:['important']})
    const archived = {...request, archive:{scope,id:'important'}, limit:20}
    const first = await api.getMessagePage(archived)
    const second = await api.getMessagePage({...archived,beforeKey:first.nextBeforeKey})
    let rejected = false
    try { await api.saveMessageArchives('wrong-account', 1, 'recv', {folderIds:[]}) } catch { rejected = true }
    return [first.messages.length, second.messages.length, first.hasMore, second.hasMore,
      new Set([...first.messages, ...second.messages].map(m => m.direction + m.key)).size, rejected]
  })()`)
  assert.deepEqual(result, [20, 5, true, false, 25, true])
  console.log('PASS: default and custom folders, multi-folder filing, original inbox and sent visibility, duplicate names, removal, persistence, search, older paginated messages and mailbox isolation')
}

verify().then(() => app.exit(0)).catch(async error => {
  console.error(error)
  const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#/main'))
  if (win) console.error(await win.webContents.executeJavaScript("document.body.innerText.slice(0,1400)"))
  app.exit(1)
})
