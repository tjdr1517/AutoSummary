const { app, BrowserWindow } = require('electron')
const { buildSync } = require('esbuild')
const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'cc-admin-home-')), root = path.resolve(__dirname,'..')
const content = `
  import React,{useState} from 'react'
  import {createRoot} from 'react-dom/client'
  import './src/renderer/src/styles.css'
  import {SchoolWorkspace} from './src/renderer/src/SchoolHub'
  const noop=()=>{}, person={id:'staff',name:'교사',username:'member',role:'member',active:true}
  const settings={name:'시범 학교',readOnly:false}
  const overview={settings,counts:{users:2,activeUsers:2,admins:1,online:1,channels:1,activeTasks:3,announcements:0,overdueTasks:2,sessions:1},timetables:{total:40,linked:3},recentAudit:[{id:1,actorName:'관리자',action:'계정 등록',createdAt:'2026-11-17T00:00:00Z'}],backups:[],storage:{},serverTime:'2026-11-17T00:00:00Z',uptimeSeconds:60}
  const rows=[{number:11,name:'교사'},{number:12,name:'나선생'},...Array.from({length:12},(_,i)=>({number:20+i,name:'다선생'+i}))]
  let connected=false
  window.coolcalendar={school:{request:async(action,input)=>{
    if(action==='admin-overview')return overview
    if(action==='timetable-choices')return connected ? {rows:rows.filter(r=>r.number!==12),current:rows[1]} : {rows,current:null}
    if(action==='select-timetable'){if(input.number!==12)throw Error('wrong choice');connected=true;return {ok:true}}
    if(action==='admin-timetables')return {revision:1,source:'주간.xlsx',rows:[]}
    throw Error(action)
  }}}
  function Demo(){
    const [view,setView]=useState('home'),[role,setRole]=useState('member'),[slots,setSlots]=useState(null)
    window.asAdmin=()=>setRole('admin')
    const user={...person,role}
    const data={user,users:[user],channels:[],tasks:[],notifications:[],myTimetable:slots,organization:settings,capabilities:{administration:true,teacherTimetables:true,timetableSelection:true}}
    const school={data,online:true,loading:false,connection:{serverUrl:'test'},selectTask:noop,refresh:async()=>{if(connected)setSlots(Array(35).fill('물리'))}}
    return <SchoolWorkspace school={school} view={view} onView={setView} mail={{filter:'inbox',recent:[],unread:0}} onSelect={noop}/>
  }
  createRoot(document.getElementById('root')).render(<Demo/>)
`
buildSync({stdin:{resolveDir:root,loader:'tsx',contents:content},bundle:true,jsx:'automatic',loader:{'.ttf':'file','.png':'file','.svg':'file'},outfile:path.join(dir,'app.js')})
fs.writeFileSync(path.join(dir,'index.html'),'<meta charset="utf-8"><link rel="stylesheet" href="app.css"><style>#root>.school-workspace{height:100vh}</style><div id="root"></div><script src="app.js"></script>')
app.whenReady().then(async()=>{
  const win=new BrowserWindow({width:1250,height:820,show:false,webPreferences:{backgroundThrottling:false}})
  const run=code=>win.webContents.executeJavaScript(code), settle=()=>run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
  const click=async(selector,label)=>{await run(`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);await settle()}
  try {
    await win.loadFile(path.join(dir,'index.html'));await settle()
    assert.equal(await run("document.querySelector('#school-account-options').textContent.includes('학교 관리 센터')"),false)
    assert.equal(await run("document.querySelector('.tt-home')"),null)
    await click('.tt-first-link','내 시간표 연결하기')
    assert.equal(await run("document.querySelectorAll('.tt-picker li').length"),1)
    assert.equal(await run("document.querySelector('.tt-picker li b').textContent"),'교사')
    const search=async value=>{
      await run(`{const input=document.querySelector('.tt-picker input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}))}`);await settle()
    }
    await search('선생');assert.equal(await run("document.querySelectorAll('.tt-picker li').length"),5)
    await search('12')
    await run("document.querySelector('[aria-label=\"나선생 12번 시간표 연결\"]').click()");await settle()
    assert.equal(await run("document.querySelector('.tt-home tbody td').textContent"),'물리')
    assert.equal(await run("document.querySelectorAll('.tt-home button,.tt-first-link').length"),0)
    await run("document.querySelector('.hub-profile-trigger').click()");await settle()
    await click('#school-account-options button','내 시간표 설정')
    assert.equal(await run("document.querySelectorAll('.tt-picker li').length"),0)
    assert.ok(await run("document.querySelector('.tt-picker').textContent.includes('나선생 · 12번')"))
    await run("document.querySelector('.modal-head button').click()");await settle()
    await run('window.asAdmin()');await settle()
    await run("document.querySelector('.hub-profile-trigger').click()");await settle()
    await click('#school-account-options button','학교 관리 센터')
    assert.equal(await run("document.querySelector('[role=dialog]')===null"),true)
    assert.equal(await run("document.querySelector('.admin-facts').textContent.includes('미연결 37명')"),true)
    assert.equal(await run("document.querySelector('.admin-audit-feed').textContent.includes('계정 등록')"),true)
    assert.equal(await run("document.querySelector('.school-control-main').getBoundingClientRect().width>720"),true)
    assert.equal(await run("document.querySelector('.school-control-main').getBoundingClientRect().height>450"),true)
    if(process.env.ADMIN_PREVIEW_PNG) fs.writeFileSync(process.env.ADMIN_PREVIEW_PNG,(await win.webContents.capturePage()).toPNG())
    win.setSize(880,660);await settle()
    assert.equal(await run("document.querySelector('.school-control-main').scrollWidth <= document.querySelector('.school-control-main').clientWidth + 2"),true)
    await run("document.querySelector('.admin-facts button').click()");await settle()
    assert.equal(await run("!!document.querySelector('.tt-admin')"),true)
    await click('.hub-navigation button','홈')
    assert.equal(await run("!!document.querySelector('.tt-home')"),true)
    console.log('PASS: teacher self-selection and refreshed home; admin navigation, dashboard, timetable section and exit')
  }catch(error){console.error(error);process.exitCode=1}
  finally{win.destroy();fs.rmSync(dir,{recursive:true,force:true});app.exit(process.exitCode||0)}
})
