import { useMemo, useRef, useState, type FormEvent } from 'react'
import type { SchoolUser } from '../../shared/school'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import { byDepartment, comparePeople, departmentOf, matchesPerson } from './school-people'
import './channel-editor.css'

import { DefaultChannelOptions } from './DefaultChannelOptions'

const inviteLimit = 300
export function ChannelEditor({ users, user, online, defaultChannels = false, direct = false, onlineUserIds, onClose, onSaved }: {
  defaultChannels?: boolean; direct?: boolean; onlineUserIds?: string[]; users: SchoolUser[]; user: SchoolUser; online: boolean; onClose: () => void; onSaved: (id: string) => Promise<void>
}): React.JSX.Element {
  const [name, setName] = useState(''), [description, setDescription] = useState('')
  const [visibility, setVisibility] = useState<'private' | 'school'>('private')
  const [automatic, setAutomatic] = useState(false), [locked, setLocked] = useState(true)
  const [ids, setIds] = useState(new Set<string>()), [selectedOnly, setSelectedOnly] = useState(false)
  const [query, setQuery] = useState(''), [department, setDepartment] = useState('')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [channelId] = useState(() => crypto.randomUUID())
  const sending = useRef(false)
  const [onlineOnly,setOnlineOnly] = useState(false)
  const presence = online && onlineUserIds ? new Set(onlineUserIds) : null
  const searchBox = useRef<HTMLInputElement>(null)
  const people = useMemo(() => users.filter(p => p.active && p.id !== user.id).sort(comparePeople), [users, user.id])
  const departments = [...new Set(people.map(departmentOf))]
  const nameCounts = new Map<string,number>()
  for (const p of people) nameCounts.set(p.name, (nameCounts.get(p.name) || 0) + 1)
  const selected = people.filter(p => ids.has(p.id))
  const words = query.trim().toLocaleLowerCase('ko').split(/\s+/).filter(Boolean)
  const visible = selectedOnly ? selected : people.filter(p =>
    (!onlineOnly || !presence || presence.has(p.id)) && (!department || departmentOf(p) === department) && matchesPerson(p,words))
  const groups = byDepartment(visible)
  const isPrivate = visibility === 'private'
  function toggle(group: SchoolUser[]): void {
    const remove = group.every(p => ids.has(p.id))
    const additions = group.filter(p => !ids.has(p.id)).length
    const limit = direct ? 129 : inviteLimit
    if (!remove && selected.length + additions > limit) {
      setError(`한 번에 선택할 수 있는 사람은 ${limit}명까지입니다. 이름을 검색해 더 적은 인원을 선택해 주세요.`); return
    }
    const next = new Set(selected.map(p => p.id))
    for (const p of group) { if (remove) next.delete(p.id); else next.add(p.id) }
    setIds(next); setError('')
  }
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (sending.current || (direct ? !selected.length : !name.trim()) || !online) return
    sending.current = true; setBusy(true); setError('')
    try {
      if (direct) {
        const room = await window.coolcalendar.school.request<{id:string}>('direct', {userIds:selected.map(p => p.id)})
        await onSaved(room.id)
        return
      }
      await window.coolcalendar.school.request('create-channel', { id: channelId, name: name.trim(), description: description.trim(), visibility, ...(!isPrivate && automatic ? { defaultChannel: true, lockLeave: locked } : {}), memberIds: isPrivate ? selected.map(p => p.id) : [] })
      await onSaved(channelId)
    } catch (reason) { setError(schoolError(reason)) }
    finally { sending.current = false; setBusy(false) }
  }
  return <Modal title={direct ? "새 개인 대화" : "새 채널 만들기"} size="large" onClose={() => { if (!sending.current) onClose() }}>
    <form className={direct ? "channel-editor direct-editor" : "channel-editor"} onSubmit={submit}>
      <div className={`channel-editor-body ${isPrivate ? 'with-people' : ''}`}>
        {!direct && <div className="ce-info">
          <label className="ce-field">채널 이름<input data-autofocus required maxLength={60} disabled={busy} value={name} onChange={e => setName(e.target.value)} placeholder="예: 현장체험학습 준비팀" /></label>
          <fieldset className="ce-access"><legend>공개 범위</legend>
            <div className="ce-choices">{(['private','school'] as const).map(value =>
              <label key={value}><input type="radio" name="channel-visibility" checked={visibility === value} disabled={busy} onChange={() => { setVisibility(value); setError('') }} /><WorkIcon name={value === 'private' ? 'lock' : 'hash'} size={15}/>{value === 'private' ? '비공개' : '공개'}</label>)}</div>
            <p>{isPrivate ? '초대받은 교직원만 채널을 볼 수 있어요.' : automatic ? '전체 교직원이 자동으로 참여하는 공개 채널입니다.' : '학교 교직원이 채널을 찾아 직접 참여할 수 있어요.'}</p>
          </fieldset>
          {!isPrivate && defaultChannels && user.role === 'admin' && <DefaultChannelOptions disabled={busy} enabled={automatic} locked={locked} onEnable={setAutomatic} onLock={setLocked}/>}
          <details className="ce-description"><summary>채널 소개 <small>선택</small></summary><textarea aria-label="채널 소개" disabled={busy} maxLength={500} rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="어떤 이야기를 나누는 채널인가요?" /></details>
          {isPrivate && selected.length > 0 && <div className="ce-preview" aria-label="초대할 사람 미리보기">
            <b>초대할 사람 <span>{selected.length}명</span></b>
            <div>{selected.slice(0, 4).map(p => <button type="button" key={p.id} disabled={busy} aria-label={`${p.name} · ${departmentOf(p)} · ${p.username} 선택 해제`} title={`${departmentOf(p)} · @${p.username}`} onClick={() => toggle([p])}>{p.name}<WorkIcon name="close" size={12}/></button>)}
              {selected.length > 4 && <button type="button" onClick={() => setSelectedOnly(true)}>외 {selected.length - 4}명 보기</button>}</div>
          </div>}
        </div>}
        {isPrivate && <section className="ce-people" aria-label="참여자 선택">
          <header>
            <h3>참여자 선택</h3>
            <div className="ce-tabs" role="group" aria-label="참여자 목록 보기">
              <button type="button" aria-pressed={!selectedOnly && !onlineOnly} onClick={() => {setSelectedOnly(false);setOnlineOnly(false)}}>전체</button>
              {direct && presence && <button type="button" aria-pressed={onlineOnly && !selectedOnly} onClick={() => {setSelectedOnly(false);setOnlineOnly(true)}}>접속 중</button>}
              <button type="button" aria-pressed={selectedOnly} onClick={() => setSelectedOnly(true)}>선택한 사람 <b>{selected.length}</b></button>
            </div>
          </header>
          {!selectedOnly && <div className="ce-filters">
            <label className="ce-search"><WorkIcon name="search" size={16}/><input ref={searchBox} type="search" data-autofocus={direct || undefined} aria-label={direct ? "교직원 검색" : "채널 참여자 검색"} placeholder="이름·부서·아이디 검색" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} /></label>
            <select aria-label="부서 필터" value={department} onChange={e => setDepartment(e.target.value)}><option value="">전체 부서</option>{departments.map(d => <option key={d}>{d}</option>)}</select>
          </div>}
          <div className="ce-list" key={selectedOnly ? 'selected' : 'all'}>
            {Array.from(groups, ([dept, members]) => <section key={dept} aria-label={dept}>
              <header className="ce-group"><h4>{dept} <small>{members.length}</small></h4>
                {!selectedOnly && <button type="button" disabled={busy} onClick={() => toggle(members)} aria-label={`${dept} 표시된 ${members.length}명 ${members.every(p => ids.has(p.id)) ? '선택 해제' : '선택'}`}>{members.every(p => ids.has(p.id)) ? '선택 해제' : words.length ? '검색 결과 선택' : onlineOnly ? '표시된 사람 선택' : '부서 전체 선택'}</button>}
              </header>
              {members.map(p => <label className="ce-person" key={p.id}>
                <input type="checkbox" disabled={busy} checked={ids.has(p.id)} onChange={() => toggle([p])}/>
                <span>{p.name}</span>{direct && presence?.has(p.id) && <small className="ce-online">접속 중</small>}{(nameCounts.get(p.name) || 0) > 1 && <small>@{p.username}</small>}
              </label>)}
            </section>)}
            {!visible.length && <div className="ce-empty"><p>{selectedOnly ? '아직 선택한 사람이 없어요.' : !people.length ? '초대할 교직원이 없어요.' : '일치하는 교직원이 없어요.'}</p>
              {selectedOnly ? <button type="button" onClick={() => {setSelectedOnly(false);setOnlineOnly(false)}}>전체 교직원 보기</button> : people.length > 0 && <button type="button" onClick={() => { setQuery(''); setDepartment(''); setOnlineOnly(false); searchBox.current?.focus() }}>검색·필터 초기화</button>}
            </div>}
          </div>
        </section>}
      </div>
      {(error || !online) && <p className="ce-error work-form-error" role="alert">{error || '학교 서버 연결을 확인해 주세요.'}</p>}
      <footer className="ce-footer">
        <span aria-live="polite">{direct ? selected.length
          ? selected.slice(0, 2).map(person => person.name).join(', ') + (selected.length > 2 ? ` 외 ${selected.length - 2}명` : '')
          : '대화할 사람을 선택하세요'
          : isPrivate ? `나 포함 ${selected.length + 1}명` : '학교 공개 채널'}</span>
        <button type="button" className="button secondary" disabled={busy} onClick={onClose}>취소</button>
        <button className="button primary" disabled={busy || !online || (direct ? !selected.length : !name.trim())}>{direct ? busy ? '여는 중…' : selected.length > 1 ? '그룹 대화 열기' : '대화 열기' : busy ? '만드는 중…' : '채널 만들기'}</button>
      </footer>
    </form>
  </Modal>
}
