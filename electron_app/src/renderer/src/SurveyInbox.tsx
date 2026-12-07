import { useEffect, useMemo, useState } from 'react'
import type { Message } from '../../shared/types'
import { MessageSurvey } from './MessageSurvey'
import { WorkIcon } from './work-icons'
import './survey-inbox.css'

export function SurveyInbox({connected,refreshKey,onCompose,onConnect}:{connected:boolean;refreshKey:number;onCompose:()=>void;onConnect:()=>void}):React.JSX.Element {
 const [messages,setMessages]=useState<Message[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('')
 const [filter,setFilter]=useState<'all'|'recv'|'send'>('all'),[query,setQuery]=useState(''),[limit,setLimit]=useState(50),[reload,setReload]=useState(0),[selected,setSelected]=useState<Message|null>(null)
 useEffect(()=>{
  let active=true
  setLoading(true);setError('')
  window.coolcalendar.getSurveyMessages().then(items=>{if(active)setMessages(items)}).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))}).finally(()=>{if(active)setLoading(false)})
  return ()=>{active=false}
 },[refreshKey,reload])
 useEffect(()=>setLimit(50),[filter,query])
 const counts=useMemo(()=>({all:messages.length,recv:messages.filter(m=>m.direction==='recv').length,send:messages.filter(m=>m.direction==='send').length}),[messages])
 const filtered=useMemo(()=>{
  const search=query.trim().toLocaleLowerCase('ko')
  return messages.filter(message=>(filter==='all'||message.direction===filter)&&(!search||`${message.title} ${message.peer}`.toLocaleLowerCase('ko').includes(search)))
 },[messages,filter,query])
 return <section className="survey-inbox" aria-label="설문 모아보기">
  <header className="survey-inbox-header"><div><h1>설문</h1><p>받은 쪽지와 보낸 쪽지의 설문을 모아 보여줍니다.</p></div><div><button className="button secondary" disabled={loading} onClick={()=>setReload(value=>value+1)}>{loading?'불러오는 중…':'목록 새로고침'}</button><button className="button primary" disabled={!connected} onClick={onCompose}>설문 작성</button></div></header>
  <div className="survey-inbox-tools"><nav aria-label="설문 분류">{([{id:'all',label:'전체'},{id:'recv',label:'받은 설문'},{id:'send',label:'보낸 설문'}] as const).map(tab=><button key={tab.id} aria-pressed={filter===tab.id} onClick={()=>setFilter(tab.id)}>{tab.label}<span>{counts[tab.id]}</span></button>)}</nav><input type="search" aria-label="설문 검색" placeholder="설문 제목·이름 검색" value={query} onChange={event=>setQuery(event.target.value)}/></div>
  {!connected&&<div className="survey-inbox-notice" role="status"><span>설문을 열고 응답하려면 쪽지를 연결해 주세요.</span><button className="button secondary small" onClick={onConnect}>쪽지 연결</button></div>}
  {error&&<div className="survey-inbox-notice" role="alert"><span>{error}</span><button className="button secondary small" disabled={loading} onClick={()=>setReload(value=>value+1)}>다시 불러오기</button></div>}
  <div className="survey-inbox-list" aria-busy={loading}>
   <p className="survey-inbox-count" role="status">{loading?'설문을 불러오는 중입니다.':`${filtered.length}개의 설문`}</p>
   {filtered.slice(0,limit).map(message=><button className="survey-inbox-row" key={`${message.direction}:${message.surveyId}`} disabled={!connected} onClick={()=>setSelected(message)} aria-label={`${message.direction==='send'?'보낸':'받은'} 설문 ${message.title||'제목 없음'} 열기`}>
    <span className="survey-inbox-icon"><WorkIcon name="tasks" size={19}/></span><span className="survey-inbox-row-text"><strong>{message.title||'(제목 없음)'}</strong><span>{message.direction==='send'?'받는 사람':'보낸 사람'} · {message.peer}</span></span><span className="survey-inbox-row-meta"><span className={`survey-inbox-direction ${message.direction}`}>{message.direction==='send'?'보낸 설문':'받은 설문'}</span><time>{message.whenText}</time></span><span className="survey-inbox-open" aria-hidden="true">열기 →</span>
   </button>)}
   {!loading&&!error&&!filtered.length&&<div className="survey-inbox-empty"><WorkIcon name="tasks" size={32}/><h2>{query?'검색 결과가 없습니다.':filter==='send'?'보낸 설문이 없습니다.':filter==='recv'?'받은 설문이 없습니다.':'아직 연결된 설문이 없습니다.'}</h2><p>{query?'다른 제목이나 이름으로 검색해 보세요.':'설문이 포함된 쪽지를 받거나 새 설문을 보내면 여기에 표시됩니다.'}</p></div>}
   {filtered.length>limit&&<button className="button secondary survey-inbox-more" onClick={()=>setLimit(value=>value+50)}>설문 더 보기 ({Math.min(limit,filtered.length)} / {filtered.length})</button>}
  </div>
  {selected&&<MessageSurvey key={`${selected.direction}:${selected.key}`} message={selected} dialogOnly onClose={()=>setSelected(null)}/>}
 </section>
}
