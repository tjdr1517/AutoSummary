import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MessengerDirectory } from '../../shared/types'
import type { SurveyDraft } from '../../shared/survey'
import { Modal } from './components'
import { DatePicker } from './DatePicker'
import { TimePicker } from './TimePicker'
import { recipientGroups, toggleRecipients } from './message-recipients'
import { confirmAction } from './confirmation'
import { WorkIcon } from './work-icons'
import './message-survey.css'
import './survey-composer.css'

type QuestionType = 'single' | 'multiple' | 'text'
type Option = { id:string; text:string; freeText:boolean }
type Question = { id:string; text:string; type:QuestionType; min:number; max:number; options:Option[] }
const option = (text='',freeText=false):Option => ({id:crypto.randomUUID(),text,freeText})
const newQuestion = ():Question => ({id:crypto.randomUUID(),text:'',type:'single',min:0,max:0,options:[option(),option()]})
const typeLabels:Record<QuestionType,string> = {single:'하나 선택',multiple:'여러 개 선택',text:'직접 입력'}

function GroupCheck({label,keys,selected,onChange}:{label:string;keys:number[];selected:number[];onChange:()=>void}):React.JSX.Element {
 const ref=useRef<HTMLInputElement>(null)
 const count=keys.filter(key=>selected.includes(key)).length
 useEffect(()=>{if(ref.current)ref.current.indeterminate=count>0&&count<keys.length},[count,keys.length])
 return <label className="survey-group-check"><input ref={ref} type="checkbox" checked={keys.length>0&&count===keys.length} disabled={!keys.length} onChange={onChange}/><span>{label}</span><small>{count} / {keys.length}</small></label>
}

export function SurveyComposer({directory,onClose,onSent}:{directory:MessengerDirectory;onClose:()=>void;onSent:()=>void}):React.JSX.Element {
 const [title,setTitle]=useState(''),[description,setDescription]=useState(''),[date,setDate]=useState(''),[time,setTime]=useState('16:30')
 const [anonymous,setAnonymous]=useState(false),[authorOnly,setAuthorOnly]=useState(false),[keys,setKeys]=useState<number[]>([])
 const [questions,setQuestions]=useState<Question[]>(()=>[newQuestion()]),[query,setQuery]=useState(''),[peopleOpen,setPeopleOpen]=useState(false),[preview,setPreview]=useState(false)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[finished,setFinished]=useState(false),[uncertain,setUncertain]=useState(false)
 const requestId=useRef(crypto.randomUUID()),form=useRef<HTMLFormElement>(null),pendingSend=useRef(false),pendingFocus=useRef<string|null>(null)
 const groups=useMemo(()=>recipientGroups(directory,query),[directory,query])
 const contacts=useMemo(()=>new Map(directory.contacts.map(contact=>[contact.key,contact.displayName||contact.name])),[directory.contacts])
 const visibleKeys=[...new Set(groups.groups.flatMap(group=>group.visible.map(contact=>contact.key)))]
 const disabled=busy||finished||uncertain
 const dirty=Boolean(title||description||date||time!=='16:30'||anonymous||authorOnly||keys.length||questions.length>1||questions.some(q=>q.text||q.type!=='single'||q.min||q.max||q.options.length!==2||q.options.some(o=>o.text||o.freeText)))
 const update=(id:string,patch:Partial<Question>):void=>setQuestions(current=>current.map(q=>q.id===id?{...q,...patch}:q))
 function focus(selector:string):void {pendingFocus.current=selector;requestAnimationFrame(applyFocus)}
 function applyFocus():void {const selector=pendingFocus.current;if(!selector)return;const target=form.current?.querySelector<HTMLElement>(selector);if(target&&target.getClientRects().length){target.focus();if(document.activeElement===target)pendingFocus.current=null}}
 useLayoutEffect(applyFocus)
 function clearError():void {if(!uncertain&&!finished)setError('')}
 function fail(message:string,selector:string):void {setError(message);focus(selector)}
 function addQuestion():void {const q=newQuestion();setQuestions(current=>[...current,q]);focus(`[data-question-id="${q.id}"] .survey-q-title`)}
 function moveQuestion(id:string,offset:number):void {setQuestions(current=>{const next=[...current],index=next.findIndex(q=>q.id===id),target=index+offset;if(target<0||target>=next.length)return current;[next[index],next[target]]=[next[target],next[index]];return next})}
 function duplicateQuestion(q:Question):void {const copy={...q,id:crypto.randomUUID(),options:q.options.map(o=>({...o,id:crypto.randomUUID()}))};setQuestions(current=>current.flatMap(item=>item.id===q.id?[item,copy]:[item]));focus(`[data-question-id="${copy.id}"] .survey-q-title`)}
 function removeOption(q:Question,id:string):void {const options=q.options.filter(o=>o.id!==id);update(q.id,{options,min:Math.min(q.min,options.length),max:Math.min(q.max,options.length)})}
 function draftQuestions():SurveyDraft['questions'] {return questions.map(q=>({text:q.text,multiple:q.type==='multiple',min:q.type==='multiple'?q.min:0,max:q.type==='multiple'?q.max:0,options:q.type==='text'?[{text:'답변',freeText:true}]:q.options.map(({text,freeText})=>({text,freeText}))}))}
 async function close():Promise<void>{
  if(busy||pendingSend.current)return
  if(!finished&&dirty&&!await confirmAction({title:'설문 작성을 닫을까요?',description:'작성 중인 내용은 저장되지 않습니다.',confirmLabel:'닫기',cancelLabel:'계속 작성'}))return
  onClose()
 }
 async function send(event:React.FormEvent):Promise<void>{
  event.preventDefault()
  if(disabled||pendingSend.current)return
  setError('')
  if(!title.trim()){fail('설문 제목을 입력해 주세요.','[name=surveyTitle]');return}
  for(const [index,q] of questions.entries()){
   if(!q.text.trim()){fail(`${index+1}번 질문을 입력해 주세요.`,`[data-question-id="${q.id}"] .survey-q-title`);return}
   if(q.type!=='text'&&q.options.some(o=>!o.text.trim())){const empty=q.options.find(o=>!o.text.trim())!;fail(`${index+1}번 질문의 선택지 내용을 입력해 주세요.`,`[data-option-id="${empty.id}"] input`);return}
   if(q.type==='multiple'&&(!Number.isInteger(q.min)||!Number.isInteger(q.max)||q.min<0||q.max<0||q.min>q.options.length||q.max>q.options.length||(q.max>0&&q.min>q.max))){fail(`${index+1}번 질문의 최소·최대 선택 개수를 확인해 주세요.`,`[data-question-id="${q.id}"] input[type=number]`);return}
  }
  if(!keys.length){setPeopleOpen(true);fail('설문 대상자를 선택해 주세요.','[aria-label="설문 대상자 검색"]');return}
  if(!Number.isFinite(Date.parse(date+'T'+time+':00+09:00'))||Date.parse(date+'T'+time+':00+09:00')<=Date.now()){fail('마감 날짜와 시간을 현재 이후로 선택해 주세요.','[aria-label^="설문 마감 날짜"]');return}
  pendingSend.current=true
  try {
   if(!await confirmAction({title:'설문을 보낼까요?',subject:title,description:`${keys.length}명에게 질문 ${questions.length}개와 안내 쪽지를 보냅니다.\n${anonymous?'무기명':'기명'} 설문 · ${authorOnly?'결과는 작성자만 확인':'응답자에게 결과 공개'}`,confirmLabel:'설문 보내기'}))return
   setBusy(true)
   const result=await window.coolcalendar.createSurvey({requestId:requestId.current,title,description,deadline:date+'T'+time,anonymous,authorOnly,recipientKeys:keys,questions:draftQuestions()})
   setFinished(true);onSent()
   if(result.warning)setError(result.warning);else onClose()
  }catch(e){setError(e instanceof Error?e.message:String(e));setUncertain(true)}finally{pendingSend.current=false;setBusy(false)}
 }
 return <><Modal title="설문 작성" size="large" onClose={()=>void close()}>
  <form ref={form} className="survey-composer survey-composer-v2" noValidate onChange={clearError} onSubmit={event=>void send(event)} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing&&event.target instanceof HTMLInputElement)event.preventDefault()}}>
   <div className="survey-compose-scroll"><fieldset disabled={disabled} className="survey-compose-fields">
    <section className="survey-compose-main" aria-label="설문 내용 작성">
     <section className="survey-compose-intro" aria-label="설문 기본 내용">
      <label htmlFor={`title-${requestId.current}`}>설문 제목 <span>필수</span></label><input id={`title-${requestId.current}`} name="surveyTitle" aria-required="true" maxLength={200} value={title} placeholder="어떤 의견을 모을까요?" onChange={e=>setTitle(e.target.value)}/>
      <label htmlFor={`description-${requestId.current}`} className="survey-description-label">설문 설명 <span>선택</span></label><textarea id={`description-${requestId.current}`} rows={2} maxLength={5000} value={description} placeholder="설문 목적이나 응답 시 참고할 내용을 적어 주세요." onChange={e=>setDescription(e.target.value)}/>
     </section>
     <div className="survey-question-heading"><h3>질문 <span>{questions.length}</span></h3><span>모든 질문에 응답을 받습니다.</span></div>
     {questions.map((q,index)=><section className="survey-compose-question" data-question-id={q.id} key={q.id} aria-label={`질문 ${index+1} 작성`}>
      <header><span className="survey-question-number">질문 {index+1}</span><select aria-label={`질문 ${index+1} 응답 유형`} value={q.type} onChange={event=>update(q.id,{type:event.target.value as QuestionType})}>{Object.entries(typeLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select><div className="survey-question-tools"><button type="button" title="위로 이동" aria-label={`질문 ${index+1} 위로 이동`} disabled={index===0} onClick={()=>moveQuestion(q.id,-1)}>↑</button><button type="button" title="아래로 이동" aria-label={`질문 ${index+1} 아래로 이동`} disabled={index===questions.length-1} onClick={()=>moveQuestion(q.id,1)}>↓</button><button type="button" title="질문 복제" aria-label={`질문 ${index+1} 복제`} disabled={questions.length>=30} onClick={()=>duplicateQuestion(q)}>복제</button><button type="button" title="질문 삭제" aria-label={`질문 ${index+1} 삭제`} disabled={questions.length===1} onClick={()=>setQuestions(current=>current.filter(item=>item.id!==q.id))}><WorkIcon name="close" size={16}/></button></div></header>
      <input className="survey-q-title" aria-required="true" aria-label={`질문 ${index+1}`} maxLength={1000} placeholder="예: 행사에 참여할 수 있나요?" value={q.text} onChange={e=>update(q.id,{text:e.target.value})}/>
      {q.type==='text'?<div className="survey-text-answer-preview"><WorkIcon name="chat" size={16}/><span>응답자가 여기에 답변을 직접 입력합니다.</span></div>:<>
       <div className="survey-option-list">{q.options.map((o,oi)=><div className="survey-compose-option" data-option-id={o.id} key={o.id}><span className={`survey-option-marker ${q.type}`} aria-hidden="true"/><input aria-label={`질문 ${index+1} 선택지 ${oi+1}`} aria-required="true" maxLength={500} placeholder={`선택지 ${oi+1}`} value={o.text} onChange={e=>update(q.id,{options:q.options.map(v=>v.id===o.id?{...v,text:e.target.value}:v)})}/>{o.freeText&&<span className="survey-free-text-badge">직접 입력</span>}<button type="button" className="survey-option-remove" title="선택지 삭제" aria-label={`질문 ${index+1} 선택지 ${oi+1} 삭제`} disabled={q.options.length===1} onClick={()=>removeOption(q,o.id)}><WorkIcon name="close" size={15}/></button></div>)}</div>
       <div className="survey-option-actions"><button type="button" disabled={q.options.length>=20} onClick={()=>update(q.id,{options:[...q.options,option()]})}>＋ 선택지 추가</button>{!q.options.some(o=>o.freeText)&&<button type="button" disabled={q.options.length>=20} onClick={()=>update(q.id,{options:[...q.options,option('기타 의견',true)]})}>＋ 기타 의견</button>}</div>
       {q.type==='multiple'&&<details className="survey-selection-limits"><summary>선택 개수 설정 <span>{q.min||q.max?`최소 ${q.min}개 · 최대 ${q.max||'제한 없음'}`:'제한 없음'}</span></summary><div><label>최소<input type="number" min={0} max={q.options.length} value={q.min} onChange={e=>update(q.id,{min:Number(e.target.value)})}/></label><label>최대<input type="number" min={0} max={q.options.length} value={q.max} onChange={e=>update(q.id,{max:Number(e.target.value)})}/></label><span>0은 제한 없음</span></div></details>}
      </>}
     </section>)}
     <button type="button" className="survey-add-question" disabled={questions.length>=30} onClick={addQuestion}><WorkIcon name="plus" size={16}/>질문 추가</button>
    </section>
    <aside className="survey-compose-settings" aria-label="설문 발송 설정">
     <section className="survey-setting-section"><h3><WorkIcon name="people" size={17}/>받는 사람 <span>{keys.length}명</span></h3>
      {keys.length>0&&<div className="survey-selected-people">{keys.map(key=><button type="button" key={key} aria-label={`${contacts.get(key)||'대상자'} 선택 해제`} onClick={()=>setKeys(current=>current.filter(value=>value!==key))}><span>{contacts.get(key)||'대상자'}</span><WorkIcon name="close" size={12}/></button>)}</div>}
      <details className="survey-recipients" open={peopleOpen} onToggle={event=>setPeopleOpen(event.currentTarget.open)}><summary>{keys.length?'대상자 변경':'대상자 선택'}<WorkIcon name="chevronDown" size={15}/></summary><input aria-label="설문 대상자 검색" placeholder="이름·조직 검색" value={query} onChange={e=>setQuery(e.target.value)}/><div className="survey-recipient-groups"><GroupCheck label={query?'검색 결과 전체 선택':'전체 선택'} keys={visibleKeys} selected={keys} onChange={()=>setKeys(toggleRecipients(keys,visibleKeys))}/>{groups.groups.map(g=><section className="survey-recipient-group" key={g.id}><GroupCheck label={g.name} keys={g.visible.map(c=>c.key)} selected={keys} onChange={()=>setKeys(toggleRecipients(keys,g.visible.map(c=>c.key)))}/>{g.visible.map(c=><label className="survey-recipient-person" key={c.key}><input type="checkbox" checked={keys.includes(c.key)} onChange={()=>setKeys(toggleRecipients(keys,[c.key]))}/><span>{c.displayName||c.name}</span></label>)}</section>)}{!groups.groups.length&&<p className="survey-setting-hint">검색 결과가 없습니다.</p>}</div></details>
      {!keys.length&&<p className="survey-setting-hint">조직 전체 또는 개별 구성원을 선택하세요.</p>}
     </section>
     <section className="survey-setting-section"><h3><WorkIcon name="clock" size={17}/>응답 마감</h3><div className="survey-deadline-controls"><DatePicker required label="설문 마감 날짜" value={date} onChange={value=>{setDate(value);clearError()}}/><TimePicker required label="설문 마감 시간" value={time} onChange={value=>{setTime(value);clearError()}}/></div><p className="survey-setting-hint">마감 후에는 응답을 제출하거나 변경할 수 없습니다.</p></section>
     <section className="survey-setting-section"><h3><WorkIcon name="lock" size={17}/>응답·결과 공개</h3><label className="survey-setting-label">응답자 이름<select aria-label="응답자 이름 공개" value={anonymous?'anonymous':'named'} onChange={e=>setAnonymous(e.target.value==='anonymous')}><option value="named">기명 · 이름과 답변 표시</option><option value="anonymous">무기명 · 이름 없이 답변 표시</option></select></label><label className="survey-setting-label">결과를 볼 수 있는 사람<select aria-label="결과 공개 범위" value={authorOnly?'author':'everyone'} onChange={e=>setAuthorOnly(e.target.value==='author')}><option value="everyone">설문 대상자 모두</option><option value="author">설문 작성자만</option></select></label><p className="survey-setting-hint">{anonymous?'무기명 답변은 이름과 연결하지 않습니다.':authorOnly?'작성자만 응답자 이름과 답변을 함께 확인합니다.':'설문 대상자에게 응답자 이름과 답변이 공개됩니다.'}</p></section>
    </aside>
   </fieldset></div>
   <div className="survey-feedback">{error&&<p className="work-alert" role="alert">{error}</p>}{uncertain&&<p className="work-help">중복 등록을 막기 위해 재전송하지 않습니다. 발신 설문을 확인해 주세요.</p>}</div>
   <footer className="survey-fixed-actions"><span className="survey-send-summary">받는 사람 <b>{keys.length}명</b><i>·</i>질문 <b>{questions.length}개</b>{!directory.connected&&<small>쪽지 연결 필요</small>}</span><button type="button" className="button secondary" disabled={busy} onClick={()=>void close()}>닫기</button><button type="button" className="button secondary" disabled={busy} onClick={()=>setPreview(true)}>미리보기</button><button className="button primary" disabled={disabled||!directory.connected}>{busy?'보내는 중…':finished?'등록됨':'설문 보내기'}</button></footer>
  </form>
 </Modal>{preview&&<Modal title="설문 미리보기" size="large" onClose={()=>setPreview(false)}><div className="survey-compose-preview"><div className="survey-preview-scroll"><h2>{title||'설문 제목'}</h2>{description&&<p className="message-survey-description">{description}</p>}<p className="survey-preview-meta">{anonymous?'무기명':'기명'} · {authorOnly?'결과는 작성자만 확인':'대상자에게 결과 공개'} · 마감 {date?`${date} ${time}`:'미설정'}</p>{questions.map((q,i)=><section className="survey-preview-question" key={q.id}><h3>{i+1}. {q.text||'질문 내용'}</h3><small>{typeLabels[q.type]}</small>{q.type==='text'?<div className="survey-text-answer-preview">답변을 직접 입력하는 영역입니다.</div>:q.options.map((o,oi)=><div key={o.id}><p><span className={`survey-option-marker ${q.type}`}/>{o.text||`선택지 ${oi+1}`}</p>{o.freeText&&<div className="survey-text-answer-preview">선택 시 의견을 직접 입력합니다.</div>}</div>)}</section>)}</div><footer><span>발송되지 않는 미리보기입니다.</span><button className="button primary" onClick={()=>setPreview(false)}>계속 작성</button></footer></div></Modal>}</>
}
