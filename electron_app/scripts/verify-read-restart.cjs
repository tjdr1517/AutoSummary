// From electron_app run node scripts/verify-read-restart.cjs.
// Keep the local school server up, but exit Electron completely between checks.
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')

async function verifyRestarts() {
  const { spawn } = require('node:child_process')
  const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
  const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'read-restart-'))
  const config = join(dir, 'server.json')
  const db = openStore(':memory:')
  await initializeAdmin(db, 'admin', 'fixture-password')
  for (const [login,name] of [['kim','김선생'],['lee','이선생']]) {
    db.prepare("INSERT INTO users SELECT ?,?,?,'교무부','member',1,0,password FROM users WHERE username='admin'").run(randomUUID(),login,name)
  }
  const server = createSchoolServer({ db, tls: schoolTls(config, {}, '127.0.0.1') })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  try {
    const serverUrl = 'https://127.0.0.1:' + server.address().port
    const ca = schoolAuthority(config,{})
    const deployment = join(dir,'deployment.json')
    writeFileSync(deployment,JSON.stringify({ serverUrl,certificateAuthority:ca }))
    writeFileSync(join(dir,'school-connection.json'), JSON.stringify({ serverUrl,username:'admin' }))
    const post = (path,data,token) => new Promise((resolve,reject) => {
      const req = require('node:https').request(serverUrl+path,{
        method:'POST',ca,headers:{'content-type':'application/json',...(token ? {authorization:'Bearer '+token} : {})}
      }, async res => {
        try {
          const chunks = []
          for await (const chunk of res) chunks.push(chunk)
          const body = Buffer.concat(chunks).toString()
          assert.ok(res.statusCode < 300,body)
          resolve(JSON.parse(body))
        } catch (err) { reject(err) }
      })
      req.on('error',reject)
      req.end(JSON.stringify(data))
    })
    const admin = db.prepare("SELECT id FROM users WHERE username='admin'").get().id
    const login = async username => (await post('/api/login',{username,password:'fixture-password'})).token
    const kim = await login('kim'), lee = await login('lee')
    const direct = async token => (await post('/api/direct',{userIds:[admin]},token)).id
    const one = await direct(kim), two = await direct(lee)
    const general = '00000000-0000-4000-8000-000000000001', priv = randomUUID()
    await post('/api/channels',{id:priv,name:'교육정보부',visibility:'private',memberIds:[admin]},kim)
    const send = (token,id,body,mentionIds=[]) => post('/api/channels/'+id+'/messages',{id:randomUUID(),body,mentionIds},token)
    await send(kim,one,'개인 대화 1')
    await send(kim,one,'개인 대화 2',[admin])
    await send(lee,two,'두 번째 개인 대화')
    await send(kim,general,'교무실 회의',[admin])
    await send(kim,priv,'부서 전달 사항')

    const vite = join(dirname(require.resolve('electron-vite/package.json')),'bin/electron-vite.js')
    const run = async phase => {
      const child = spawn(process.execPath,[vite,'dev','--entry','scripts/verify-read-restart.cjs'],{
        cwd:join(__dirname,'..'),stdio:'inherit',windowsHide:true,
        env:{...process.env,COOLCALENDAR_DEV_SCHOOL_PROFILE:deployment,READ_TEST_DIR:dir,READ_PHASE:String(phase)}
      })
      const [exit] = await once(child,'close')
      assert.equal(exit,0)
      const result = JSON.parse(readFileSync(join(dir,'phase-'+phase+'.json'),'utf8'))
      assert.throws(()=>process.kill(result.pid,0),{code:'ESRCH'},'Electron still running')
      const unread = [one,two,general,priv].map(id=>db.prepare(`SELECT COUNT(*) AS n FROM channel_messages
        WHERE channel_id=? AND seq>COALESCE((SELECT last_seq FROM channel_reads WHERE user_id=? AND channel_id=?),0)`).get(id,admin,id).n)
      assert.deepEqual(unread,phase===1 ? [0,1,0,1] : [0,0,0,0])
      console.log('PASS: Electron exited',result.pid,'unread on server',unread)
    }
    await run(1)
    await run(2)
    await run(3)
    await send(kim,one,'종료 중 새로 도착한 메시지')
    await run(4)
  } finally {
    server.closeSchoolEvents()
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
    db.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:250})
  }
}

async function checkApp() {
  const { app, BrowserWindow, ipcMain } = require('electron')
  const dir = process.env.READ_TEST_DIR
  const phase = Number(process.env.READ_PHASE)
  assert.ok(dir && phase)
  app.setPath('userData',dir)
  app.commandLine.appendSwitch('school-ui-test')
  app.commandLine.appendSwitch('test-data-dir',dir)
  console.log('Starting phase',phase,'Electron PID',process.pid)
  // Count desktop requests without changing how notifications are delivered.
  let alerts = 0
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel,fn) => handle(channel,channel !== 'school:request' ? fn : (event,action,...args)=>{
    if (action === 'desktop-alert') alerts++
    return fn(event,action,...args)
  })
  const until = async (check,label) => {
    for(let i=0;i<200;i++) {
      const value = await check()
      if(value) return value
      await sleep(100)
    }
    throw new Error('Timed out waiting for '+label)
  }
  await import('../out/main/index.js')
  const win = await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)),'dev window')
  const run = code=>win.webContents.executeJavaScript(code)
  win.webContents.setBackgroundThrottling(false)
  win.show()
  win.focus()
  const wait = selector=>until(()=>run(`!!document.querySelector(${JSON.stringify(selector)})`),selector)
  const press = async selector=>{
    await wait(selector)
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`)
    await sleep(150)
  }
  if (phase===1) {
    await until(()=>run("document.querySelector('form.work-login input[autocomplete=username]')?.value==='admin'"),'first login')
    await run(`const field=document.querySelector('form.work-login input[type=password]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'fixture-password')
      field.dispatchEvent(new Event('input',{bubbles:true}))
      field.form.requestSubmit()`)
  }
  await wait('.messenger-account-form')
  await run("Array.from(document.querySelectorAll('.messenger-account-form button')).find(b=>b.textContent.trim()==='나중에').click()")
  await wait('.conversation-switch button')
  await until(()=>run('document.hasFocus()'),'focus')
  const status = () => run(`(()=>{
    const activity=Array.from(document.querySelectorAll('.hub-navigation button')).find(b=>b.querySelector('span')?.textContent==='알림')
    if (!activity) throw new Error('No activity button')
    return [...Array.from(document.querySelectorAll('.conversation-switch button'),b=>Number(b.querySelector('b')?.textContent||0)),
      Number(activity.querySelector('b')?.textContent||0),!!activity.querySelector('.channel-unread-dot')]
  })()`)
  const tab = direct=>press('.conversation-switch button:'+(direct?'last':'first')+'-child')
  const row = name=>'.conversation-list button[aria-label^="'+name+'"]'
  const verify = async (name,count)=>{
    const selector = row(name)
    await wait(selector)
    const actual = await run(`(()=>{
      const b=document.querySelector(${JSON.stringify(selector)})
      return [b.classList.contains('unread'),b.querySelector('.attention-badge')?.textContent || (b.querySelector('.channel-unread-dot')?'dot':'')]
    })()`)
    assert.deepEqual(actual,[!!count,count ? String(count) : ''],name+' badge '+JSON.stringify(actual))
  }
  const read = async name=>{
    await press(row(name))
    await wait(row(name)+':not(.unread)')
    await verify(name,0)
  }
  const expected = [null,[2,2,4,false],[1,1,0,false],[0,0,0,false],[0,1,1,false]][phase]
  await sleep(1200)
  const initial = await status()
  console.log('Startup [channels, direct, activity, dot]',initial,'desktop requests',alerts)
  assert.deepEqual(initial,expected)
  if(phase===2 || phase===3) assert.equal(alerts,0)
  await tab(false)
  await verify('교무실',phase===1 ? 1 : 0)
  await verify('교육정보부',phase<=2 ? 'dot' : 0)
  if(phase===1) await read('교무실')
  if(phase===2) await read('교육정보부')
  await tab(true)
  await verify('김선생',phase===1 ? 2 : phase===4 ? 1 : 0)
  await verify('이선생',phase<=2 ? 1 : 0)
  if(phase===1 || phase===4) await read('김선생')
  if(phase===2) await read('이선생')
  if(phase===1) {
    await run(`Array.from(document.querySelectorAll('.hub-navigation button')).find(b=>b.querySelector('span')?.textContent==='알림').click()`)
  }
  await until(async()=>JSON.stringify(await status())===JSON.stringify(phase===1?[1,1,0,false]:[0,0,0,false]),'final badges')
  await sleep(1000)
  console.log('PASS: before quit',await status(),'desktop requests',alerts)
  writeFileSync(join(dir,'phase-'+phase+'.json'),JSON.stringify({pid:process.pid}))
  app.quit()
}

if(process.versions.electron) checkApp().catch(error=>{console.error(error);require('electron').app.exit(1)})
else verifyRestarts().catch(error=>{console.error(error);process.exitCode=1})
