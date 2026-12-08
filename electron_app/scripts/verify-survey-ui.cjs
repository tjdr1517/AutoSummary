const { app, BrowserWindow } = require('electron');
const { buildSync } = require('esbuild');
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert/strict');
const root = path.resolve(__dirname, '..'), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-ui-'));
app.setPath('userData', path.join(temp, 'profile'));
buildSync({ stdin: { resolveDir: root, loader: 'tsx', contents: `
import React from 'react';import {createRoot} from 'react-dom/client';
import {MessageSurvey} from './src/renderer/src/MessageSurvey';
import {SurveyComposer} from './src/renderer/src/SurveyComposer';
import {ConfirmationDialogHost} from './src/renderer/src/ConfirmationDialog';
import './src/renderer/src/styles.css';import './src/renderer/src/school.css';import './src/renderer/src/school-hub.css';
const survey={id:1,title:'학교 행사 참여 설문',description:'참여 가능 여부와 의견을 알려 주세요.',author:'교육정보부',authorId:10,deadline:'2099-01-01 16:30:00',type:2,questions:[{id:11,order:0,text:'행사에 참여할 수 있나요?',multiple:0,options:[{id:21,kind:0,text:'참여할 수 있습니다'},{id:22,kind:1,text:'기타 의견'}]}]};
window.fixtureSurvey=survey;let reply=null;window.calls={submit:0,cancel:0,create:0};
window.coolcalendar={surveyStatistics:async()=>({id:1,total:3,replied:2,items:[{questionId:11,optionId:21,kind:0,count:1},{questionId:11,optionId:22,kind:1,count:1}],responses:{available:true,anonymous:Boolean(survey.type&1),answers:[{questionId:11,optionId:21,...(survey.type&1?{}:{respondent:{memberId:20,name:'김교사'}})},{questionId:11,optionId:22,text:'<img src=x onerror=alert(1)> 안내 시간을 알려 주세요.',...(survey.type&1?{}:{respondent:{memberId:21,name:'이교사'}})}]},participation:{available:true,responded:[{memberId:20,name:'김교사'},{memberId:21,name:'이교사'}],pending:[{memberId:22,name:'박교사'}]}}),getSurvey:async()=>({survey,reply,userId:20}),replySurvey:async(k,answers)=>{window.calls.submit++;reply={date:'2026-11-11 16:00',answers};return {survey,reply,userId:20}},cancelSurveyReply:async()=>{window.calls.cancel++;reply=null;return {survey,reply,userId:20}},createSurvey:async()=>{window.calls.create++;return {id:2,messageSent:true}}};
const directory={connected:true,currentUserKey:10,contacts:[{key:20,name:'정보부',displayName:'정보부',status:'online'}],groups:[{key:1,name:'교육정보부',memberKeys:[20]}],error:'',updatedAt:'',syncing:false};
function Demo(){const [composer,setComposer]=React.useState(false);window.showComposer=()=>setComposer(true);return <><MessageSurvey message={{key:1,direction:'recv',surveyId:1}}/>{composer&&<SurveyComposer directory={directory} onClose={()=>setComposer(false)} onSent={()=>{}}/>}<ConfirmationDialogHost/></>};
createRoot(document.getElementById('root')).render(<Demo/>);
` }, bundle: true, jsx: 'automatic', outfile: path.join(temp, 'app.js'), loader: { '.ttf': 'file', '.png': 'file' } });
fs.writeFileSync(path.join(temp, 'index.html'), '<html lang="ko"><meta charset="utf-8"><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script></html>');
app.whenReady().then(async () => {
 const win = new BrowserWindow({ show:false, width:1000, height:850, webPreferences:{backgroundThrottling:false} });
 const run = s => win.webContents.executeJavaScript(`(()=>eval(${JSON.stringify(s)}))()`);
 const tick = () => run('new Promise(r=>setTimeout(r,200))');
 const click = async text => { await run(`const b=[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(text)}&&!b.closest('[inert]'));if(!b)throw Error('missing button');b.click()`);await tick(); };
 try {
  await win.loadFile(path.join(temp, 'index.html'));await run('document.fonts.ready');await tick();await click('설문 열기');
  assert.equal(await run("[...document.querySelectorAll('button')].some(b=>b.textContent==='결과 보기')"),false,'author-only results hidden');
  await run("document.querySelectorAll('input[type=radio]')[1].click()");await tick();
  await run("const e=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'서술형 응답');e.dispatchEvent(new Event('input',{bubbles:true}));window.submitOk=window.coolcalendar.replySurvey;window.coolcalendar.replySurvey=async()=>{throw Error(\"Error invoking remote method 'survey:reply': Error: 제출 확인 실패\")};true");
  await click('응답 제출');await click('제출');
  assert.equal(await run("document.querySelector('.survey-feedback [role=alert]').textContent"),'제출 확인 실패');
  await click('새로고침');assert.equal(await run("document.querySelector('textarea').value"),'서술형 응답');
  await run('window.coolcalendar.replySurvey=window.submitOk;true');await click('응답 제출');await click('제출');
  assert.equal(await run('window.calls.submit'),1);assert.equal(await run("document.querySelector('.message-survey-question').disabled"),true);
  await click('응답 취소');await run("document.querySelector('.confirmation-actions .danger').click()");await tick();
  assert.equal(await run('window.calls.cancel'),1);assert.equal(await run("document.querySelector('.message-survey-question').disabled"),false);
  await run('window.fixtureSurvey.type=1');await click('새로고침');await run("document.querySelector('input[type=radio]').click()");await tick();await click('결과 보기');
  assert.equal(await run("document.querySelector('section[aria-label=\"설문 내용\"]').hidden"),true,'result tab does not stack the response form');
  assert.equal(await run("document.querySelector('.survey-participation-group.responded').textContent.includes('김교사')"),true);
  assert.equal(await run("document.querySelector('.survey-participation-group.pending').textContent.includes('박교사')"),true);
  assert.equal(await run("document.querySelector('.survey-participation-tools').textContent.includes('이름과 답변을 연결하지 않습니다')"),true);
  await run("const e=document.querySelector('.survey-participation input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'박');e.dispatchEvent(new Event('input',{bubbles:true}))");await tick();
  assert.equal(await run("document.querySelector('.survey-participation-group.responded').textContent.includes('검색 결과가 없습니다')"),true);
  assert.equal(await run("document.querySelectorAll('.survey-participation-group.pending li').length"),1);
  await run("const e=document.querySelector('.survey-participation input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}))");await tick();
  await run("document.querySelector('.survey-answer-details summary').click()");await tick();
  assert.equal(await run("document.querySelector('.survey-answer-content').textContent.includes('안내 시간을 알려 주세요.')"),true);
  assert.equal(await run("document.querySelector('.survey-answer-content').textContent.includes('이교사')"),false,'anonymous answers omit names');
  assert.equal(await run("document.querySelector('.survey-answer-content img')===null"),true,'answer text never renders as HTML');
  await click('설문 내용');assert.equal(await run("document.querySelector('input[type=radio]').checked"),true,'switching tabs preserves draft answers');await run('window.fixtureSurvey.type=0');await click('새로고침');await click('결과 보기');
  await run("document.querySelector('.survey-answer-details summary').click()");await tick();
  assert.equal(await run("document.querySelectorAll('.survey-answer-person').length"),2);
  assert.equal(await run("[...document.querySelectorAll('.survey-answer-list > li')].find(li=>li.textContent.includes('이교사')).textContent.includes('안내 시간을 알려 주세요.')"),true);
  await run("const e=document.querySelector('.survey-answer-content input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'이교사');e.dispatchEvent(new Event('input',{bubbles:true}))");await tick();
  assert.equal(await run("document.querySelectorAll('.survey-answer-person').length"),1);
  await run("const e=document.querySelector('.survey-answer-content input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}))");await tick();
  for(const width of [1000,420]){win.setContentSize(width,850);await tick();await run("document.querySelector('.survey-answer-details').scrollIntoView({block:'center'})");await tick();assert.equal(await run("const m=document.querySelector('.modal');m.scrollWidth>m.clientWidth"),false);await win.webContents.capturePage();await tick();fs.writeFileSync(path.join(root,'output/survey-answers-'+width+'.png'),(await win.webContents.capturePage()).toPNG());}
  // A short window must keep the title and actions visible while results scroll.
  for(const width of [1000,420]){
   win.setContentSize(width,520);await tick();
   const before=await run("const f=document.querySelector('.survey-fixed-actions').getBoundingClientRect();const h=document.querySelector('.modal-head').getBoundingClientRect();const m=document.querySelector('.modal').getBoundingClientRect();({footerTop:f.top,footerBottom:f.bottom,headTop:h.top,modalBottom:m.bottom,viewport:innerHeight})");
   assert.ok(before.footerBottom<=before.viewport&&before.headTop>=0&&before.modalBottom<=before.viewport);
   await run("const s=document.querySelector('.survey-view-scroll');s.scrollTop=s.scrollHeight");await tick();
   assert.equal(await run("document.querySelector('.survey-fixed-actions').getBoundingClientRect().top"),before.footerTop);
   assert.equal(await run("const b=document.querySelector('.survey-refresh');const r=b.getBoundingClientRect();b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))"),true,'footer remains clickable');
   assert.equal(await run("const s=document.querySelector('.survey-view-scroll');s.scrollHeight>s.clientHeight&&s.scrollTop>0"),true);
   await win.webContents.capturePage();await tick();fs.writeFileSync(path.join(root,'output/survey-results-short-'+width+'.png'),(await win.webContents.capturePage()).toPNG());
  }
  win.setContentSize(1000,850);await click('현황 새로고침');
  await run("const q=window.fixtureSurvey.questions[0];window.fixtureSurvey.questions=[q,...Array.from({length:19},(_,i)=>({...q,id:i+100,text:'추가 질문 '+(i+2)}))]");await click('설문 내용');await click('새로고침');win.setContentSize(800,520);await tick();
  await run("const s=document.querySelector('.survey-view-scroll');s.scrollTop=s.scrollHeight");await tick();
  assert.equal(await run("const last=[...document.querySelectorAll('.message-survey-question')].at(-1).getBoundingClientRect();const pane=document.querySelector('.survey-view-scroll').getBoundingClientRect();last.bottom<=pane.bottom&&last.top>=pane.top"),true,'last question reachable in short window');
  assert.equal(await run("document.querySelector('.survey-fixed-actions').getBoundingClientRect().bottom<=innerHeight"),true);
  await run("document.querySelector('.modal-head button').click()");await tick();await run('window.showComposer()');await tick();
  await run("document.querySelector('.survey-recipients summary').click()");await tick();await run("document.querySelector('.survey-recipient-groups input').click()");await tick();
  assert.equal(await run("document.querySelector('.survey-recipients').open"),true,'selecting recipient keeps selector open');
  await run("document.querySelector('.survey-recipients summary').click()");await tick();
  for(const width of [1000,420]){win.setContentSize(width,850);await tick();assert.equal(await run("document.documentElement.scrollWidth>innerWidth"),false);assert.equal(await run("const m=document.querySelector('.modal');m.scrollWidth>m.clientWidth"),false);await win.webContents.capturePage();await tick();fs.writeFileSync(path.join(root,'output/survey-composer-'+width+'.png'),(await win.webContents.capturePage()).toPNG());}
  // Many composer questions scroll inside the form; the send action never leaves view.
  for(let i=0;i<9;i++)await click('질문 추가');
  for(const width of [1000,420]){
   win.setContentSize(width,520);await tick();
   assert.equal(await run("const m=document.querySelector('.modal').getBoundingClientRect();const h=document.querySelector('.modal-head').getBoundingClientRect();h.top>=m.top&&h.bottom<=m.bottom"),true,'composer header remains in view');
   const top=await run("document.querySelector('.survey-fixed-actions').getBoundingClientRect().top");
   await run("const s=document.querySelector(innerWidth>800?'.survey-compose-main':'.survey-compose-scroll');s.scrollTop=s.scrollHeight");await tick();
   assert.ok(Math.abs(await run("document.querySelector('.survey-fixed-actions').getBoundingClientRect().top")-top)<1);
   assert.equal(await run("const s=document.querySelector(innerWidth>800?'.survey-compose-main':'.survey-compose-scroll');s.scrollHeight>s.clientHeight&&s.scrollTop>0"),true);
   assert.equal(await run("const b=document.querySelector('.survey-fixed-actions .primary');const r=b.getBoundingClientRect();r.bottom<=innerHeight&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))"),true);
   assert.equal(await run("const b=document.querySelector('.modal-head .icon-button');const r=b.getBoundingClientRect();const returnValue=b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));returnValue"),true,'close button stays visible and clickable');
   await win.webContents.capturePage();await tick();fs.writeFileSync(path.join(root,'output/survey-compose-short-'+width+'.png'),(await win.webContents.capturePage()).toPNG());
  }
  assert.equal(await run('window.calls.create'),0,'UI fixture cannot send a live survey');
  console.log('PASS: survey submit/confirmation/cancel, result privacy, participant groups/search/refresh, named and anonymous answer content/search/escaping, recipient selection, separate result tab, preserved draft, scrolling long surveys and fixed actions in short windows');
 } catch(e){ console.error(e); process.exitCode=1; } finally { win.destroy(); app.exit(process.exitCode||0); }
});
