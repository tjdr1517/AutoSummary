import { DatePicker } from './DatePicker'
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { SchoolChannel, SchoolSearchResult, SchoolUser } from '../../shared/school'
import { normalizeSchoolUsername, schoolUsernamePattern } from '../../../../school_server/account-policy.mjs'
import { Modal } from './components'
import { WorkIcon } from './work-icons'
import { schoolError, type SchoolState } from './school-hooks'

export function useStoredState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>, string] {
  function read(): T { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? initial } catch { return initial } }
  const [state, setState] = useState(() => ({key, value: read()}))
  const [error, setError] = useState('')
  const current = useRef(state); current.current = state.key === key ? state : {key, value: read()}
  const value=current.current.value
  const update: Dispatch<SetStateAction<T>> = next => {
    const value=typeof next === 'function' ? (next as (old:T)=>T)(current.current.value) : next
    current.current={key,value};setState(current.current)
    try { localStorage.setItem(key,JSON.stringify(value));setError('') }
    catch {setError('이 PC에 초안을 저장하지 못했습니다. 창을 닫기 전에 내용을 복사해 주세요.')}
  }
  return [value,update,error]
}

export function SchoolSearch({school,onOpen}:{school:SchoolState;onOpen:(result:SchoolSearchResult)=>Promise<void>}):React.JSX.Element {
  const [q,setQ]=useState(''),[kind,setKind]=useState('messages'),[channel,setChannel]=useState(''),[author,setAuthor]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState('')
  const [results,setResults]=useState<SchoolSearchResult[]>([]),[hasMore,setHasMore]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[searched,setSearched]=useState(false)
  const epoch=useRef(0), busyRef=useRef(false)
  const signature=JSON.stringify([q,kind,channel,author,from,to])
  useEffect(()=>{epoch.current++;setResults([]);setHasMore(false);setSearched(false);setError('')},[signature])
  useEffect(()=>()=>{epoch.current++},[])
  async function search(more=false):Promise<void>{if(busyRef.current)return;busyRef.current=true;setBusy(true);setError('');const seq=++epoch.current;try{const data=await window.coolcalendar.school.request<{results:SchoolSearchResult[];hasMore:boolean}>('search',{q,kind,channel,author,from,to,offset:more?results.length:0});if(seq===epoch.current){setResults(old=>more?[...old,...data.results]:data.results);setHasMore(data.hasMore);setSearched(true)}}catch(e){if(seq===epoch.current)setError(schoolError(e))}finally{busyRef.current=false;setBusy(false)}}
  return <div className="hub-page school-search"><div className="hub-page-title"><div><h1>학교 검색</h1><p>접근할 수 있는 대화, 대화 첨부파일과 업무를 찾습니다.</p></div></div><form className="search-controls" onSubmit={e=>{e.preventDefault();void search()}}><label>검색어<input autoFocus value={q} onChange={e=>setQ(e.target.value)} maxLength={100} placeholder="예: 공개수업, 예산 신청서" /></label><label>종류<select value={kind} onChange={e=>setKind(e.target.value)}><option value="messages">대화</option><option value="files">대화 첨부파일</option><option value="tasks">업무</option><option value="pinned">고정한 메시지</option></select></label><label>대화방<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">전체</option>{school.data?.channels?.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>작성자<select value={author} onChange={e=>setAuthor(e.target.value)}><option value="">전체</option>{school.data?.users.map(u=><option key={u.id} value={u.id}>{u.name} · {u.department}</option>)}</select></label><label>시작일<DatePicker label="검색 시작일" value={from} max={to||undefined} onChange={setFrom}/></label><label>종료일<DatePicker label="검색 종료일" value={to} min={from||undefined} onChange={setTo}/></label><button className="button primary" disabled={busy||!school.online}>검색</button></form>{error&&<p role="alert" className="work-alert">{error}</p>}<div className="search-results">{results.map(r=><article key={`${r.kind}:${r.id}`}><small>{r.channelName || '업무'} · {school.data?.users.find(u=>u.id===r.authorId)?.name} · {new Date(r.createdAt).toLocaleDateString('ko-KR')}</small><p><MessageBody body={r.body || '첨부파일 메시지'} users={school.data?.users || []}/></p><div className="work-inline-actions"><button className="button secondary small" onClick={()=>void onOpen(r).catch(e=>setError(schoolError(e)))}>{r.taskId?'업무 열기':school.data?.channels?.some(c=>c.id===r.channelId)?'대화 열기':'채널에 참여하고 열기'}</button>{r.kind==='file'&&<button className="button secondary small" onClick={()=>void window.coolcalendar.school.downloadChannel(r.id,r.body).catch(e=>setError(schoolError(e)))}>파일 저장</button>}</div></article>)}</div>{searched&&!results.length&&<p className="hub-quiet">검색 결과가 없습니다. 검색어나 기간을 바꿔 보세요.</p>}{hasMore&&<button className="button secondary" disabled={busy} onClick={()=>void search(true)}>결과 더 보기</button>}</div>
}

const individualMention = new RegExp(`(?:^|\\s)@(${schoolUsernamePattern})`, 'gu')
const renderedMention = new RegExp(`(@모두(?=$|\\s|[.,!?，。！？])|@${schoolUsernamePattern})`, 'gu')

export function mentionIds(body: string, users: SchoolUser[]): string[] {
  const tokens = new Set(Array.from(body.matchAll(individualMention), match => normalizeSchoolUsername(match[1])))
  return users.filter(user => user.active && tokens.has(normalizeSchoolUsername(user.username))).map(user => user.id)
}
export function MessageBody({body,users}:{body:string;users:SchoolUser[]}):React.JSX.Element {
  return <>{body.split(renderedMention).map((part, index) => {
    if (part === '@모두') return <mark className="everyone-mention" key={index} title="이 대화방의 참여자 모두에게 알림">모두에게 알림</mark>
    const user = part.startsWith('@') ? users.find(user => normalizeSchoolUsername(user.username) === normalizeSchoolUsername(part.slice(1))) : null
    return user ? <mark key={index} title={user.department}>@{user.name}</mark> : part
  })}</>
}

export function ChannelGroups({channels,render,attentionCounts={},onCreateChannel,onCreateDirect,createDirectDisabled=false,createChannelDisabled=false}:{channels:SchoolChannel[];render:(c:SchoolChannel)=>React.JSX.Element;attentionCounts?:Record<string,number>;onCreateChannel?:()=>void;onCreateDirect?:()=>void;createDirectDisabled?:boolean;createChannelDisabled?:boolean}):React.JSX.Element {
  const [query,setQuery]=useState('')
  const search = query.trim().toLocaleLowerCase('ko')
  // Keep positions stable when messages arrive; sort a copy of the server snapshot.
  const visible = channels.filter(c => !c.hidden && !c.archived && !c.announcements && c.name.toLocaleLowerCase('ko').includes(search))
    .sort((a,b) => a.name.localeCompare(b.name,'ko',{numeric:true,sensitivity:'base'}) || a.id.localeCompare(b.id))
  const groups = [
    {id:'favorites',label:'즐겨찾기',items:visible.filter(c => !c.announcements && c.starred)},
    {id:'channels',label:'학교 채널',items:visible.filter(c => !c.announcements && !c.starred && !c.direct)},
    {id:'direct',label:'개인 대화',items:visible.filter(c => !c.announcements && !c.starred && c.direct)}
  ]
  return <>
    <label className="channel-filter-wrap"><WorkIcon name="search" size={15}/><input className="channel-filter" aria-label="대화방 빠르게 찾기" placeholder="대화방 찾기" value={query} onChange={e=>setQuery(e.target.value)}/>{query && <button type="button" aria-label="대화방 검색 지우기" onClick={()=>setQuery('')}><WorkIcon name="close" size={14}/></button>}</label>
    {groups.map(group => group.items.length || (group.id === 'channels' && onCreateChannel) || (group.id === 'direct' && onCreateDirect) ?
      <details open key={group.id} className={`channel-group channel-group-${group.id}`}>
        <summary><span className="channel-group-label">{group.label}</span>{group.items.some(c => c.unread > 0 || attentionCounts[c.id] > 0) && <i className="channel-unread-dot" aria-label="읽지 않은 대화 있음" />}{group.items.reduce((n,c)=>n+(attentionCounts[c.id]||0),0) > 0 && <b className="attention-badge" aria-label="이 그룹의 내 알림">{Math.min(99,group.items.reduce((n,c)=>n+(attentionCounts[c.id]||0),0))}</b>}{group.id === 'channels' && onCreateChannel && <button type="button" className="channel-group-create" aria-label="새 대화 채널 만들기" title="채널 만들기" disabled={createChannelDisabled} onClick={e=>{e.preventDefault();e.stopPropagation();onCreateChannel()}}><WorkIcon name="plus" size={16}/></button>}{group.id === 'direct' && onCreateDirect && <button type="button" className="channel-group-create" aria-label="새 개인 대화" title="개인·그룹 대화 시작" disabled={createDirectDisabled} onClick={e=>{e.preventDefault();e.stopPropagation();onCreateDirect()}}><WorkIcon name="plus" size={16}/></button>}</summary>
        {group.items.map(render)}
      </details> : null)}
    {search && !visible.length && <p className="channel-group-hint" role="status">일치하는 대화방이 없습니다.</p>}
  </>
}
