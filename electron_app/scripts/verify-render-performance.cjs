// Run with electron-vite dev --entry scripts/verify-render-performance.cjs.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, BrowserWindow, dialog } = require('electron')
const profile = mkdtempSync(join(tmpdir(), 'render-perf-'))
app.setPath('userData', profile)
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)
async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    const result = await check()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out: ' + label)
}
async function verify() {
  const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
  const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
  const db = openStore(':memory:')
  await initializeAdmin(db, 'admin', 'fixture-password')
  const config = join(profile, 'server.json')
  const server = createSchoolServer({ db, tls: schoolTls(config, {}, '127.0.0.1') })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  try {
    const address = 'https://127.0.0.1:' + server.address().port
    process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE = join(profile,'deployment.json')
    writeFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE, JSON.stringify({serverUrl:address,certificateAuthority:schoolAuthority(config,{})}))
    writeFileSync(join(profile,'school-connection.json'),JSON.stringify({serverUrl:address,username:'admin'}))
    const dbPath = join(profile,'fixture.udb')
    const mailbox = new (require('better-sqlite3'))(dbPath)
    mailbox.exec(`
      CREATE TABLE tbl_member (K_MemberID INTEGER, MemberName TEXT);
      CREATE TABLE tbl_recv (MessageKey INTEGER, MemoID INTEGER, IsUnRead INTEGER, Sender TEXT, SenderKey TEXT, Title TEXT, ReceiveDate TEXT, MessageText TEXT, FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, MessageBody TEXT);
      CREATE TABLE tbl_send (MessageKey INTEGER, MemoID INTEGER, Receiver TEXT, ReceiverKey TEXT, Title TEXT, SendDate TEXT, MessageText TEXT, FilePath TEXT, LinkURL TEXT, AnswerBack TEXT, MessageBody TEXT);
    `)
    const add = mailbox.prepare("INSERT INTO tbl_recv (MessageKey,MemoID,Sender,SenderKey,IsUnRead,Title,ReceiveDate,MessageText) VALUES (?,?,'교무부 김선생','|1|21|',0,?,'2026/12/16 08:20:03',?)")
    mailbox.transaction(() => {
      for (let i = 1; i <= 500; i++) add.run(i, i, '교내 행사 안내 ' + i, i % 4 ? '학교 행사 관련 안내사항을 확인해주세요. '.repeat(18) : '짧은 본문')
    })()
    mailbox.close()
    const user = db.prepare("SELECT id FROM users WHERE username='admin'").get().id
    const task = db.prepare("INSERT INTO tasks(id,creator_id,title,description,kind,due_date,due_time,created_at,updated_at) VALUES (?,?,?,'안내','shared',?,'',?,?)")
    const assign = db.prepare("INSERT INTO members(task_id,user_id,role) VALUES (?,?,'assignee')")
    const now = new Date().toISOString()
    for (let i = 0; i < 100; i++) {
      const id = require('node:crypto').randomUUID()
      task.run(id, user, '학년 안내 업무 ' + i + (i % 9 ? '' : ' 긴 제목'.repeat(12)), new Date(Date.now() + i*86400000).toISOString().slice(0,10), now, now)
      assign.run(id, user)
    }
    writeFileSync(join(profile,'config.json'), JSON.stringify({dbPath}))
    const started = performance.now()
    await import('../out/main/index.js')
    const main = Math.round(performance.now() - started)
    const win = await until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)), 'dev window')
    win.webContents.setBackgroundThrottling(false)
    win.setContentSize(1360, 860)
    const run = code => win.webContents.executeJavaScript(code).catch(error => { console.error(code); throw error })
    const errors = []
    let phase = 'startup'
    win.webContents.on('console-message', details => {
      if (details.level === 'error') errors.push(phase + ' ' + details.message)
    })
    const capture = async label => {
      if (process.env.PERF_SHOTS) writeFileSync(join(process.env.PERF_SHOTS, label + '.png'), (await win.webContents.capturePage()).toPNG())
    }
    const waitFor = code => until(() => run(code), code)
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
    await waitFor("document.querySelector('form.work-login input[autocomplete=username]')?.value === 'admin'")
    const login = Math.round(performance.now() - started)
    const resources = await run("performance.getEntriesByType('resource').map(e=>e.name)")
    const mainModules = Object.keys(require.cache)
    const startup = { main, login, resources: resources.length, tiptap: resources.filter(r=>r.includes('tiptap')).length,
      exceljs: mainModules.some(p=>p.includes('exceljs')), googleAuth: mainModules.some(p=>p.includes('google-auth-library')) }
    console.log('startup', JSON.stringify(startup))
    if (process.argv.includes('--startup')) return
    await run(`const field = document.querySelector('form.work-login input[type=password]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'fixture-password'); field.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('form.work-login').requestSubmit()`)
    await waitFor("!!document.querySelector('.messenger-account-form .secondary')")
    await run("document.querySelector('.messenger-account-form .secondary').click()")
    win.showInactive()
    await waitFor("!!document.querySelector('.home-edit-entry')")
    if (process.argv.includes('--compose')) {
      await waitFor('!!document.querySelector(".hub-new-message")')
      const scope = await run("window.coolcalendar.getSnapshot().then(s => s.config.messageStateDbId)")
      const drafts = () => run('window.coolcalendar.drafts.list(' + JSON.stringify(scope) + ')')
      const samples = []
      const standby = () => BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('#/compose-standby'))
      const popup = () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#/compose') && w.isVisible())
      const poll = async (check, label) => {
        const deadline = performance.now() + 12000
        while (performance.now() < deadline) {
          const value = await check()
          if (value) return value
          await sleep(8)
        }
        throw new Error('Timeout: ' + label)
      }
      for (const delay of [100, 3000, 3000, 3000, 150]) {
        await sleep(delay)
        assert.equal((await drafts()).length, 0, 'no phantom drafts')
        if (delay === 3000) {
          assert.ok(standby().length <= 1 && standby().every(w => !w.isVisible()))
        }
        const start = performance.now()
        const elapsed = () => Math.round(performance.now() - start)
        await run('document.querySelector(".hub-new-message").click()')
        const child = await poll(popup, 'new message visible')
        const shown = elapsed()
        const exec = code => child.webContents.executeJavaScript(code)
        await poll(() => exec('!!document.querySelector(".compose-title-field input:enabled")'), 'title')
        const title = elapsed()
        const body = '.message-rich-content .tiptap[contenteditable=true]'
        await poll(() => exec('!!document.querySelector("' + body + '")?.getClientRects().length'), 'body')
        const ready = elapsed()
        const resources = await exec("performance.getEntriesByType('resource').map(r => r.name)")
        samples.push({delay,shown,title,ready,modules:resources.length,hub:resources.some(r=>r.includes('SchoolHub.tsx'))})
        console.log('compose', JSON.stringify(samples.at(-1)))
        assert.equal(await exec('document.querySelector("' + body + '").innerText.trim()'), '')
        if (samples.length === 2 && process.env.PERF_SHOTS) {
          await sleep(200)
          writeFileSync(join(process.env.PERF_SHOTS,'compose.png'), (await child.webContents.capturePage()).toPNG())
        }
        assert.equal((await drafts()).length, 1)
        child.close()
        await poll(() => child.isDestroyed(), 'close')
      }
      assert.ok(samples.every(s => !s.hub), 'the popup must not import the dashboard')
      const spare = await poll(() => standby()[0], 'preparing one idle window')
      assert.ok(!spare.isVisible())
      assert.equal((await drafts()).length, 0)
      win.hide()
      await poll(() => spare.isDestroyed(), 'release standby when hidden')
      win.showInactive()
      const pending = await poll(() => standby()[0], 'prepare on restore')
      await run('document.querySelector(".hub-new-message").click()')
      const first = await poll(popup, 'claim loading window')
      assert.equal(first.id, pending.id)
      const firstRun = code => first.webContents.executeJavaScript(code)
      await poll(() => firstRun('!!document.querySelector(".compose-title-field input")'), 'first title')
      await firstRun(`const t = document.querySelector('.compose-title-field input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(t, '첫 번째 초안')
        t.dispatchEvent(new Event('input',{bubbles:true}))`)
      await run('document.querySelector(".hub-new-message").click()')
      const second = await poll(() => BrowserWindow.getAllWindows().find(w => w.id !== first.id && w.webContents.getURL().endsWith('#/compose') && w.isVisible()), 'second popup')
      const secondRun = code => second.webContents.executeJavaScript(code)
      await poll(() => secondRun('!!document.querySelector(".message-rich-content .tiptap")'), 'second editor')
      assert.equal(await secondRun('document.querySelector(".compose-title-field input").value'), '')
      assert.equal(await firstRun('document.querySelector(".compose-title-field input").value'), '첫 번째 초안')
      assert.equal((await drafts()).length, 2)
      second.close()
      first.close()
      await poll(() => first.isDestroyed() && second.isDestroyed(), 'close both')
      const saved = await drafts()
      assert.equal(saved.length, 1)
      assert.equal(saved[0].title, '첫 번째 초안')
      assert.deepEqual(errors, [])
      console.log('PASS: fresh messages, independent drafts, loading window, hide/restore and cleanup')
      return
    }
    await sleep(550)
    // Use the same renderer clock for dispatch and forced style/layout. Don't include IPC or the search debounce.
    const measure = code => run(`new Promise(resolve=>requestAnimationFrame(()=>{
      const start=performance.now();
      ${code}
      queueMicrotask(()=>{ void document.body.offsetWidth; resolve(Math.round(performance.now()-start)) })
    }))`)
    const nav = label => {
      phase = label
      return measure(`[...document.querySelectorAll(".hub-navigation button")].find(b=>b.querySelector("span")?.textContent===${JSON.stringify(label)}).click()`)
    }
    const stats = {}
    async function sample(label, count, action, gap = 100) {
      const times = []
      for (let i = 0; i < count; i++) {
        times.push(await action(i))
        await sleep(gap)
      }
      const sorted = [...times].sort((a,b)=>a-b)
      stats[label] = (sorted[Math.floor(count/2)]+sorted[Math.floor((count-1)/2)])/2
      console.log(label, JSON.stringify(times))
    }
    const type = (selector, value) => measure(`
      const field = document.querySelector('${selector}')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
      field.dispatchEvent(new Event("input",{bubbles:true}))`)
    const pair = i => nav(i%2 ? '홈' : '알림')
    const title = n => '교내 행사 안내 ' + n
    const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
    const click = selector => run(query(selector) + '.click()')
    const rowTitle = 'document.querySelector(".message-row.selected strong")?.textContent'
    const last = 'document.querySelector(".message-row:last-of-type strong")?.textContent'
    const mail = query('.message-list')
    const count = cls => run(`document.querySelectorAll('.${cls}').length`)
    const bottom = async (box, condition) => {
      await until(async () => {
        await run(`${box}.scrollTop = 1e7`)
        return run(condition)
      }, condition)
      // A jump to the end can change the total as variable heights are measured.
      await sleep(180)
      await until(async () => {
        await run(`${box}.scrollTop = 1e7`)
        await sleep(60)
        return run(`${box}.scrollHeight - ${box}.clientHeight - ${box}.scrollTop < 2 && (${condition})`)
      }, 'last row in view')
    }
    await sample('home',8,pair)
    await nav('쪽지')
    await waitFor("!!document.querySelector('.message-row strong')")
    await sleep(300)
    await bottom(mail, last + ' === "' + title(1) + '"')
    await run(mail + '.scrollTop=0')
    await waitFor('document.querySelector(".message-row strong")?.textContent === "' + title(500) + '"')
    await sleep(250)
    stats.mailRows = await count('message-row')
    await sample('mailInput',6,i=>type('#message-search',i%2?'':'학'),55)
    await sample('mailOpen',5,i=>measure(`document.querySelectorAll(".message-row")[${i}].click()`))
    await nav('홈')
    await sleep(300)
    await sample('afterMail',8,pair)
    stats.tasksOpen = await nav('업무')
    await sleep(350)
    stats.taskRows = await count('task-manager-row')
    await sample('taskInput',6,i=>type('[aria-label="업무 검색"]',i%2?'':'학'),60)
    await nav('캘린더')
    await sleep(150)
    await nav('홈')
    await sleep(300)
    await sample('afterAll',8,pair)
    console.log('results', JSON.stringify(stats))
    if (process.argv.includes('--baseline')) return
    assert.ok(stats.mailRows > 0 && stats.mailRows < 60)
    assert.ok(stats.taskRows > 0 && stats.taskRows < 60)
    assert.equal(startup.exceljs, false)
    assert.equal(startup.googleAuth, false)
    assert.equal(startup.tiptap, 0)
    await nav('쪽지')
    await waitFor(rowTitle + ' === "' + title(496) + '"')
    await click('.mail-next')
    await waitFor(rowTitle + ' === "' + title(495) + '"')
    await click('.mail-previous')
    await waitFor(rowTitle + ' === "' + title(496) + '"')
    await click('.mail-back')
    await bottom(mail, last + ' === "' + title(1) + '"')
    await click('.message-row:last-of-type')
    await waitFor(rowTitle + ' === "' + title(1) + '"')
    await click('.mail-back')
    await waitFor('document.activeElement.querySelector("strong")?.textContent === "' + title(1) + '"')
    for (let i=0; i<24; i++) {
      await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))")
      await waitFor(rowTitle + ' === "' + title(i+2) + '"')
    }
    await click('.mail-back')
    await sleep(200)
    const position = await run(mail + '.scrollTop')
    await nav('홈')
    await sleep(150)
    await nav('쪽지')
    await sleep(200)
    assert.ok(position > 10000 && Math.abs(await run(mail + '.scrollTop') - position) < 3, 'preserve mail scroll')
    await capture('mail')
    // Resize while far from the start. Hiding and re-showing the viewport
    // must not discard previously measured rows or leave an empty window.
    phase = 'narrow mail'
    win.setMinimumSize(760,540)
    win.setContentSize(800,640)
    await sleep(350)
    await bottom(mail, last + ' === "' + title(1) + '"')
    await capture('mail-narrow')
    await click('.message-row:last-of-type')
    await waitFor(rowTitle + ' === "' + title(1) + '"')
    for (let i = 2; i <= 18; i++) {
      await click('.mail-previous')
      await waitFor(rowTitle + ' === "' + title(i) + '"')
    }
    await click('.mail-back')
    await sleep(200)
    assert.equal(await run('document.activeElement.querySelector("strong")?.textContent'), title(18), 'restore focus after paging in a narrow reader')
    assert.ok(await run(`(() => {
      const item = document.activeElement.getBoundingClientRect()
      const box = document.querySelector('.message-list').getBoundingClientRect()
      return item.top >= box.top - 1 && item.bottom <= box.bottom + 1
    })()`), 'focused row is in the viewport')
    await run('document.activeElement.click()')
    await waitFor(rowTitle + ' === "' + title(18) + '"')
    await click('.mail-previous')
    await waitFor(rowTitle + ' === "' + title(19) + '"')
    await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
    await sleep(200)
    assert.equal(await run('document.activeElement.querySelector("strong")?.textContent'), title(19), 'Escape returns to the current message')
    await type('#message-search','행사 안내 351')
    await waitFor("document.querySelectorAll('.message-row').length===1 && !!document.querySelector('.message-row mark')")
    await nav('업무')
    const page = query('.task-manager') + '.closest(".hub-page")'
    await bottom(page, "document.querySelector('.task-manager-row:last-child b')?.textContent.includes('업무 99')")
    await capture('tasks-narrow')
    phase = 'task detail'
    await click('.task-manager-row:last-child .task-manager-title')
    await waitFor(page + '.hidden')
    await click('.task-page-backbar button')
    await waitFor('!'+page+'.hidden')
    await sleep(200)
    assert.ok(await run(page + '.scrollTop > 3500'))
    await type('[aria-label="업무 검색"]','업무 59')
    await waitFor("document.querySelectorAll('.task-manager-row').length===1 && document.querySelector('.task-manager-title').textContent.includes('59')")
    await type('[aria-label="업무 검색"]','')
    phase = 'wide task list'
    win.setContentSize(1360,860)
    await sleep(350)
    await capture('tasks')
    phase = 'board'
    await click('.hub-view-switch [aria-label="보드 보기"]')
    await waitFor("!!document.querySelector('.task-board-entry')")
    assert.ok(await count('task-board-entry') < 50)
    await bottom(page,"document.querySelector('.task-board-entry:last-child b')?.textContent.includes('업무 99')")
    await capture('board')
    await click('.task-board-entry:last-child .task-manager-card')
    await waitFor(page + '.hidden')
    await click('.task-page-backbar button')
    await waitFor('!'+page+'.hidden')
    await sleep(250)
    assert.ok(await run(page + '.scrollTop > 5000'))
    await nav('캘린더')
    const month = query('.calendar-head h2')+'.textContent'
    const initial = JSON.stringify(await run(month))
    await click('.calendar-nav button:last-child')
    await waitFor(month + ' !== ' + initial)
    await click('.calendar-nav button:first-child')
    await waitFor(month + ' === ' + initial)
    const save = dialog.showSaveDialog
    const path = join(profile, 'teachers.xlsx')
    try {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
      const result = await run("window.coolcalendar.school.request('export-timetable',{kind:'template'})")
      assert.ok(result.saved)
      const workbook = new (require('exceljs').Workbook)()
      await workbook.xlsx.readFile(path)
      assert.ok(workbook.worksheets.length)
    } finally { dialog.showSaveDialog = save }
    assert.deepEqual(errors, [])
    console.log('PASS: paging, arrows, focus, scroll restoration, search, responsive tasks, board, month changes, startup imports and Excel export')
  } finally {
    server.closeSchoolEvents()
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
    db.close()
  }
}
verify().then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)})

