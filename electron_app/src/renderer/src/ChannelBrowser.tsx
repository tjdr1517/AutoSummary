import { useEffect, useState, type FormEvent } from 'react'
import type { SchoolChannel } from '../../shared/school'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'

export function ChannelBrowser({ school, onOpen }: { school: SchoolState; onOpen: (id: string) => void }): React.JSX.Element {
  const [channels, setChannels] = useState<SchoolChannel[]>([]), [query, setQuery] = useState(''), [filter, setFilter] = useState<'all' | 'joined' | 'archived'>('all')
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const [locked,setLocked]=useState<SchoolChannel|null>(null), [password,setPassword]=useState('')
  useEffect(() => {
    let active = true
    if (!school.data?.capabilities?.channelOrganization) { setLoading(false); return }
    setLoading(true)
    void window.coolcalendar.school.request<{ channels: SchoolChannel[] }>('browse-channels').then(result => { if (active) { setChannels(result.channels); setError('') } }).catch(reason => { if (active) setError(schoolError(reason)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [school.data, retry])
  async function join(channel: SchoolChannel, entryPassword?: string): Promise<void> {
    if (busy) return
    if(channel.passwordProtected && entryPassword===undefined){setLocked(channel);setPassword('');setError('');return}
    setBusy(channel.id); setError('')
    try { await window.coolcalendar.school.request('join-channel', { channelId: channel.id, password: entryPassword }); setLocked(null);setPassword('');await school.refresh(); onOpen(channel.id) }
    catch (reason) { setError(schoolError(reason)) } finally { setBusy('') }
  }
  const visible = channels.filter(channel => !channel.direct && (filter === 'archived' ? channel.archived : !channel.archived && (filter === 'all' || channel.joined)) && `${channel.name} ${channel.description}`.toLocaleLowerCase('ko').includes(query.trim().toLocaleLowerCase('ko')))
  return <div className="channel-browser hub-page"><div className="hub-page-title"><div><span className="eyebrow">필요한 대화에 함께하세요</span><h1>채널 찾아보기</h1><p>공개 채널에 참여하면 왼쪽 목록에 추가됩니다. 비공개 채널은 초대받은 곳만 보입니다.</p></div></div>
    {!school.data?.capabilities?.channelOrganization ? <p className="work-alert">학교 서버를 업데이트하면 채널 참여와 즐겨찾기를 사용할 수 있습니다.</p> : <>
      <div className="channel-browser-controls"><label className="work-search"><WorkIcon name="search" size={18} /><input aria-label="채널 검색" placeholder="채널 이름이나 소개 검색" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="채널 목록 필터" value={filter} onChange={event => setFilter(event.target.value as typeof filter)}><option value="all">찾을 수 있는 채널</option><option value="joined">참여 중인 채널</option>{school.data?.capabilities?.channelManagement&&<option value="archived">보관된 채널</option>}</select></div>
      {error && !locked && <div className="work-alert" role="alert">{error}<button className="button secondary small" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>}
      {loading && !channels.length && <p role="status">채널을 불러오는 중…</p>}
      <div className="channel-directory">{visible.map(channel => <article key={channel.id}><span className="directory-channel-symbol"><WorkIcon name={channel.visibility === 'school' ? 'hash' : 'lock'} size={23} /></span><div><h2>{channel.name}{channel.starred && <WorkIcon name="star" size={14} />}</h2><p>{channel.description || '소개가 없는 채널입니다.'}</p><small>{channel.visibility === 'school' ? '공개' : '비공개'} {channel.passwordProtected && '· 비밀번호 필요'} · {channel.memberIds.length}명 {channel.joined && '· 참여 중'}</small></div><button className={`button ${channel.joined ? 'secondary' : 'primary'} small`} disabled={Boolean(busy) || !school.online} onClick={() => channel.joined ? onOpen(channel.id) : void join(channel)}>{busy === channel.id ? '참여 중…' : channel.joined ? '열기' : '참여하기'}</button></article>)}</div>
      {!loading && !visible.length && <div className="hub-quiet"><h3>일치하는 채널이 없습니다</h3><p>검색어나 목록 필터를 바꿔 보세요.</p></div>}
      {locked && <Modal title="채널 참여" subtitle={locked.name} size="small" onClose={()=>{if(!busy){setLocked(null);setPassword('');setError('')}}}><form className="work-form" onSubmit={e=>{e.preventDefault();void join(locked,password)}}><label>참여 비밀번호<input data-autofocus type="password" autoComplete="off" required maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label>{error && <p className="work-form-error" role="alert">{error}</p>}<button className="button primary" disabled={Boolean(busy)||!school.online}>참여하기</button></form></Modal>}
    </>}
  </div>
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
