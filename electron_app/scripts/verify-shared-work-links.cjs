const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { app, BrowserWindow } = require('electron')

const profile = mkdtempSync(join(tmpdir(),'school-links-'))
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir',profile)
app.setPath('userData',profile)

async function until(check,label) {
  for (let i=0; i<220; i++) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve,80))
  }
  throw new Error('Timed out: '+label)
}

async function verify() {
  const {openStore,initializeAdmin,createSchoolServer} = await import('../../school_server/server.mjs')
  const {schoolTls,schoolAuthority} = await import('../../school_server/school-tls.mjs')
  const db = openStore(join(profile,'school.sqlite'))
  await initializeAdmin(db,'manager','manager-password')
  const config = join(profile,'server.json')
  const server = createSchoolServer({db,tls:schoolTls(config,{},'127.0.0.1')})
  await once(server.listen(0,'127.0.0.1'),'listening')
  const serverUrl='https://127.0.0.1:'+server.address().port, ca=schoolAuthority(config,{})
  process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE=join(profile,'deployment.json')
  writeFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE,JSON.stringify({serverUrl,certificateAuthority:ca}))
  writeFileSync(join(profile,'work-links.json'),JSON.stringify([{id:'old',title:'기존 자료',url:'https://local.example/',description:'이전 PC 링크'}]))

  function post(path,input,token) {
    return new Promise((resolve,reject) => {
      const req=require('node:https').request(serverUrl+path,{ca,method:'POST',headers:{'Content-Type':'application/json',...(token ? {Authorization:'Bearer '+token} : {})}},res=>{
        let body=''; res.on('data',chunk=>body+=chunk)
        res.on('end',()=>res.statusCode<300 ? resolve(JSON.parse(body)) : reject(new Error(body)))
      })
      req.on('error',reject); req.end(JSON.stringify(input))
    })
  }
  const manager = await post('/api/login',{username:'manager',password:'manager-password'})
  for (const [username,name] of [['teacher-a','김교사'],['teacher-b','이교사']]) {
    await post('/api/users',{username,name,password:'initial-password'},manager.token)
    const member=await post('/api/login',{username,password:'initial-password'})
    await post('/api/password',{currentPassword:'initial-password',password:'teacher-password'},member.token)
  }
  await import('../out/main/index.js')
  const win=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('#/main')),'dev window')
  const run=script=>win.webContents.executeJavaScript(script)
  const wait=script=>until(()=>run(script),script)
  const click=selector=>wait(`(() => {const el=document.querySelector(${JSON.stringify(selector)}); if (!el || el.disabled) return false; el.click(); return true})()`)
  const nav=()=>wait("(()=>{const b=Array.from(document.querySelectorAll('.hub-sidebar button')).find(b=>b.textContent.trim()==='링크 모음');if(!b)return false;b.click();return true})()")
  async function login(username,password) {
    await run('window.coolcalendar.school.login('+JSON.stringify({serverUrl,username,password})+')')
    const loaded=once(win.webContents,'did-finish-load')
    win.webContents.reload()
    await loaded
    await click('.messenger-account-form .secondary')
    await nav()
    await wait("document.querySelector('.work-link-add')?.disabled === false")
  }
  await nav()
  await wait("!!document.querySelector('form.work-login')")
  await login('teacher-a','teacher-password')
  assert.equal(await run("document.querySelectorAll('.work-link-card').length"),0)
  await click('.work-link-legacy summary')
  await click('.work-link-legacy li button')
  await wait("document.querySelector('.work-link-form input[type=url]')?.value === 'https://local.example/'")
  await click('.work-link-form button[type=submit]')
  await wait("document.querySelector('.work-link-card')?.textContent.includes('김교사')")
  const first=await run("document.querySelector('.work-link-card').dataset.linkId")
  await login('teacher-b','teacher-password')
  await wait("document.querySelector('.work-link-card b')?.textContent === '기존 자료'")
  assert.equal(await run("document.querySelectorAll('.work-link-options, .work-link-arrange').length"),0)
  const third=randomUUID()
  await post('/api/work-links',{action:'create',requestId:third,title:'학교 일정',url:'https://calendar.example/'},manager.token)
  await wait("document.querySelectorAll('.work-link-card').length === 2")
  await click('.work-link-add')
  await run(`(() => {const fields=document.querySelectorAll('.work-link-form input:not([type=radio])');
    for (const [i,value] of ['https://class.example/','학년 업무'].entries()) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(fields[i],value);
      fields[i].dispatchEvent(new Event('input',{bubbles:true}));
    }})()`)
  await click('.work-link-form button[type=submit]')
  await wait("document.querySelectorAll('.work-link-card').length === 3")
  await click('.work-link-arrange')
  assert.equal(await run("document.querySelectorAll('.work-link-grip').length"),1)
  assert.equal(await run("document.querySelectorAll('.work-links-layout-picker').length"),0)
  await click('.work-link-order-controls button:last-child')
  await click('.work-links-arrange-tools .primary')
  await wait("!document.querySelector('.work-links-arrange-tools') && document.querySelector('.work-link-card b').textContent === '학교 일정'")
  await login('manager','manager-password')
  assert.equal(await run("document.querySelectorAll('.work-link-options').length"),3)
  await click('.work-link-arrange')
  assert.equal(await run("document.querySelectorAll('.work-link-grip').length"),3)
  await run("const sel=document.querySelector('.work-links-layout-picker select');sel.value='list';sel.dispatchEvent(new Event('change',{bubbles:true}))")
  await click('.work-links-arrange-tools .primary')
  await wait("document.querySelector('.work-link-list')?.dataset.layout==='list' && !document.querySelector('.work-links-arrange-tools')")
  await login('teacher-a','teacher-password')
  await wait("document.querySelector('.work-link-list')?.dataset.layout==='list'")
  assert.equal(await run("document.querySelector('.work-link-options').closest('li').dataset.linkId"),first)
  await click('.work-link-options')
  await click('.work-link-menu:popover-open button')
  await run(`(()=>{ const input=document.querySelector('.work-link-form textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'수정한 안내');
    input.dispatchEvent(new Event('input',{bubbles:true})); })()`)
  await click('.work-link-form button[type=submit]')
  await wait("document.querySelector('.work-links-content')?.textContent.includes('수정한 안내')")
  await login('manager','manager-password')
  await click('[data-link-id="'+first+'"] .work-link-options')
  await click('.work-link-menu:popover-open .work-link-delete')
  await click('.confirmation-actions .danger')
  await wait("document.querySelectorAll('.work-link-card').length === 2")
  console.log('PASS: login gate, opt-in local migration, live school sharing, teacher and admin controls, shared order and layout')
}

verify().then(()=>app.exit(0)).catch(async error=>{
  console.error(error)
  const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('#/main'))
  if(win) console.error(await win.webContents.executeJavaScript('document.body.innerText.slice(-1600)'))
  app.exit(1)
})
