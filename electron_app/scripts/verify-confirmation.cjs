const {app,BrowserWindow}=require('electron');
const {buildSync}=require('esbuild');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'confirmation-ui-'));
buildSync({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {ConfirmationDialogHost} from './src/renderer/src/ConfirmationDialog';import {confirmAction} from './src/renderer/src/confirmation';window.results=[];window.ask=()=>{void confirmAction({title:'쪽지를 회수할까요?',description:'받는 사람의 쿨메신저에서도 본문이 회수 처리됩니다.',subject:'[기능 테스트] CoolCalendar 서식·사진·첨부 통합 확인',confirmLabel:'쪽지 회수',cancelLabel:'유지하기',destructive:true}).then(result=>window.results.push(result))};createRoot(document.getElementById('root')).render(<><main className="app-shell"><button id="launch" onClick={()=>window.ask()}>쪽지 회수</button></main><ConfirmationDialogHost/></>);`,resolveDir:root,loader:'tsx'},bundle:true,jsx:'automatic',outfile:path.join(temp,'app.js')});
fs.writeFileSync(path.join(temp,'index.html'),`<html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(path.join(root,'src/renderer/src/styles.css'))}"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script></html>`);
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:900,height:650,webPreferences:{backgroundThrottling:false}});
 const run=code=>win.webContents.executeJavaScript(`(()=>eval(${JSON.stringify(code)}))()`);
 const settle=()=>run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
 const open=async()=>{await run("document.getElementById('launch').focus();document.getElementById('launch').click()");await settle()};
 try{
 await win.loadFile(path.join(temp,'index.html'));await settle();await open();
 assert.equal(await run('document.activeElement.textContent'),'유지하기');
 assert.equal(await run("document.querySelector('.app-shell').inert"),true);
 await run('window.ask()');await settle();assert.deepEqual(await run('window.results'),[false]);
 await run("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");await settle();
 assert.deepEqual(await run('window.results'),[false,false]);assert.equal(await run('document.activeElement.id'),'launch');
 await open();await run("document.querySelector('.confirmation-actions .danger').click()");await settle();assert.deepEqual(await run('window.results'),[false,false,true]);
 await open();await run('document.activeElement.click()');await settle();assert.equal(await run('window.results.at(-1)'),false);
 await open();fs.mkdirSync(path.join(root,'output'),{recursive:true});fs.writeFileSync(path.join(root,'output/confirmation-verified.png'),(await win.webContents.capturePage()).toPNG());
 console.log('PASS: safe initial focus, background isolation, duplicate prevention, Escape cancel, focus restoration, explicit confirmation and cancellation');
 }catch(e){console.error(e);process.exitCode=1}
 finally{win.destroy();for(const file of ['app.js','app.css','index.html'])fs.unlinkSync(path.join(temp,file));fs.rmdirSync(temp);app.exit(process.exitCode||0)}
});
