const {app,BrowserWindow}=require('electron')
const {buildSync}=require('esbuild'), assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cc-timetable-')), root=path.resolve(__dirname,'..')
const content=`
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client'
  import {TimetableManager,HomeTimetable} from './src/renderer/src/TeacherTimetables'
  const slots=Array(35).fill(''); slots[34]='음악\\n202'
  const row={number:1,name:'교사 가',slots,userId:null}
  window.coolcalendar={school:{request:async(action,input)=>{
    if(action==='export-timetable'){window.download=input.kind;return {saved:true}}
    if(action==='admin-timetables')return {rows:Array.from({length:10},(_,i)=>({...row,number:i+1})),revision:1,source:'등록.xlsm'}
    return {source:'검증.xlsm',rows:[row,{...row,number:2,name:'교사 나'}]}
  }}}
  function Demo(){const [mine,setMine]=useState(null),[dirty,setDirty]=useState(false)
    return <><TimetableManager users={[{name:'교사 가',username:'teacher',active:true,id:'a'}]} busy={false} onDirty={setDirty} onSave={async r=>{window.sent=r;setMine(r.rows.find(x=>x.userId==='a').slots);return true}}/><HomeTimetable slots={mine}/></>}
  createRoot(document.getElementById('root')).render(<Demo/>)
`
buildSync({stdin:{resolveDir:root,loader:'tsx',contents:content},bundle:true,jsx:'automatic',loader:{'.ttf':'file'},outfile:path.join(dir,'app.js')})
fs.writeFileSync(path.join(dir,'index.html'),'<meta charset="utf-8"><div id="root"></div><script src="app.js"></script>')
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}}),run=js=>win.webContents.executeJavaScript(js)
  const settle=()=>run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
  try {
    await win.loadFile(path.join(dir,'index.html')); await settle()
    assert.equal(await run("document.querySelectorAll('.tt-roster tbody tr').length"),8)
    await run("document.querySelector('[aria-label=\"교사 명단 페이지\"] button:last-child').click()");await settle()
    assert.equal(await run("document.querySelectorAll('.tt-roster tbody tr').length"),2)
    for(const [label,kind] of [['등록 시간표 다운로드','registered'],['빈 양식 다운로드','template']]){
      await run(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(label)}).click()`);await settle()
      assert.equal(await run("window.download"),kind)
    }
    await run("document.querySelector('.tt-admin button').click()");await settle()
    assert.deepEqual(await run("Array.from(document.querySelectorAll('.tt-roster select'),s=>s.value)"),['a',''])
    await run("document.querySelector('.tt-roster button').click()");await settle()
    assert.equal(await run("document.querySelector('textarea[aria-label=\"금요일 7교시\"]').value"),'음악\n202')
    const edit = (label,value) => run(`{
      const field=document.querySelector('textarea[aria-label="'+${JSON.stringify(label)}+'"]')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,${JSON.stringify(value)})
      field.dispatchEvent(new Event('input',{bubbles:true}))
    }`)
    await edit('월요일 1교시','국어\n301');await settle()
    await edit('금요일 7교시','');await settle()
    await run("Date.now = () => Date.parse('2026-11-16T09:15:00+09:00'); void 0")
    await run("document.querySelector('.tt-controls button').click()");await settle()
    assert.equal(await run("window.sent.rows.length"),2)
    assert.equal(await run("window.sent.rows[1].slots[34]"),'음악\n202')
    assert.equal(await run("document.querySelector('.tt-home tbody tr:first-child td:first-of-type').textContent"),'국어301')
    assert.equal(await run("document.querySelector('.tt-home tr:last-child td:last-child').textContent"),'·')
    const clockText = () => run("document.querySelector('.tt-home').getAttribute('aria-description')")
    const activeCell = () => run("document.querySelector('.tt-home [aria-current=time]')?.textContent ?? null")
    assert.match(await clockText(), /지금 1교시[\s\S]*국어 · 301 · 08:40~09:30/)
    assert.equal(await activeCell(), '국어301')
    await run("const base = performance.now(); Date.now = () => Date.parse('2026-11-16T09:29:59.900+09:00') + Math.floor(performance.now()-base); window.dispatchEvent(new Event('focus'))")
    await run("new Promise(resolve => setTimeout(resolve, 250))");await settle()
    assert.match(await clockText(), /쉬는 시간[\s\S]*2교시 09:40 시작/)
    assert.equal(await activeCell(), null)
    await run("Date.now = () => Date.parse('2026-11-17T15:09:00+09:00'); document.dispatchEvent(new Event('visibilitychange'))");await settle()
    assert.match(await clockText(), /지금 6교시[\s\S]*공강 · 14:20~15:10/)
    assert.equal(await activeCell(), '·')
    console.log('PASS: download actions, editing and clearing periods, account matching, bulk save and home display')
  } catch(e){console.error(e);process.exitCode=1}
  finally{win.destroy();fs.rmSync(dir,{recursive:true,force:true});app.exit(process.exitCode||0)}
})
