// Run with electron-vite dev --entry scripts/verify-calendar-memberships.cjs.
// Independent desktop sessions share one isolated school server.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtempSync, writeFileSync, existsSync, readFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, BrowserWindow } = require('electron')
const { setTimeout: sleep } = require('node:timers/promises')
const profile = process.env.TEST_OBSERVER && process.env.CALENDAR_ADMIN_TEST
  ? join(process.env.CALENDAR_ADMIN_TEST,'participant-'+process.env.TEST_OBSERVER)
  : mkdtempSync(join(tmpdir(), 'calendar-roster-'))
require('node:fs').mkdirSync(profile,{recursive:true})
const shared = process.env.CALENDAR_ADMIN_TEST || profile
// CALENDAR_DELETION_TEST=closed exits both participants before the owner deletes the calendar.
const reconnectTest = process.env.CALENDAR_DELETION_TEST === 'reconnect'
const closedDuringDeletion = reconnectTest || process.env.CALENDAR_DELETION_TEST === 'closed'
app.setPath('userData', profile)
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir', profile)

async function until(check,label) {
  for (let i=0; i<400; i++) {
    if (existsSync(join(shared,'failed'))) throw new Error('Other session failed')
    const value=await check()
    if(value) return value
    await sleep(100)
  }
  throw new Error('Timed out: '+label)
}
const signal = name => writeFileSync(join(shared,name),'ok')
const waitFor = name => until(()=>existsSync(join(shared,name)), name)

async function desktop(username) {
  const {serverUrl} = JSON.parse(readFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE,'utf8'))
  const restoring=closedDuringDeletion && process.env.TEST_REOPEN_GROUP
  if(restoring) {
    assert.ok(JSON.parse(readFileSync(join(profile,'school-connection.json'),'utf8')).encryptedToken)
    assert.ok(existsSync(join(profile,'school-offline.sqlite')))
  } else writeFileSync(join(profile,'school-connection.json'),JSON.stringify({serverUrl,username}))
  await import('../out/main/index.js')
  const win = await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)),'window')
  win.webContents.setBackgroundThrottling(false)
  win.setContentSize(1740,920)
  win.show()
  const run = code => win.webContents.executeJavaScript(code).catch(error=>{
    throw new Error(username+' failed on '+code.slice(0,180),{cause:error})
  })
  const press = async selector=>{
    await until(()=>run(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});if(!b || b.disabled)return false;b.click();return true})()`),selector)
    await sleep(140)
  }
  if(!restoring) {
    await until(()=>run(`document.querySelector('form.work-login input[autocomplete=username]')?.value===${JSON.stringify(username)}`),'login')
    await run(`const field=document.querySelector('form.work-login input[type=password]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'fixture-password')
      field.dispatchEvent(new Event('input',{bubbles:true}))
      field.form.requestSubmit()`)
  }
  if(!(restoring && reconnectTest)) {
    await until(()=>run(`(()=>{const b=Array.from(document.querySelectorAll('.messenger-account-form button')).find(b=>b.textContent.trim()==='나중에');b?.click();return !!b})()`),'account prompt')
    await until(()=>run('window.coolcalendar.school.connection().then(c=>c.eventsConnected)'),'live connection')
  }
  const nav = name => until(()=>run(`(()=>{const b=Array.from(document.querySelectorAll('.hub-navigation button')).find(b=>b.querySelector('span')?.textContent===${JSON.stringify(name)});b?.click();return !!b})()`),name)
  return {run,press,nav,win}
}

async function teacher() {
  const {ipcMain}=require('electron')
  const desktopEvents=[]
  const popup=()=>BrowserWindow.getAllWindows().find(w=>w.isVisible() && w.webContents.getURL().includes('notification.html'))
  const handle=ipcMain.handle.bind(ipcMain)
  ipcMain.handle=(channel,listener)=>handle(channel,channel!=='school:request'?listener:(e,action,input)=>{
    if(action==='desktop-alert' && input?.calendarEventId) desktopEvents.push(input.calendarEventId)
    return listener(e,action,input)
  })
  const {run,press,nav,win} = await desktop('teacher')
  await nav('캘린더')
  await until(()=>run("document.querySelector('.calendar-filters')?.checkVisibility()"),'wide calendar list')
  const check = async (names,step,hidden='') => {
    const list = () => run(`(() => {
      const section = Array.from(document.querySelectorAll('.calendar-sources section'))
        .find(s=>s.querySelector('button').textContent.includes('내 소속'))
      return Array.from(section?.querySelectorAll('label') ?? [],label=>
        label.textContent+(label.querySelector('input').checked?'':' 숨김'))
    })()`)
    const expected = names.map(n=>n+(n===hidden?' 숨김':''))
    const matches = parts => JSON.stringify(parts)===JSON.stringify(expected)
    try { await until(async()=>matches(await list()),'teacher calendars '+expected) }
    catch(e) { console.error('actual teacher list',await list());throw e }
    const titles = names.filter(n=>n!==hidden).map(n=>n.replace('겸임','')+' 회의').sort()
    const events=()=>run("Array.from(document.querySelectorAll('.calendar-board [data-event][data-group]'),b=>b.innerText).join(' ')")
    const all=['교무부','연구부','교육정보부','2학년'].map(n=>n+' 회의')
    try { await until(async()=>{const text=await events();return all.every(n=>text.includes(n)===titles.includes(n))},'event visibility '+titles) }
    catch(e) { console.error('calendar content',await events());throw e }
    console.log('PASS: '+step,await list())
    if(process.env.ROSTER_SHOT) writeFileSync(process.env.ROSTER_SHOT+step+'.png',(await win.webContents.capturePage()).toPNG())
  }
  await check(['교무부','2학년'],'initial')
  await press('.source-row label[data-calendar=grade] input')
  await check(['교무부','2학년'],'hidden','2학년')
  signal('ready')
  await waitFor('moved')
  await check(['연구부','2학년'],'after-transfer','2학년')
  await press('.source-row label[data-calendar=grade] input')
  signal('transfer-checked')
  await waitFor('added')
  await check(['연구부','교육정보부겸임','2학년'],'with-secondary')
  await press('.agenda-item[title="교육정보부 회의"]')
  await until(()=>run("document.querySelector('.event-popover')?.checkVisibility()"),'secondary event preview')
  signal('secondary-checked')
  await waitFor('removed')
  await check(['연구부','2학년'],'after-removal')
  assert.equal(await run("!!document.querySelector('.event-popover')"),false)
  signal('preview-closed')
  await waitFor('reassigned')
  await check(['연구부','교육정보부겸임','2학년'],'reassigned')
  assert.equal(await run("!!document.querySelector('.event-popover')"),false,'old preview should not reopen on reassignment')
  signal('preview-checked')
  await waitFor('unassigned')
  await check(['연구부','2학년'],'unassigned')
  signal('roster-done')
  const groupButton='.source-row button[aria-label="축제 준비위원회 표시 설정"]'
  const toggle='.source-settings [role=switch]'
  const snap=async name=>{
    if(process.env.ROSTER_SHOT) writeFileSync(process.env.ROSTER_SHOT+name+'.png',(await win.webContents.capturePage()).toPNG())
  }
  await press('.source-row button[aria-label="연구부 표시 설정"]')
  assert.equal(await run("!!document.querySelector('.leave-calendar')"),false)
  await waitFor('created')
  win.setContentSize(1740,690)
  await sleep(200)
  await press(groupButton)
  await until(()=>run("!!document.querySelector('.leave-calendar')"),'personal leave option')
  assert.ok(await run("document.querySelector('.leave-calendar').getBoundingClientRect().bottom <= innerHeight"),'leave action visible in short window')
  await snap('shared-menu')
  await press('.source-settings button[aria-label="주황"]')
  await run("[...document.querySelectorAll('.source-settings button')].find(b=>b.textContent.includes('정보 및 참여자')).click()")
  await until(()=>run("document.querySelectorAll('.calendar-members li').length===2"),'two members')
  await snap('participants')
  await press('.modal-head .icon-button')
  const groupId=await run(`document.querySelector('${groupButton}').closest('.source-row').querySelector('label').dataset.group`)
  const date=await run("new Date().toLocaleDateString('sv-SE')")
  await run(`window.coolcalendar.school.request('change-calendar',${JSON.stringify({action:'create',groupId,kind:'department',date,allDay:true,title:'내가 작성한 일정'})})`)
  await press('.source-row label[data-group="'+groupId+'"] input')
  const before=desktopEvents.length
  signal('send-initial')
  await until(()=>desktopEvents.length>before,'desktop notification while hidden')
  const firstPopup=await until(popup,'visible desktop popup')
  assert.equal(await run(`!!document.querySelector('.calendar-board [data-event][data-group="${groupId}"]')`),false)
  await press('.source-row label[data-group="'+groupId+'"] input')
  await press(toggle)
  await until(()=>run("!!document.querySelector('.source-settings [aria-checked=false]:not(:disabled)')"),'mute')
  await until(()=>firstPopup.isDestroyed(),'muting dismisses active popup')
  const muted=desktopEvents.length
  signal('muted')
  await waitFor('sent-muted')
  await until(()=>run("document.querySelector('.agenda-list, .calendar-board') && document.querySelector('.calendar-shell').innerText.includes('알림 끈 동안')"),'muted event visible')
  assert.equal(desktopEvents.length,muted)
  assert.equal(popup(),undefined)
  await press(toggle)
  await until(()=>run("!!document.querySelector('.source-settings [aria-checked=true]:not(:disabled)')"),'unmute')
  signal('unmuted')
  await until(()=>desktopEvents.length>muted,'desktop after unmute')
  const pendingPopup=await until(popup,'visible popup after unmute')
  console.log('PASS: participants, visibility, mute and unmute')
  await press('.leave-calendar')
  await press('.confirmation-actions .secondary')
  assert.ok(await run("!!document.querySelector('.leave-calendar')"))
  await press('.leave-calendar')
  await snap('leave')
  await press('.confirmation-actions .danger')
  await until(()=>run(`!document.querySelector('${groupButton}') && !document.querySelector('.calendar-shell [data-group="${groupId}"]')`),'calendar removed after leaving')
  const left=desktopEvents.length
  await until(()=>pendingPopup.isDestroyed(),'leaving dismisses active popup')
  signal('left')
  await waitFor('sent-after-leave')
  await until(()=>desktopEvents.length>left,'control alert from another calendar')
  await until(popup,'unrelated popup still displayed')
  await sleep(650)
  assert.deepEqual(desktopEvents.slice(left),[readFileSync(join(shared,'control-event-id'),'utf8')])
  await nav('알림')
  await until(()=>run("Array.from(document.querySelectorAll('.calendar-alert')).some(b=>b.textContent.includes('대조 일정'))"),'unrelated in-app notification')
  assert.equal(await run(`!!document.querySelector('.calendar-alert[data-group="${groupId}"]')`),false)
  console.log('PASS: leave canceled then confirmed. No in-app or desktop alerts from departed calendar. Unrelated alert received.')
  signal('done')
}

// Run as a separate scenario with CALENDAR_OWNERSHIP_TEST=1.
async function staffSession(username) {
  const {run,press,nav,win}=await desktop(username)
  const menu='.source-row button[aria-label="수업 연구팀 표시 설정"]'
  const manager='.source-settings .manage-calendar'
  const remove='.source-settings .delete-calendar'
  const select=async (selector,value)=>{
    await run(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await sleep(120)
  }
  const check=async selector=>until(()=>run(`!!document.querySelector(${JSON.stringify(selector)})`),selector)
  const not=async selector=>until(()=>run(`!document.querySelector(${JSON.stringify(selector)})`),'missing '+selector)
  const member=async id=>{
    await run(`Array.from(document.querySelectorAll('.member-row')).find(row=>row.textContent.includes(${JSON.stringify(id)})).querySelector('input').click()`)
    await sleep(120)
  }
  const save=async()=>{
    await press('.calendar-admin .modal-actions .primary:not(:disabled)')
    await not('.calendar-admin')
  }
  const snap=async suffix=>{
    if(process.env.ROSTER_SHOT) writeFileSync(process.env.ROSTER_SHOT+suffix+'.png',(await win.webContents.capturePage()).toPNG())
  }
  await nav('캘린더')
  await until(()=>run("document.querySelector('.calendar-filters')?.checkVisibility()"),'wide calendar list')
  await check('.create-shared-calendar')
  if(username==='teacher'){
    await press('.create-shared-calendar')
    await check('.calendar-owner-label')
    await run(`(()=>{const f=document.querySelector('.calendar-setup input[maxlength]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(f,'수업 연구팀');f.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    await sleep(150)
    await save()
    await press(menu)
    await press(remove)
    await press('.confirmation-actions .secondary')
    await check(menu)
    await press(manager)
    await check('.calendar-admin .member-row')
    await member('second')
    await check('.member-row select')
    await select('.member-row select','reader')
    await snap('staff-invite')
    await run(`window.coolcalendar.school.request('change-calendar',{action:'create',kind:'staff',allDay:true,
      date:new Date().toLocaleDateString('sv-SE'),title:'초대 편집 중 등록한 일정'})`)
    await until(()=>run("!!document.querySelector('.agenda-item[data-calendar=staff]')"),'received concurrent event while editing roster')
    assert.equal(await run("document.querySelector('.member-row select').value"),'reader')
    await save()
    console.log('PASS: unrelated calendar changes preserved the invitation draft and allowed saving')
    await press(manager)
    await check('.calendar-invited-label')
    await check('.calendar-transfer select:disabled')
    signal('staff-invited')
    await waitFor('joined')
    await waitFor('creation-blocked')
    await not('.create-shared-calendar')
    await check('.calendar-transfer select:not(:disabled)')
    await not('.calendar-invited-label')
    const target=await run("document.querySelector('.calendar-transfer option:last-child').value")
    await select('.calendar-transfer select',target)
    await snap('transfer')
    await press('.calendar-transfer button')
    await press('.confirmation-actions .secondary')
    await press('.calendar-transfer button')
    await press('.confirmation-actions .primary')
    await not('.calendar-admin')
    await check('.leave-calendar')
    await not(manager)
    await not(remove)
    console.log('PASS: regular staff created a calendar, invited a reader and transferred management. Former owner lost controls.')
    signal('transferred')
    await waitFor('new-owner-saved')
    await check('.source-row button[aria-label="수업 연구팀 2 표시 설정"]')
    signal('renamed-seen')
    await not('.source-row button[aria-label="수업 연구팀 2 표시 설정"]')
  } else {
    await waitFor('staff-invited')
    await check('.calendar-filters .calendar-invite')
    await not(menu)
    await snap('calendar-invite')
    await nav('알림')
    await until(()=>run("document.querySelector('.hub-activity-list .calendar-invite')?.checkVisibility()"),'invitation in activity')
    await sleep(200)
    await snap('invite-notice')
    await press('.hub-activity-list .calendar-invite-actions button:last-child')
    await not('.hub-activity-list .calendar-invite')
    await nav('캘린더')
    await press(menu)
    await check('.leave-calendar')
    await not(manager)
    await not(remove)
    assert.ok(await run("document.querySelector('.source-settings small').textContent.includes('조회만')"))
    signal('joined')
    await waitFor('transferred')
    await press(manager)
    await check('.calendar-admin .member-row')
    await member('third')
    await run(`(()=>{const f=document.querySelector('.calendar-setup input[maxlength]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(f,'수업 연구팀 2');f.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    await sleep(150)
    await save()
    await check('.source-row button[aria-label="수업 연구팀 2 표시 설정"]')
    console.log('PASS: recipient accepted as reader, gained management and invited another teacher')
    signal('new-owner-saved')
    await waitFor('renamed-seen')
    await waitFor('delete-ready')
    await press(remove)
    await snap('owner-delete')
    await press('.confirmation-actions .danger')
    await not('.source-row button[aria-label="수업 연구팀 2 표시 설정"]')
    console.log('PASS: deletion moved to the new owner and removed the shared calendar from both lists')
  }
}

async function ownershipTest(db,run,press,nav) {
  const launch=id=>{
    const child=require('node:child_process').spawn(process.execPath,[__filename],{
      env:{...process.env,CALENDAR_ADMIN_TEST:profile,TEST_STAFF:id},stdio:'inherit',windowsHide:true
    })
    return once(child,'exit')
  }
  const sessions=[launch('teacher'),launch('second')]
  await nav('캘린더')
  const toggle=async()=>{
    await press('.manage-trigger')
    await run("[...document.querySelectorAll('.manage-menu:popover-open button')].find(b=>b.textContent.trim()==='등록 권한').click()")
    await press('.calendar-creation-policy input')
    await press('.calendar-admin .modal-actions .primary')
    await until(()=>run("!document.querySelector('.calendar-admin')"),'policy saved')
  }
  await waitFor('joined')
  await toggle()
  signal('creation-blocked')
  await waitFor('new-owner-saved')
  const owner=db.prepare("SELECT username FROM users u JOIN calendar_owners o ON u.id=o.user_id").get()
  assert.equal(owner.username,'second')
  assert.equal(db.prepare("SELECT username FROM users u JOIN calendar_invites i ON u.id=i.recipient").get().username,'third')
  await toggle()
  signal('delete-ready')
  const statuses=await Promise.all(sessions)
  assert.ok(statuses.every(([exit])=>exit===0))
  for(const table of ['calendar_groups','calendar_owners','calendar_invites']) assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0)
  // Let the live roster refresh triggered by the two disconnections finish before teardown.
  await sleep(900)
  console.log('PASS: administrator disabled and restored staff creation, existing management retained')
}

// CALENDAR_DELETION_TEST=1: keep one participant on the calendar, another in the activity feed.
async function deletionParticipant(username) {
  const restoring=closedDuringDeletion && process.env.TEST_REOPEN_GROUP
  const notifications=[]
  if(restoring) {
    app.on('browser-window-created',(_,w)=>{
      w.on('show',()=>{if(w.webContents.getURL().includes('notification.html')) notifications.push(w.id)})
      w.webContents.on('dom-ready',()=>{
        if(!w.webContents.getURL().startsWith(process.env.ELECTRON_RENDERER_URL)) return
        void w.webContents.executeJavaScript(`(()=>{
          window.deletedGroupSeen=false
          const check=()=>{
            if(document.querySelector('[data-group="${restoring}"]') ||
              /연수준비팀|관리자 작성 일정|참여자 작성 일정|종료 중 작성 일정/.test(document.body?.innerText || '')) window.deletedGroupSeen=true
          }
          check()
          new MutationObserver(check).observe(document,{subtree:true,childList:true,attributes:true,characterData:true})
        })()`)
      })
    })
  }
  const {run,press,nav,win}=await desktop(username)
  const calendar=username==='second'
  const popupWindows=()=>BrowserWindow.getAllWindows().filter(w=>w.isVisible() && w.webContents.getURL().includes('notification.html'))
  const capture=async phase=>{
    if(process.env.ROSTER_SHOT) writeFileSync(process.env.ROSTER_SHOT+'delete-'+username+'-'+phase+'.png',(await win.webContents.capturePage()).toPNG())
  }
  const cachedCount=id=>run(`window.coolcalendar.school.request('snapshot',{offline:true}).then(s=>s.calendar.events.filter(e=>e.groupId==='${id}').length)`)
  await nav('캘린더')
  if(process.env.TEST_REOPEN_GROUP) {
    const group='[data-group="'+process.env.TEST_REOPEN_GROUP+'"]'
    if(reconnectTest) {
      await until(()=>run(`document.querySelectorAll('.agenda-item${group}').length===2 &&
        document.querySelector('.calendar-board [data-event]${group}')?.checkVisibility()`),'offline calendar with cached events')
      assert.equal(await cachedCount(restoring),2)
      assert.equal(await run('window.coolcalendar.school.connection().then(c=>c.eventsConnected)'),false)
      if(calendar) {
        await press('.agenda-item'+group)
        await until(()=>run("document.querySelector('.event-popover')?.checkVisibility()"),'offline event preview')
      } else {
        await nav('알림')
        await until(()=>run("document.querySelector('.hub-activity-list')?.checkVisibility()"),'offline activity list')
        assert.ok(await run("document.querySelector('.hub-activity-list .hub-quiet')?.textContent.includes('학교 서버')"))
        assert.equal(await run(`document.querySelectorAll('.calendar-alert${group}').length`),0)
      }
      await capture('offline')
      console.log('OFFLINE',username,'cached events 2, viewing',calendar?'preview':'notifications')
      signal(username+'-offline')
      await until(()=>run(`!document.querySelector('${group},.event-popover') &&
        document.querySelector('${calendar?'.agenda-item':'.calendar-alert'}[data-calendar=staff]')?.checkVisibility()`),'passive sync after network return')
      const elapsed=Date.now()-Number(readFileSync(join(shared,'server-return'),'utf8'))
      console.log('RECONNECTED',username,'removed after',elapsed,'ms')
      await run("window.deletedGroupSeen=false")
      await until(()=>run(`(()=>{const b=Array.from(document.querySelectorAll('.messenger-account-form button')).find(b=>b.textContent.trim()==='나중에');b?.click();return !!b})()`),'post-reconnect account prompt')
      if(!calendar) await nav('캘린더')
    }
    const checkClean=async selector=>{
      await until(()=>run(`document.querySelector('${selector}[data-calendar=staff]')?.checkVisibility()`),'unrelated item restored')
      assert.equal(await run(`document.querySelectorAll('${group}').length`),0)
    }
    await checkClean('.agenda-item')
    if(restoring) {
      await checkClean('.calendar-board [data-event]')
      await until(()=>run("document.querySelector('.source-row label')?.checkVisibility()"),'calendar list rendered')
      await sleep(300)
      assert.equal(await cachedCount(restoring),0)
      const badge=await run(`Number([...document.querySelectorAll('.hub-navigation button')].find(b=>b.querySelector('span')?.textContent==='알림')?.querySelector('b')?.textContent||0)`)
      assert.equal(badge,calendar?1:0)
      console.log('Restored session',username,'badge',badge,'cached deleted events 0')
      await capture('reopened-calendar')
    }
    await nav('알림')
    await checkClean('.calendar-alert')
    if(restoring) {
      await sleep(1500)
      await capture('reopened-alerts')
      assert.equal(await run('window.deletedGroupSeen'),false)
      assert.deepEqual(notifications,[])
      assert.equal(popupWindows().length,0)
    }
    console.log('PASS: no deleted calendar, events or alerts after restarting',username)
    return
  }
  await press('.calendar-filters .calendar-invite-actions button:last-child')
  const groupId=await until(()=>run("document.querySelector('.source-row label[title^=연수준비팀]')?.dataset.group"),'joined group')
  const state=()=>run(`(()=>{
    const group='[data-group="${groupId}"]'
    const count=s=>document.querySelectorAll(s).length
    const badge=Number([...document.querySelectorAll('.hub-navigation button')].find(b=>b.querySelector('span')?.textContent==='알림')?.querySelector('b')?.textContent||0)
    return {list:count('.source-row label'+group),board:count('.calendar-board [data-event]'+group),
      agenda:count('.agenda-item'+group),alerts:count('.calendar-alert'+group),badge,
      other:count('${calendar?'.agenda-item':'.calendar-alert'}[data-calendar=staff]')}
  })()`)
  const verify=async (before)=>{
    const expected=calendar ? {list:before?1:0,board:before?2:0,agenda:before?2:0,badge:before?3:1,other:1}
      : {alerts:before?1:0,other:1}
    try {
      await until(async()=>{const actual=await state();return Object.entries(expected).every(([k,v])=>actual[k]===v)},'participant '+username+' '+JSON.stringify(expected))
    } catch (e) { console.log('Actual state',username,await state());throw e }
  }
  if(!calendar) {
    await nav('알림')
    await until(()=>run("document.querySelector('.hub-activity-list')?.checkVisibility()"),'activity visible')
  }
  signal(username+'-joined')
  await until(async()=>(await state()).other===1 && popupWindows().length===1,'unrelated event and popup')
  const [otherPopup]=popupWindows()
  signal(username+'-control')
  await waitFor('post-events')
  if(!calendar) await run(`window.coolcalendar.school.request('change-calendar',{action:'create',kind:'department',groupId:'${groupId}',date:new Date().toLocaleDateString('sv-SE'),allDay:true,title:'참여자 작성 일정'})`)
  await verify(true)
  const popups=await until(()=>{const windows=popupWindows().filter(w=>w!==otherPopup);return windows.length===(calendar?2:1) && windows},'live calendar popups')
  console.log('BEFORE',username,await state(),'group popups',popups.length)
  await capture('before')
  if(closedDuringDeletion) {
    assert.equal(await cachedCount(groupId),2)
    console.log('Closing with both shared events cached',username)
    signal(username+'-observing')
    return
  }
  if(calendar) {
    await press('.agenda-item[data-group="'+groupId+'"]')
    await until(()=>run("document.querySelector('.event-popover')?.checkVisibility()"),'event detail open')
  }
  signal(username+'-observing')
  await verify(false)
  if(calendar) await until(()=>run("!document.querySelector('.event-popover')"),'event detail closed')
  await until(()=>popups.every(w=>w.isDestroyed()),'group popups dismissed')
  const elapsed=Date.now()-Number(readFileSync(join(shared,'delete-click'),'utf8'))
  assert.ok(!otherPopup.isDestroyed() && otherPopup.isVisible(),'other popup still visible')
  console.log('AFTER',username,await state(),'group popups closed, unrelated popup remained. Observed after',elapsed,'ms')
  await sleep(250)
  await capture('after')
  if(calendar) {
    await nav('알림')
    await until(()=>run("document.querySelector('.hub-activity-list .calendar-alert')?.checkVisibility()"),'retained other notification')
    assert.equal((await state()).alerts,0)
  } else {
    await nav('캘린더')
    await until(()=>run("document.querySelector('.calendar-board')?.checkVisibility()"),'calendar visible')
    const current=await state()
    assert.equal(current.list+current.agenda+current.board,0)
  }
  console.log('PASS: both views clean for',username)
}

async function deletionTest(db,server) {
  const {run,press,nav}=await desktop('teacher')
  await nav('캘린더')
  const request=input=>run(`window.coolcalendar.school.request('change-calendar',${JSON.stringify(input)})`)
  const members=db.prepare("SELECT id FROM users WHERE username IN ('second','third','fourth')").all().map(r=>r.id)
  const {id:groupId}=await request({action:'create-shared',kind:'department',name:'연수준비팀',members,
    revision:db.prepare('SELECT revision FROM calendar_settings').get().revision})
  const observe=(id,reopen='')=>once(require('node:child_process').spawn(process.execPath,[__filename],{
    env:{...process.env,CALENDAR_ADMIN_TEST:profile,TEST_OBSERVER:id,TEST_REOPEN_GROUP:reopen},stdio:'inherit',windowsHide:true
  }),'exit')
  const sessions=['second','third'].map(id=>observe(id))
  const both=stage=>Promise.all(['second','third'].map(name=>waitFor(name+'-'+stage)))
  await both('joined')
  const date=await run("new Date().toLocaleDateString('sv-SE')")
  const control=await request({action:'create',kind:'staff',date,allDay:true,title:'유지할 교직원 일정'})
  await both('control')
  signal('post-events')
  await request({action:'create',kind:'department',groupId,date,allDay:true,title:'관리자 작성 일정'})
  await both('observing')
  if(closedDuringDeletion) {
    for(const [status] of await Promise.all(sessions)) assert.equal(status,0)
    console.log('PASS: both participants exited before deletion')
    await request({action:'create',kind:'department',groupId,date,allDay:true,title:'종료 중 작성 일정'})
    await until(()=>run(`document.querySelectorAll('.agenda-item[data-group="${groupId}"]').length===3`),'owner received latest calendar revision')
  }
  const counts=()=>[
    db.prepare("SELECT COUNT(*) AS n FROM school_events WHERE json_extract(details,'$.groupId')=?").get(groupId).n,
    db.prepare('SELECT COUNT(*) AS n FROM calendar_alerts WHERE group_id=?').get(groupId).n,
    db.prepare('SELECT COUNT(*) AS n FROM calendar_invites WHERE group_id=?').get(groupId).n]
  console.log('BEFORE server [events, alerts, invitations]',counts())
  assert.equal(counts()[0],closedDuringDeletion?3:2)
  assert.ok(counts()[1]>=3)
  assert.equal(counts()[2],1)
  await press('.source-row button[aria-label="연수준비팀 표시 설정"]')
  await press('.source-settings .delete-calendar')
  writeFileSync(join(shared,'delete-click'),String(Date.now()))
  await press('.confirmation-actions .danger')
  await until(()=>!db.prepare('SELECT id FROM calendar_groups WHERE id=?').get(groupId),'group removed')
  assert.deepEqual(counts(),[0,0,0])
  assert.ok(db.prepare('SELECT id FROM school_events WHERE id=?').get(control.id))
  console.log('PASS: server after deletion',counts(),'other calendar retained')
  if(!closedDuringDeletion) for(const [status] of await Promise.all(sessions)) assert.equal(status,0)
  const restart=closedDuringDeletion?['second','third']:['second']
  const port=server.address().port
  if(reconnectTest) {
    server.closeSchoolEvents()
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
  }
  const reopened=restart.map(id=>observe(id,groupId))
  if(reconnectTest) {
    await both('offline')
    if(process.env.TEST_OUTAGE_MS) await sleep(Number(process.env.TEST_OUTAGE_MS))
    writeFileSync(join(shared,'server-return'),String(Date.now()))
    await once(server.listen(port,'127.0.0.1'),'listening')
  }
  for(const [status] of await Promise.all(reopened)) assert.equal(status,0)
  await sleep(750)
}

async function admin() {
  const { openStore, initializeAdmin, createSchoolServer } = await import('../../school_server/server.mjs')
  const { schoolTls, schoolAuthority } = await import('../../school_server/school-tls.mjs')
  const db = openStore(':memory:')
  await initializeAdmin(db,'admin','fixture-password')
  const seed=db.prepare("INSERT INTO users SELECT ?,?, ?,?,'member',1,0,password FROM users WHERE username='admin'")
  for(const [id,dept] of [['teacher','교무부'],['second','연구부'],['third','교육정보부']]) seed.run(require('node:crypto').randomUUID(),id,id+' 선생님',dept)
  db.prepare("INSERT INTO user_profiles(user_id,assignment,grade,classroom) SELECT id,'homeroom',2,1 FROM users WHERE username='teacher'").run()
  if(process.env.CALENDAR_DELETION_TEST)seed.run(require('node:crypto').randomUUID(),'fourth','초대 대기','교무부')
  const config=join(profile,'server.json')
  const server=createSchoolServer({db,tls:schoolTls(config,{},'127.0.0.1')})
  await once(server.listen(0,'127.0.0.1'),'listening')
  try {
    process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE=join(profile,'deployment.json')
    writeFileSync(process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE,JSON.stringify({serverUrl:'https://127.0.0.1:'+server.address().port,certificateAuthority:schoolAuthority(config,{})}))
    if(process.env.CALENDAR_DELETION_TEST) return await deletionTest(db,server)
    const {run,press,nav,win}=await desktop('admin')
    if(process.env.CALENDAR_OWNERSHIP_TEST) return await ownershipTest(db,run,press,nav)
    const date=await run("new Date().toLocaleDateString('sv-SE')")
    for(const {id,name,source} of db.prepare('SELECT * FROM calendar_directory').all()) {
      const input={action:'create',kind:source==='grade'?'grade':'department',groupId:id,title:name+' 회의',date,allDay:true}
      await run(`window.coolcalendar.school.request('change-calendar',${JSON.stringify(input)})`)
    }
    await nav('조직도')
    await press('.school-directory-toolbar > button')
    await until(()=>run("!!document.querySelector('.org-people input')"),'organization editor')
    const child=require('node:child_process').spawn(process.execPath,[__filename],{
      env:{...process.env,CALENDAR_ADMIN_TEST:profile},stdio:'inherit',windowsHide:true
    })
    const stopped=once(child,'exit')
    await waitFor('ready')
    const choose=async name=>{
      await run(`Array.from(document.querySelectorAll('.org-unit-list button')).find(b=>b.querySelector('span').textContent===${JSON.stringify(name)}).click()`)
      await sleep(150)
    }
    const assign=async stage=>{
      await press('.org-people input[aria-label$="@teacher"]')
      if(process.env.ROSTER_SHOT) writeFileSync(process.env.ROSTER_SHOT+stage+'.png',(await win.webContents.capturePage()).toPNG())
      await press('.org-admin footer .primary:not(:disabled)')
      await press('.org-dialog .primary')
      await until(()=>run("document.querySelector('.org-admin footer')?.textContent.includes('조직도를 저장했습니다.')"),'organization saved')
      signal(stage)
    }
    await choose('연구부')
    await assign('moved')
    await waitFor('transfer-checked')
    await choose('교육정보부')
    await press('.org-assignment-mode button:last-child')
    await assign('added')
    await waitFor('secondary-checked')
    await assign('removed')
    await waitFor('preview-closed')
    await assign('reassigned')
    await waitFor('preview-checked')
    await assign('unassigned')
    await waitFor('roster-done')
    await nav('캘린더')
    await press('.manage-trigger')
    await press('.manage-menu:popover-open button:last-child')
    await until(()=>run("!!document.querySelector('.calendar-setup select.calendar-select')"),'calendar manager')
    await run(`(()=>{const s=document.querySelector('.calendar-setup select.calendar-select');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await until(()=>run("!!document.querySelector('.calendar-setup input[maxlength]')"),'new group')
    await run(`(()=>{const f=document.querySelector('.calendar-setup input[maxlength]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(f,'축제 준비위원회');f.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    const member=async name=>{
      await run(`Array.from(document.querySelectorAll('.member-row')).find(row=>row.textContent.includes(${JSON.stringify(name)})).querySelector('input').click()`)
      await sleep(100)
    }
    await member('teacher')
    await member('second')
    await press('.calendar-admin .modal-actions .primary:not(:disabled)')
    const groupId=await until(()=>db.prepare("SELECT id FROM calendar_groups WHERE name='축제 준비위원회'").get()?.id,'custom calendar created')
    const operation=input=>run(`window.coolcalendar.school.request('change-calendar',${JSON.stringify({action:'create',kind:'department',groupId,date,allDay:true,...input})})`)
    const counts=()=>db.prepare("SELECT COUNT(*) AS count FROM calendar_alerts a JOIN users u ON u.id=a.recipient WHERE a.group_id=? AND u.username='teacher'").get(groupId).count
    signal('created')
    await waitFor('send-initial')
    const original=await operation({title:'첫 알림'})
    await waitFor('muted')
    assert.equal(counts(),0)
    await operation({title:'알림 끈 동안'})
    assert.equal(counts(),0)
    signal('sent-muted')
    await waitFor('unmuted')
    await operation({title:'알림 다시 켠 뒤'})
    await waitFor('left')
    assert.equal(counts(),0)
    assert.ok(db.prepare("SELECT id FROM school_events WHERE json_extract(details,'$.title')='내가 작성한 일정'").get())
    await operation({title:'탈퇴 후 추가'})
    await operation({action:'update',id:original.id,version:1,title:'탈퇴 후 수정'})
    assert.equal(counts(),0)
    assert.ok(db.prepare("SELECT 1 FROM calendar_alerts a JOIN users u ON u.id=a.recipient WHERE a.group_id=? AND u.username='second'").get(groupId))
    const control=await operation({groupId:undefined,kind:'staff',title:'대조 일정'})
    writeFileSync(join(shared,'control-event-id'),control.id)
    signal('sent-after-leave')
    await waitFor('done')
    const groupButton='.source-row button[aria-label="축제 준비위원회 표시 설정"]'
    if(await run("document.querySelector('.calendar-filters').hidden")) await press('.calendar-list-trigger')
    await press(groupButton)
    await press('.source-settings .manage-calendar')
    await until(()=>run("!!document.querySelector('.calendar-admin .delete-calendar')"),'delete available for custom calendar')
    await member('third')
    await member('second')
    await press('.calendar-admin .modal-actions .primary')
    await until(()=>db.prepare('SELECT members FROM calendar_groups WHERE id=?').get(groupId).members===JSON.stringify([db.prepare("SELECT id FROM users WHERE username='third'").get().id]),'admin member add/remove')
    await until(()=>run("!document.querySelector('.calendar-admin')"),'saved')
    await press('.source-settings .manage-calendar')
    await press('.calendar-admin .delete-calendar')
    await press('.confirmation-actions .secondary')
    assert.ok(db.prepare('SELECT id FROM calendar_groups WHERE id=?').get(groupId))
    await press('.calendar-admin .delete-calendar')
    await press('.confirmation-actions .danger')
    await until(()=>!db.prepare('SELECT id FROM calendar_groups WHERE id=?').get(groupId),'group deleted')
    assert.equal(db.prepare("SELECT id FROM school_events WHERE json_extract(details,'$.groupId')=?").get(groupId),undefined)
    assert.ok(db.prepare('SELECT id FROM school_events WHERE id=?').get(control.id))
    console.log('PASS: retained own event, independent recipients, admin membership change and scoped deletion')
    assert.equal((await stopped)[0],0)
  } finally {
    server.closeSchoolEvents()
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
    db.close()
  }
}
;(process.env.TEST_OBSERVER ? deletionParticipant(process.env.TEST_OBSERVER) : process.env.TEST_STAFF ? staffSession(process.env.TEST_STAFF) : process.env.CALENDAR_ADMIN_TEST ? teacher() : admin()).then(()=>app.quit()).catch(error=>{
  signal('failed')
  console.error(error)
  app.exit(1)
})
