// With the Electron dev server running: electron scripts/verify-received-message-format.cjs
const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { existsSync } = require('node:fs')
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, truncateSync, unlinkSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { deflateSync } = require('node:zlib')
const { app, BrowserWindow, dialog, ipcMain, nativeImage } = require('electron')
const Database = require('better-sqlite3')
const { messageDocumentHtml } = require('../src/shared/message-rich.ts')

const profile = app.commandLine.getSwitchValue('draft-restore') || mkdtempSync(join(tmpdir(), 'received-message-format-'))
process.env.ELECTRON_RENDERER_URL ||= 'http://localhost:5173'
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)

async function verify() {
  const resendMatrix = app.commandLine.hasSwitch('resend-matrix')
  const direct = Array.from({ length: 116 }, (_, i) => i + 10)
  const cc = [126, 127, 128]
  const members = [...direct, ...cc].map(key => ({
    key, name: '교직원' + key, displayName: '교직원' + key, status: key % 2 ? 'offline' : 'online'
  }))
  let expiredFolder
  if (app.commandLine.hasSwitch('draft-restore')) {
    const root = join(profile, 'message-drafts')
    const mailbox = join(root, readdirSync(root)[0])
    const draft = JSON.parse(readFileSync(join(mailbox, readdirSync(mailbox)[0], 'draft.json')))
    for (const age of [2, 35]) {
      const id = randomUUID()
      const folder = join(mailbox, id)
      mkdirSync(folder)
      writeFileSync(join(folder, 'draft.json'), JSON.stringify({ ...draft, id,
        updated: Date.now() - age * 86400000, draft: { ...draft.draft, title: age + '일 전 쪽지' } }))
      if (age === 35) expiredFolder = folder
    }
  }
  const dbPath = join(profile, 'fixture.udb')
  const sources = join(profile, 'originals'), destination = join(profile, 'downloads')
  const files = ['staff-list.xlsx', '재시도-쪽지첨부.txt', '쪽지-안내.pdf']
  const longBody = ['서식 없는 본문', ...Array.from({length:175}, (_, i) => `회의 기록 ${i+1}`), 'LAST PRINT LINE'].join('\n')
  if (!app.commandLine.hasSwitch('draft-restore')) {
    mkdirSync(sources)
    mkdirSync(destination)
    writeFileSync(join(sources, files[0]), 'data')
    writeFileSync(join(sources, files[2]), 'last')
    writeFileSync(join(destination, files[0]), 'existing')
    writeFileSync(join(profile, 'config.json'), JSON.stringify({ dbPath, eventDir: profile, attachmentSaveDir: sources, overlayEnabled: false, uiFontScale: 100 }))
    const db = new Database(dbPath)
    db.exec(`
      CREATE TABLE tbl_member (K_MemberID INTEGER, MemberName TEXT);
      CREATE TABLE tbl_recv (MessageKey INTEGER, MemoID INTEGER, IsUnRead INTEGER, Sender TEXT, SenderKey TEXT, Title TEXT, ReceiveDate TEXT, MessageText TEXT, FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, MessageBody TEXT, ReferenceList TEXT, CCList TEXT);
      CREATE TABLE tbl_send (MessageKey INTEGER, MemoID INTEGER, Receiver TEXT, ReceiverKey TEXT, Title TEXT, SendDate TEXT, MessageText TEXT, FilePath TEXT, LinkURL TEXT, AnswerBack TEXT, MessageBody TEXT, ScheduledDate TEXT);
    `)
    const insert = db.prepare("INSERT INTO tbl_recv (MessageKey, MemoID, IsUnRead, Sender, SenderKey, Title, MessageText, MessageBody) VALUES (?, 1, 0, '테스트', '1|7|', ?, ?, ?)")
    const image = nativeImage.createFromBitmap(Buffer.alloc(16, 255), { width: 2, height: 2 }).toDataURL()
    // The official client can double each literal apostrophe only in the rich copy.
    const html = `<div style="line-height:1.4"><font face="바탕" color="#145678" size="5"><b>기존 서식</b></font>
      <p style="text-align:center"><span style="font:italic 18pt 굴림;color:#a02040;background:#fff0aa"><u>강조</u></span></p>
      <table><tr><td colspan="2">표 내용</td></tr></table><img src="${image}"><br>''정산'' O''Neil ''''연속'''' 마지막 줄
      <div style="display:none">숨김 정보</div></div>`
    insert.run(2, '서식 예제', "기존 서식 강조 표 내용 '정산' O'Neil ''연속'' 마지막 줄 숨김 정보", '{COMP}' + deflateSync(Buffer.from(html, 'utf16le')).toString('base64'))
    insert.run(1, '일반 쪽지', longBody, '{COMP}broken')
    db.prepare("UPDATE tbl_recv SET ReceiveDate = '2026/12/03 14:30:00'").run()
    db.prepare("INSERT INTO tbl_member VALUES (8, '수신테스트'), (9, '참조테스트')").run()
    const attachmentList = ['','3',';4;4;4', ...files.flatMap(name => [sources, name, ''])].join('|')
    db.prepare("UPDATE tbl_recv SET ReferenceList = '|1|8|', CCList = '|1|9|', FilePath = ? WHERE MessageKey = 2").run(attachmentList)
    const sentHtml = messageDocumentHtml({
      type: 'doc', content: [{ type: 'paragraph', content: [
        { type: 'text', text: "기본 글자 ''의도한 두 개'' " },
        { type: 'text', text: '보낸 강조', marks: [{ type: 'textStyle', attrs: { fontFamily: '돋움', fontSize: '20px', color: '#6844a5' } }] }
      ] }]
    }, () => '')
    const sent = db.prepare("INSERT INTO tbl_send (MessageKey, MemoID, Receiver, Title, MessageText, MessageBody) VALUES (?, 3, '테스트', ?, ?, ?)")
    sent.run(2, '보낸 서식 예제', "기본 글자 ''의도한 두 개'' 보낸 강조", '{COMP}' + deflateSync(Buffer.from(sentHtml, 'utf16le')).toString('base64'))
    sent.run(1, '예전 보낸 쪽지', '예전 보낸 본문', null)
    db.prepare("UPDATE tbl_send SET SendDate = '2026/12/03 16:45:00', FilePath = ?").run(join(sources, files[0]))
    if (resendMatrix) {
      db.exec('ALTER TABLE tbl_send ADD COLUMN CCList TEXT')
      const add = db.prepare('INSERT INTO tbl_member VALUES (?, ?)')
      for (const { key, name } of members) add.run(key, name)
      const list = keys => '|' + keys.length + '|' + keys.join('|') + '|'
      const setRecipients = db.prepare(`UPDATE tbl_send SET Receiver=?, ReceiverKey=?, CCList=?, FilePath='',
        AnswerBack='|2|10|2026/12/03 17:00:00|127|2026/12/03 17:01:00|' WHERE MessageKey=?`)
      for (const [id, keys] of [[2, direct], [1, [10, ...direct]]]) {
        setRecipients.run(keys.map(key => '교직원' + key).join(';'), list(keys), list(cc), id)
      }
      sent.run(3, '불완전한 수신 명단', '수신 명단 확인', null)
      setRecipients.run('교직원10;교직원11', '|2|10|', '|1|126|', 3)
      sent.run(4, '불완전한 참조 명단', '참조 명단 확인', null)
      setRecipients.run('교직원10', '|1|10|', '|2|126|', 4)
    }
    if (app.commandLine.hasSwitch('forward-only')) {
      const hash = value => createHash('sha256').update(value).digest('hex')
      const folder = join(profile, 'shared-inboxes', hash(process.platform === 'win32' ? dbPath.toLowerCase() : dbPath) + '.sqlite.sent-files')
      mkdirSync(folder, { recursive:true })
      const name = '별칭.xlsx'
      db.exec('ALTER TABLE tbl_send ADD COLUMN CoolFile2SessionID TEXT')
      db.prepare("UPDATE tbl_send SET CoolFile2SessionID='fixture',FilePath=? WHERE MessageKey=2").run(['','1','4;4',sources,name,'119',''].join('|'))
      writeFileSync(join(folder, hash('fixture') + '.json'), JSON.stringify([{ path:join(sources, files[0]), name, sha256:hash('data') }]))
    }
    db.close()
  }

  const register = ipcMain.handle.bind(ipcMain)
  const replies = []
  const contact = { key: 7, name: '테스트', displayName: '테스트', status: 'online' }
  const mockDirectory = directory => resendMatrix
    ? { ...directory, connected: true, currentUserKey: 1, groups: [], contacts: [...members].reverse() }
    : { ...directory, connected: true, contacts: [contact] }
  const preparedImages = new Map()
  const replyFiles = new Map()
  ipcMain.handle = (channel, handler) => {
    if (channel === 'message:prepare-emoticon') return register(channel, async (...args) => {
      const asset = await handler(...args)
      preparedImages.set(asset.id, asset.dataUrl)
      return asset
    })
    if (channel === 'message:choose-assets') return register(channel, async (...args) => {
      const assets = await handler(...args)
      for (const asset of assets) if (asset.dataUrl) preparedImages.set(asset.id, asset.dataUrl)
      if (app.commandLine.hasSwitch('reply-matrix')) for (const asset of assets) replyFiles.set(asset.id, asset)
      return assets
    })
    if (channel === 'message:send') return register(channel, (_event, input) => {
      const html = messageDocumentHtml(input.richBody, id => preparedImages.get(id), input.body)
      replies.push(input)
      if (resendMatrix) return { sent: true, recipientCount: input.recipientKeys.length + input.ccKeys.length, memoId: 100 + replies.length, sentAt: '' }
      const mailbox = new Database(dbPath)
      try {
        mailbox.prepare('INSERT INTO tbl_send (MessageKey, Title, MessageText, MessageBody, ScheduledDate) VALUES (?, ?, ?, ?, ?)').run(
          2 + replies.length, input.title, input.body, '{COMP}' + deflateSync(Buffer.from(html, 'utf16le')).toString('base64'), input.scheduledFor || '')
        if (app.commandLine.hasSwitch('reply-matrix') && input.attachmentIds.length) {
          const files = input.attachmentIds.map(id => replyFiles.get(id))
          const total = files.reduce((n,file) => n+file.size,0)
          const descriptor = ['',files.length,[total,...files.map(f=>f.size)].join(';'),...files.flatMap(f=>[sources,f.name,119]),''].join('|')
          mailbox.prepare('UPDATE tbl_send SET FilePath=? WHERE MessageKey=?').run(descriptor,2+replies.length)
        }
      } finally { mailbox.close() }
      return { sent: true, recipientCount: 1, memoId: 3, sentAt: '', scheduledFor: input.scheduledFor }
    })
    if (channel === 'app:get-snapshot' || channel === 'app:refresh' || channel === 'composer:load') return register(channel, async (...args) => {
      const snapshot = await handler(...args)
      for (const asset of snapshot.assets || []) if (asset.dataUrl) preparedImages.set(asset.id, asset.dataUrl)
      return { ...snapshot, directory: mockDirectory(snapshot.directory) }
    })
    return register(channel, handler)
  }
  await import(pathToFileURL(join(__dirname, '../out/main/index.js')).href)
  const sleep = () => new Promise(resolve => setTimeout(resolve, 150))
  async function waitFor(check, label) {
    for (let i = 0; i < 180; i++) {
      const value = await check()
      if (value) return value
      await sleep()
    }
    throw new Error('Timed out: ' + label)
  }
  const win = await waitFor(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)), 'dev window')
  const send = win.webContents.send.bind(win.webContents)
  win.webContents.send = (channel, payload, ...rest) => {
    if (channel === 'directory-changed') payload = mockDirectory(payload)
    if (channel === 'data-changed') payload = { ...payload, directory: mockDirectory(payload.directory) }
    return send(channel, payload, ...rest)
  }
  const popup = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#/compose'))
  // The two windows have separate documents. Wait for the popup to finish opening when needed.
  const activeWindow = () => popup() || win
  app.on('browser-window-created', (_event, created) => {
    const emit = created.webContents.send.bind(created.webContents)
    created.webContents.send = (channel, payload, ...rest) => emit(channel, channel === 'composer-directory' ? mockDirectory(payload) : payload, ...rest)
  })
  const run = code => activeWindow().webContents.executeJavaScript(code).catch(error => {
    throw new Error('Renderer check failed: ' + code.slice(0, 170), { cause: error })
  })
  async function click(selector) {
    if (/^\.(?:compose|message-emoticon|message-photo-button|message-file-button|message-format-toggle)/.test(selector)) await waitFor(() => popup(), 'opened composer')
    await waitFor(() => run(`!!document.querySelector(${JSON.stringify(selector)})`), selector)
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
    if (selector.includes('type=submit') && selector.includes('compose-actions')) {
      await waitFor(() => !popup(), 'closed sent composer')
      await win.webContents.executeJavaScript("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent.includes('보낸 쪽지')).click()")
      await win.webContents.executeJavaScript("window.coolcalendar.refresh()")
    }
  }
  async function verifyComposeControls() {
    await waitFor(() => popup() && run("!!document.querySelector('.compose-contact')"), 'ready composer')
    // Use the real picker preparation service and a local mailbox, without sending to a person.
    if (!await run("document.querySelector('.compose-contact')?.getAttribute('aria-pressed') === 'true'")) await click('.compose-contact')
    await waitFor(() => popup(), 'independent compose window')
    await click('.message-format-toggle')
    await run("(() => { const editor=document.querySelector('.tiptap').editor;editor.chain().focus().insertContent('색상 확인').selectAll().run() })()")
    await waitFor(() => run("!document.querySelector('.tiptap').editor.state.selection.empty"), 'text selected for color')
    await run("(() => { const swatch=document.querySelector('.message-text-color input');swatch.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(swatch,'#127e83');swatch.dispatchEvent(new Event('input',{bubbles:true}));swatch.dispatchEvent(new Event('change',{bubbles:true})) })()")
    await waitFor(() => run("!!document.querySelector('.tiptap [style*=color]')"), 'custom text color').catch(async error => {
      throw new Error(error.message + ' ' + JSON.stringify(await run("document.querySelector('.tiptap').editor.getJSON()")))
    })
    const png = nativeImage.createFromBitmap(Buffer.alloc(160 * 80 * 4, 255), { width: 160, height: 80 }).toPNG()
    const photos = Array.from({ length: 17 }, (_, i) => join(sources, 'photo-' + i + '.png'))
    const files = Array.from({ length: 12 }, (_, i) => join(sources, 'file-' + i + '.bin'))
    for (const path of photos) writeFileSync(path, png)
    truncateSync(photos[0], 21 * 1024 * 1024)
    for (const path of files) writeFileSync(path, '')
    for (const path of files.slice(0, 2)) truncateSync(path, 101 * 1024 * 1024)
    const originalOpen = dialog.showOpenDialog
    try {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: photos })
      await click('.message-photo-button')
      await waitFor(() => run("document.querySelectorAll('.tiptap [data-resize-handle]').length === 17"), '17 resizable photos').catch(async error => {
        throw new Error(error.message + ' ' + JSON.stringify(await run("[document.querySelectorAll('.tiptap img').length,document.querySelectorAll('.tiptap [data-resize-container]').length,document.querySelectorAll('.tiptap [data-resize-handle]').length,document.querySelector('.tiptap').isContentEditable,document.querySelector('.compose-error')?.textContent]")))
      })
      assert.equal(await run("document.querySelectorAll('.tiptap [data-resize-container] .message-inline-emoticon').length"), 0)
      await run("(() => { const handle=document.querySelector('.tiptap [data-resize-handle]');handle.scrollIntoView({block:'center'});const r=handle.getBoundingClientRect();handle.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,clientX:r.x,clientY:r.y}));document.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.x-44,clientY:r.y-22}));document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,clientX:r.x-44,clientY:r.y-22})); })()")
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
      await click('.message-file-button')
      await waitFor(() => run("document.querySelectorAll('.compose-attachments li').length === 12"), '12 large attachment entries')
      await click('.compose-reservation input[type=checkbox]')
      await waitFor(() => run("document.querySelector('.compose-actions [type=submit]').textContent === '예약하기'"), 'reservation action')
      await click('.compose-actions [type=submit]:not(:disabled)')
      await waitFor(() => Boolean(replies.at(-1)?.scheduledFor), 'reservation submitted')
      assert.equal(replies.at(-1).attachmentIds.length, 12)
      const doc = JSON.stringify(replies.at(-1).richBody)
      assert.ok(doc.includes('#127e83'))
      const width = replies.at(-1).richBody.content.find(node => node.type === 'image').attrs.width
      assert.ok(width > 0 && width < 160, 'resized width saved')
      await waitFor(() => run("!!document.querySelector('.message-row .message-badges i[title]')"), 'scheduled item in sent messages')
      await click('.message-row')
      await waitFor(() => run("document.querySelectorAll('.message-detail-body img:not(.message-inline-emoticon)').length === 17"), 'reopened all 17 photos')
      assert.equal(await run("document.querySelector('.message-detail-body img[width]').width"), width)
      assert.ok(await run("!!document.querySelector('.mail-schedule-time')"))
      console.log('PASS: resized body photo, custom color, large multi-file selection and reopened server reservation')
    } finally {
      dialog.showOpenDialog = originalOpen
      for (const file of [...files, ...photos]) unlinkSync(file)
    }
  }
  await click('[aria-controls=hub-mail-navigation]')
  if (app.commandLine.hasSwitch('draft-create') || app.commandLine.hasSwitch('draft-restore')) {
    const mainRun = code => win.webContents.executeJavaScript(code)
    const nav = label => mainRun(`Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent.startsWith(${JSON.stringify(label)})).click()`)
    if (app.commandLine.hasSwitch('draft-create')) {
      await nav('새 쪽지')
      await click('.compose-contact')
      const created = popup()
      assert.ok(created && !created.isModal() && !created.getParentWindow())
      await mainRun("document.querySelector('.message-row').click()")
      await waitFor(() => mainRun("!!document.querySelector('.message-detail-body h3')"), 'primary mailbox usable')
      await nav('작성 중인 쪽지')
      assert.equal(popup().id, created.id)
      await click('.draft-pin')
      await waitFor(() => created.isAlwaysOnTop(), 'pinned independent window')
      const upload = join(sources, 'draft-source.txt'), photo = join(sources, 'draft.png')
      writeFileSync(upload, 'durable file bytes')
      writeFileSync(photo, nativeImage.createFromBitmap(Buffer.alloc(800, 255), {width:20, height:10}).toPNG())
      dialog.showOpenDialog = async (_window, opts) => ({ canceled:false, filePaths:[opts.filters ? photo : upload] })
      await click('.message-file-button')
      await waitFor(() => run("!!document.querySelector('.compose-attachments li')"), 'file attached')
      await click('.message-photo-button')
      await waitFor(() => run("!!document.querySelector('.tiptap img')"), 'photo attached')
      await run("document.querySelector('.tiptap').editor.chain().focus('end').toggleBold().insertContent('재시작 복원').run()")
      await click('.compose-reservation input[type=checkbox]')
      await waitFor(() => run("document.querySelector('.draft-window-tools [role=status]').textContent === '임시저장됨'"), 'automatic draft saved')
      unlinkSync(upload); unlinkSync(photo)
      await run("(() => { const input=document.querySelector('.compose-title-field input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'닫기 직전 제목');input.dispatchEvent(new Event('input',{bubbles:true})) })()")
      console.log('DRAFT_PROFILE=' + profile)
      // The normal application quit sequence must flush the latest keystroke.
      app.quit()
      await new Promise(() => {})
    } else {
      await nav('임시보관함')
      await waitFor(() => mainRun("document.querySelector('.draft-resume strong')?.textContent === '닫기 직전 제목'"), 'persisted final edit')
      assert.ok(await mainRun("document.querySelector('.draft-preview')?.textContent.includes('재시작 복원')"))
      assert.equal(existsSync(expiredFolder), false)
      assert.equal(await mainRun("document.querySelectorAll('.draft-row').length"), 2)
      await mainRun("const select = document.querySelector('[aria-label=\"쪽지 정렬\"]'); select.value='oldest'; select.dispatchEvent(new Event('change',{bubbles:true}))")
      await waitFor(() => mainRun("document.querySelector('.draft-resume strong')?.textContent === '2일 전 쪽지'"), 'oldest first')
      await mainRun("document.querySelector('.modal-head [aria-label=\"닫기\"]').click()")
      await nav('임시보관함')
      assert.equal(await mainRun("document.querySelector('.draft-resume strong').textContent"), '2일 전 쪽지')
      await mainRun("document.querySelector('.draft-delete').click()")
      await mainRun("document.querySelector('.draft-confirm .danger').click()")
      await waitFor(() => mainRun("document.querySelectorAll('.draft-row').length === 1"), 'remaining recent draft')
      await mainRun("document.querySelector('.draft-resume').click()")
      await waitFor(() => popup() && run("document.querySelector('.tiptap strong')?.textContent.includes('재시작 복원')"), 'restored formatting')
      assert.equal(await run("document.querySelector('.compose-attachments li .compose-file-name').textContent"), 'draft-source.txt')
      assert.equal(await run("document.querySelector('.tiptap img').naturalWidth"), 20)
      assert.ok(await run("document.querySelector('.compose-reservation input').checked"))
      assert.ok(await run("!!document.querySelector('.compose-recipient-chips button')"))
      const metadataDir = join(profile, 'message-drafts')
      const userFolder = join(metadataDir, readdirSync(metadataDir)[0])
      const dir = join(userFolder, readdirSync(userFolder)[0])
      const saved = JSON.parse(readFileSync(join(dir, 'draft.json')))
      assert.equal(readFileSync(join(dir, saved.draft.attachmentIds[0], 'content'), 'utf8'), 'durable file bytes')
      popup().close()
      await waitFor(() => !popup(), 'operating-system close saves draft')
      await nav('임시보관함')
      await mainRun("Array.from(document.querySelectorAll('.message-draft-list button')).find(b=>b.textContent==='삭제').click()")
      await mainRun("Array.from(document.querySelectorAll('.draft-confirm button')).find(b=>b.textContent==='취소').click()")
      assert.ok(await mainRun("!!document.querySelector('.draft-resume') && !document.querySelector('.draft-confirm')"))
      await mainRun("document.querySelector('.draft-delete').click()")
      await mainRun("Array.from(document.querySelectorAll('.message-draft-list button')).find(b=>b.textContent==='삭제 확인').click()")
      await waitFor(() => mainRun("!document.querySelector('.draft-resume')"), 'confirmed draft deletion')
      assert.equal(await mainRun("document.querySelector('.draft-empty .draft-new')?.textContent"), '새 쪽지')
      console.log('PASS: independent window, pin, focus, main mailbox, automatic quit flush, restart, rich photo, attachment copy, recipients, schedule and deletion')
      return
    }
  }
  if (process.argv.includes('--compose-controls')) {
    await run("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent === '새 쪽지').click()")
    await verifyComposeControls()
    return
  }
  if (app.commandLine.hasSwitch('forward-only') || app.commandLine.hasSwitch('reply-matrix') || resendMatrix) {
    const main = code => win.webContents.executeJavaScript(code)
    const nav = label => main(`[...document.querySelectorAll('#hub-mail-navigation button')].find(button => button.textContent.startsWith(${JSON.stringify(label)})).click()`)
    const openMessage = async (box, title) => {
      await nav(box)
      await waitFor(() => main(`(() => { const row = [...document.querySelectorAll('.message-row')].find(item => item.querySelector('strong').textContent === ${JSON.stringify(title)}); row?.click(); return !!row })()`), title)
      await waitFor(() => main("!!document.querySelector('.message-forward:not(:disabled)')"), 'forward action')
    }
    if (resendMatrix) {
      // Compare actual send requests, including people hidden by collapsed chips.
      const ids = new Set()
      const checkSend = async (to, copies) => {
        const before = replies.length
        await click('.compose-actions [type=submit]:not(:disabled)')
        assert.equal(replies.length, before + 1)
        const request = replies.at(-1)
        assert.ok(request.clientSendId && !ids.has(request.clientSendId))
        ids.add(request.clientSendId)
        assert.deepEqual([...request.recipientKeys].sort((a, b) => a - b), to)
        assert.deepEqual([...request.ccKeys].sort((a, b) => a - b), copies)
      }
      for (let i = 0; i < 2; i++) {
        await openMessage('보낸 쪽지', '보낸 서식 예제')
        await click('.message-resend')
        await checkSend(direct, cc)
      }
      console.log('PASS: two distinct resends included all 116 recipients and 3 CCs regardless of read or online state')
      await openMessage('보낸 쪽지', '보낸 서식 예제')
      await click('.message-forward')
      await waitFor(() => popup() && run("!!document.querySelector('.compose-bulk-actions input')"), 'forward directory')
      assert.equal(await run("document.querySelectorAll('.compose-recipient-chips button').length"), 0)
      await click('.compose-bulk-actions input')
      await checkSend([...direct, ...cc], [])
      console.log('PASS: forward started empty and included all 119 selected recipients')
      await openMessage('보낸 쪽지', '예전 보낸 쪽지')
      await click('.message-resend')
      await checkSend(direct, cc)
      console.log('PASS: repeated direct recipient in the stored list did not move anyone from CC to To')
      for (const [title, copies] of [['불완전한 수신 명단', [126]], ['불완전한 참조 명단', []]]) {
        await openMessage('보낸 쪽지', title)
        await click('.message-resend')
        await waitFor(() => popup() && run("document.querySelector('.tiptap')?.textContent.includes('명단 확인')"), title)
        assert.equal(await run("document.querySelector('.compose-actions [type=submit]').disabled"), true, title)
        await click('.compose-incomplete-recipients input')
        await checkSend([10], copies)
        assert.equal(replies.at(-1).acknowledgeIncompleteRecipients, true)
      }
      console.log('PASS: truncated To or CC data required review before resending')
      return
    }
    if (app.commandLine.hasSwitch('reply-matrix')) {
      const txt = '답장.txt', csv = '표 (둘째).csv'
      writeFileSync(join(sources,txt),Buffer.alloc(32768,65))
      writeFileSync(join(sources,csv),Buffer.alloc(98309,66))
      const pick = dialog.showOpenDialog
      let checked = 0
      try {
        for (const include of [true,false]) for (const named of [[],[txt],[csv],[txt,csv],[csv,txt]]) {
          for (const text of ['',`본문 '시험' & "확인"`]) {
            if (!text && !named.length) continue
            await openMessage('받은 쪽지','서식 예제')
            await main("document.querySelector('.mail-action-bar .primary').click()")
            await waitFor(() => popup() && run("!!document.querySelector('.compose-original .received-message-document b')"), 'reply ready')
            assert.equal(await run("document.querySelector('.compose-actions [type=submit]').disabled"),true)
            if (!include) await click('.compose-original-option span')
            if (text) await run(`document.querySelector('.tiptap').editor.chain().focus().insertContent(${JSON.stringify(text)}).run()`)
            if (named.length) {
              dialog.showOpenDialog = async () => ({ canceled:false,filePaths:named.map(name => join(sources,name)) })
              await click('.message-file-button')
              await waitFor(() => run("document.querySelectorAll('.compose-file-name').length").then(n=>n===named.length), 'files staged')
              assert.deepEqual(await run("[...document.querySelectorAll('.compose-file-name')].map(node=>node.textContent)"),named)
            }
            await click('.compose-actions [type=submit]:not(:disabled)')
            assert.equal(replies.length,++checked)
            const reply = replies.at(-1)
            assert.deepEqual(reply.recipientKeys,[7])
            assert.equal(reply.attachmentIds.length,named.length)
            assert.equal(reply.body.includes('원문 쪽지'),include)
            assert.equal(reply.body.includes("'정산' O'Neil ''연속'' 마지막 줄"),include)
            assert.ok(reply.body.startsWith(text || '[첨부파일]'))
            if (include && !text) {
              assert.equal(reply.richBody.content[0]?.content?.[0]?.text,'[첨부파일]','do not send the empty editor paragraph before the file caption')
              assert.equal(reply.richBody.content[1]?.type,'replyQuote')
            }
            await waitFor(() => run(`document.querySelectorAll('.message-row').length === ${checked+2} && document.querySelector('.message-row')?.textContent.includes('Re: 서식 예제')`), 'saved reply')
            await click('.message-row')
            await waitFor(() => run(`document.querySelector('.message-detail-body .received-message-document')?.textContent.trim().startsWith(${JSON.stringify(text || '[첨부파일]')})`), 'reopened reply body')
            assert.equal(await run("Boolean(document.querySelector('.message-detail-body hr + blockquote')?.textContent.includes('마지막 줄'))"),include)
            assert.deepEqual(await run("[...document.querySelectorAll('.message-attachments .message-file-name')].map(node=>node.textContent)"),named)
          }
        }
        assert.equal(checked,18)
        console.log('PASS: 18 mocked replies reopened with quote on/off, empty or typed reply, TXT, CSV, both file orders and no files')
      } finally { dialog.showOpenDialog = pick }
      return
    }
    const openForward = async title => {
      await main("document.querySelector('.message-forward').click()")
      await waitFor(() => popup() && run(`document.querySelector('.compose-title-field input')?.value === ${JSON.stringify('FW: ' + title)}`), title + ' in composer')
      assert.equal(popup().getTitle(), '쪽지 전달')
      assert.equal(await run("document.querySelector('.compose-actions [type=submit]').disabled"), true)
      assert.equal(await run("document.querySelectorAll('.compose-recipient-chips button').length"), 0)
    }
    await openMessage('받은 쪽지', '서식 예제')
    await openForward('서식 예제')
    await waitFor(() => run("document.querySelector('.tiptap img')?.naturalWidth === 2"), 'forwarded inline photo')
    assert.match(await run("document.querySelector('.tiptap').innerText"), /보낸 사람: 테스트[\s\S]*표 내용[\s\S]*마지막 줄/)
    assert.ok((await run("document.querySelector('.tiptap').innerText")).includes("'정산' O'Neil ''연속'' 마지막 줄"))
    assert.equal(await run("[...document.querySelectorAll('.tiptap strong')].some(node => node.textContent === '기존 서식')"), true)
    assert.doesNotMatch(await run("document.querySelector('.tiptap').innerText"), /숨김 정보/)
    assert.deepEqual(await run("[...document.querySelectorAll('.compose-file-name')].map(node => node.textContent)"), [files[0], files[2]])
    assert.match(await run("document.querySelector('.compose-forward-missing').textContent"), /재시도-쪽지첨부\.txt/)
    const first = popup()
    await main("document.querySelector('.message-forward').click()")
    assert.equal(BrowserWindow.getAllWindows().filter(w => w.getTitle() === '쪽지 전달').length, 1)
    await main("document.querySelector('.mail-action-bar .primary').click()")
    const reply = await waitFor(() => BrowserWindow.getAllWindows().find(window => window.getTitle() === '쪽지 답장'), 'separate reply window')
    reply.close()
    await waitFor(() => reply.isDestroyed(), 'closed independent reply')
    assert.equal(popup().id, first.id)
    await waitFor(() => run("document.querySelector('.draft-window-tools [role=status]').textContent === '임시저장됨'"), 'forward autosaved')
    const scope = await main('window.coolcalendar.getSnapshot().then(s => s.config.messageStateDbId)')
    const [draft] = await main(`window.coolcalendar.drafts.list(${JSON.stringify(scope)})`)
    const folder = join(profile, 'message-drafts', scope, draft.id)
    const saved = JSON.parse(readFileSync(join(folder, 'draft.json'), 'utf8')).draft
    assert.deepEqual(saved.attachmentIds.map(id => readFileSync(join(folder, id, 'content'), 'utf8')), ['data', 'last'])
    first.close()
    await waitFor(() => !popup(), 'closed forward')
    await nav('임시보관함')
    await click('.draft-resume')
    await waitFor(() => popup() && run("document.querySelector('.tiptap img')?.naturalWidth === 2"), 'restored forwarded photo')
    assert.deepEqual(await run("[...document.querySelectorAll('.compose-file-name')].map(node => node.textContent)"), [files[0], files[2]])
    await run("document.querySelector('.tiptap').editor.chain().focus('start').insertContent('전달 메모').run()")
    await click('.compose-contact')
    assert.equal(await run("document.querySelector('.compose-actions [type=submit]').disabled"), true)
    await click('.compose-forward-missing input')
    await click('.compose-actions [type=submit]:not(:disabled)')
    assert.equal(replies.at(-1).acknowledgeMissingFiles, true)
    assert.deepEqual(replies.at(-1).recipientKeys, [7])
    assert.match(replies.at(-1).body, /^전달 메모[\s\S]*기존 서식/)
    assert.ok(replies.at(-1).body.includes("'정산' O'Neil ''연속'' 마지막 줄"))
    assert.equal(replies.at(-1).attachmentIds.length, 2)

    await openMessage('보낸 쪽지', '보낸 서식 예제')
    await openForward('보낸 서식 예제')
    assert.match(await run("document.querySelector('.tiptap').innerText"), /받는 사람: 테스트[\s\S]*보낸 강조/)
    assert.deepEqual(await run("[...document.querySelectorAll('.compose-file-name')].map(node => node.textContent)"), ['별칭.xlsx'])
    await click('.compose-contact')
    await click('.compose-actions [type=submit]:not(:disabled)')
    assert.equal(replies.at(-1).title, 'FW: 보낸 서식 예제')
    assert.match(replies.at(-1).body, /보낸 강조/)
    assert.ok(replies.at(-1).body.includes("''의도한 두 개''"))
    assert.equal(replies.at(-1).attachmentIds.length, 1)
    console.log('PASS: received and sent forwarding, blank recipients, body editing, formatting, photo, available and missing attachments, draft restore, and mocked send')
    return
  }
  await click('.message-row')
  await waitFor(() => run("!!document.querySelector('.received-message-document img')?.naturalWidth"), 'formatted message and inline photo')
  const actual = await run(`(() => {
    const body = document.querySelector('.received-message-document')
    const font = getComputedStyle(body.querySelector('b')), emphasis = getComputedStyle(body.querySelector('u'))
    return [font.fontFamily, font.color, font.fontSize, font.fontWeight, emphasis.fontSize, emphasis.fontStyle,
      emphasis.color, emphasis.textDecorationLine, getComputedStyle(body.querySelector('p span')).backgroundColor,
      getComputedStyle(body.querySelector('p')).textAlign, body.querySelector('td').colSpan,
      body.innerText.includes('마지막 줄'), body.innerText.includes('숨김 정보')]
  })()`)
  assert.deepEqual(actual, ['바탕', 'rgb(20, 86, 120)', '24px', '700', '24px', 'italic', 'rgb(160, 32, 64)', 'underline', 'rgb(255, 240, 170)', 'center', 2, true, false])
  // Generate and display the real PDF. Intercept output devices to avoid physical jobs.
  let job
  const originalPrint = win.webContents.print
  win.webContents.print = (options, callback) => { job = {options, callback} }
  win.webContents.getPrintersAsync = async () => [{name:'QA-device',displayName:'테스트 프린터'}]
  const choose = destination => run(`(() => {
    const select = document.querySelector('.message-preview-actions select')
    select.value = ${JSON.stringify(destination)}
    select.dispatchEvent(new Event('change', {bubbles:true}))
  })()`)
  const rendered = () => run("!!document.querySelector('.message-preview-paper canvas:not([hidden])')")
  async function openPrint() {
    job = undefined
    await click('.message-print:not(:disabled)')
    await waitFor(rendered, 'first PDF page drawn in app')
    assert.equal(job, undefined)
    assert.ok(await run(`(() => {
      const canvas=document.querySelector('.message-preview-paper canvas')
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
      let ink=0
      for (let i=0;i<pixels.length;i+=4) if (pixels[i]<180 && pixels[i+3]===255) ink++
      return ink>300
    })()`))
  }
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.recipient-block li'), e => e.innerText)"), ['수신테스트', '참조테스트'])
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.attachment-file b'), e => e.textContent)"), files)
  const richHeight = () => run("document.querySelector('.received-message-document b').getBoundingClientRect().height")
  const originalHeight = await richHeight()
  await click('.mail-size button:last-child')
  await waitFor(async () => await richHeight() > originalHeight, 'formatted text enlarges')
  await click('.mail-size button:nth-child(2)')
  await waitFor(async () => await richHeight() === originalHeight, 'formatted text resets')
  if (app.commandLine.hasSwitch('reader-only')) {
    console.log('PASS: formatted body zoom and reset, inline photo, recipient rows and attachment list')
    return
  }
  const oldOpen = dialog.showOpenDialog
  let canceled = true, folder = destination, prompts = 0
  dialog.showOpenDialog = async (_win, options) => {
    assert.ok(options.properties.includes('openDirectory'))
    prompts++
    return { canceled, filePaths: canceled ? [] : [folder] }
  }
  const downloadAll = '.message-file-download-all:not(:disabled)'
  await click(downloadAll)
  await waitFor(async () => prompts === 1 && await run(`!!document.querySelector('${downloadAll}')`), 'cancel folder selection')
  assert.deepEqual(readdirSync(destination), [files[0]])
  canceled = false
  await click(downloadAll)
  const status = () => run("document.querySelector('.message-download-result [role=status]')?.textContent")
  await waitFor(async () => await status() === '2개 저장 · 1개 실패', 'save available attachments despite missing file')
  assert.equal(readFileSync(join(destination, 'staff-list (2).xlsx'), 'utf8'), 'data')
  assert.equal(readFileSync(join(destination, files[0]), 'utf8'), 'existing')
  assert.equal(readFileSync(join(destination, files[2]), 'utf8'), 'last')
  writeFileSync(join(sources, files[1]), 'more')
  await click('.message-download-result button')
  await waitFor(async () => await status() === '3개 저장', 'retry only the missing attachment')
  assert.equal(readFileSync(join(destination, files[1]), 'utf8'), 'more')
  assert.equal(readdirSync(destination).length, 4)
  folder = sources
  await click(downloadAll)
  await waitFor(async () => await status() === '3개 저장' && await run("document.querySelector('.message-download-result [role=status]').title") === sources, 'save all in the original folder')
  assert.equal(readdirSync(sources).length, 3)
  dialog.showOpenDialog = oldOpen
  await click('.hub-profile-trigger')
  await click('#school-account-options button')
  await click('.settings-nav [id$="-general-tab"]')
  assert.ok(await run("document.querySelector('.settings-pane').innerText.includes('받은 쪽지 첨부파일 자동 다운로드')"))
  await click('.settings-actions .secondary')
  console.log('PASS: batch attachment download, cancellation, name collision, partial failure, retry, existing files and settings scope')
  win.showInactive()
  await openPrint()
  const canvasSize = () => run(`(() => {
    const paper = document.querySelector('.message-preview-paper')
    const canvas = paper.querySelector('canvas'), rect = canvas.getBoundingClientRect()
    return {width:rect.width, height:rect.height, available:paper.clientHeight, pixels:canvas.width, expected:Math.round(rect.width * devicePixelRatio)}
  })()`)
  const waitForSharpPage = () => waitFor(async () => {
    const size = await canvasSize()
    return size.width > 0 && Math.abs(size.pixels - size.expected) <= 1
  }, 'PDF rasterized at the displayed device pixel width')
  await waitForSharpPage()
  const fitted = await canvasSize()
  assert.ok(fitted.height > 0 && fitted.height <= fitted.available)
  await click('.message-preview-fit button:nth-child(2)')
  await waitFor(async () => (await canvasSize()).width > fitted.width, 'fit to width enlarges the document')
  await waitForSharpPage()
  await click('.message-preview-fit button:first-child')
  await waitFor(async () => Math.abs((await canvasSize()).width - fitted.width) < 2, 'return to full page')
  const anchorY = await run(`(() => {
    const sheet = document.querySelector('.message-preview-sheet')
    const rect = sheet.getBoundingClientRect(), clientY = Math.round(rect.top + rect.height * .65)
    sheet.dispatchEvent(new MouseEvent('click', {bubbles:true, detail:1, clientY}))
    return clientY
  })()`)
  await waitFor(() => run(`(() => {
    const paper = document.querySelector('.message-preview-paper')
    const rect = paper.querySelector('canvas').getBoundingClientRect()
    return paper.querySelector('button').dataset.fit === 'width' && paper.scrollTop > 0 && Math.abs(rect.top + rect.height * .65 - ${anchorY}) < 3
  })()`), 'zoom keeps the selected line in sight')
  await waitForSharpPage()
  await click('.message-preview-sheet')
  await waitFor(async () => Math.abs((await canvasSize()).width - fitted.width) < 2, 'click to restore full page')
  const originalBounds = win.getBounds()
  if (originalBounds.height > 780) {
    try {
      win.setSize(originalBounds.width, originalBounds.height - 100)
      await waitFor(async () => (await canvasSize()).height < fitted.height - 5, 'full page follows resized window')
      await waitForSharpPage()
    } finally { win.setBounds(originalBounds) }
    await waitFor(async () => Math.abs((await canvasSize()).height - fitted.height) < 2, 'restore preview dimensions')
    await waitForSharpPage()
  }
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.received-message-printout dt'), e => e.textContent)"), ['보낸 사람', '받은 시각'])
  assert.deepEqual(await run(`(() => {
    const paper = document.querySelector('.received-message-printout')
    return [paper.querySelector('h1').textContent, paper.querySelector('dl').textContent.includes('테스트'),
      paper.querySelector('dl').textContent.includes('14:30'), paper.querySelector('td').colSpan,
      paper.querySelector('img').naturalWidth, paper.textContent.includes('숨김 정보')]
  })()`), ['서식 예제', true, true, 2, 2, false])
  win.webContents.debugger.attach('1.3')
  try {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {media:'print'})
    assert.deepEqual(await run("Array.from(document.body.children).filter(e=>e.getClientRects().length).map(e=>e.className)"), ['received-message-printout'])
  } finally { win.webContents.debugger.detach() }
  await choose('system')
  await click('.message-preview-output .primary')
  await waitFor(() => job, 'optional system print dialog')
  assert.equal(job.options.silent, false)
  job.callback(false, 'Print job canceled')
  await waitFor(() => run("!document.querySelector('.message-preview-output .primary').disabled"), 'canceled settings returned to preview')
  assert.equal(await run("!!document.querySelector('.modal [role=alert]')"), false)
  const saved = join(profile,'rich.pdf')
  const oldSave = dialog.showSaveDialog
  dialog.showSaveDialog = async () => ({ canceled:false, filePath:saved })
  await click('.message-preview-output .secondary')
  await waitFor(() => run("!document.querySelector('.received-message-printout')"), 'PDF saved, preview closed')
  assert.equal(readFileSync(saved).subarray(0,5).toString(), '%PDF-')
  dialog.showSaveDialog = oldSave
  await click('.message-row:nth-of-type(2)')
  await waitFor(() => run("document.querySelector('.unified-message-detail .message-body')?.textContent.endsWith('LAST PRINT LINE')"), 'plain text fallback')
  await openPrint()
  assert.equal(await run("document.querySelector('.received-message-printout .print-plain-body').textContent"), longBody)
  const pdf = await win.webContents.printToPDF({pageSize:'A4',printBackground:true})
  assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length > 1, 'long message paginates')
  writeFileSync(join(profile,'plain.pdf'), pdf)
  await click('[aria-label="다음 페이지"]')
  await waitFor(() => run("!!document.querySelector('canvas:not([hidden])[aria-label$=\"2쪽\"]')"), 'second PDF page drawn')
  await click('[aria-label="이전 페이지"]')
  await waitFor(() => run("document.querySelector('.message-preview-paper canvas').getAttribute('aria-label').endsWith('1쪽')"), 'return to first page')
  await run(`(() => {
    const select = document.querySelector('[aria-label="페이지 선택"]')
    select.value = select.options[select.length - 1].value
    select.dispatchEvent(new Event('change', { bubbles:true }))
  })()`)
  await waitFor(() => run("document.querySelector('[aria-label=\"다음 페이지\"]').disabled && document.querySelector('.message-preview-paper canvas').getAttribute('aria-label').endsWith(document.querySelector('[aria-label=\"페이지 선택\"]').value + '쪽')"), 'jump to last page')
  await choose('printer:QA-device')
  await click('.message-preview-output .primary')
  await waitFor(() => job, 'explicit print confirmation')
  assert.deepEqual([job.options.silent,job.options.deviceName,job.options.pageSize],[true,'QA-device','A4'])
  job.callback(false, 'Print job failed')
  await waitFor(() => run("document.querySelector('.modal [role=alert]')?.textContent.includes('인쇄하지 못했습니다')"), 'output error')
  job = undefined
  await click('.message-preview-output .primary')
  await waitFor(() => job, 'retry')
  job.callback(true, '')
  await waitFor(() => run("!document.querySelector('.received-message-printout')"), 'print completed')
  await openPrint()
  await click('.modal-head [aria-label="닫기"]')
  await waitFor(() => run("!document.querySelector('.received-message-printout')"), 'dismiss without a print job')
  assert.equal(job, undefined)
  console.log('PASS: PDF preview renders rich and paginated messages, saves PDF, selects printer, handles cancel and retry')
  await run("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent === '보낸 쪽지').click()")
  await waitFor(() => run("document.querySelector('.message-row')?.textContent.includes('보낸 서식 예제')"), 'sent mailbox')
  for (let attempt = 0; attempt < 2; attempt++) {
    await click('.message-row')
    await waitFor(() => run("document.querySelector('.message-detail-body p span')?.textContent === '보낸 강조'"), 'sent rich content')
    const styles = await run(`(() => {
      const span = document.querySelector('.message-detail-body p span')
      const styled = getComputedStyle(span), normal = getComputedStyle(span.parentElement)
      return [styled.fontFamily, styled.color, styled.fontSize, normal.fontSize, normal.color !== styled.color]
    })()`)
    assert.deepEqual(styles, ['돋움', 'rgb(104, 68, 165)', '20px', '14px', true])
    if (attempt === 0) {
      const sentFolder = join(profile, 'sent-attachments')
      mkdirSync(sentFolder)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sentFolder] })
      await click(downloadAll)
      await waitFor(async () => await status() === '1개 저장', 'save sent attachment from original')
      assert.equal(readFileSync(join(sentFolder, files[0]), 'utf8'), 'data')
      dialog.showOpenDialog = oldOpen
      await openPrint()
      assert.deepEqual(await run("Array.from(document.querySelectorAll('.received-message-printout dt'), e => e.textContent)"), ['보낸 시각'])
      const content = await run("document.querySelector('.received-message-printout').textContent")
      assert.match(content, /보낸 서식 예제/)
      assert.match(content, /보낸 강조/)
      assert.match(content, /16:45/)
      assert.doesNotMatch(content, /테스트|staff-list\.xlsx|받는 사람|첨부파일/)
      const sentPdf = join(profile, 'sent.pdf')
      dialog.showSaveDialog = async () => ({canceled:false, filePath:sentPdf})
      await click('.message-preview-output .secondary')
      await waitFor(() => run("!document.querySelector('.received-message-printout')"), 'saved sent PDF without selecting a printer')
      assert.equal(readFileSync(sentPdf).subarray(0,5).toString(), '%PDF-')
      dialog.showSaveDialog = oldSave
    }
    await click('.message-row:nth-of-type(2)')
    await waitFor(() => run("document.querySelector('.message-detail-body .message-body')?.textContent === '예전 보낸 본문'"), 'sent plain text fallback')
    if (attempt === 0) {
      await openPrint()
      assert.equal(await run("document.querySelector('.received-message-printout .print-plain-body').textContent"), '예전 보낸 본문')
      await choose('printer:QA-device')
      await click('.message-preview-output .primary')
      await waitFor(() => job, 'print selected sent message')
      assert.equal(job.options.deviceName, 'QA-device')
      job.callback(true, '')
      await waitFor(() => run("!document.querySelector('.received-message-printout')"), 'sent print completed')
    }
  }
  win.webContents.print = originalPrint
  console.log('PASS: received and sent messages with overlapping keys, reopening with composed styles, and plain text fallbacks')
  for (const include of [true, false]) {
    await run("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent === '받은 쪽지').click()")
    await waitFor(() => run("document.querySelector('.message-row')?.textContent.includes('서식 예제')"), 'received mailbox')
    await click('.message-row')
    await click('.mail-action-bar .primary:not(:disabled)')
    await waitFor(() => run("!!document.querySelector('.compose-original .received-message-document b')"), 'formatted original in reply')
    assert.equal(await run("document.querySelector('.compose-original').getBoundingClientRect().top >= document.querySelector('.tiptap').getBoundingClientRect().top"), true)
    assert.equal(await run("document.querySelector('.compose-actions [type=submit]').disabled"), true)
    assert.deepEqual(await run(`(() => {
      const checkbox = document.querySelector('.compose-original-option input').getBoundingClientRect()
      const label = document.querySelector('.compose-original-option span').getBoundingClientRect()
      const aligned = Math.abs(checkbox.top + checkbox.height / 2 - label.top - label.height / 2) < 1
      return [Math.round(checkbox.width), Math.round(checkbox.height), aligned, label.height < 20]
    })()`), [14, 14, true, true])
    if (!include) await click('.compose-original-option span')
    await run("document.querySelector('.tiptap').focus(); document.execCommand('insertText', false, '확인했습니다.')")
    await click('.compose-actions [type=submit]:not(:disabled)')
    await waitFor(() => run("document.querySelector('.message-row')?.textContent.includes('Re: 서식 예제')"), 'saved reply')
    await click('.message-row')
    await waitFor(() => run("document.querySelector('.message-detail-body .received-message-document')?.textContent.startsWith('확인했습니다.')"), 'reopened reply')
    assert.equal(await run("Boolean(document.querySelector('.message-detail-body hr + blockquote')?.textContent.includes('마지막 줄'))"), include)
    assert.equal(replies.at(-1).body.includes('원문 쪽지'), include)
  }
  console.log('PASS: original below the reply editor, empty reply guard, quoted and unquoted mock sends reopened in sent mail')

  // The app embeds the PNG. Recipients must be able to read it with no sticker library installed.
  const documents = app.getPath('documents')
  const testDocuments = join(profile, 'documents')
  mkdirSync(testDocuments)
  await run("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent === '새 쪽지').click()")
  await click('.compose-contact')
  const installed = await run("window.coolcalendar.listMessageEmoticonPacks().then(packs => packs.map(p => p.id))")
  async function assertToolbar() {
    const labels = await run("Array.from(document.querySelectorAll('.message-rich-toolbar button')).filter(b => !b.closest('[popover]')).map(b => (b.getAttribute('aria-label') || b.textContent).trim())")
    assert.ok(labels.includes('이모티콘'))
    assert.ok(!labels.some(label => /목록|최근 사용/.test(label)))
  }
  async function openRecent() {
    await click('.message-emoticon-trigger')
    await run("Array.from(document.querySelectorAll('.message-emoticon-views button')).find(b => b.textContent.trim() === '최근 사용').click()")
  }
  await assertToolbar()
  async function assertAnchored() {
    const selector = '.message-emoticon-trigger'
    await waitFor(() => run(`(() => {
      const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      const p = document.querySelector('.message-emoticon-menu').getBoundingClientRect()
      const expectedX = Math.max(8, Math.min(b.x + (b.width - p.width) / 2, innerWidth - p.width - 8))
      return Math.abs(p.x - expectedX) < 2 && Math.min(Math.abs(p.top - b.bottom - 6), Math.abs(b.top - p.bottom - 6)) < 2 &&
        p.top >= 7 && p.bottom <= innerHeight - 7
    })()`), 'picker follows its trigger and stays on screen').catch(async error => {
      const geometry = await run(`[innerWidth, innerHeight, document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON(), document.querySelector('.message-emoticon-menu').getBoundingClientRect().toJSON(), document.querySelector('.message-emoticon-menu').getAttribute('style')]`)
      throw new Error(error.message + ' ' + JSON.stringify(geometry))
    })
  }
  if (installed.length) {
    await click('.message-emoticon-trigger')
    await waitFor(() => run("!!document.querySelector('.message-emoticon-grid img')?.naturalWidth"), 'installed CoolMessenger pack')
    await assertAnchored()
    const bounds = await run("document.querySelector('.message-emoticon-menu').getBoundingClientRect().toJSON()")
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.width >= 250)
    assert.ok(await run("document.querySelector('.message-emoticon-menu').getBoundingClientRect().bottom <= innerHeight"))
    const rect = Object.fromEntries(['x','y','width','height'].map(key => [key, Math.round(bounds[key])]))
    writeFileSync(join(profile, 'installed-emoticons.png'), (await activeWindow().webContents.capturePage(rect)).toPNG())
    console.log('PASS: installed CoolMessenger picker, ' + installed.length + ' packs; preview in ' + profile)
    await click('.message-emoticon-menu header button')
    await waitFor(() => run("!document.querySelector('.message-emoticon-menu:popover-open')"), 'picker closed')
  }
  app.setPath('documents', testDocuments)
  await openRecent()
  await waitFor(() => run("document.querySelector('.message-emoticon-status')?.textContent.includes('아직 사용한 이모티콘이 없습니다')"), 'empty recent list')
  await assertAnchored()
  await click('.message-emoticon-trigger')
  await waitFor(() => run("document.querySelector('.message-emoticon-status')?.textContent.includes('저장된 기본 이모티콘이 없습니다')"), 'missing local library')
  const base = join(testDocuments, 'CoolMessenger Files', 'Stickers', 'fixture')
  for (const [pack, size] of [['emoticonA', 25], ['stickerA', 110]]) {
    const dir = join(base, pack, 'image_pack')
    mkdirSync(dir, { recursive: true })
    const png = nativeImage.createFromBitmap(Buffer.alloc(size * size * 4, 255), { width:size, height:size }).toPNG()
    writeFileSync(join(dir, pack + '_001.png'), png)
  }
  await click('.message-emoticon-status button')
  await click('.message-emoticon-grid button')
  await waitFor(() => run("document.querySelector('.tiptap .message-inline-emoticon')?.naturalWidth === 25"), 'small emoticon inserted')
  await click('.compose-actions [type=submit]:not(:disabled)')
  await waitFor(() => run("document.querySelector('.message-row')?.textContent.includes('[이모티콘]')"), 'emoticon-only send')
  assert.equal(replies.at(-1).title, '[이모티콘]')
  assert.equal(replies.at(-1).body, '[이모티콘]')
  assert.deepEqual(replies.at(-1).attachmentIds, [])
  const mailbox = new Database(dbPath)
  const body = mailbox.prepare('SELECT MessageBody FROM tbl_send ORDER BY MessageKey DESC LIMIT 1').pluck().get()
  mailbox.prepare("INSERT INTO tbl_recv (MessageKey, MemoID, IsUnRead, Sender, SenderKey, Title, MessageText, MessageBody) VALUES (3, 3, 0, '테스트', '1|7|', '이모티콘 수신', '[이모티콘]', ?)").run(body)
  mailbox.close()
  app.setPath('documents', profile)
  await run("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent === '받은 쪽지').click()")
  await waitFor(() => run("document.querySelector('.message-row')?.textContent.includes('이모티콘 수신')"), 'received test message')
  await click('.message-row')
  await waitFor(() => run("document.querySelector('.message-detail-body img[alt=이모티콘]')?.naturalWidth === 25"), 'recipient sees the image without a local pack')
  app.setPath('documents', testDocuments)
  await click('.mail-action-bar .primary:not(:disabled)')
  await waitFor(() => run("!!document.querySelector('.tiptap')"), 'reply editor')
  await assertToolbar()
  await run("const area = document.querySelector('.tiptap'); area.focus(); document.execCommand('insertText', false, '가나'); window.getSelection().collapse(area.querySelector('p').firstChild, 1)")
  await click('.message-emoticon-trigger')
  await click('.message-emoticon-packs [aria-label="스티커 A"]')
  await click('.message-emoticon-grid [aria-label="스티커 A · 1 넣기"]')
  await waitFor(() => run("document.querySelector('.tiptap .message-inline-emoticon')?.naturalWidth === 110"), 'reply sticker')
  assert.deepEqual(await run("Array.from(document.querySelector('.tiptap p').childNodes, n => n.nodeName === 'IMG' ? '그림' : n.textContent)"), ['가', '그림', '나'])
  await click('.compose-actions [type=submit]:not(:disabled)')
  await waitFor(() => run("document.querySelector('.message-row')?.textContent.includes('Re: 이모티콘 수신')"), 'sent sticker reply')
  await click('.message-row')
  await waitFor(() => run("document.querySelector('.message-detail-body img[alt=이모티콘]')?.naturalWidth === 110"), 'reopened sticker reply')
  assert.match(replies.at(-1).body, /^가\[이모티콘\]나/)
  const stickerFolder = join(base, 'stickerA', 'image_pack')
  writeFileSync(join(stickerFolder, 'stickerA_002.png'), readFileSync(join(stickerFolder, 'stickerA_001.png')))
  writeFileSync(join(base, 'Sticker.ini'), '[STICKER_LATELY]\r\n1=https://example.invalid/stickerA/image_pack/stickerA_002.png\r\n0=https://example.invalid/stickerA/image_pack/stickerA_001.png\r\n2=https://example.invalid/stickerA/image_pack/stickerA_099.png\r\n')
  await run("Array.from(document.querySelectorAll('#hub-mail-navigation button')).find(b => b.textContent === '새 쪽지').click()")
  await openRecent()
  const recentLabels = () => run("Array.from(document.querySelectorAll('.message-emoticon-grid button'), b => b.title)")
  await waitFor(async () => (await recentLabels()).length === 3, 'local and original recent picks restored in a new composer')
  assert.deepEqual(await recentLabels(), ['스티커 A · 1', '이모티콘 A · 1', '스티커 A · 2'])
  await assertAnchored()
  const windowSize = activeWindow().getContentSize()
  activeWindow().setContentSize(1040, 680)
  await waitFor(() => run('innerWidth === 1040 && innerHeight === 680'), 'compact window')
  await assertAnchored()
  activeWindow().setContentSize(...windowSize)
  await waitFor(() => run(`innerWidth === ${windowSize[0]} && innerHeight === ${windowSize[1]}`), 'restored window')
  await assertAnchored()
  const start = await run("(() => { const r = document.querySelector('.message-emoticon-menu header').getBoundingClientRect(); return {x:r.x+30, y:r.y+r.height/2} })()")
  const before = await run("document.querySelector('.message-emoticon-menu').getBoundingClientRect().x")
  activeWindow().webContents.debugger.attach('1.3')
  try {
    const mouse = data => activeWindow().webContents.debugger.sendCommand('Input.dispatchMouseEvent', data)
    await mouse({type:'mousePressed', ...start, button:'left', buttons:1, clickCount:1})
    await mouse({type:'mouseMoved', x:start.x-60, y:start.y+16, button:'left', buttons:1})
    await mouse({type:'mouseReleased', x:start.x-60, y:start.y+16, button:'left'})
    await waitFor(() => run(`Math.abs(document.querySelector('.message-emoticon-menu').getBoundingClientRect().x - (${before} - 60)) < 2`), 'picker moved with its title')
  } finally { activeWindow().webContents.debugger.detach() }
  await click('.message-emoticon-grid [aria-label="이모티콘 A · 1 넣기"]')
  await waitFor(() => run("document.querySelector('.tiptap .message-inline-emoticon')?.naturalWidth === 25"), 'insertion from recent list')
  const pickerOpen = () => run("!!document.querySelector('.message-emoticon-menu:popover-open')")
  assert.ok(await pickerOpen(), 'selecting a picture keeps the picker open')
  assert.equal(await run("document.querySelector('.message-emoticon-menu').dataset.placement"), 'free')
  activeWindow().webContents.debugger.attach('1.3')
  try {
    const input = (name, data) => activeWindow().webContents.debugger.sendCommand('Input.' + name, data)
    async function clickAt(x, y) {
      await input('dispatchMouseEvent', {type:'mousePressed', x, y, button:'left', buttons:1, clickCount:1})
      await input('dispatchMouseEvent', {type:'mouseReleased', x, y, button:'left', clickCount:1})
    }
    async function clickField(selector) {
      const point = await run(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)})
        const r = field.getBoundingClientRect()
        for (const x of [r.right - 8, r.left + 8]) {
          const y = r.top + 8
          if (field.contains(document.elementFromPoint(x, y))) return { x, y }
        }
      })()`)
      assert.ok(point, selector + ' is reachable beside the picker')
      await clickAt(point.x, point.y)
    }
    await clickAt(2, 2)
    assert.ok(await pickerOpen())
    assert.equal(await run("!!document.querySelector('.compose-discard')"), false)
    await clickField('.compose-title-field input')
    await input('insertText', {text:'확인용'})
    assert.equal(await run("document.querySelector('.compose-title-field input').value"), '확인용')
    assert.ok(await pickerOpen(), 'typing in the subject keeps the picker open')
    await clickField('.tiptap')
    await input('dispatchKeyEvent', {type:'keyDown', key:'End', code:'End', windowsVirtualKeyCode:35})
    await input('dispatchKeyEvent', {type:'keyUp', key:'End', code:'End', windowsVirtualKeyCode:35})
    await input('insertText', {text:'확인'})
    assert.ok(await pickerOpen(), 'editing the message keeps the picker open')
    await click('.message-emoticon-grid [aria-label="이모티콘 A · 1 넣기"]')
    await waitFor(() => run("document.querySelectorAll('.tiptap .message-inline-emoticon').length === 2"), 'repeat insertion from the same open picker')
    assert.deepEqual(await run("Array.from(document.querySelector('.tiptap p').childNodes).filter(n => n.nodeType === 3 || n.classList?.contains('message-inline-emoticon')).map(n => n.alt || n.textContent)"), ['이모티콘 A · 1', '확인', '이모티콘 A · 1'])
    await openRecent()
    assert.equal(await run("document.querySelector('.message-emoticon-menu:popover-open')?.dataset.placement"), 'free')
    await input('dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27})
    await input('dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27})
    await waitFor(async () => !await pickerOpen(), 'Escape closes the picker')
    assert.ok(await run("!!document.querySelector('.tiptap') && !document.querySelector('.compose-discard')"), 'the draft stays open')
  } finally { activeWindow().webContents.debugger.detach() }
  await openRecent()
  await waitFor(async () => (await recentLabels()).length === 3, 'recent list reopened')
  assert.deepEqual(await recentLabels(), ['이모티콘 A · 1', '스티커 A · 1', '스티커 A · 2'])
  await assertAnchored()
  await click('[aria-label="이모티콘 닫기"]')
  await waitFor(async () => !await pickerOpen(), 'close button dismisses the picker')
  console.log('PASS: picker stays open while typing, switching views, and inserting multiple emoticons at the caret')
  console.log('PASS: compose and reply toolbars, recent tab inside picker, native history, reuse order, responsive positioning and dragging')
  await verifyComposeControls()
  app.setPath('documents', documents)
  console.log('PASS: empty library, reload, pack switching, inline caret insertion, and emoticon-only mail on a recipient without local packs')
}

verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
