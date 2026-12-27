import { linkMessageText } from './message-links'
import { searchTermPattern } from './mail-search-highlight'
import type { Message, MessagePage } from '../../shared/types'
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

function MailSearchResults({ query, sent, onOpen }: { query: string; sent: boolean; onOpen: (message: Message, query: string) => void }) {
  const [page, setPage] = useState<MessagePage | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const readFilter = sent ? 'sent' : 'inbox'
  useEffect(() => {
    let active = true
    window.coolcalendar.getMessagePage({ query, readFilter, messageFilter: 'all', limit: 20 })
      .then(result => { if (active) setPage(result) })
      .catch(reason => { if (active) setError(schoolError(reason)) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [query, readFilter])

  async function more() {
    if (!page?.nextBeforeKey || busy) return
    setBusy(true)
    setError('')
    try {
      const next = await window.coolcalendar.getMessagePage({ query, readFilter, messageFilter: 'all', limit: 20, beforeKey: page.nextBeforeKey })
      setPage({ ...next, messages: [...page.messages, ...next.messages] })
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy(false) }
  }

  return <section aria-label={sent ? '보낸 쪽지 검색 결과' : '받은 쪽지 검색 결과'}>
    <h2><WorkIcon name={sent ? 'send' : 'inbox'} size={16}/>{sent ? '보낸 쪽지' : '받은 쪽지'} {page && <small>{page.messages.length}{page.hasMore && '+'}건</small>}</h2>
    {error && <p className="work-alert" role="alert">{error}</p>}
    {(expanded ? page?.messages : page?.messages.slice(0, 3))?.map(message => {
      const body = message.body.replace(/\s+/g, ' ').trim()
      const pattern = searchTermPattern(query)
      const match = body.search(pattern)
      const start = Math.max(0, match - 45)
      return <article key={message.key}>
        <button type="button" className="search-mail-row" onClick={() => onOpen(message, query)}>
          <strong>{message.title || '(제목 없음)'}</strong>
          {body && <span className="search-excerpt">{start > 0 && '…'}{body.slice(start, start + 180).split(pattern).map((part, i) => i % 2 ? <mark className="mail-search-match" key={i}>{part}</mark> : part)}{body.length > start + 180 && '…'}</span>}
          <small>{[message.peer, message.whenText].filter(Boolean).join(' · ')}</small>
        </button>
      </article>
    })}
    {busy && <p role="status">검색 중…</p>}
    {!busy && page?.messages.length === 0 && <p className="hub-quiet">일치하는 쪽지가 없습니다.</p>}
    {!expanded && page && page.messages.length > 3 && <button type="button" className="button secondary small" onClick={() => setExpanded(true)}>쪽지 더 보기</button>}
    {(expanded || (page?.messages.length ?? 0) <= 3) && page?.hasMore && <button className="button secondary small" disabled={busy} onClick={() => void more()}>쪽지 더 보기</button>}
  </section>
}

export function SchoolSearch({school,mailScope,onOpenMail,onOpen}:{school:SchoolState;mailScope?:string;onOpenMail:(message:Message,query:string)=>void;onOpen:(result:SchoolSearchResult)=>Promise<void>}):React.JSX.Element {
  const schoolSearch = Boolean(school.data?.capabilities?.collaboration && !school.data.user.mustChangePassword)
  const initialKind = mailScope ? (schoolSearch ? 'combined' : 'mail') : 'messages'
  const [mailQuery,setMailQuery]=useState<{query:string; id:number} | null>(null)
  const [q,setQ]=useState(''),[kind,setKind]=useState(initialKind),[channel,setChannel]=useState(''),[author,setAuthor]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState('')
  const [results,setResults]=useState<SchoolSearchResult[]>([]),[hasMore,setHasMore]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[searched,setSearched]=useState(false)
  const epoch = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const [submitted, setSubmitted] = useState<{query:string; channel:string; author:string; from:string; to:string} | null>(null)
  const includeMail = kind === 'combined' || kind === 'mail'
  const scopes = [
    ...(mailScope && schoolSearch ? [['combined','대화·쪽지']] : []),
    ...(mailScope ? [['mail','쪽지']] : []),
    ...(schoolSearch ? [['messages','대화'],['files','첨부파일'],['tasks','업무'],['pinned','고정 메시지']] : [])
  ]

  async function search(nextKind = kind, more = false): Promise<void> {
    const filters = more && submitted ? submitted : { query:q.trim(), channel, author, from, to }
    const withMail = nextKind === 'combined' || nextKind === 'mail'
    const seq = ++epoch.current
    setError('')
    if (!more) {
      setResults([]); setHasMore(false); setSearched(false)
      setSubmitted(filters)
      setMailQuery(withMail && filters.query ? { query:filters.query, id:seq } : null)
    }
    if (nextKind === 'mail' || !school.online || (withMail && !filters.query)) {
      setBusy(false)
      return
    }
    setBusy(true)
    try {
      const data = await window.coolcalendar.school.request<{results: SchoolSearchResult[]; hasMore: boolean}>('search', {
        q:filters.query, kind:nextKind === 'combined' ? 'messages' : nextKind,
        ...(!withMail && { channel:filters.channel, author:filters.author, from:filters.from, to:filters.to }),
        offset:more ? results.length : 0
      })
      if (seq !== epoch.current) return
      setResults(old => more ? [...old, ...data.results] : data.results)
      setHasMore(data.hasMore); setSearched(true)
    } catch (reason) {
      if (seq === epoch.current) setError(schoolError(reason))
    } finally {
      if (seq === epoch.current) setBusy(false)
    }
  }
  function clearSearch() {
    epoch.current++
    setQ(''); setSubmitted(null); setMailQuery(null); setResults([]); setSearched(false); setHasMore(false); setError(''); setBusy(false)
    inputRef.current?.focus()
  }
  return <div className="hub-page school-search"><div className="search-workspace">
    <h1>통합검색</h1>
    <form className="search-controls" role="search" onSubmit={e=>{e.preventDefault();void search()}}>
      <div className="search-input-bar">
        <WorkIcon name="search" size={19}/>
        <input ref={inputRef} autoFocus aria-label="검색어" value={q} onChange={e=>setQ(e.target.value)} maxLength={100} placeholder="검색어를 입력하세요"/>
        {(q || submitted) && <button type="button" className="search-clear" aria-label="검색어 지우기" onClick={clearSearch}><WorkIcon name="close" size={15}/></button>}
        <button className="button primary" disabled={includeMail ? !q.trim() : !school.online}>검색</button>
      </div>
      <div className="search-scopes" role="group" aria-label="검색 범위">
        {scopes.map(([id,label])=><button key={id} type="button" aria-pressed={kind===id} onClick={()=>{
          if(id===kind)return
          setKind(id)
          if(submitted) void search(id)
        }}>{label}</button>)}
      </div>
      {!includeMail && <details className="search-options"><summary><WorkIcon name="settings" size={15}/>상세 필터{[channel,author,from,to].filter(Boolean).length > 0 && ' · '+[channel,author,from,to].filter(Boolean).length}</summary>
        <div className="search-filter-fields">
          <label>대화방<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">전체</option>{school.data?.channels?.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>작성자<select value={author} onChange={e=>setAuthor(e.target.value)}><option value="">전체</option>{school.data?.users.map(u=><option key={u.id} value={u.id}>{u.name} · {u.department}</option>)}</select></label>
          <label>시작일<DatePicker label="검색 시작일" value={from} max={to||undefined} onChange={setFrom}/></label>
          <label>종료일<DatePicker label="검색 종료일" value={to} min={from||undefined} onChange={setTo}/></label>
        </div>
      </details>}
    </form>
    {error && <p role="alert" className="work-alert">{error}</p>}
    {submitted && <div className="search-results">
      {submitted.query && <p className="search-query-caption">‘{submitted.query}’ 검색 결과</p>}
      {includeMail && mailQuery && mailScope && [false,true].map(sent=><MailSearchResults key={JSON.stringify([mailScope,mailQuery.id,sent])} query={mailQuery.query} sent={sent} onOpen={onOpenMail}/>)}
      {busy && <p role="status">검색 중…</p>}
      {searched && <section><h2>{kind === 'combined' ? '대화' : scopes.find(([id])=>id===kind)?.[1]} <small>{results.length}{hasMore && '+'}건</small></h2>
        {results.map(r=><article className="school-result" key={r.kind+':'+r.id}>
          <small>{[r.channelName || '업무', school.data?.users.find(u=>u.id===r.authorId)?.name, new Date(r.createdAt).toLocaleDateString('ko-KR')].filter(Boolean).join(' · ')}</small>
          <p><MessageBody body={r.body || '첨부파일 메시지'} users={school.data?.users || []}/></p>
          <div className="work-inline-actions"><button className="button secondary small" onClick={()=>void onOpen(r).catch(e=>setError(schoolError(e)))}>{r.taskId?'업무 열기':school.data?.channels?.some(c=>c.id===r.channelId)?'대화 열기':'채널에 참여하고 열기'}</button>
            {r.kind==='file'&&<button className="button secondary small" onClick={()=>void window.coolcalendar.school.downloadChannel(r.id,r.body).catch(e=>setError(schoolError(e)))}>파일 저장</button>}</div>
        </article>)}
        {!results.length && <p className="hub-quiet">일치하는 결과가 없습니다.</p>}
        {hasMore && <button className="button secondary small" disabled={busy} onClick={()=>void search(kind,true)}>결과 더 보기</button>}
      </section>}
    </div>}
  </div></div>
}

const individualMention = new RegExp(`(?:^|\\s)@(${schoolUsernamePattern})`, 'gu')
const renderedMention = new RegExp(`(@모두(?=$|\\s|[.,!?，。！？])|@${schoolUsernamePattern})`, 'gu')

export function mentionIds(body: string, users: SchoolUser[]): string[] {
  const tokens = new Set(Array.from(body.matchAll(individualMention), match => normalizeSchoolUsername(match[1])))
  return users.filter(user => user.active && tokens.has(normalizeSchoolUsername(user.username))).map(user => user.id)
}
export function MessageBody({body,users}:{body:string;users:SchoolUser[]}):React.JSX.Element {
  return <>{linkMessageText(body, text => text.split(renderedMention).map((part, index) => {
    if (part === '@모두') return <mark className="everyone-mention" key={index} title="이 대화방의 참여자 모두에게 알림">모두에게 알림</mark>
    const user = part.startsWith('@') ? users.find(user => normalizeSchoolUsername(user.username) === normalizeSchoolUsername(part.slice(1))) : null
    return user ? <mark key={index} title={user.department}>@{user.name}</mark> : part
  }))}</>
}

type ConversationTab = 'channels' | 'direct'

interface ChannelGroupsProps {
  channels: SchoolChannel[]
  activeChannel?: SchoolChannel
  render: (channel: SchoolChannel) => React.JSX.Element
  attentionCounts?: Record<string, number>
  onBrowseChannels?: () => void
  onCreateChannel?: () => void
  onCreateDirect?: () => void
  createChannelDisabled?: boolean
  createDirectDisabled?: boolean
  children?: React.ReactNode
}

export function ChannelGroups({ channels, activeChannel, render, attentionCounts = {}, onBrowseChannels, onCreateChannel, onCreateDirect, createChannelDisabled, createDirectDisabled, children }: ChannelGroupsProps): React.JSX.Element {
  const [tab, setTab] = useState<ConversationTab>('channels')
  const [query, setQuery] = useState('')
  const activeId = activeChannel?.id
  const activeDirect = activeChannel?.direct
  const isAnnouncement = activeChannel?.announcements
  useEffect(() => {
    if (activeId && !isAnnouncement) {
      setTab(activeDirect ? 'direct' : 'channels')
      setQuery('')
    }
  }, [activeId, activeDirect, isAnnouncement])

  const list = useRef<HTMLDivElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const direct = tab === 'direct'
  const rooms = channels.filter(c => !c.hidden && !c.archived && !c.announcements)
  const browse = direct ? undefined : onBrowseChannels
  const search = browse ? '' : query.trim().toLocaleLowerCase('ko')
  const visible = rooms.filter(c => Boolean(c.direct) === direct && c.name.toLocaleLowerCase('ko').includes(search))
    .sort((a, b) => {
      const favorite = Number(Boolean(b.starred)) - Number(Boolean(a.starred))
      const priority = favorite || (direct ? (b.lastMessage?.createdAt || '').localeCompare(a.lastMessage?.createdAt || '') : 0)
      return priority || a.name.localeCompare(b.name, 'ko', { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id)
    })
  const activeIndex = visible.findIndex(item => item.id === activeId)
  useEffect(() => {
    const container = list.current
    if (!container) return
    if (activeIndex < 0 || search) {
      container.scrollTop = 0
      return
    }
    // Scroll just the conversation list, leaving the rest of the sidebar in place.
    const reveal = () => {
      const row = container.querySelector('button[aria-current="page"]')
      if (!row) return
      const item = row.getBoundingClientRect()
      const bounds = container.getBoundingClientRect()
      if (item.top < bounds.top) container.scrollTop += item.top - bounds.top
      else if (item.bottom > bounds.bottom) container.scrollTop += item.bottom - bounds.bottom
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(container)
    return () => observer.disconnect()
  }, [activeId, activeIndex, tab, search])
  const create = direct ? onCreateDirect : onCreateChannel
  const createLabel = direct ? '새 개인 대화' : '새 대화 채널 만들기'
  return <>
    <div className="conversation-switch" role="group" aria-label="대화 목록 선택">
      {(['channels', 'direct'] as const).map(id => {
        const unread = rooms.filter(c => Boolean(c.direct) === (id === 'direct') && (c.unread > 0 || attentionCounts[c.id] > 0)).length
        return <button key={id} type="button" aria-pressed={tab === id} onClick={() => { if (tab !== id) { setTab(id); setQuery('') } }}>
          {id === 'direct' ? '개인 대화' : '학교 채널'}
          {unread > 0 && <b aria-label={`읽지 않은 대화방 ${unread}개`}>{unread > 99 ? '99+' : unread}</b>}
        </button>
      })}
    </div>
    <div className="conversation-tools">
      {browse ? <button type="button" className="channel-directory-trigger" onClick={browse}><WorkIcon name="search" size={15}/>학교 채널 찾기</button> :
      <div className="channel-filter-wrap">
        <WorkIcon name="search" size={15}/>
        <input ref={filter} className="channel-filter" aria-label={direct ? '개인 대화 찾기' : '학교 채널 찾기'}
          placeholder={direct ? '개인 대화 찾기' : '학교 채널 찾기'} value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') }
            if (event.key === 'ArrowDown' || (event.key === 'Enter' && search)) {
              const first = list.current?.querySelector<HTMLButtonElement>('.channel-group button')
              if (!first) return
              event.preventDefault()
              if (event.key === 'ArrowDown') first.focus()
              else first.click()
            }
          }}/>
        {query && <button type="button" aria-label="대화방 검색 지우기" onClick={() => { setQuery(''); filter.current?.focus() }}><WorkIcon name="close" size={14}/></button>}
      </div>}
      {create && <button type="button" className="channel-group-create" aria-label={createLabel} title={createLabel} disabled={direct ? createDirectDisabled : createChannelDisabled} onClick={create}><WorkIcon name="plus" size={17}/></button>}
    </div>
    <div className="conversation-list" key={tab} ref={list}>
      {visible.length > 0 && <div className={`channel-group channel-group-${tab}`}>{visible.map(render)}</div>}
      {!visible.length && <div className="channel-group-empty">
        <p className="channel-group-hint" role="status">{search ? '검색 결과가 없습니다.' : direct ? '아직 개인 대화가 없습니다.' : '참여 중인 채널이 없습니다.'}</p>
        {direct && create && !createDirectDisabled && <button type="button" onClick={create}><WorkIcon name="plus" size={15}/>새 개인 대화</button>}
      </div>}
      {!direct && children}
    </div>
  </>
}
