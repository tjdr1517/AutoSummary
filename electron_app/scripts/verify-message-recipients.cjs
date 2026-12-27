const { app, BrowserWindow } = require('electron')
const { buildSync } = require('esbuild')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const assert = require('node:assert/strict')
const root = path.resolve(__dirname, '..')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-picker-'))
buildSync({ stdin: { contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {ComposeMessageModal} from './src/renderer/src/components';
import {MessageRichEditor} from './src/renderer/src/MessageRichEditor';
const person=(key,name)=>({key,name,displayName:name,role:'교사',extension:'',status:'online'});
window.coolcalendar={discardMessageAssets:async()=>{},chooseMessageAssets:async (kind,files)=>files?files.map(f=>({id:'drop-'+f.name,name:f.name,size:f.size})):kind==='image'?[{id:'photo-1',name:'테스트 사진.png',size:70,dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='}]:[{id:'file-1',name:'안내문.pdf',size:2048},{id:'file-2',name:'명단.xlsx',size:4096}],sendMessage:async input=>{window.sent=input;return {sent:true,memoId:1,recipientCount:input.recipientKeys.length,sentAt:''}}};
const root=createRoot(document.getElementById('root'));
window.showComposer=(extra=[])=>root.render(<ComposeMessageModal editor={MessageRichEditor} key={extra.length} directory={{connected:true,syncing:false,error:'',updatedAt:'',currentUserKey:1,contacts:[person(1,'본인'),person(2,'가영'),person(3,'나영'),person(4,'다영'),...extra.map(key=>person(key,'테스트 '+key))],groups:[{key:10,name:'교무부',memberKeys:[1,2,3]},{key:20,name:'연구부',memberKeys:[3]}]}} onClose={()=>{}} onSent={()=>{}}/>);
window.showComposer();
`, resolveDir: root, loader: 'tsx' }, bundle: true, loader: { '.ttf': 'dataurl' }, jsx: 'automatic', outfile: path.join(temp, 'app.js') })
fs.writeFileSync(path.join(temp, 'index.html'), `<html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(path.join(root, 'src/renderer/src/styles.css'))}"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script></html>`)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { backgroundThrottling: false } })
  const run = code => win.webContents.executeJavaScript(`(() => eval(${JSON.stringify(code)}))()`).catch(error => { throw new Error(code.slice(0, 160), { cause: error }) })
  const settle = () => new Promise(resolve => setTimeout(resolve, 70))
  const click = async label => { await run(`document.querySelector('input[aria-label=${JSON.stringify(label)}]').click()`); await settle() }
  const selected = () => run("[...document.querySelectorAll('.compose-selected button[aria-label]')].map(b=>b.textContent.replace('×',''))")
  try {
    await win.loadFile(path.join(temp, 'index.html')); await settle()
    await click('교무부 전체 선택'); assert.deepEqual(await selected(), ['가영', '나영'])
    assert.equal(await run(`document.querySelector('input[aria-label="전체 선택 (3명)"]').indeterminate`), true)
    await run(`document.querySelector('button[aria-label="가영 받는 사람에서 제거"]').click()`); await settle()
    assert.equal(await run(`document.querySelector('input[aria-label="교무부 전체 선택"]').indeterminate`), true)
    await click('교무부 전체 선택'); assert.deepEqual(await selected(), ['가영', '나영'])
    await click('전체 선택 (3명)'); assert.deepEqual(await selected(), ['가영', '나영', '다영'])
    await click('교무부 전체 선택'); assert.deepEqual(await selected(), ['다영'])
    await run(`const input=document.querySelector('.directory-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'연구');input.dispatchEvent(new Event('input',{bubbles:true}))`); await settle()
    assert.equal(await run("document.querySelectorAll('.compose-group').length"), 1)
    await click('연구부 전체 선택'); assert.deepEqual(await selected(), ['나영', '다영'])
    await click('검색 결과 선택 (1명)'); assert.deepEqual(await selected(), ['다영'])
    await click('검색 결과 선택 (1명)'); assert.deepEqual(await selected(), ['나영', '다영'])
    await run("document.querySelector('.message-format-toggle').click()"); await settle()
    await run(`const field=document.querySelector('.tiptap');field.focus();document.execCommand('insertText',false,'함께 확인할 안내입니다.');document.execCommand('selectAll');`); await settle()
    await run(`document.querySelector('button[aria-label="굵게"]').click()`); await settle()
    await run(`const size=document.querySelector('select[aria-label="글자 크기"]');size.value='24px';size.dispatchEvent(new Event('change',{bubbles:true}));`); await settle()
    await run(`const font=document.querySelector('select[aria-label="글꼴"]');font.value='바탕';font.dispatchEvent(new Event('change',{bubbles:true}));`); await settle()
    assert.equal(await run(`Boolean(document.querySelector('.tiptap strong'))`), true)
    await run(`const area=document.querySelector('.tiptap');area.focus();const range=document.createRange();range.selectNodeContents(area);range.collapse(false);window.getSelection().removeAllRanges();window.getSelection().addRange(range);`); await settle()
    await run(`[...document.querySelectorAll('button')].find(b=>b.textContent==='사진 넣기').click()`); await settle()
    assert.equal(await run(`document.querySelectorAll('.tiptap img').length`), 1)
    await run(`[...document.querySelectorAll('button')].find(b=>b.textContent==='파일 첨부').click()`); await settle()
    assert.equal(await run(`document.querySelectorAll('.compose-attachments li').length`), 2)
    await run(`const transfer=new DataTransfer(); transfer.items.add(new File(['sample'],'자료.png',{type:'image/png'})); document.querySelector('.tiptap').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}))`); await settle()
    assert.equal(await run(`document.querySelectorAll('.compose-attachments li').length`), 3)
    await run(`document.querySelector('button[aria-label="명단.xlsx 첨부 취소"]').click()`); await settle()
    await run(`document.querySelector('.compose-actions button[type="button"]').click()`); await settle()
    assert.equal(await run(`Boolean(document.querySelector('.compose-discard'))`), true)
    await run(`[...document.querySelectorAll('button')].find(b=>b.textContent==='계속 작성').click()`); await settle()
    await run(`const input=document.querySelector('.directory-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}))`); await settle()
    await run("document.querySelector('.compose-cc .compose-people-toggle').click()"); await settle()
    await click('전체 선택 (1명)')
    assert.equal(await run("document.querySelector('.compose-cc .compose-recipient-chips button').textContent"), '가영')
    if (process.env.CC_PREVIEW) {
      win.webContents.debugger.attach()
      try {
        const capture = await win.webContents.debugger.sendCommand('Page.captureScreenshot',{captureBeyondViewport:true,clip:{x:0,y:0,width:win.getContentSize()[0],height:win.getContentSize()[1],scale:1}})
        fs.writeFileSync(process.env.CC_PREVIEW+'.cool.png',Buffer.from(capture.data,'base64'))
      } finally { win.webContents.debugger.detach() }
    }
    await run(`document.querySelector('button[type="submit"]').click()`); await settle()
    assert.deepEqual(await run('window.sent.ccKeys'), [2])
    assert.deepEqual(await run('window.sent.recipientKeys'), [3,4])
    assert.deepEqual(await run('window.sent.attachmentIds'), ['file-1','drop-자료.png'])
    const rich = await run('window.sent.richBody')
    assert.ok(JSON.stringify(rich).includes('fontFamily'))
    assert.ok(JSON.stringify(rich).includes('24px'))
    assert.ok(JSON.stringify(rich).includes('photo-1'))
    assert.ok(!JSON.stringify(rich).includes('data:image'))
    fs.mkdirSync(path.join(root,'output'),{recursive:true})
    fs.writeFileSync(path.join(root,'output/compose-recipients-verified.png'),(await win.webContents.capturePage()).toPNG())
    await run('window.sent = null; window.showComposer(Array.from({length:113}, (_,i)=>i+5))'); await settle()
    await click('전체 선택 (116명)')
    assert.equal((await selected()).length, 3)
    await run("document.querySelector('.compose-more-recipients').click()"); await settle()
    assert.equal((await selected()).length, 116)
    const message = '모의 발송 확인을 위한 한글 입력 테스트입니다.'
    const timings = await run(`(async () => {
      const field = document.querySelector('.tiptap')
      field.focus()
      const times = []
      for (const char of ${JSON.stringify(message)}) {
        const start = performance.now()
        document.execCommand('insertText', false, char)
        await new Promise(resolve => setTimeout(resolve, 0))
        times.push(performance.now() - start)
      }
      return times.sort((a,b) => a-b)
    })()`)
    console.log('116 recipients, median ms', timings[Math.floor(timings.length/2)], 'p95', timings[Math.floor(timings.length*.95)])
    await settle()
    await run(`document.querySelector('button[type="submit"]').click()`); await settle()
    assert.equal(await run('window.sent.body'), message)
    const keys = await run('window.sent.recipientKeys')
    assert.deepEqual(keys.sort((a,b)=>a-b), Array.from({length:116}, (_,i)=>i+2))
    console.log('PASS: organization selection, rich content, and a mocked send to all 116 recipients')
  } catch (error) { console.error(error); process.exitCode = 1 }
  finally { win.destroy(); for(const file of ['app.js','app.css','index.html']) fs.unlinkSync(path.join(temp,file));fs.rmdirSync(temp);app.exit(process.exitCode || 0) }
})
