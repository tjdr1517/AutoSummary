import { useEffect, useRef, useState } from 'react'
import type { Message } from '../../shared/types'
import type { SurveyAnswer, SurveyView, SurveyStatistics, SurveyParticipation, SurveyQuestion, SurveyResponseDetails, SurveyResultAnswer } from '../../shared/survey'
import { Modal } from './components'
import { confirmAction } from './confirmation'
import { schoolError } from './school-hooks'
import './message-survey.css'

export function MessageSurvey({message,dialogOnly=false,onClose,onOpen}:{message:Message;dialogOnly?:boolean;onClose?:()=>void;onOpen?:()=>void}):React.JSX.Element {
 const [open,setOpen]=useState(false),[view,setView]=useState<SurveyView|null>(null),[answers,setAnswers]=useState<SurveyAnswer[]>([]),[stats,setStats]=useState<SurveyStatistics|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const [tab,setTab]=useState<'content'|'results'>('content')
 const scrollRef=useRef<HTMLDivElement>(null)
 useEffect(()=>{if(dialogOnly)void load()},[dialogOnly,message.key,message.direction])
 function close():void {if(busy)return;setOpen(false);onClose?.()}
 useEffect(()=>{scrollRef.current?.scrollTo({top:0})},[tab])
 function apply(next:SurveyView):void {setView(next);setAnswers(next.reply?.answers||[]);setStats(null);setTab('content')}
 async function load():Promise<void>{if(!open)onOpen?.();setOpen(true);setBusy(true);setError('');try{
  const next=await window.coolcalendar.getSurvey(message.key,message.direction)
  const keepDraft=open&&view?.survey.id===next.survey.id&&view.userId===next.userId&&!view.reply&&!next.reply
  if(keepDraft){setView(next);setStats(null);setTab('content')}else apply(next)
 }catch(e){setError(schoolError(e))}finally{setBusy(false)}}
 async function submit():Promise<void>{if(!view)return;if(!await confirmAction({title:'설문 응답을 제출할까요?',subject:view.survey.title,description:'선택한 답변을 쿨메신저 설문에 제출합니다.',confirmLabel:'제출'}))return;setBusy(true);setError('');try{apply(await window.coolcalendar.replySurvey(message.key,answers))}catch(e){setError(schoolError(e))}finally{setBusy(false)}}
 async function cancel():Promise<void>{if(!view||!await confirmAction({title:'제출한 응답을 취소할까요?',subject:view.survey.title,description:'쿨메신저에서도 내 응답이 취소됩니다.',confirmLabel:'응답 취소',destructive:true}))return;setBusy(true);setError('');try{apply(await window.coolcalendar.cancelSurveyReply(message.key))}catch(e){setError(schoolError(e))}finally{setBusy(false)}}
 async function results():Promise<void>{setBusy(true);setError('');setTab('results');try{setStats(await window.coolcalendar.surveyStatistics(message.key,message.direction))}catch(e){setStats(null);setError(schoolError(e))}finally{setBusy(false)}}
 const survey=view?.survey
 const deadline=survey?.deadline.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)?.[0]
 const deadlineTime=deadline?Date.parse(deadline.replace(' ','T')+'+09:00'):NaN
 const closed=!Number.isFinite(deadlineTime)||deadlineTime<=Date.now()
 const readonly=busy||closed||Boolean(view?.reply)||message.direction==='send'
 const canSeeResults=survey&&(view?.userId===survey.authorId||(survey.type>=0&&survey.type<=3&&(survey.type&2)===0))
 return <>{!dialogOnly&&<div className="message-survey-entry"><div><b>설문이 포함된 쪽지입니다</b><span>설문 내용과 내 응답을 확인할 수 있습니다.</span></div><button className="button primary" disabled={busy} onClick={()=>void load()}>설문 열기</button></div>}
 {open&&<Modal title={survey?.title||'설문'} size="large" onClose={close}><div className="message-survey-content" aria-busy={busy}>
  {survey&&<>
   <div className="survey-compact-meta"><p>{survey.author} · 마감 {survey.deadline}</p><div><span>{(survey.type&1)!==0?'무기명 설문':'기명 설문'} · {(survey.type&2)!==0?'결과는 작성자만 확인':'결과 공개'}</span><span className="message-survey-status">{closed?'마감됨':view?.reply?'응답 완료':'응답 가능'}</span></div></div>
   <nav className="survey-view-tabs" aria-label="설문 보기"><button type="button" aria-pressed={tab==='content'} disabled={busy} onClick={()=>setTab('content')}>설문 내용</button>{canSeeResults&&<button type="button" aria-pressed={tab==='results'} disabled={busy} onClick={()=>{if(stats)setTab('results');else void results()}}>결과 보기</button>}</nav>
  </>}
  <div className="survey-view-scroll" ref={scrollRef}>
   {busy&&!view&&<p role="status">설문을 불러오는 중…</p>}
   {survey&&<>
    <section hidden={tab!=='content'} aria-label="설문 내용">
     {survey.description&&<p className="message-survey-description">{survey.description}</p>}
     {view?.reply&&<p className="work-help">내 응답 · {view.reply.date}</p>}
     {survey.questions.map((q,i)=><fieldset key={q.id} disabled={readonly} className="message-survey-question"><legend>{i+1}. {q.text}</legend><small>{q.multiple?`복수 선택${q.minEnabled?' · 최소 '+q.min+'개':''}${q.maxEnabled?' · 최대 '+q.max+'개':''}`:'하나 선택'}</small>
      {q.options.map(option=>{const selected=answers.find(a=>a.questionId===q.id&&a.optionId===option.id);return <div className="message-survey-option" key={option.id}><label><input type={q.multiple?'checkbox':'radio'} name={`survey-${survey.id}-${q.id}`} checked={Boolean(selected)} onChange={e=>setAnswers(previous=>{const rest=previous.filter(a=>a.questionId!==q.id||(q.multiple&&a.optionId!==option.id));return e.target.checked?[...rest,{questionId:q.id,optionId:option.id,text:''}]:rest})}/><span>{option.text||'직접 입력'}</span></label>{option.kind===1&&selected&&<textarea aria-label={`${i+1}번 ${option.text} 답변`} rows={3} maxLength={5000} value={selected.text||''} onChange={e=>setAnswers(previous=>previous.map(a=>a===selected?{...a,text:e.target.value}:a))}/>}</div>})}
     </fieldset>)}
    </section>
    {stats&&<section hidden={tab!=='results'} className="message-survey-results" aria-label="설문 결과">
     <div className="survey-results-heading"><h3>응답 현황 {stats.replied} / {stats.total}명</h3></div>
     <SurveyParticipationList participation={stats.participation} anonymous={(survey.type&1)!==0}/>
     {survey.questions.map((q,index)=><div className="survey-question-result" key={q.id}><b>{index+1}. {q.text}</b>{q.options.map(o=>{const count=stats.items.find(r=>r.questionId===q.id&&r.optionId===o.id)?.count||0;return <p key={o.id}><span>{o.text}</span><meter min={0} max={Math.max(stats.replied,1)} value={count}/><strong>{count}명</strong></p>})}<SurveyQuestionAnswers question={q} responses={stats.responses}/></div>)}
    </section>}
   </>}
  </div>
  {error&&<div className="survey-feedback"><p className="work-alert" role="alert">{error}</p></div>}
  <footer className="survey-fixed-actions">
   <button className="button secondary survey-refresh" disabled={busy} onClick={()=>void (tab==='results'?results():load())}>{tab==='results'?'현황 새로고침':'새로고침'}</button>
   <button className="button secondary" disabled={busy} onClick={close}>닫기</button>
   {tab==='content'&&view?.reply&&!closed&&<button className="button secondary" disabled={busy} onClick={()=>void cancel()}>응답 취소</button>}
   {tab==='content'&&survey&&!closed&&!view?.reply&&message.direction==='recv'&&<button className="button primary" disabled={busy} onClick={()=>void submit()}>{busy?'처리 중…':'응답 제출'}</button>}
  </footer>
 </div></Modal>}</>
}

function SurveyParticipationList({participation,anonymous}:{participation?:SurveyParticipation;anonymous:boolean}):React.JSX.Element {
 const [query,setQuery]=useState('')
 if(!participation?.available)return <p className="work-help" role="status">{participation?.reason||'참여자 명단을 불러오지 못했습니다. 현황을 새로고침해 주세요.'}</p>
 const normalized=query.trim().toLocaleLowerCase('ko')
 const groups=[{label:'응답 완료',people:participation.responded,empty:'아직 응답한 사람이 없습니다.',className:'responded'},{label:'미응답',people:participation.pending,empty:'모두 응답했습니다.',className:'pending'}]
 return <section className="survey-participation" aria-label="설문 참여자 현황">
  <div className="survey-participation-tools"><p className="work-help">{anonymous?'무기명 설문 · 참여 여부만 표시하며 이름과 답변을 연결하지 않습니다.':'설문 제출 여부를 기준으로 표시합니다.'}</p><input type="search" aria-label="설문 참여자 이름 검색" placeholder="이름 검색" value={query} onChange={event=>setQuery(event.target.value)}/></div>
  <div className="survey-participation-groups">{groups.map(group=>{
   const visible=group.people.filter(person=>person.name.toLocaleLowerCase('ko').includes(normalized))
   return <section key={group.className} className={`survey-participation-group ${group.className}`} aria-label={group.label}>
    <h4>{group.label}<span>{group.people.length}명</span></h4>
    {visible.length?<ul>{visible.map(person=><li key={person.memberId}>{person.name||'이름 없음'}</li>)}</ul>:<p className="work-help">{normalized?'검색 결과가 없습니다.':group.empty}</p>}
   </section>
  })}</div>
 </section>
}

function SurveyQuestionAnswers({question,responses}:{question:SurveyQuestion;responses?:SurveyResponseDetails}):React.JSX.Element {
 const [query,setQuery]=useState('')
 if(!responses?.available)return <p className="work-help survey-answer-unavailable" role="status">{responses?.reason||'답변 내용을 불러오지 못했습니다. 현황을 새로고침해 주세요.'}</p>
 const answers=responses.answers.filter(answer=>answer.questionId===question.id)
 const named=new Map<number,{name:string;answers:SurveyResultAnswer[]}>()
 if(!responses.anonymous)for(const answer of answers){
  if(!answer.respondent)continue
  const person=named.get(answer.respondent.memberId)||{name:answer.respondent.name,answers:[]}
  person.answers.push(answer);named.set(answer.respondent.memberId,person)
 }
 const normalized=query.trim().toLocaleLowerCase('ko')
 const optionLabel=(answer:SurveyResultAnswer):string=>question.options.find(option=>option.id===answer.optionId)?.text||'선택지'
 const matches=(answer:SurveyResultAnswer):boolean=>`${optionLabel(answer)} ${answer.text||''}`.toLocaleLowerCase('ko').includes(normalized)
 const people=[...named.entries()].filter(([,person])=>person.name.toLocaleLowerCase('ko').includes(normalized)||person.answers.some(matches))
 const comments=answers.filter(answer=>question.options.find(option=>option.id===answer.optionId)?.kind===1&&matches(answer))
 return <details className="survey-answer-details">
  <summary>답변 내용{!responses.anonymous&&<span>{named.size}명</span>}<span className="survey-answer-expand">펼치기 / 접기</span></summary>
  <div className="survey-answer-content">
   <p className="work-help">{responses.anonymous?'무기명 설문입니다. 객관식은 위 집계로, 직접 입력한 답변은 이름 없이 표시합니다.':'응답자별로 선택한 항목과 직접 입력한 답변을 표시합니다.'}</p>
   {(responses.anonymous?comments.length>0||query:answers.length>0)&&<input type="search" aria-label={`${question.text} 답변 검색`} placeholder={responses.anonymous?'답변 검색':'이름·답변 검색'} value={query} onChange={event=>setQuery(event.target.value)}/>}
   {responses.anonymous?<>{comments.length?<ul className="survey-answer-list">{comments.map((answer,index)=><li key={index}><span className="survey-answer-option">{optionLabel(answer)}</span><p className="survey-answer-text">{answer.text||'(내용 없음)'}</p></li>)}</ul>:<p className="work-help">{normalized?'검색 결과가 없습니다.':answers.length?'직접 입력한 답변이 없습니다.':'아직 제출된 답변이 없습니다.'}</p>}</>:<>{people.length?<ul className="survey-answer-list">{people.map(([id,person])=><li key={id}><strong className="survey-answer-person">{person.name||'이름 없음'}</strong><div>{person.answers.map(answer=><div className="survey-answer-item" key={answer.optionId}><span className="survey-answer-option">{optionLabel(answer)}</span>{answer.text!==undefined&&<p className="survey-answer-text">{answer.text||'(내용 없음)'}</p>}</div>)}</div></li>)}</ul>:<p className="work-help">{normalized?'검색 결과가 없습니다.':'아직 제출된 답변이 없습니다.'}</p>}</>}
  </div>
 </details>
}
