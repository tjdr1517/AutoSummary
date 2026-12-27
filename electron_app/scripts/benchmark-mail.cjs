// With npm run dev running: electron scripts/benchmark-mail.cjs --sample=before-1
// Uses its own UDB, local contacts and profile. No server, login or real mail.
const { app, BrowserWindow } = require('electron')
const { Worker } = require('node:worker_threads')
const { join } = require('node:path')
const { mkdtempSync, writeFileSync, mkdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { deflateSync } = require('node:zlib')
const Database = require('better-sqlite3')
const assert = require('node:assert/strict')

const sample = app.commandLine.getSwitchValue('sample') || 'test'
assert.match(sample,/^[a-z0-9-]+$/)
const dir = mkdtempSync(join(tmpdir(),'mail-bench-'))
const output = join(__dirname,'../../output/mail-performance')
mkdirSync(output,{ recursive:true })
app.commandLine.appendSwitch('school-ui-test')
app.commandLine.appendSwitch('test-data-dir',dir)
process.env.ELECTRON_RENDERER_URL ||= 'http://localhost:5173'
const dbPath = join(dir,'fixture.udb')
writeFileSync(join(dir,'config.json'),JSON.stringify({dbPath,eventDir:dir,overlayEnabled:false,uiFontScale:100,mailWindowMode:'popup',autoSaveAttachments:false}))
const contacts = Array.from({length:600},(_,i)=>({key:i+1,name:'교직원'+(1001+i),displayName:'교직원'+(1001+i),role:'행정 업무 '+(i%25),extension:String(2000+i),status:'online'}))
const directory = {accountActive:true,connected:true,syncing:false,groups:Array.from({length:20},(_,i)=>({key:i+1,name:'부서'+(i+1),memberKeys:contacts.slice(i*30,i*30+30).map(p=>p.key)})),contacts,error:'',updatedAt:''}
const db = new Database(dbPath)
db.exec(`
  CREATE TABLE tbl_member(K_MemberID INTEGER PRIMARY KEY,MemberName TEXT);
  CREATE TABLE tbl_recv(MessageKey INTEGER PRIMARY KEY,MemoID INTEGER,IsUnRead INTEGER,Sender TEXT,SenderKey TEXT,Title TEXT,ReceiveDate TEXT,MessageText TEXT,FilePath TEXT,CoolFile2SessionID TEXT,LinkURL TEXT,MessageBody TEXT,ReferenceList TEXT,CCList TEXT);
  CREATE TABLE tbl_send(MessageKey INTEGER PRIMARY KEY,MemoID INTEGER,Receiver TEXT,ReceiverKey TEXT,Title TEXT,SendDate TEXT,MessageText TEXT,FilePath TEXT,LinkURL TEXT,AnswerBack TEXT,MessageBody TEXT,ScheduledDate TEXT);
`)
const person=db.prepare('INSERT INTO tbl_member VALUES (?,?)')
const add=db.prepare("INSERT INTO tbl_recv(MessageKey,MemoID,IsUnRead,Sender,Title,ReceiveDate,MessageText,FilePath,MessageBody,ReferenceList) VALUES (?,?,?,?,?,?,?,?,?,'|1|20|')")
db.transaction(()=>{
  for (const p of contacts) person.run(p.key,p.name)
  for (let i=1;i<=10000;i++) {
    const stamp=new Date(Date.UTC(2026,0,1,8,Math.floor(i/3))).toISOString().slice(0,19).replace('T',' ').replaceAll('-','/')
    const body=(i%101===0?'방과후특별교실 ':'')+'제출 자료와 세부 일정은 교육과정 운영 계획을 확인해 주세요. '.repeat(12)+i
    const rich='{COMP}'+deflateSync(Buffer.from('<p>'+body+'</p>','utf16le')).toString('base64')
    add.run(i,i,i%7===0?1:0,contacts[i%600].name,'일정 안내 '+i,stamp,body,i%20===0?'자료.xlsx':'',rich)
  }
})()
db.close()
const operations = {}
const post=Worker.prototype.postMessage
Worker.prototype.postMessage=function(value,...args){
  if(value?.operation) operations[value.operation]=(operations[value.operation]||0)+1
  return post.call(this,value,...args)
}
const metrics = {}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const run=(w,code)=>w.webContents.executeJavaScript(code)
const boxes=()=>BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL()==='about:blank')
async function wait(fn,label) {
  const deadline=performance.now()+20000
  while(performance.now()<deadline) {
    const value=await fn()
    if(value)return value
    await sleep(5)
  }
  throw Error('Timed out '+label)
}
const check=(w,test)=>wait(()=>run(w,test),test)
const click=(w,sel)=>run(w,'document.querySelector('+JSON.stringify(sel)+').click()')
async function measure(name,fn) {
  const start=performance.now()
  const value=await fn()
  ;(metrics[name]??=[]).push(+(performance.now()-start).toFixed(2))
  return value
}
async function verify(){
  await import(pathToFileURL(join(__dirname,'../out/main/index.js')).href)
  const main=await wait(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('#/main')),'app')
  main.showInactive()
  const entry='[aria-controls=hub-mail-navigation]'
  await check(main,'!!document.querySelector("'+entry+'")')
  await check(main,"window.coolcalendar.getSnapshot().then(s=>s.messageCounts?.read+s.messageCounts?.unread===10000)")
  await sleep(400)
  const open=async()=>{
    await click(main,entry)
    const box=await wait(()=>boxes()[0],'popup')
    await check(box,"document.querySelector('.message-row strong')?.innerText==='일정 안내 10000'")
    return box
  }
  const close=async win=>{win.close();await wait(()=>win.isDestroyed(),'close');await sleep(80)}
  let box=await measure('firstOpen',open)
  for(let i=0;i<5;i++){await close(box);box=await measure('reopen',open)}
  const page=(query='',cursor)=>run(main,`window.coolcalendar.getMessagePage(${JSON.stringify({readFilter:'inbox',messageFilter:'all',limit:100,query,...cursor})}).then(p=>({beforeKey:p.nextBeforeKey,beforeWhen:p.nextBeforeWhen,count:p.messages.length,first:p.messages[0]?.key}))`)
  const before={...operations}
  let cursor
  for(let i=0;i<20;i++){
    cursor=await measure('page',()=>page('',cursor))
    assert.equal(cursor.first,10000-i*100)
  }
  const countsPer20=(operations.counts||0)-(before.counts||0)
  for(let i=0;i<10;i++){
    assert.equal((await measure('repeatQuery',()=>page('방과후특별교실'))).count,99)
    assert.equal((await measure('uniqueQuery',()=>page('일정 안내 '+(2000+i)))).count,1)
  }
  const input=(selector,value)=>run(box,`{
    const field=document.querySelector(${JSON.stringify(selector)})
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  for(let i=0;i<5;i++){
    await measure('searchUI',async()=>{
      await input('.search-box input','방과후특별교실')
      await check(box,"document.querySelector('.message-row strong')?.innerText==='일정 안내 9999'")
    })
    await input('.search-box input','')
    await check(box,"document.querySelector('.message-row strong')?.innerText==='일정 안내 10000'")
  }
  for(let i=0;i<10;i++) await measure('repeatBody',()=>run(main,"window.coolcalendar.getMessageContent(10000,'recv').then(x=>x.html.length)"))
  const reader=async i=>{
    const previous=boxes()
    await click(box,'.message-row[data-index="'+i+'"]')
    const win=await wait(()=>boxes().find(w=>!previous.includes(w)),'reader')
    await check(win,"!!document.querySelector('.message-print:enabled')")
    return win
  }
  const readers=[]
  for(let i=0;i<5;i++) readers.push(await measure('reader',()=>reader(i)))
  assert.equal(boxes().length,6)
  for(let i=0;i<5;i++) await measure('queryWithReaders',()=>page('방과후특별교실'))
  for(const r of readers)await close(r)
  main.webContents.send('directory-changed',{...await run(main,'window.coolcalendar.getSnapshot().then(s=>s.directory)'),...directory})
  await check(box,"document.querySelector('.mail-popup-bar .primary')?.textContent.includes('새 쪽지')")
  await measure('directory',async()=>{
    if (!await run(box,"document.querySelector('.directory-trigger').getAttribute('aria-expanded')==='true'")) await click(box,'.directory-trigger')
    await check(box,"!!document.querySelector('.org-person input:enabled')")
  })
  await sleep(250)
  for(let i=0;i<12;i++)await measure('selectContact',async()=>{
    await click(box,'.org-person input:enabled')
    await check(box,`document.querySelectorAll('.org-chips button').length===${1-i%2}`)
  })
  for(let i=0;i<5;i++){
    await measure('contactSearch',async()=>{
      await input('.org-search input','교직원1599')
      await check(box,"document.querySelector('.org-identity b')?.textContent==='교직원1599'")
    })
    await input('.org-search input','')
    await check(box,"document.querySelector('.org-identity b')?.textContent==='교직원1001'")
  }
  await click(box,'.mail-directory-close')
  await sleep(250)
  box.show()
  box.focus()
  await sleep(200)
  const inspector=main.webContents.debugger
  inspector.attach()
  const heap=async()=>{
    await inspector.sendCommand('HeapProfiler.collectGarbage')
    return (await inspector.sendCommand('Runtime.getHeapUsage')).usedSize
  }
  const startMemory=await heap()
  const scroll=await run(box,`(async()=>{
    const list=document.querySelector('.message-list')
    const begin=performance.now()
    let peak=0, lastHeight=0, lastChange=begin
    for(;;){
      list.scrollTop=list.scrollHeight
      if(list.scrollHeight!==lastHeight){lastHeight=list.scrollHeight;lastChange=performance.now()}
      peak=Math.max(peak,list.querySelectorAll('.message-row').length)
      if(list.querySelector('[data-index="9999"] strong')?.textContent==='일정 안내 1') break
      if(performance.now()-lastChange>6000)throw Error('scroll stalled at '+list.scrollHeight+' '+list.scrollTop+' '+list.innerText.slice(-160))
      await new Promise(resolve=>setTimeout(resolve,16))
    }
    return {ms:Math.round(performance.now()-begin),peak}
  })()`)
  await sleep(250)
  const heapGrowthMB=+(((await heap())-startMemory)/1048576).toFixed(2)
  inspector.detach()
  await run(box,"document.querySelector('.message-list').scrollTop=0")
  await check(box,"document.querySelector('[data-index=\"0\"] strong')?.innerText==='일정 안내 10000'")
  const median=Object.fromEntries(Object.entries(metrics).map(([key,list])=>[key,list.toSorted((a,b)=>a-b)[Math.floor(list.length/2)]]))
  const result={sample,metrics,median,countsPer20,operations,scroll,heapGrowthMB}
  writeFileSync(join(output,sample+'.json'),JSON.stringify(result,null,2))
  console.log(JSON.stringify({...result,metrics:undefined}))
}
verify().then(()=>app.exit(0)).catch(async e=>{
  console.error(e)
  for (const w of BrowserWindow.getAllWindows())console.error(w.webContents.getURL(),await run(w,"document.body?.innerText.slice(0,120)").catch(()=>null))
  app.exit(1)
})
