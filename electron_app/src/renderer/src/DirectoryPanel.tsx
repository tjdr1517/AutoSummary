import { useId, useMemo, useState } from 'react'
import type { MessengerContact, MessengerDirectory } from '../../shared/types'
import { toggleRecipients } from './message-recipients'
import { WorkIcon } from './work-icons'
import './organization-directory.css'

const presence = { online: '온라인', away: '자리 비움', offline: '오프라인', unknown: '상태 미확인' }

function roleLabel(person: MessengerContact) {
  const name = person.name.normalize('NFC').trim()
  const detail = (person.role.trim() || person.displayName.trim()).normalize('NFC')
  if (!name) return detail
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return detail.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu'), '')
    .replace(/\(\s*\)|\[\s*\]/g, '').replace(/^[\s·|:/-]+|[\s·|:/-]+$/g, '').trim()
}

export function DirectoryPanel({ directory, onMessage }: { directory: MessengerDirectory; onMessage: (keys: number[]) => void }) {
  const [groupId, setGroupId] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number[]>([])
  const [nameInput, setNameInput] = useState('')
  const [unresolved, setUnresolved] = useState<string[]>([])
  const [folded, setFolded] = useState<string[]>([])
  const [foldedMatches, setFoldedMatches] = useState<string[]>([])
  const listId = useId()
  const contacts = useMemo(() => new Map(directory.contacts.map(person => [person.key, person])), [directory.contacts])
  const byName = useMemo(() => {
    const index = new Map<string, number[]>()
    for (const person of directory.contacts) {
      if (person.key === directory.currentUserKey) continue
      for (const name of new Set([person.name, person.displayName].map(value => value.trim().normalize('NFC')).filter(Boolean))) {
        const keys = index.get(name) || []
        keys.push(person.key)
        index.set(name, keys)
      }
    }
    return index
  }, [directory.contacts, directory.currentUserKey])
  function addNames(text: string) {
    const names = text.normalize('NFC').trim().split(/[\s,;]+/u).filter(Boolean)
    const matched: number[] = [], pending: string[] = []
    for (const name of names) {
      const keys = byName.get(name)
      if (keys?.length === 1) matched.push(keys[0])
      else pending.push(name)
    }
    setSelected(current => [...new Set([...current, ...matched])])
    setUnresolved(current => [...new Set([...current.filter(name => !names.includes(name)), ...pending])])
    setNameInput('')
  }
  const groups = useMemo(() => {
    const assigned = new Set<number>()
    const result = directory.groups.map(group => {
      const members = [...new Set(group.memberKeys)].flatMap(key => contacts.get(key) || [])
      members.forEach(person => assigned.add(person.key))
      return { id: String(group.key), name: group.name, members }
    }).filter(group => group.members.length)
    const others = directory.contacts.filter(person => !assigned.has(person.key))
    if (others.length) result.push({ id: 'other', name: result.length ? '기타 구성원' : '전체 교직원', members: others })
    return result
  }, [contacts, directory.groups, directory.contacts])
  const active = groups.find(group => group.id === groupId)
  const filter = query.trim().toLocaleLowerCase('ko')
  const sections = (active ? [active] : groups).map(group => ({
    ...group, members: group.members.filter(person => [group.name, person.name, person.displayName, person.role, person.extension]
      .join(' ').toLocaleLowerCase('ko').includes(filter))
  })).filter(group => group.members.length)
  const visible = [...new Set(sections.flatMap(group => group.members.map(person => person.key)))]
  const eligible = visible.filter(key => key !== directory.currentUserKey)
  const recipients = selected.flatMap(key => contacts.get(key) || []).filter(person => person.key !== directory.currentUserKey)
  const checked = new Set(recipients.map(person => person.key))
  const allChecked = eligible.length > 0 && eligible.every(key => checked.has(key))
  const toggle = (keys: number[]) => setSelected(current => toggleRecipients(current, keys))
  const grouped = !active && (groups.length > 1 || groups[0]?.id !== 'other')
  const collapsed = filter ? foldedMatches : folded
  const setCollapsed = filter ? setFoldedMatches : setFolded
  const allFolded = sections.every(group => collapsed.includes(group.id))
  return <div className="org-browser">
    <header className="org-toolbar">
      <div className="org-heading"><h1>조직도</h1>
        <span className="org-connection" role="status"><i className={`presence-dot ${directory.connected ? 'online' : 'unknown'}`}/>{directory.syncing ? '갱신 중' : directory.connected ? '연결됨' : '연결 중'}</span>
      </div>
      <label className="org-search"><WorkIcon name="search" size={16}/><input type="search" aria-label="교직원 검색" value={query} onChange={e => { setQuery(e.target.value); setFoldedMatches([]) }} placeholder="이름, 부서, 업무, 내선 검색"/></label>
    </header>
    {directory.error && <div className="directory-alert" role="alert">{directory.error}</div>}
    <div className="org-layout">
      <nav className="org-departments" aria-label="부서 목록">
        <h2>부서</h2>
        <button type="button" aria-pressed={!active} onClick={() => setGroupId('all')}>전체 교직원 <small>{contacts.size}</small></button>
        {groups.filter(group => groups.length > 1 || group.id !== 'other').map(group =>
          <button type="button" key={group.id} aria-pressed={active?.id === group.id} onClick={() => setGroupId(group.id)}>{group.name}<small>{group.members.length}</small></button>)}
      </nav>
      <section className="org-roster" aria-label="교직원 명단">
        <header><h2>{active?.name || '전체 교직원'} <small>{visible.length}명</small></h2>
          <div className="org-list-actions">
            {grouped && sections.length > 1 && <button type="button" className="org-fold-all" onClick={() => setCollapsed(allFolded ? [] : sections.map(group => group.id))}>{allFolded ? '모두 펼치기' : '모두 접기'}</button>}
            <button type="button" className="org-text-button" disabled={!eligible.length} onClick={() => toggle(eligible)}>{allChecked ? '선택 해제' : filter ? '검색 결과 선택' : '전체 선택'}</button>
          </div></header>
        <div className="org-list">
          {sections.map(group => {
            const open = !grouped || !collapsed.includes(group.id)
            const memberListId = `${listId}-${group.id}`
            const selectedCount = group.members.filter(person => checked.has(person.key)).length
            return <section key={group.id} aria-label={group.name}>
            {grouped && <h3><button type="button" className="org-group-toggle" aria-expanded={open} aria-controls={memberListId}
              onClick={() => setCollapsed(current => current.includes(group.id) ? current.filter(id => id !== group.id) : [...current, group.id])}>
              <WorkIcon name={open ? 'chevronDown' : 'chevronRight'} size={15}/>{group.name} <small>{group.members.length}명</small>
              {selectedCount > 0 && <span className="org-group-selected">{selectedCount}명 선택</span>}
            </button></h3>}
            <div id={memberListId} hidden={!open}>
            {group.members.map(person => <label key={person.key} className="org-person" data-selected={checked.has(person.key) || undefined}>
              <input type="checkbox" aria-label={person.name + ' 선택'} checked={checked.has(person.key)} disabled={person.key === directory.currentUserKey} onChange={() => toggle([person.key])}/>
              <span className="org-identity">
                <span className={`presence-dot ${person.status}`} role="img" title={presence[person.status]} aria-label={presence[person.status]}/>
                <b>{person.name}</b><small>{roleLabel(person)}</small>
              </span>
              {person.extension && <span className="org-extension">내선 {person.extension}</span>}
            </label>)}
            </div>
          </section>})}
          {!sections.length && <p className="org-empty">{filter ? '검색 결과가 없습니다.' : directory.syncing ? '교직원 목록을 불러오는 중…' : '등록된 교직원이 없습니다.'}</p>}
        </div>
      </section>
      <aside className="org-recipients" aria-label="선택한 받는 사람">
        <header><h2>받는 사람 <small>{recipients.length}명</small></h2>
          {(recipients.length > 0 || unresolved.length > 0) && <button type="button" className="org-text-button" onClick={() => { setSelected([]); setUnresolved([]); setNameInput('') }}>전체 해제</button>}</header>
        <div className="org-recipient-entry">
          <input className="org-name-input" type="text" aria-label="받는 사람 이름 입력" placeholder="이름 입력 또는 붙여넣기"
            value={nameInput} onChange={e => setNameInput(e.target.value)}
            onPaste={e => {
              const input = e.currentTarget
              const pasted = e.clipboardData.getData('text/plain')
              if (!pasted.trim()) return
              e.preventDefault()
              addNames(input.value.slice(0, input.selectionStart ?? 0) + pasted + input.value.slice(input.selectionEnd ?? input.value.length))
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              if (['Enter', ' ', ',', ';'].includes(e.key)) { e.preventDefault(); addNames(e.currentTarget.value) }
            }} onBlur={e => { if (e.currentTarget.value.trim()) addNames(e.currentTarget.value) }}/>
          <div className="org-chips">
            {recipients.map(person => <button type="button" key={person.key} aria-label={person.name + ' 선택 해제'} onClick={() => toggle([person.key])}>{person.name}<WorkIcon name="close" size={12}/></button>)}
            {unresolved.map(name => {
              const candidates = byName.get(name) || []
              return <div key={name} className="org-unresolved">
                <span>{name} <small>{candidates.length > 1 ? '동명이인' : candidates.length ? '확인 필요' : '찾을 수 없음'}</small></span>
                <button type="button" aria-label={name + ' 입력 삭제'} onClick={() => setUnresolved(current => current.filter(value => value !== name))}><WorkIcon name="close" size={12}/></button>
                {candidates.length > 0 && <select aria-label={name + ' 받는 사람 확인'} value="" onChange={e => {
                  const key = Number(e.target.value)
                  if (!candidates.includes(key)) return
                  setSelected(current => [...new Set([...current, key])])
                  setUnresolved(current => current.filter(value => value !== name))
                }}><option value="" disabled>직접 선택</option>{candidates.map(key => {
                  const person = contacts.get(key)!
                  const detail = [groups.filter(group => group.members.some(member => member.key === key)).map(group => group.name).join('·'), person.role, person.extension && '내선 ' + person.extension].filter(Boolean).join(' · ')
                  return <option key={key} value={key}>{person.name} · {detail || key}</option>
                })}</select>}
              </div>
            })}
          </div>
        </div>
        <button type="button" className="button primary org-write" disabled={!recipients.length || unresolved.length > 0} onClick={() => onMessage(recipients.map(person => person.key))}><WorkIcon name="edit" size={15}/>쪽지 쓰기</button>
      </aside>
    </div>
  </div>
}
