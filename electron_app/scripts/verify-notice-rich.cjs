const {app,BrowserWindow}=require('electron');const fs=require('node:fs');const path=require('node:path');
const fixtureNames=['__notice_verify.html','__notice_verify.tsx'];const renderer=path.resolve(__dirname,'../src/renderer');
for(const name of fixtureNames)fs.copyFileSync(path.join(__dirname,'fixtures',name),path.join(renderer,name));
app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1000,height:1000});try{
await w.loadURL('http://localhost:5173/__notice_verify.html');
const pause=()=>new Promise(r=>setTimeout(r,700));await pause();
const run=code=>w.webContents.executeJavaScript(code);
await run(`document.querySelector('.tiptap').focus(); document.execCommand('insertText',false,'서식이 있는 공지'); document.execCommand('selectAll');`);
await run(`document.querySelector('button[aria-label="굵게"]').click(); const size=document.querySelector('select[aria-label="글자 크기"]');size.value='24px';size.dispatchEvent(new Event('change',{bubbles:true}));const color=document.querySelector('select[aria-label="글자 색상"]');color.value='#c43d3d';color.dispatchEvent(new Event('change',{bubbles:true}));`);await pause();
let doc=await run('window.noticeDoc');let marks=doc.content[0].content[0].marks;
if(!marks.some(m=>m.type==='bold')||!marks.some(m=>m.attrs?.fontSize==='24px'&&m.attrs?.color==='#c43d3d'))throw Error('Formatting not retained: '+JSON.stringify(doc));
await run(`const area=document.querySelector('.tiptap');area.focus();const range=document.createRange();range.selectNodeContents(area);range.collapse(false);window.getSelection().removeAllRanges();window.getSelection().addRange(range);`);await pause();await run(`document.execCommand('insertParagraph');`);await pause();await run(`[...document.querySelectorAll('button')].find(b=>b.textContent==='＋ 사진').click();`);await pause();
doc=await run('window.noticeDoc');if(!doc.content.some(n=>n.type==='image'&&n.attrs.fileId))throw Error('Image insertion failed');if(JSON.stringify(doc).includes('data:'))throw Error('Image bytes leaked into stored document');
await run(`document.querySelector('.tiptap').focus();document.execCommand('insertText',false,'사진 다음 문장');`);await pause();
const result=await run(`({doc:window.noticeDoc,images:[...document.querySelectorAll('.notice-rich-published img')].filter(img=>img.complete&&img.naturalWidth===480).length})`);
if(result.images!==1||!JSON.stringify(result.doc).includes('사진 다음 문장')||!JSON.stringify(result.doc).includes('서식이 있는 공지'))throw Error('Read view mismatch '+JSON.stringify(result));
const image=await w.webContents.capturePage();fs.mkdirSync('output',{recursive:true});fs.writeFileSync('output/notice-rich-verified.png',image.toPNG());console.log(JSON.stringify({ok:true,...result}));
}catch(error){console.error(error);process.exitCode=1}finally{for(const name of fixtureNames)fs.unlinkSync(path.join(renderer,name));w.destroy();app.quit()}})
