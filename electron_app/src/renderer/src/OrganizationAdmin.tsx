import { useEffect, useMemo, useRef, useState } from 'react'
import type { OrganizationRoster, OrganizationUnit } from '../../shared/school'
import { recipientMatcher } from './message-recipients'
import { DepartmentPlan } from './DepartmentPlan'
import { applyDepartmentPlan } from './department-plan'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import './organization-admin.css'

type DraftUnit = OrganizationUnit & { original?: OrganizationUnit }
const drafts = (data: OrganizationRoster): DraftUnit[] => data.units.map(original => ({ ...original, original }))

type Kind = OrganizationUnit['kind']
type Dialog = 'plan' | 'transfer' | 'create' | 'rename' | 'delete' | 'reset' | 'review' | 'assign' | 'remove'
type Snapshot = { units: DraftUnit[]; index: number }
const unitTypes = ['department', 'group'] as const
const unitLabels = { department: '소속 부서', group: '겸임 그룹' }
const collator = new Intl.Collator('ko', { numeric: true })
function matchesQuery(query: string) {
  const terms = query.trim().split(/\s+/).map(recipientMatcher)
  return (value: string) => {
    const text = value.normalize('NFC').toLowerCase()
    return terms.every(test => test(text))
  }
}
const labels = { department: '부서', group: '그룹' }

function assignments(units: OrganizationUnit[]): Map<string, string> {
  const result = new Map<string, string>()
  for (const unit of units) if (unit.kind === 'department') for (const id of unit.userIds) result.set(id, unit.name)
  return result
}

type ReviewLine = { subject: string; detail: string }
function changesFor(data: OrganizationRoster, units: DraftUnit[]): ReviewLine[] {
  const result: ReviewLine[] = []
  const departments = assignments(units)
  const people = new Map(data.users.map(u => [u.id, u.name + ' (@' + u.username + ')']))
  const retained = new Set(units.map(unit => unit.original))
  for (const unit of data.units) {
    if (!retained.has(unit)) result.push({ subject: labels[unit.kind] + ' 삭제', detail: unit.name })
  }
  for (const unit of units) {
    const previous = unit.original
    if (previous && previous.name !== unit.name) result.push({ subject: labels[unit.kind] + ' 이름 변경', detail: previous.name + ' → ' + unit.name })
    if (!previous) result.push({ subject: labels[unit.kind] + ' 추가', detail: unit.name })
    const secondary = unit.kind === 'department'
    const before = new Set(secondary ? previous?.secondaryIds : previous?.userIds)
    const after = new Set(secondary ? unit.secondaryIds : unit.userIds)
    for (const id of after) if (!before.has(id)) result.push({ subject: people.get(id) ?? id, detail: unit.name + (secondary ? ' 겸임 추가' : ' 참여') })
    for (const id of before) if (!after.has(id)) result.push({ subject: people.get(id) ?? id, detail: unit.name + (secondary ? ' 겸임 해제' : ' 제외') })
  }
  for (const user of data.users) {
    const name = departments.get(user.id) || ''
    if (name !== user.department) result.push({ subject: people.get(user.id) ?? user.name, detail: (user.department || '미배정') + ' → ' + (name || '미배정') })
  }
  return result
}

function TransferDepartment({ source, units, users, limit, onClose, onApply }: {
  source: DraftUnit
  units: DraftUnit[]
  users: OrganizationRoster['users']
  limit: number
  onClose: () => void
  onApply: (destination: string, ids: Set<string>, merge: boolean) => void
}): React.JSX.Element {
  const options = units.filter(u => u !== source && u.kind === 'department').sort((a,b) => collator.compare(a.name,b.name))
  const [target, setTarget] = useState(options.length ? '' : 'new')
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(new Set<string>())
  const [merge, setMerge] = useState(false)
  const ids = new Set(source.userIds)
  const members = users.filter(user => ids.has(user.id)).sort((a,b) => collator.compare(a.name,b.name) || collator.compare(a.username,b.username))
  const match = matchesQuery(query)
  const visible = members.filter(user => match(user.name + ' ' + user.username))
  const allVisible = visible.length > 0 && visible.every(u => picked.has(u.id))
  const destination = target === 'new' ? name.trim() : target ? options[Number(target)].name : ''
  const error = target !== 'new' ? '' : units.length >= limit ? '부서와 그룹은 최대 ' + limit + '개까지 등록할 수 있습니다.'
    : units.some(u => u.name === destination) ? '이미 사용 중인 이름입니다.' : ''
  const ready = destination && !error && picked.size > 0
  function toggle(people: typeof users, include: boolean): void {
    const next = new Set(picked)
    for (const u of people) {
      if (include) next.add(u.id)
      else next.delete(u.id)
    }
    setPicked(next)
    setMerge(false)
  }
  return <Modal size="medium" title="부서 이동·통합" onClose={onClose}>
    <form className="org-dialog work-form org-transfer" onSubmit={e => {
      e.preventDefault()
      if (ready) onApply(destination, picked, merge)
    }}>
      <label>‘{source.name}’에서 이동할 부서
        <select value={target} onChange={e => { setTarget(e.target.value); setMerge(false) }} autoFocus>
          <option value="" disabled>부서 선택</option>
          {options.map((d,i) => <option key={d.name} value={i}>{d.name} · {d.userIds.length}명</option>)}
          <option value="new">＋ 새 부서로 이동</option>
        </select>
      </label>
      {target === 'new' && <label>새 부서 이름<input value={name} maxLength={60} required onChange={e => setName(e.target.value)}/></label>}
      {error && <div role="alert" className="work-form-error">{error}</div>}
      <input type="search" value={query} aria-label="이동할 교직원 검색" placeholder="이름·초성·아이디 검색"
        onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}/>
      <div className="org-transfer-tools">
        <b>선택 {picked.size} / {members.length}명</b>
        <button type="button" disabled={!visible.length} onClick={() => toggle(visible,!allVisible)}>
          {query.trim() ? '검색 결과 ' + visible.length + '명 ' : '전체 '}{allVisible ? '해제' : '선택'}
        </button>
      </div>
      <ul>{visible.map(u => <li key={u.id}><label>
        <input type="checkbox" checked={picked.has(u.id)} onChange={e => toggle([u],e.target.checked)}/>
        <b>{u.name}</b> @{u.username}{!u.active && ' · 사용 중지'}
      </label></li>)}
      {!visible.length && <li>검색 결과가 없습니다.</li>}</ul>
      {picked.size === members.length && target && target !== 'new' ?
        <label className="work-check"><input type="checkbox" checked={merge} onChange={e => setMerge(e.target.checked)}/>
          ‘{source.name}’ 통합 후 삭제{source.secondaryIds?.length ? ' · 겸임 '+source.secondaryIds.length+'명도 함께 이전' : ''}
        </label> : <small>이동 후 ‘{source.name}’에 주 소속 {members.length - picked.size}명이 남습니다. 겸임은 유지됩니다.</small>}
      <footer>
        <button type="button" className="button secondary" onClick={onClose}>취소</button>
        <button className="button primary" disabled={!ready}>{merge ? '부서 통합' : picked.size + '명 이동'}</button>
      </footer>
    </form>
  </Modal>
}

interface Props {
  refreshButton: React.ReactNode
  active: boolean
  online: boolean
  onBusy: (value: boolean) => void
  onDirty: (value: boolean) => void
  onSaved: () => Promise<void>
}

export function OrganizationAdmin({ refreshButton, active, online, onBusy, onDirty, onSaved }: Props): React.JSX.Element {
  const [data, setData] = useState<OrganizationRoster>()
  const [units, setUnits] = useState<DraftUnit[]>([])
  const [index, setIndex] = useState(0)
  const [secondaryMode, setSecondaryMode] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [unitQuery, setUnitQuery] = useState('')
  const [reviewQuery, setReviewQuery] = useState('')
  const [past, setPast] = useState<Snapshot[]>([])
  const [future, setFuture] = useState<Snapshot[]>([])
  const activeName = useRef<string | undefined>(undefined)
  activeName.current = units[index]?.name
  const unitList = useRef<HTMLDivElement>(null)
  const [dialog, setDialog] = useState<Dialog>()
  const [kind, setKind] = useState<Kind>('department')
  const [name, setName] = useState('')
  const [multiple, setMultiple] = useState(false)
  const [batchNames, setBatchNames] = useState<string>()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const changes = useMemo(() => data ? changesFor(data, units) : [], [data, units])
  const dirty = changes.length > 0
  const editing = !!dialog || dirty || saving
  const editingRef = useRef(editing)
  editingRef.current = editing
  useEffect(() => {
    onDirty(editing)
    return () => onDirty(false)
  }, [editing, onDirty])
  useEffect(() => {
    if (!active || !online || editingRef.current) return
    let cancelled = false
    void window.coolcalendar.school.request<OrganizationRoster>('admin-organization').then(result => {
      if (cancelled || editingRef.current) return
      setData(result)
      setUnits(drafts(result))
      setIndex(Math.max(0, result.units.findIndex(item => item.name === activeName.current)))
      setPast([]); setFuture([])
      setError('')
    }).catch(reason => { if (!cancelled) setError(schoolError(reason)) })
    return () => { cancelled = true }
  }, [active, online])

  useEffect(() => {
    const list = unitList.current
    const button = list?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (!list || !button) return
    const rect = button.getBoundingClientRect(), bounds = list.getBoundingClientRect()
    if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom
  }, [index, unitQuery, units[index]?.name, active])
  if (!data) return <><header className="school-control-heading"><h3>조직도 관리</h3>{refreshButton}</header><p className={error ? 'school-control-error' : 'school-control-caption'}>{error || (online ? '조직도를 불러오는 중…' : '서버 연결을 기다리고 있습니다.')}</p></>

  const unit = units[index]
  const secondary = unit?.kind === 'department' && data.supportsSecondary && secondaryMode
  const selected = new Set(secondary ? unit.secondaryIds : unit?.userIds)
  const previous = new Set(secondary ? unit.original?.secondaryIds : unit?.original?.userIds)
  const departments = assignments(units)
  const matchPerson = matchesQuery(query)
  const matchUnit = matchesQuery(unitQuery)
  const visibleUnits = units.map((item, i) => ({ item, i })).filter(({ item }) => matchUnit(item.name))
  const sourceDepartments = units.filter(item => item.kind === 'department').sort((a,b) => collator.compare(a.name,b.name))
  const rows = data.users.filter(user => {
    if (secondary && departments.get(user.id) === unit.name) return false
    if (filter === 'members' && !selected.has(user.id)) return false
    if (filter === 'changed' && selected.has(user.id) === previous.has(user.id)) return false
    if (filter === 'inactive' && user.active) return false
    if (!user.active && !['members','changed','inactive'].includes(filter)) return false
    if (filter === 'unassigned' && departments.has(user.id)) return false
    if (filter.startsWith('dept:') && departments.get(user.id) !== filter.slice(5)) return false
    return matchPerson([user.name, user.username, departments.get(user.id) || '미배정'].join(' '))
  }).sort((a,b) => Number(previous.has(b.id)) - Number(previous.has(a.id)) ||
    collator.compare(a.name,b.name) || collator.compare(a.username,b.username))
  const additions = rows.filter(user => !selected.has(user.id))
  const removals = rows.filter(user => selected.has(user.id))
  const affected = dialog === 'remove' ? removals : additions
  const reviewLines = dialog === 'review' ? changes : dialog === 'assign' || dialog === 'remove' ? affected.map(person => ({
    subject: person.name + ' (@' + person.username + ')',
    detail: (departments.get(person.id) || '미배정') + ' → ' + (dialog === 'remove' ? '미배정' : unit?.name)
  })) : []
  const matchReview = matchesQuery(reviewQuery)
  const reviewed = reviewQuery ? reviewLines.filter(line => matchReview(line.subject + ' ' + line.detail)) : reviewLines
  const clean = name.trim()
  const limit = Math.max(500, data.units.length)
  const batch = dialog === 'create' && multiple
  const names = batch ? (batchNames ?? '').split(/\r?\n/).map(v => v.trim()).filter(Boolean) : clean ? [clean] : []
  function validateNames(): string {
    if (!names.length) return '이름을 입력해 주세요.'
    if (dialog === 'create' && units.length + names.length > limit) return '부서와 그룹은 최대 ' + limit + '개까지 등록할 수 있습니다.'
    const used = new Set(units.filter((_,i) => dialog !== 'rename' || i !== index).map(u => u.name))
    for (const value of names) {
      if (value.length > 60) return '각 이름을 60자 이내로 입력해 주세요.'
      if (used.has(value)) return '‘' + value + '’ 이름이 중복됩니다.'
      if (kind === 'group' && data?.linkedNames.includes(value)) return '‘' + value + '’은 쿨메신저 연동 그룹 이름입니다.'
      used.add(value)
    }
    return ''
  }
  const nameError = validateNames()
  const newlyMissing = data.users.filter(u => u.active && u.department && !departments.has(u.id)).length
  const unassigned = data.users.filter(u => u.active && !departments.has(u.id)).length
  function clearFilters(): void {
    setBulkOpen(false); setQuery(''); setFilter('all')
  }
  function choose(i: number): void {
    setIndex(i); setSecondaryMode(false); clearFilters(); setUnitQuery('')
  }
  function present(next: Dialog): void {
    setReviewQuery(''); setDialog(next)
  }
  function restore(snapshot: Snapshot): void {
    setUnits(snapshot.units); choose(snapshot.index)
    setDialog(undefined); setNotice(''); setError('')
  }
  function step(undo: boolean): void {
    const from = undo ? past : future
    const snapshot = from.at(-1)
    if (!snapshot || saving) return
    const current = { units, index }
    if (undo) { setPast(from.slice(0,-1)); setFuture(items => [...items,current]) }
    else { setFuture(from.slice(0,-1)); setPast(items => [...items,current]) }
    restore(snapshot)
  }
  function edit(next: DraftUnit[]): void {
    setBulkOpen(false)
    setPast(items => [...items.slice(-49), { units, index }])
    setFuture([])
    // A move, bulk assignment or spreadsheet can promote a secondary member.
    setUnits(next.map(item => {
      if (!item.secondaryIds?.length) return item
      const primary = new Set(item.userIds)
      return { ...item, secondaryIds: item.secondaryIds.filter(id => !primary.has(id)) }
    }))
    setNotice(''); setError(''); setDialog(undefined)
  }
  function bulk(include: boolean): void {
    const people = include ? additions : removals
    if (!secondary && unit.kind === 'department' && people.length > 1) present(include ? 'assign' : 'remove')
    else updateMembers(people.map(person => person.id), include)
  }
  function updateMembers(ids: string[], include: boolean): void {
    const affected = new Set(ids)
    if (secondary) {
      const secondaryIds = include ? [...selected, ...ids] : [...selected].filter(id => !affected.has(id))
      edit(units.map((u,i) => i === index ? { ...u, secondaryIds } : u))
      return
    }
    edit(units.map((u, i) => {
      if (i === index && include) return { ...u, userIds: [...new Set([...u.userIds, ...ids])] }
      if ((i === index || (include && unit.kind === 'department' && u.kind === 'department')) &&
          u.userIds.some(id => affected.has(id))) {
        return { ...u, userIds: u.userIds.filter(id => !affected.has(id)) }
      }
      return u
    }))
  }
  function applyName(): void {
    if (nameError) return
    if (dialog === 'rename') {
      if (filter === 'dept:' + unit.name) setFilter('dept:' + clean)
      setUnitQuery('')
      edit(units.map((u,i) => i === index ? { ...u, name: clean } : u))
    }
    else {
      choose(units.length)
      edit([...units, ...names.map(value => ({ kind, name: value, userIds: [] }))])
    }
  }
  function transfer(destination: string, ids: Set<string>, merge: boolean): void {
    const next = units.filter(u => !merge || u !== unit).map(u => {
      if (u === unit) return { ...u, userIds: u.userIds.filter(id => !ids.has(id)) }
      if (u.name === destination) return {
        ...u, userIds: [...u.userIds, ...ids],
        ...(merge && unit.secondaryIds?.length && { secondaryIds: [...new Set([...(u.secondaryIds ?? []), ...unit.secondaryIds])] })
      }
      return u
    })
    if (!next.some(u => u.name === destination)) next.push({ kind: 'department', name: destination, userIds: [...ids] })
    choose(next.findIndex(u => u.name === destination))
    edit(next)
  }
  async function save(): Promise<void> {
    if (!data || saving || !dirty || !online) return
    setSaving(true); onBusy(true); setNotice(''); setError('')
    try {
      const result = await window.coolcalendar.school.request<OrganizationRoster>('save-organization', {
        version: data.version, units: units.map(({ kind, name, userIds, secondaryIds, original }) => ({
          kind, name, userIds, previousName: original?.name,
          ...(data.supportsSecondary && kind === 'department' && { secondaryIds: secondaryIds ?? [] })
        }))
      })
      setData(result); setUnits(drafts(result)); setPast([]); setFuture([]); clearFilters(); setUnitQuery('')
      setIndex(Math.max(0, result.units.findIndex(u => u.name === unit?.name)))
      setNotice('조직도를 저장했습니다.')
      try { await onSaved() } catch (reason) { setError('저장 후 화면을 갱신하지 못했습니다. ' + schoolError(reason)) }
    } catch (reason) { setError(schoolError(reason)) }
    finally { setDialog(undefined); setSaving(false); onBusy(false) }
  }

  return <div className="org-admin">
    <header className="org-summary">
      <h3>조직도 관리</h3>
      <span>교직원 <b>{data.users.filter(u => u.active).length}명</b></span>
      <button className="org-unassigned" disabled={!unit || saving} aria-pressed={filter === 'unassigned'}
        onClick={() => { setBulkOpen(false); setQuery(''); setFilter(filter === 'unassigned' ? 'all' : 'unassigned') }}>
        미배정 <b>{unassigned}명</b>
      </button>
      {refreshButton}
      <button className="button secondary org-plan-open" disabled={saving || !sourceDepartments.length}
        title={sourceDepartments.length ? '교직원별 부서 배정과 인원 현황' : '부서를 먼저 추가해 주세요.'} onClick={() => present('plan')}>
        <WorkIcon name="table" size={15}/>부서 배정표
      </button>
      <button type="button" className="button primary" disabled={saving}
        onClick={() => { setKind('department'); setName(''); setBatchNames(undefined); setMultiple(false); present('create') }}>
        <WorkIcon name="plus" size={15}/>부서·그룹 추가
      </button>
    </header>
    <div className="org-admin-layout">
      <nav aria-label="부서와 그룹" className="org-units">
        <label className="org-find-unit"><WorkIcon name="search" size={15}/>
          <input type="search" aria-label="부서·그룹 검색" placeholder="부서·그룹 검색" value={unitQuery} onChange={e => setUnitQuery(e.target.value)}/>
        </label>
        <div ref={unitList} className="org-unit-list">
          {unitTypes.map(type => {
            const items = visibleUnits.filter(({ item }) => item.kind === type)
            if (!items.length && unitQuery) return null
            return <section key={type}>
              <h4>{unitLabels[type]} <span>{items.length}</span></h4>
              {!items.length && <small>등록된 {labels[type]} 없음</small>}
              {items.map(({item, i}) => <button key={i} type="button" aria-pressed={index === i}
                disabled={saving} onClick={() => choose(i)}>
                <WorkIcon name={type === 'department' ? 'folder' : 'people'} size={16}/><span>{item.name}</span><b>{item.userIds.length + (item.secondaryIds?.length ?? 0)}</b>
              </button>)}
            </section>
          })}
          {unitQuery && !visibleUnits.length && <p>검색 결과가 없습니다.</p>}
        </div>
      </nav>
      {unit ? <section className="org-members">
        <div className="org-title">
          <h4>{unit.name} <small>{unit.userIds.length + (unit.secondaryIds?.length ?? 0)}명</small></h4>
          <select className="org-unit-picker" aria-label="편집할 부서·그룹" value={index} disabled={saving} onChange={e => choose(Number(e.target.value))}>
            {unitTypes.map(type => <optgroup key={type} label={unitLabels[type]}>
              {units.map((item,i) => item.kind === type && <option key={i} value={i}>{item.name} · {item.userIds.length + (item.secondaryIds?.length ?? 0)}명</option>)}
            </optgroup>)}
          </select>
          {unit.kind === 'department' && !secondary && <button type="button" className="org-transfer-open" disabled={saving || !selected.size}
            title={selected.size ? '구성원 이동 및 부서 통합' : '이동할 구성원이 없습니다.'} onClick={() => present('transfer')}>이동·통합</button>}
          <button type="button" className="button secondary" disabled={saving} aria-label="이름 변경" title="이름 변경" onClick={() => { setKind(unit.kind); setName(unit.name); present('rename') }}><WorkIcon name="edit" size={16}/></button>
          <button type="button" className="button secondary" disabled={saving} aria-label="삭제" title="삭제" onClick={() => present('delete')}><WorkIcon name="trash" size={16}/></button>
        </div>
        {unit.kind === 'department' && data.supportsSecondary && <div className="org-assignment-mode" role="group" aria-label="부서 배정 방식">
          <button type="button" aria-pressed={!secondary} disabled={saving} onClick={() => { setSecondaryMode(false); clearFilters() }}>주 소속 {unit.userIds.length}</button>
          <button type="button" aria-pressed={!!secondary} disabled={saving} onClick={() => { setSecondaryMode(true); clearFilters() }}>겸임 {unit.secondaryIds?.length ?? 0}</button>
        </div>}
        <p>{secondary ? '다른 부서의 교직원을 선택하세요. 주 소속을 유지하고 이 부서의 조직도와 캘린더에 함께 참여합니다.'
          : unit.kind === 'department' ? '선택하면 주 소속과 부서 캘린더가 바뀝니다. 해제하면 미배정됩니다.' : '주 소속을 유지하고 이 그룹의 캘린더에 참여합니다.'}</p>
        <div className="org-admin-search">
          <label className="org-find-person"><WorkIcon name="search" size={16}/>
            <input type="search" aria-label="조직도 교직원 검색" placeholder="이름·초성·아이디·부서 검색" value={query} onChange={e => { setBulkOpen(false); setQuery(e.target.value) }}/>
          </label>
          <select aria-label="구성원 필터" value={filter} onChange={e => { setBulkOpen(false); setFilter(e.target.value) }}>
            <option value="all">사용 중인 계정</option><option value="members">소속 구성원</option>
            <option value="changed">추가·제외한 사람</option>
            <option value="unassigned">부서 미배정</option><option value="inactive">사용 중지 계정</option>
            <optgroup label="현재 소속 부서">{sourceDepartments.map(d => <option key={d.name} value={'dept:' + d.name}>{d.name}</option>)}</optgroup>
          </select>
        </div>
        <div className="org-bulk" data-open={bulkOpen}>
          {bulkOpen ? <>
            <strong>조회 {rows.length}명</strong>
            <button disabled={saving || !additions.length} onClick={() => bulk(true)}>
              {unit.kind === 'department' ? '부서 이동' : '그룹에 추가'} {additions.length}명
            </button>
            <button disabled={saving || !removals.length} onClick={() => bulk(false)}>
              {unit.kind === 'department' ? '배정 해제' : '그룹 제외'} {removals.length}명
            </button>
            <button aria-label="일괄 편집 닫기" onClick={() => setBulkOpen(false)}><WorkIcon name="close" size={16}/></button>
          </> : <>
            <strong>{query || filter !== 'all' ? '검색 결과' : '교직원'} {rows.length}명</strong>
            {(query || filter !== 'all') && <button className="org-clear" onClick={clearFilters}>초기화</button>}
            <button className="org-only" aria-pressed={filter === 'members'} onClick={() => setFilter(filter === 'members' ? 'all' : 'members')}>
              {filter === 'members' ? '전체 보기' : '소속만 보기'}
            </button>
            {!secondary && <button className="org-bulk-toggle" disabled={saving || !rows.length} onClick={() => setBulkOpen(true)}>일괄 편집</button>}
          </>}
        </div>
        <div className="org-people" key={JSON.stringify([index, filter, query])}>
          {rows.map(u => {
            const next = departments.get(u.id) || ''
            const member = selected.has(u.id)
            return <label key={u.id} data-member={member}>
              <input type="checkbox" checked={member} disabled={saving} aria-label={u.name + ' @' + u.username}
                onChange={e => updateMembers([u.id], e.target.checked)}/>
              <span className="org-identity"><b>{u.name}</b><small>@{u.username}{!u.active && ' · 사용 중지'}</small></span>
              {unit.kind === 'department' && !secondary && unit.secondaryIds?.includes(u.id) && <em>겸임 중</em>}
              {(secondary || unit.kind === 'group') && member !== previous.has(u.id) && <em>{member ? '추가' : '제외'}</em>}
              <span data-moved={next !== u.department}>{next !== u.department && (u.department || '미배정') + ' → '}{next || '미배정'}</span>
            </label>
          })}
          {!rows.length && <div className="school-control-empty">{!query && filter === 'unassigned' ? '사용 중인 모든 교직원이 부서에 배정되었습니다.' : '조건에 맞는 교직원이 없습니다.'}</div>}
        </div>
      </section> : <div className="school-control-empty">부서나 그룹을 추가해 교직원을 배정하세요.</div>}
    </div>

    {error && <div role="alert" className="school-control-error">{error}</div>}
    <footer className="school-control-form-footer">
      <div className="org-history">
        <button type="button" aria-label="실행 취소" title="실행 취소" disabled={saving || !past.length} onClick={() => step(true)}><WorkIcon name="undo" size={16}/></button>
        <button type="button" aria-label="다시 실행" title="다시 실행" disabled={saving || !future.length} onClick={() => step(false)}><WorkIcon name="redo" size={16}/></button>
      </div>
      <span role="status">{saving ? '저장 중…' : dirty ? '변경 ' + changes.length + '건' : notice || '변경 사항 없음'}</span>
      <button type="button" className="button secondary" disabled={saving || !dirty} onClick={() => setDialog('reset')}>변경 취소</button>
      <button type="button" className="button primary" disabled={saving || !online || !dirty} onClick={() => present('review')}>조직도 저장</button>
    </footer>
    {active && dialog === 'plan' && <DepartmentPlan users={data.users} departments={sourceDepartments.map(d => d.name)} initial={departments}
      onClose={() => setDialog(undefined)} onApply={updates => {
        edit(applyDepartmentPlan(units, updates))
        clearFilters()
      }}/>}
    {active && dialog === 'transfer' && <TransferDepartment source={unit} units={units} users={data.users} limit={limit}
      onClose={() => setDialog(undefined)} onApply={transfer}/>}
    {active && dialog && dialog !== 'plan' && dialog !== 'transfer' && <Modal size={dialog === 'review' || dialog === 'assign' || dialog === 'remove' ? 'medium' : 'small'} title={({
      create: '부서·그룹 추가', rename: '이름 변경', delete: '삭제할까요?', reset: '변경을 취소할까요?', review: '조직도 변경 확인', assign: '부서 일괄 이동', remove: '부서 배정 해제'
    })[dialog]} onClose={() => { if (!saving) setDialog(undefined) }}>
      <form className="org-dialog work-form" data-action={dialog} onSubmit={event => {
        event.preventDefault()
        if (dialog === 'create' || dialog === 'rename') applyName()
        if (dialog === 'delete') { choose(Math.max(0, Math.min(index, units.length - 2))); edit(units.filter((_, i) => i !== index)) }
        if (dialog === 'assign' || dialog === 'remove') updateMembers(affected.map(person => person.id), dialog === 'assign')
        if (dialog === 'reset') { restore({ units: drafts(data), index: 0 }); setPast([]); setFuture([]) }
        if (dialog === 'review') void save()
      }}>
        {(dialog === 'create' || dialog === 'rename') && <>
          {dialog === 'create' && <label>종류<select value={kind} onChange={e => setKind(e.target.value as Kind)}>
            <option value="department">소속 부서 · 한 명당 한 곳</option>
            <option value="group">겸임 그룹 · 중복 참여 가능</option>
          </select></label>}
          {batch ?
            <label>{labels[kind]} 이름 · 한 줄에 하나씩 입력하거나 붙여넣으세요
              <textarea rows={5} value={batchNames ?? ''} autoFocus required onChange={e => setBatchNames(e.target.value)}/>
            </label> :
          <label>{labels[kind]} 이름<input value={name} autoFocus maxLength={60} required placeholder={kind === 'department' ? '예시  교육연구부' : '예시  안전위원회'} onChange={e => setName(e.target.value)}/></label>}
          {dialog === 'create' && <label className="work-check"><input type="checkbox" checked={multiple}
            onChange={e => {
              if (e.target.checked && batchNames === undefined) setBatchNames(name)
              setMultiple(e.target.checked)
            }}/>여러 개 한 번에 추가</label>}
          {(batch ? batchNames : name) && nameError && <div className="work-form-error" role="alert">{nameError}</div>}
        </>}
        {dialog === 'delete' && <p>‘{unit.name}’ {labels[unit.kind]}를 삭제합니다. {unit.kind === 'department'
          ? '소속 교직원 ' + unit.userIds.length + '명은 미배정이 됩니다.' + (unit.secondaryIds?.length ? ' 겸임 ' + unit.secondaryIds.length + '명도 이 부서에서 제외됩니다.' : '') : '교직원의 소속 부서는 유지됩니다.'} 계정과 대화는 유지됩니다.</p>}
        {dialog === 'reset' && <p>저장하지 않은 부서와 그룹 변경 사항을 모두 되돌립니다.</p>}
        {(dialog === 'review' || dialog === 'assign' || dialog === 'remove') && <>
          <p>{dialog === 'review' ? '변경 ' + changes.length + '건을 학교 조직도와 쪽지 수신자 목록에 반영합니다.' :
            dialog === 'assign' ? affected.length + '명을 ‘' + unit.name + '’ 부서로 이동합니다. 기존 소속 부서에서 제외됩니다.' :
            '‘' + unit.name + '’ 소속 ' + affected.length + '명을 미배정으로 변경합니다.'}</p>
          {dialog === 'review' && newlyMissing > 0 && <strong className="org-missing-warning" role="status">
            이번 변경으로 교직원 {newlyMissing}명이 미배정됩니다. 저장 후 미배정은 총 {unassigned}명입니다.
          </strong>}
          {reviewLines.length > 6 && <label>내역 검색 · {reviewed.length}/{reviewLines.length}건{reviewQuery && ' (전체에 적용)'}
            <input type="search" placeholder="이름·아이디·부서·그룹 검색" value={reviewQuery}
              onChange={e => setReviewQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}/>
          </label>}
          <ul>{reviewed.map((change,i) => <li key={i}><b>{change.subject}</b><span>{change.detail}</span></li>)}
            {!reviewed.length && <li>검색 결과가 없습니다.</li>}
          </ul>
          {dialog === 'review' && <small>빈 부서와 사용 중지 계정은 교직원에게 표시되지 않습니다.</small>}
        </>}
        <footer>
          <button type="button" className="button secondary" disabled={saving} onClick={() => setDialog(undefined)}>취소</button>
          <button className="button primary" disabled={saving || (dialog === 'rename' && clean === unit?.name) || (dialog === 'review' && !online) || ((dialog === 'create' || dialog === 'rename') && !!nameError)}>
            {saving ? '저장 중…' : ({create:multiple ? names.length + '개 추가' : '추가', rename:'변경', delete:'삭제', reset:'되돌리기', review:'전체 ' + changes.length + '건 저장', assign:'전체 ' + affected.length + '명 이동', remove:'전체 ' + affected.length + '명 해제'})[dialog]}
          </button>
        </footer>
      </form>
    </Modal>}
  </div>
}
