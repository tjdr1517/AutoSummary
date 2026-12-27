import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WindowedRows } from './WindowedRows'
import type { MessengerContact, MessengerDirectory } from '../../shared/types'
import { filterRecipients, recipientIndex, recipientViews, toggleRecipients } from './message-recipients'
import { RecipientStar, RecipientViews, recipientEmptyText, useRecipientTools, type LocalRecipientTools } from './RecipientTools'
import { WorkIcon } from './work-icons'
import './organization-directory.css'

const presence = { online: '온라인', away: '자리 비움', offline: '오프라인', unknown: '상태 미확인' }

function roleLabel(person: MessengerContact) {
  const name = person.name.normalize('NFC').trim()
  const detail = (person.role.trim() || person.displayName.trim()).normalize('NFC')
  if (!name || !detail.includes(name)) return detail
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return detail.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu'), '')
    .replace(/\(\s*\)|\[\s*\]/g, '').replace(/^[\s·|:/-]+|[\s·|:/-]+$/g, '').trim()
}

type DirectoryRow = { id: string; person: MessengerContact } |
  { id: string; group: { id:string; name:string; members:MessengerContact[] }; open:boolean }
const rowKey = (row: DirectoryRow) => row.id

function extensionLabel(value: string, popup: boolean) {
  if (!value) return ''
  if (!popup) return /^\s*내선/.test(value) ? value : '내선 ' + value
  // A contact may already include a phone label inside a class or duty description.
  return value.replace(/(?<![가-힣])내선(?:\s*번호)?\s*[:：]?\s*(?=[\d#(\[])/g, '').trim()
}

const ContactRow = memo(function ContactRow({ person, selected, disabled, toggle, popup }: {
  person: MessengerContact; selected: boolean; disabled: boolean; toggle: (keys: number[]) => void; popup: boolean
}) {
  const extension = extensionLabel(person.extension, popup)
  return <label className="org-person" data-selected={selected || undefined}>
    <input type="checkbox" aria-label={person.name + ' 선택'} checked={selected} disabled={disabled} onChange={() => toggle([person.key])}/>
    <span className="org-identity">
      <span className={`presence-dot ${person.status}`} role="img" title={presence[person.status]} aria-label={presence[person.status]}/>
      <b>{person.name}</b><small>{roleLabel(person)}</small>
    </span>
    {extension && <span className="org-extension">{extension}</span>}
  </label>
})

export function DirectoryPanel({ directory, sourceSwitch, local, onMessage, actionLabel = '쪽지 쓰기', disabled = false, popup = false }: {
  directory: MessengerDirectory; local?: LocalRecipientTools; onMessage: (keys: number[]) => void; actionLabel?: string; disabled?: boolean
  sourceSwitch?: React.ReactNode
  popup?: boolean
}) {
  const [groupId, setGroupId] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number[]>([])
  const [nameInput, setNameInput] = useState('')
  const [unresolved, setUnresolved] = useState<string[]>([])
  const [folded, setFolded] = useState<string[]>([])
  const [foldedMatches, setFoldedMatches] = useState<string[]>([])
  const list = useRef<HTMLDivElement>(null)
  const tools = useRecipientTools(directory, local)
  const index = useMemo(() => recipientIndex(directory, true), [directory.contacts, directory.groups, directory.currentUserKey])
  const { groups, byKey: contacts } = index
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
  const active = groups.find(group => group.id === groupId)
  const filter = query.trim()
  const { sections, visible, eligible } = useMemo(() => {
    const sections = filterRecipients(index, filter, tools.view, directory.shortcuts, active?.id)
      .map(group => ({ id: group.id, name: group.name, members: group.visible }))
    const visible = [...new Set(sections.flatMap(group => group.members.map(person => person.key)))]
    return { sections, visible, eligible: visible.filter(key => key !== index.self) }
  }, [active, index, filter, tools.view, directory.shortcuts])
  const recipients = selected.flatMap(key => contacts.get(key) || []).filter(person => person.key !== directory.currentUserKey)
  const checked = new Set(recipients.map(person => person.key))
  const allChecked = eligible.length > 0 && eligible.every(key => checked.has(key))
  const toggle = useCallback((keys: number[]) => setSelected(current => toggleRecipients(current, keys)), [])
  const grouped = tools.view === 'all' && !active && (groups.length > 1 || groups[0]?.id !== 'ungrouped')
  const collapsed = filter ? foldedMatches : folded
  const setCollapsed = filter ? setFoldedMatches : setFolded
  const allFolded = sections.every(group => collapsed.includes(group.id))
  // Selection and bulk actions use every search match, even when the roster
  // only needs a few dozen rows in the DOM.
  const rows = useMemo(() => {
    const result: DirectoryRow[] = []
    for (const group of sections) {
      const open = !grouped || !collapsed.includes(group.id)
      if (grouped) result.push({ id: 'group:'+group.id, group, open })
      if (open) for (const person of group.members) result.push({ id: group.id+':'+person.key, person })
    }
    return result
  }, [sections, grouped, collapsed])
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0 }, [filter, groupId, tools.view])
  function chooseDepartment(id: string) {
    setGroupId(id)
    tools.setView('all')
  }
  const connection = directory.syncing ? '갱신 중' : directory.connected ? '연결됨' : '연결 중'
  const status = <span className="org-connection" role="status" title={`조직도 ${connection}`}>
    <i className={`presence-dot ${directory.connected ? 'online' : 'unknown'}`}/><span>{connection}</span>
  </span>
  return <div className="org-browser">
    <header className="org-toolbar">
      {!popup && <div className="org-heading">{sourceSwitch ?? <h1>조직도</h1>}{status}</div>}
      <label className="org-search"><WorkIcon name="search" size={16}/><input type="search" aria-label="교직원 검색" value={query} onChange={e => { setQuery(e.target.value); setFoldedMatches([]) }}
        title="이름·초성·부서·업무·내선 검색" placeholder={popup ? '교직원 검색' : '이름·초성·부서·업무·내선 검색'}/></label>
    </header>
    {directory.error && <div className="directory-alert" role="alert">{directory.error}</div>}
    <div className="org-layout">
      <nav className="org-departments" aria-label="부서 목록">
        <h2>{!popup && <WorkIcon name="list" size={16}/>}부서</h2>
        <button type="button" aria-pressed={!active && tools.view === 'all'} onClick={() => chooseDepartment('all')}>전체 교직원 <small>{contacts.size}</small></button>
        {groups.filter(group => groups.length > 1 || group.id !== 'ungrouped').map(group =>
          <button type="button" key={group.id} aria-pressed={active?.id === group.id} onClick={() => chooseDepartment(group.id)}>{group.name}<small>{group.contacts.length}</small></button>)}
      </nav>
      <section className="org-roster" aria-label="교직원 명단">
        {tools.save && <RecipientViews view={tools.view} error={tools.error} onChange={view => { setGroupId('all'); tools.setView(view) }}/>}
        <header><h2>{tools.view === 'all' ? active?.name || '전체 교직원' : recipientViews[tools.view]} <small>{visible.length}명</small>{popup && status}</h2>
          <div className="org-list-actions">
            {grouped && sections.length > 1 && <button type="button" className="org-fold-all" onClick={() => setCollapsed(allFolded ? [] : sections.map(group => group.id))}>{allFolded ? '모두 펼치기' : '모두 접기'}</button>}
            <button type="button" className="org-text-button" disabled={!eligible.length} onClick={() => toggle(eligible)}>{allChecked ? '선택 해제' : filter ? '검색 결과 선택' : '전체 선택'}</button>
          </div></header>
        <div className="org-list" ref={list}>
          <WindowedRows kind="directory" items={rows} itemKey={rowKey} estimate={(row, index) => {
            if ('person' in row) return popup ? 36 : 42
            return index === 0 ? 34 : 40
          }}>
            {(row,index,measure) => {
              if ('person' in row) return <div className="recipient-line" ref={measure} data-index={index}>
                <ContactRow person={row.person} popup={popup} selected={checked.has(row.person.key)}
                  disabled={row.person.key === directory.currentUserKey} toggle={toggle}/>
                {tools.save && row.person.key !== directory.currentUserKey && <RecipientStar person={row.person}
                  favorite={tools.favorites.has(row.person.key)} save={tools.save}/>}
              </div>
              const {group,open} = row
              const selectedCount = group.members.filter(person => checked.has(person.key)).length
              return <h3 ref={measure} data-index={index} className={index ? 'org-section-heading' : undefined}>
                <button type="button" className="org-group-toggle" aria-expanded={open}
                  onClick={() => setCollapsed(current => current.includes(group.id) ? current.filter(id => id !== group.id) : [...current, group.id])}>
                  <WorkIcon name={open ? 'chevronDown' : 'chevronRight'} size={15}/>{group.name}
                  {selectedCount > 0
                    ? <span className="org-group-selected">{selectedCount}/{group.members.length}명 선택</span>
                    : <small>{group.members.length}명</small>}
                </button>
              </h3>
            }}
          </WindowedRows>
          {!sections.length && <p className="org-empty">{recipientEmptyText(tools.view, filter, directory.syncing)}</p>}
        </div>
      </section>
      <aside className="org-recipients" hidden={popup && !recipients.length && !unresolved.length} aria-label="선택한 받는 사람">
        <header><h2>{!popup && <WorkIcon name="people" size={16}/>}받는 사람 <small aria-live="polite">{recipients.length}명</small></h2>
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
            {!popup && !recipients.length && !unresolved.length && <div className="org-selection-hint">
              <WorkIcon name="people" size={24}/>
              <span>교직원 명단에서<br/>받는 사람을 선택하세요</span>
            </div>}
            {recipients.map(person => <button type="button" key={person.key} aria-label={person.name + ' 선택 해제'}
              title={popup ? undefined : [person.name, roleLabel(person)].filter(Boolean).join(' · ')}
              onClick={() => toggle([person.key])}>
              {popup ? person.name : <span>{person.name}<small>{roleLabel(person)}</small></span>}
              <WorkIcon name="close" size={12}/>
            </button>)}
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
                  const detail = [groups.filter(group => group.contacts.some(member => member.key === key)).map(group => group.name).join('·'), person.role, person.extension && '내선 ' + person.extension].filter(Boolean).join(' · ')
                  return <option key={key} value={key}>{person.name} · {detail || key}</option>
                })}</select>}
              </div>
            })}
          </div>
        </div>
        <button type="button" className="button primary org-write" disabled={disabled || !recipients.length || unresolved.length > 0} onClick={() => onMessage(recipients.map(person => person.key))}>
          <WorkIcon name={local && !popup ? 'chat' : 'edit'} size={15}/>{popup ? `${recipients.length}명에게 쓰기` : actionLabel}
        </button>
      </aside>
    </div>
  </div>
}
