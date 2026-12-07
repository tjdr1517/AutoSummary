const assert = require('node:assert/strict')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { app, BrowserWindow } = require('electron')
const { buildSync } = require('esbuild')

const root = resolve(__dirname, '..')
const temp = mkdtempSync(join(tmpdir(), 'attachment-ui-'))
app.setPath('userData', join(temp, 'profile'))
const names = [
  '2026학년도 2학기 평가계획 및 성취기준 안내 (학년별 수정본).xlsm',
  '2026학년도 2학기 평가계획 및 성취기준 안내 (교과별 최종본).hwpx',
  '2026학년도 학부모 안내문.pdf', '2026학년도 공개수업 일정표.hwp',
  '제23대 학교운영위원회 안내.pptx', '학급 정보 정리 참고사진.jpg'
]
buildSync({
  stdin: { resolveDir: root, loader: 'tsx', contents: `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import { MessageAttachments } from './src/renderer/src/MessageAttachments'
    import './src/renderer/src/styles.css'
    import './src/renderer/src/school-hub.css'
    const names = ${JSON.stringify(names)}
    const sizes = [91136, 31744, 0, 54272, 1494220, 335390]
    const attachments = names.map((name, i) => ({name, size:sizes[i], kind:i === 5 ? 'image' : 'file', localPath:''}))
    window.calls = []
    window.coolcalendar = {
      getMessageAttachmentPaths:async () => names.map((name,i) => i < 2 ? '' : 'C:/fixture/'+name),
      on:()=>()=>{},
      downloadMessageAttachment:(key,index) => {
        window.calls.push([key,index])
        return new Promise((resolve,reject) => {window.finish = ok => ok ? resolve('C:/fixture/'+names[index]) : reject(Error('연결 실패'))})
      },
      openExternal:async path=>{window.calls.push(path)}
    }
    const root = createRoot(document.querySelector('main'))
    window.showExample = direction => root.render(<MessageAttachments key={direction} message={{
      key:42, direction, attachments:direction === 'link' ? [] : attachments, fileSessionId:'session', linkUrl:'https://example.org/'
    }} />)
    window.showExample('recv')
  ` },
  bundle:true, jsx:'automatic', outfile:join(temp,'app.js'), loader:{'.ttf':'file','.png':'file'}
})
writeFileSync(join(temp,'index.html'), '<html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="app.css"><main style="padding:20px"></main><script src="app.js"></script></html>')

async function verify() {
  const win = new BrowserWindow({show:false, width:1000, height:420, webPreferences:{backgroundThrottling:false}})
  const run = code => win.webContents.executeJavaScript(code)
  const row = index => `document.querySelectorAll('.attachment-file')[${index}]`
  async function waitFor(check) {
    for (let i = 0; i < 100; i++) {
      if (await run(check)) return
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    throw Error('Timed out waiting for ' + check)
  }
  try {
    await win.loadFile(join(temp, 'index.html'))
    await waitFor(`${row(0)} && !${row(0)}.disabled`)
    assert.deepEqual(await run("Array.from(document.querySelectorAll('.message-file-name'), node => node.textContent)"), names)
    assert.deepEqual(await run("Array.from(document.querySelectorAll('.message-file-meta > span:first-child'), node => node.textContent)"), ['엑셀 매크로 문서','한글 문서','PDF 문서','한글 문서','프레젠테이션','이미지'])
    const columns = "getComputedStyle(document.querySelector('.message-file-list ul')).gridTemplateColumns.split(' ').length"
    assert.equal(await run(columns), 2)
    assert.equal(await run("document.querySelector('summary span').textContent"), '6개')
    await run(`${row(0)}.click()`)
    await waitFor(`${row(0)}.disabled && ${row(0)}.textContent.includes('다운로드 중')`)
    await run(`${row(2)}.click()`)
    await run('window.finish(true)')
    await waitFor(`${row(0)}.querySelector('.message-file-action').textContent === '열기'`)
    await run(`${row(0)}.click()`)
    assert.deepEqual(await run('window.calls'), [[42,0], 'C:/fixture/'+names[2], 'C:/fixture/'+names[0]])
    const bounds = await run(`(() => {
      const rect = document.querySelector('.message-file-list').getBoundingClientRect()
      return {x:Math.floor(rect.x), y:Math.floor(rect.y), width:Math.ceil(rect.width), height:Math.ceil(rect.height)}
    })()`)
    await win.webContents.capturePage()
    writeFileSync(join(temp,'attachments.png'), (await win.webContents.capturePage(bounds)).toPNG())
    await run(`${row(1)}.click()`)
    await waitFor(`${row(1)}.disabled`)
    await run('window.finish(false)')
    await waitFor(`${row(1)}.parentElement.querySelector('[role=alert]')?.textContent === '연결 실패' && !${row(1)}.disabled`)
    await run(`${row(1)}.click()`)
    await run('window.finish(true)')
    await waitFor(`${row(1)}.querySelector('.message-file-action').textContent === '열기' && !document.querySelector('[role=alert]')`)
    await run("document.querySelector('main').style.width='320px'")
    assert.equal(await run(columns), 1)
    const fits = await run(`(() => {
      const row = document.querySelector('.attachment-file'), name = row.querySelector('b')
      return [row.scrollWidth <= row.clientWidth, name.scrollWidth <= name.clientWidth,
        name.getBoundingClientRect().height > parseFloat(getComputedStyle(name).lineHeight)]
    })()`)
    assert.deepEqual(fits,[true,true,true])
    await run("document.querySelector('summary').click()")
    await waitFor("!document.querySelector('details').open")
    await waitFor("document.querySelector('details').clientHeight <= document.querySelector('summary').offsetHeight + 1")
    await run("window.showExample('send')")
    await waitFor(`${row(1)}?.textContent.includes('원본 파일 없음') && ${row(1)}.disabled`)
    await run("window.showExample('link')")
    await waitFor("!document.querySelector('.message-file-list') && !!document.querySelector('.message-attachment-link')")
    await run("document.querySelector('.message-attachment-link').click()")
    assert.equal(await run('window.calls.at(-1)'), 'https://example.org/')
    console.log('PASS: full names on narrow and wide screens, download, open, retry, unavailable files, collapse and message link')
  } finally { win.destroy() }
}
app.whenReady().then(verify).then(() => app.exit(0)).catch(error => {console.error(error); app.exit(1)})
