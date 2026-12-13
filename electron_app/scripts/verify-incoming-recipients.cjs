// Run: electron-vite dev --entry scripts/verify-incoming-recipients.cjs
const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow } = require('electron')
const Database = require('better-sqlite3')

const profile = mkdtempSync(join(tmpdir(), 'incoming-recipients-ui-'))
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)

async function verify() {
  assert.ok(process.env.ELECTRON_RENDERER_URL, 'Run with the Electron dev server')
  const dbPath = join(profile, 'fixture.udb')
  writeFileSync(join(profile, 'config.json'), JSON.stringify({ dbPath, eventDir: profile, overlayEnabled: false }))
  const db = new Database(dbPath)
  db.exec(`
    CREATE TABLE tbl_member (K_MemberID INTEGER, MemberName TEXT);
    CREATE TABLE tbl_recv (MessageKey INTEGER, MemoID INTEGER, IsUnRead INTEGER, Sender TEXT, SenderKey TEXT, Title TEXT, ReceiveDate TEXT, MessageText TEXT, FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, MessageBody TEXT, ReferenceList TEXT, CCList TEXT);
    CREATE TABLE tbl_send (MessageKey INTEGER, MemoID INTEGER, Receiver TEXT, ReceiverKey TEXT, Title TEXT, SendDate TEXT, MessageText TEXT, FilePath TEXT, LinkURL TEXT, AnswerBack TEXT, MessageBody TEXT);
  `)
  const member = db.prepare('INSERT INTO tbl_member VALUES (?, ?)')
  const keys = Array.from({ length: 116 }, (_, i) => i + 1)
  for (const key of keys) member.run(key, `교직원 ${String(key).padStart(3, '0')}`)
  const insert = db.prepare("INSERT INTO tbl_recv (MessageKey, MemoID, IsUnRead, Sender, SenderKey, Title, MessageText, ReferenceList, CCList) VALUES (?, ?, 0, '보낸 선생님', '|1|200|', ?, '수신자 표시 검증용 쪽지입니다.', ?, ?)")
  insert.run(1, 1, '수신자 정보 없음', null, null)
  insert.run(2, 2, '한 사람에게 보낸 쪽지', '|1|1|', null)
  db.prepare('UPDATE tbl_recv SET MessageText=?, FilePath=? WHERE MessageKey=2')
    .run('첨부파일을 확인해 주세요.\n'.repeat(60), '안내문.pdf')
  insert.run(3, 3, '전체 교직원 안내', `|116|${keys.join('|')}|`, '|1|999|')
  db.close()
  await import(pathToFileURL(join(__dirname, '../out/main/index.js')).href)
  async function waitFor(check, label) {
    for (let i = 0; i < 150; i++) {
      const result = await check()
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Timed out: ' + label)
  }
  const win = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)), 'dev window')
  const run = code => win.webContents.executeJavaScript(code)
  const click = async selector => {
    await waitFor(() => run(`!!document.querySelector(${JSON.stringify(selector)})`), selector)
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
  }
  const settle = () => run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  win.setMinimumSize(560, 500)
  win.setContentSize(1200, 800)
  await click('[aria-controls=hub-mail-navigation]')
  await waitFor(() => run("!!document.querySelector('.message-panel')?.clientWidth && !!document.querySelector('.mail-reading-empty')?.clientWidth && !!document.querySelector('.mail-resizer')?.clientWidth"), 'open with list and empty reading pane side by side')
  const initialWidth = await run("document.querySelector('.message-panel').clientWidth")
  await click('.message-row')
  await waitFor(() => run("document.querySelector('.received-recipients summary')?.textContent.includes('116명')"), 'recipient count')
  assert.equal(await run("document.querySelector('.received-recipients').open"), false)
  assert.equal(await run("document.querySelector('.message-panel').clientWidth"), initialWidth)
  await click('.mail-expand')
  await waitFor(() => run("!document.querySelector('.message-panel').getClientRects().length"), 'wide reading mode')
  assert.equal(await run("document.querySelector('.mail-previous').disabled"), true)
  await click('.mail-next')
  await waitFor(() => run("!!document.querySelector('.unified-mail.wide .message-row:nth-of-type(2).selected')"), 'next in wide mode')
  await click('.mail-previous')
  await waitFor(() => run("!!document.querySelector('.unified-mail.wide .message-row:nth-of-type(1).selected')"), 'previous in wide mode')
  await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await waitFor(() => run("!!document.querySelector('.message-row.selected')?.getClientRects().length && !!document.querySelector('.message-detail-body')"), 'restore split view without losing selection')
  assert.ok(!await run("document.querySelector('.received-recipients summary').textContent.includes('교직원')"))
  await click('.received-recipients summary')
  await settle()
  assert.equal(await run("document.querySelector('.received-recipients').open"), true)
  assert.deepEqual(await run(`Array.from(document.querySelectorAll('[aria-label="받는 사람 목록"] li'), li => li.textContent)`), keys.map(key => `교직원 ${String(key).padStart(3, '0')}`))
  assert.equal(await run(`document.querySelector('[aria-label="참조 목록"] li').textContent`), '수신자 999')
  assert.equal(await run("document.querySelector('.receipt-card')"), null)
  async function search(value) {
    await run(`(() => { const input = document.querySelector('.recipient-search input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
      input.dispatchEvent(new Event('input',{bubbles:true})) })()`)
    await settle()
  }
  await search(' 교직원116 ')
  assert.deepEqual(await run(`Array.from(document.querySelectorAll('[aria-label="받는 사람 목록"] li'), li => li.textContent)`), ['교직원 116'])
  await search('없는 이름')
  assert.ok(await run("!!document.querySelector('.recipient-no-match')"))
  await run("document.querySelector('.recipient-search input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await settle()
  assert.ok(await run("document.activeElement.matches('.received-recipients summary') && !document.querySelector('.received-recipients').open"))
  await click('.received-recipients summary')
  await settle()
  assert.equal(await run(`document.querySelectorAll('[aria-label="받는 사람 목록"] li').length`), 116)
  for (const width of [1200, 600]) {
    win.setContentSize(width, 800)
    await settle()
    assert.equal(await run("document.querySelector('.received-recipients').scrollWidth > document.querySelector('.received-recipients').clientWidth"), false)
    assert.ok(await run("['.message-detail-header','.message-reading-scroll'].every(s=>{const el=document.querySelector(s); return el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1})"))
    writeFileSync(join(profile, `incoming-recipients-${width}.png`), (await win.webContents.capturePage()).toPNG())
  }
  await click('.mail-back')
  await waitFor(() => run("!!document.querySelector('.message-panel').getClientRects().length"), 'return to list on a narrow screen')
  await run("document.querySelectorAll('.message-row')[1].click()")
  await waitFor(() => run(`document.querySelector('.mail-sender-meta .mail-single-recipient')?.textContent.includes('교직원 001')`), 'single recipient visible directly')
  assert.equal(await run("!!document.querySelector('.received-recipients')"), false)
  const toolbarTop = await run("document.querySelector('.message-detail-header').getBoundingClientRect().top")
  await click('.message-file-list summary')
  await waitFor(() => run("!document.querySelector('.message-file-list').open"), 'collapsed files')
  await click('.mail-jump-files')
  await waitFor(() => run("document.querySelector('.message-file-list').open && document.activeElement.matches('.message-file-list summary') && document.querySelector('.message-reading-scroll').scrollTop > 0"), 'jump to attachments')
  assert.equal(await run("document.querySelector('.message-detail-header').getBoundingClientRect().top"), toolbarTop)
  await click('.mail-back')
  await run("document.querySelectorAll('.message-row')[2].click()")
  await waitFor(() => run("!!document.querySelector('.received-recipients-empty')"), 'missing metadata')
  assert.equal(await run("document.querySelectorAll('.received-recipients li').length"), 0)
  console.log('PASS: Electron dev recipient count, 116 names, expand/collapse state, single recipient, missing metadata, narrow layout')
}

verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
