import { useEffect, useState, type RefObject, type FormEvent } from 'react'
import type { SchoolChannel } from '../../shared/school'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'

export function ChannelBrowser({ school, onOpen, searchInput }: { searchInput: RefObject<HTMLInputElement | null>; school: SchoolState; onOpen: (id: string) => void }): React.JSX.Element {
  const [channels, setChannels] = useState<SchoolChannel[]>([]), [query, setQuery] = useState(''), [filter, setFilter] = useState<'all' | 'available' | 'joined' | 'archived'>('all')
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const [preview, setPreview] = useState<SchoolChannel | null>(null), [password, setPassword] = useState('')
  const [joinError, setJoinError] = useState('')
  useEffect(() => {
    let active = true
    if (!school.data?.capabilities?.channelOrganization) { setLoading(false); return }
    setLoading(true)
    void window.coolcalendar.school.request<{ channels: SchoolChannel[] }>('browse-channels').then(result => { if (active) { setChannels(result.channels); setError('') } }).catch(reason => { if (active) setError(schoolError(reason)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [school.data, retry])
  function selectChannel(channel: SchoolChannel): void {
    if (channel.joined) { onOpen(channel.id); return }
    setPassword('')
    setJoinError('')
    setPreview(channel)
  }
  async function join(channel: SchoolChannel): Promise<void> {
    if (busy || channel.archived || !school.online) return
    setBusy(channel.id); setJoinError('')
    try {
      await window.coolcalendar.school.request('join-channel', { channelId: channel.id, password: channel.passwordProtected ? password : undefined })
      await school.refresh()
      setPreview(null); setPassword('')
      onOpen(channel.id)
    } catch (reason) { setJoinError(schoolError(reason)) }
    finally { setBusy('') }
  }
  const term = query.trim().toLocaleLowerCase('ko')
  function updateQuery(value: string): void {
    if (!term && value.trim()) setFilter('all')
    setQuery(value)
  }
  const matches = channels.filter(channel => !channel.direct && !channel.announcements &&
    `${channel.name} ${channel.description}`.toLocaleLowerCase('ko').includes(term))
  const active = matches.filter(channel => !channel.archived)
  const options = [
    { id: 'all', label: '전체', empty: '표시할 채널이 없습니다', items: active },
    { id: 'available', label: '참여 가능', empty: '새로 참여할 채널이 없습니다', items: active.filter(channel => !channel.joined) },
    { id: 'joined', label: '참여 중', empty: '참여 중인 채널이 없습니다', items: active.filter(channel => channel.joined) },
    ...(school.data?.capabilities?.channelManagement
      ? [{ id: 'archived' as const, label: '보관됨', empty: '보관된 채널이 없습니다', items: matches.filter(channel => channel.archived) }] : [])
  ] as const
  const selected = options.find(option => option.id === filter) ?? options[0]
  const visible = [...selected.items].sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }))
  return <div className="channel-browser hub-page"><div className="directory-layout">
    <header className="directory-heading"><h1>학교 채널 찾기</h1></header>
    {!school.data?.capabilities?.channelOrganization ? <p className="work-alert">학교 서버를 업데이트하면 채널 참여와 즐겨찾기를 사용할 수 있습니다.</p> : <>
      <div className="channel-discovery-controls">
        <div className="work-search directory-query">
          <WorkIcon name="search" size={17}/>
          <input ref={searchInput} aria-label="채널 검색" placeholder="채널 이름이나 소개 검색" value={query} onChange={event => updateQuery(event.target.value)}/>
          {query && <button type="button" aria-label="검색어 지우기" onClick={() => { setQuery(''); searchInput.current?.focus() }}><WorkIcon name="close" size={15}/></button>}
        </div>
        <div className="directory-filters" role="tablist" aria-label="채널 목록">
          {options.map((option, index) => <button key={option.id} id={`directory-tab-${option.id}`} role="tab" type="button"
            aria-selected={selected.id === option.id} tabIndex={selected.id === option.id ? 0 : -1} aria-controls="directory-results"
            onKeyDown={event => {
              const next = { ArrowRight: (index + 1) % options.length, ArrowLeft: (index + options.length - 1) % options.length, Home: 0, End: options.length - 1 }[event.key]
              if (next === undefined) return
              event.preventDefault()
              setFilter(options[next].id)
              document.getElementById(`directory-tab-${options[next].id}`)?.focus()
            }}
            onClick={() => setFilter(option.id)}>{option.label}<span>{option.items.length}</span></button>)}
        </div>
      </div>
      {error && !preview && <div className="work-alert" role="alert">{error}<button className="button secondary small" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>}
      {loading && !channels.length && <p role="status">채널을 불러오는 중…</p>}
      <section className="discovery-section" role="tabpanel" id="directory-results" aria-labelledby={`directory-tab-${selected.id}`}>
        {visible.length > 0 && <div className="channel-directory">{visible.map(channel => <article key={channel.id}>
          <span className={`directory-channel-symbol ${channel.visibility === 'school' ? 'public' : ''}`} title={channel.visibility === 'school' ? '공개 채널' : '비공개 채널'}>
            <WorkIcon name={channel.visibility === 'school' ? 'hash' : 'lock'} size={18}/>
          </span>
          <div className="directory-channel-info">
            <h3><button type="button" className="directory-open" aria-label={`${channel.name} ${channel.joined ? '열기' : '미리보기'}`}
              disabled={Boolean(busy) || !school.online} onClick={() => selectChannel(channel)}>{channel.name}</button>
              {channel.starred && <span aria-label="즐겨찾기"><WorkIcon name="star" size={14}/></span>}
              {selected.id === 'all' && !channel.joined && <small className="directory-available-label">참여 가능</small>}</h3>
            {channel.description && <p>{channel.description}</p>}
          </div>
          <small className="directory-channel-meta">{channel.visibility === 'school' ? '공개' : '비공개'} · {channel.memberIds.length}명{channel.passwordProtected && ' · 비밀번호 필요'}<WorkIcon name="chevronRight" size={15}/></small>
        </article>)}</div>}
      {!loading && !error && !visible.length && <div className="hub-quiet" role="status"><h3>{term ? '검색 결과가 없습니다' : selected.empty}</h3>{term && <p>다른 채널 이름이나 소개로 검색해 보세요.</p>}</div>}
      </section>
      {preview && <Modal title={preview.name} subtitle={`${preview.visibility === 'school' ? '공개' : '비공개'} 채널 · ${preview.memberIds.length}명`} size="small"
        onClose={() => { if (!busy) { setPreview(null); setPassword('') } }}>
        <form className="work-form" onSubmit={event => { event.preventDefault(); void join(preview) }}>
          {preview.description && <p className="directory-preview-description">{preview.description}</p>}
          {preview.archived ? <p>보관된 채널입니다.</p> : <>
            {preview.passwordProtected && <label>참여 비밀번호<input type="password" data-autofocus autoComplete="off" required maxLength={128} value={password} onChange={event => setPassword(event.target.value)}/></label>}
            {joinError && <p className="work-form-error" role="alert">{joinError}</p>}
            <footer className="work-form-actions"><button type="submit" className="button primary" disabled={Boolean(busy) || !school.online}>{busy ? '참여 중…' : '채널 참여'}</button></footer>
          </>}
        </form>
      </Modal>}
    </>}
  </div></div>
}

export function ChannelInvite({ channel, school, onClose }: { channel: SchoolChannel; school: SchoolState; onClose: () => void }): React.JSX.Element {
  const [ids, setIds] = useState<string[]>([]), [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const people = school.data?.users.filter(person => person.active && !channel.memberIds.includes(person.id) && `${person.name} ${person.department}`.includes(query)) || []
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault(); if (busy) return
    setBusy(true); setError('')
    try { await window.coolcalendar.school.request('invite-channel', { channelId: channel.id, userIds: ids }); await school.refresh(); onClose() }
    catch (reason) { setError(schoolError(reason)) } finally { setBusy(false) }
  }
  return <Modal title="채널에 교직원 초대" subtitle={`${channel.name}의 이전 대화와 첨부파일도 함께 볼 수 있습니다.`} onClose={() => { if (!busy) onClose() }}><form className="work-form" onSubmit={event => void submit(event)}><label>교직원 검색<input value={query} onChange={event => setQuery(event.target.value)} placeholder="이름 또는 부서" /></label><div className="work-people-list">{people.map(person => <label key={person.id}><input type="checkbox" checked={ids.includes(person.id)} onChange={event => setIds(values => event.target.checked ? [...values,person.id] : values.filter(id => id !== person.id))} /><span>{person.name}<small>{person.department}</small></span></label>)}</div>{!people.length && <p className="work-help">초대할 교직원이 없거나 검색 결과가 없습니다.</p>}{error && <p role="alert" className="work-form-error">{error}</p>}<footer className="work-form-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>취소</button><button className="button primary" disabled={busy || !ids.length || !school.online}>{busy ? '초대 중…' : `${ids.length}명 초대`}</button></footer></form></Modal>
}
