const {app,BrowserWindow}=require('electron'),{buildSync}=require('esbuild'),fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert/strict'),vm=require('vm'),ts=require('typescript'),{deflateSync}=require('zlib');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'survey-inbox-'));app.setPath('userData',path.join(temp,'profile'));
function load(file){const module={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'src/main',file+'.ts'),'utf8'),{compilerOptions:{esModuleInterop:true,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,require:id=>['./shared-inbox','./received-recipients'].includes(id)?load('services/'+id.slice(2)):id.startsWith('.')?{}:require(id),Buffer,process,console,setTimeout,clearTimeout,setInterval,clearInterval});return module.exports}
app.whenReady().then(async()=>{
 let win;
 try{
  const Database=require('better-sqlite3'),dbPath=path.join(temp,'fixture.db'),db=new Database(dbPath);
  for(const table of ['tbl_recv','tbl_send'])db.exec(`CREATE TABLE ${table} (MessageKey INTEGER PRIMARY KEY,MemoID INTEGER,IsUnRead INTEGER,Sender TEXT,SenderKey TEXT,Receiver TEXT,ReceiverKey TEXT,Title TEXT,ReceiveDate TEXT,SendDate TEXT,MessageBody TEXT,MessageText TEXT,FilePath TEXT,CoolFile2SessionID TEXT,LinkURL TEXT,AnswerBack TEXT)`);
  db.exec('CREATE TABLE tbl_member (K_MemberID INTEGER,MemberName TEXT)');
  const marker=id=>'{COMP}'+deflateSync(Buffer.from(`<html><div id="CoolMessengerSurveyID" class="${id}" style="display:none"></div></html>`,'utf16le')).toString('base64');
  const insert=db.prepare('INSERT INTO tbl_recv (MessageKey,Title,Sender,ReceiveDate,MessageBody) VALUES (?,?,?,?,?)');
  db.transaction(()=>{for(let key=10;key<210;key++)insert.run(key,'설문이라는 제목만 있는 일반 쪽지','교육정보부','2026/11/11 10:00:00','<p>ordinary</p>')})();
  insert.run(1,'행사 참여 여부','교육정보부','2026/10/01 10:00:00',marker(701));insert.run(2,'행사 참여 여부','교육정보부','2026/10/02 10:00:00',marker(701));insert.run(3,'회수한 설문','교무부','2026/10/03 10:00:00',marker(703));insert.run(4,'손상된 본문','교무부','2026/10/04 10:00:00','{COMP}bad-data');
  db.prepare('INSERT INTO tbl_send (MessageKey,Title,Receiver,SendDate,MessageBody) VALUES (?,?,?,?,?)').run(1,'교육 일정 조사','정보부','2026/11/11 12:00:00',marker(702));db.close();
  const {readSurveyMessages}=load('services/messages');const raw=readSurveyMessages(dbPath);
  assert.equal(raw.length,4);assert.ok(raw.some(m=>m.key===1&&m.direction==='recv'),'older than 200 newer messages');assert.ok(raw.some(m=>m.key===1&&m.direction==='send'),'overlapping message keys preserve direction');
  const {AppController}=load('controller');let remembered;
  const controller={config:{dbPath},messageReader:{read:async()=>raw},applyMessageState:m=>({...m,recalled:m.surveyId===703}),rememberMessages:messages=>(remembered=messages)};
  const messages=await AppController.prototype.getSurveyMessages.call(controller);
  assert.equal(messages.length,2);assert.equal(messages[0].direction,'send');assert.equal(messages[1].key,2);assert.equal(remembered,messages);
  controller.messageReader.read=async()=>{controller.config.dbPath='different.db';return raw};await assert.rejects(AppController.prototype.getSurveyMessages.call(controller),/DB가 변경/);
  console.log('PASS: full-history compressed survey scan, direction, deduplication, recall filtering, loaded-message cache and DB switch guard');
  if(process.argv.includes('--live-read')){const config=JSON.parse(fs.readFileSync(path.join(process.env.APPDATA,'coolcalendar-electron-dev/config.json'),'utf8'));const start=Date.now();const live=readSurveyMessages(config.dbPath);assert.ok(live.every(m=>Number.isInteger(m.surveyId)));console.log('PASS: local read-only scan, survey messages:',live.length,'elapsed ms:',Date.now()-start)}
  buildSync({stdin:{resolveDir:root,loader:'tsx',contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {SurveyInbox} from './src/renderer/src/SurveyInbox';import './src/renderer/src/styles.css';import './src/renderer/src/school.css';import './src/renderer/src/school-hub.css';
const messages=${JSON.stringify(messages)};window.fixtureMessages=messages;window.opens=[];window.reloads=0;window.fail=false;window.coolcalendar={getSurveyMessages:async()=>{window.reloads++;if(window.fail)throw Error('목록 불러오기 실패');return [...messages]},getSurvey:async(key,direction)=>{window.opens.push({key,direction});return {survey:{id:701,title:'행사 참여 여부',author:'교육정보부',authorId:10,type:0,deadline:'2099-01-01 16:30:00',questions:[]},reply:null,userId:20}}};
createRoot(document.getElementById('root')).render(<div style={{height:'100vh'}}><SurveyInbox connected refreshKey={0} onCompose={()=>{}} onConnect={()=>{}}/></div>);`},bundle:true,jsx:'automatic',outfile:path.join(temp,'app.js'),loader:{'.ttf':'file','.png':'file'}});
  fs.writeFileSync(path.join(temp,'index.html'),'<html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script></html>');
  win=new BrowserWindow({show:false,width:1050,height:650,webPreferences:{backgroundThrottling:false}});const run=s=>win.webContents.executeJavaScript(`(()=>eval(${JSON.stringify(s)}))()`),tick=()=>run('new Promise(r=>setTimeout(r,180))');
  const click=async text=>{await run(`const b=[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(text)});if(!b)throw Error('button missing '+${JSON.stringify(text)});b.click()`);await tick()};
  await win.loadFile(path.join(temp,'index.html'));await run('document.fonts.ready.then(()=>true)');await tick();assert.equal(await run("document.querySelectorAll('.survey-inbox-row').length"),2);
  await run("document.querySelector('.survey-inbox-tools nav button:nth-child(2)').click()");await tick();assert.equal(await run("document.querySelectorAll('.survey-inbox-row').length"),1);
  await run("document.querySelector('.survey-inbox-row').click()");await tick();assert.equal(await run('window.opens[0].key'),2);assert.equal(await run('window.opens[0].direction'),'recv');assert.equal(await run("document.querySelectorAll('.modal').length"),1);
  await run("window.coolcalendar.surveyStatistics=async()=>{throw Error(\"Error invoking remote method 'survey:statistics': Error: 결과를 확인할 수 없습니다.\")};true");
  await click('결과 보기');assert.equal(await run("document.querySelector('.survey-feedback [role=alert]').textContent"),'결과를 확인할 수 없습니다.');
  await run("window.coolcalendar.surveyStatistics=async()=>({id:701,total:2,replied:1,items:[]});true");await click('현황 새로고침');
  assert.ok(await run("document.querySelector('.survey-results-heading').textContent.includes('1 / 2명')"));
  await click('닫기');assert.equal(await run("document.querySelectorAll('.modal').length"),0);
  await run("document.querySelector('.survey-inbox-row').click()");await tick();assert.equal(await run('window.opens.length'),2,'can reopen same survey after closing');await click('닫기');
  await run("document.querySelector('.survey-inbox-tools nav button:nth-child(3)').click()");await tick();await run("document.querySelector('.survey-inbox-row').click()");await tick();assert.equal(await run('window.opens.at(-1).direction'),'send');await click('닫기');
  await run("document.querySelector('.survey-inbox-tools nav button').click();const e=document.querySelector('.survey-inbox-tools input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'교육 일정');e.dispatchEvent(new Event('input',{bubbles:true}))");await tick();assert.equal(await run("document.querySelectorAll('.survey-inbox-row').length"),1);
  await run("const e=document.querySelector('.survey-inbox-tools input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'없음');e.dispatchEvent(new Event('input',{bubbles:true}))");await tick();assert.equal(await run("document.querySelectorAll('.survey-inbox-row').length"),0);
  await run("const e=document.querySelector('.survey-inbox-tools input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}));window.fail=true");await tick();await click('목록 새로고침');assert.ok(await run("document.querySelector('[role=alert]').textContent.includes('불러오기 실패')"));await run('window.fail=false');await click('다시 불러오기');assert.equal(await run("document.querySelector('[role=alert]')===null"),true);
  for(const width of [1050,420]){win.setContentSize(width,650);await tick();assert.equal(await run('document.documentElement.scrollWidth>innerWidth'),false);await win.webContents.capturePage();await tick();fs.writeFileSync(path.join(root,'output/survey-inbox-'+width+'.png'),(await win.webContents.capturePage()).toPNG())}
  console.log('PASS: survey inbox filters/search/empty/error/retry, direct opening received/sent surveys and reopening, responsive layouts');
 }catch(e){console.error(e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}
});
