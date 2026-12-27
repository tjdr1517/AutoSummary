import { useEffect, useId, useRef, useState } from 'react'
import type { ChannelPoll } from '../../shared/school'
import { Modal } from './components'
import { confirmAction } from './confirmation'
import { schoolError } from './school-hooks'
import './channel-poll.css'

export function PollEditor({channelId, online, onClose, onPosted}: {
  channelId:string; online:boolean; onClose:()=>void; onPosted:()=>void
}): React.JSX.Element {
  const [question,setQuestion] = useState(''), [options,setOptions] = useState(['',''])
  const [anonymous,setAnonymous] = useState(true), [multiple,setMultiple] = useState(false)
  const [after,setAfter] = useState(false), [deadline,setDeadline] = useState('')
  const [error,setError] = useState(''), [busy,setBusy] = useState(false)
  const sending = useRef(false), id = useRef(crypto.randomUUID())
  async function publish():Promise<void> {
    if (sending.current || !online) return
    const labels = options.map(s => s.trim())
    if (!question.trim() || labels.some(s => !s) || new Set(labels).size !== labels.length) {
      setError('질문과 서로 다른 선택지를 모두 입력해 주세요.'); return
    }
    const time = deadline ? new Date(deadline) : null
    if (time && !(time.getTime() > Date.now())) { setError('마감은 현재 이후로 설정해 주세요.'); return }
    sending.current=true; setBusy(true); setError('')
    try {
      await window.coolcalendar.school.request('send-channel-message',{channelId,id:id.current,body:question.trim(),
        poll:{options:labels,anonymous,multiple,resultsAfterClose:after,closesAt:time?.toISOString() ?? null}})
      onPosted()
    } catch(e) {setError(schoolError(e))} finally {sending.current=false;setBusy(false)}
  }
  return <Modal title="투표 만들기" onClose={()=>{if(!sending.current)onClose()}}>
    <form className="poll-editor modal-form" onSubmit={e=>{e.preventDefault();void publish()}}>
      <div className="modal-form-body">
        <fieldset disabled={busy}><label>질문<input data-autofocus required maxLength={160} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="예: 어느 날 회의하면 좋을까요?"/></label>
        <div className="poll-choices"><strong>선택지</strong>{options.map((v,i)=><div key={i}><input required maxLength={80} aria-label={`선택지 ${i+1}`} placeholder={`선택지 ${i+1}`} value={v} onChange={e=>setOptions(options.map((s,n)=>i===n?e.target.value:s))}/>
          {options.length>2&&<button type="button" aria-label={`선택지 ${i+1} 삭제`} onClick={()=>setOptions(options.filter((_,n)=>i!==n))}>×</button>}</div>)}
          {options.length<10&&<button type="button" className="button secondary small" onClick={()=>setOptions([...options,''])}>+ 선택지 추가</button>}</div>
        <div className="poll-settings"><label>투표자 표시<select value={anonymous?'anonymous':'named'} onChange={e=>setAnonymous(e.target.value==='anonymous')}><option value="anonymous">익명</option><option value="named">기명 · 선택한 사람 공개</option></select></label>
        <label>결과 공개<select value={after?'after':'live'} onChange={e=>setAfter(e.target.value==='after')}><option value="live">실시간</option><option value="after">마감 후</option></select></label>
        <label>자동 마감 <small>선택</small><input type="datetime-local" value={deadline} onChange={e=>setDeadline(e.target.value)}/></label>
        <label className="poll-check"><input type="checkbox" checked={multiple} onChange={e=>setMultiple(e.target.checked)}/>복수 선택 허용</label></div></fieldset>
      </div>
      {error&&<p className="work-form-error" role="alert">{error}</p>}
      <footer><button type="button" className="button secondary" disabled={busy} onClick={onClose}>취소</button><button className="button primary" disabled={busy||!online}>{busy?'올리는 중…':'투표 올리기'}</button></footer>
    </form>
  </Modal>
}

export function PollCard({poll,question,messageId,author,disabled,name,onChanged}: {
  poll:ChannelPoll; question:string; messageId:string; author:boolean; disabled:boolean; name:(id:string)=>string; onChanged:()=>Promise<void>
}):React.JSX.Element {
  const group=useId(), own=poll.mine.join(',')
  const [picks,setPicks]=useState(poll.mine), [busy,setBusy]=useState(false), [error,setError]=useState('')
  const sending=useRef(false)
  useEffect(()=>setPicks(own ? own.split(',').map(Number) : []),[own])
  async function save(close:boolean):Promise<void>{
    if(sending.current || disabled)return
    if(close && !await confirmAction({title:'투표를 마감할까요?',subject:question,description:'마감하면 참여자가 선택을 변경할 수 없습니다.',confirmLabel:'투표 마감'}))return
    sending.current=true;setBusy(true);setError('')
    try {await window.coolcalendar.school.request(close?'close-poll':'vote-poll',{messageId,choices:picks});await onChanged()}
    catch(e){setError(schoolError(e))}finally{sending.current=false;setBusy(false)}
  }
  return <section className="poll-card" aria-label={question}>
    <small>{poll.closed?'마감된 투표':'투표 진행 중'} · {poll.anonymous?'익명':'기명'} · {poll.multiple?'복수 선택':'하나 선택'}</small><h3>{question}</h3>
    {poll.options.map((label,i)=>{const result=poll.results?.[i];return <div className="poll-option" key={i}><label>
      <input type={poll.multiple?'checkbox':'radio'} name={group} checked={picks.includes(i)} disabled={disabled||busy||poll.closed} onChange={e=>setPicks(poll.multiple?(e.target.checked?[...picks,i].sort((a,b)=>a-b):picks.filter(n=>n!==i)):[i])}/>
      <span>{label}</span>{result && <b>{result.count}표</b>}</label>{Boolean(result?.voterIds?.length)&&<details><summary>선택한 사람</summary>{result!.voterIds!.map(name).join(', ')}</details>}</div>})}
    <small>{poll.participants}명 참여{poll.closesAt && ' · '+new Date(poll.closesAt).toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})+' 마감'}{!poll.results && ' · 마감 후 결과 공개'}</small>
    {!poll.closed && <footer><button type="button" className="button primary small" disabled={disabled||busy||!picks.length||own===picks.join(',')} onClick={()=>void save(false)}>{own ? own===picks.join(',')?'투표 완료':'선택 변경':'투표하기'}</button>{author&&<button type="button" className="button secondary small" disabled={disabled||busy} onClick={()=>void save(true)}>투표 마감</button>}</footer>}
    {error&&<p className="work-form-error" role="alert">{error}</p>}
  </section>
}
