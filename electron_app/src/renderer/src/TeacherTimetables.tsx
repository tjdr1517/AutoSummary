import { useEffect, useRef, useState } from 'react'
import type { SchoolUser, TimetableLeg, TimetableWeek, TeacherTimetable, TimetableRoster, TimetableChoice, TimetableChoices } from '../../shared/school'
import { suggestTimetableAccounts } from '../../shared/timetable-matching'
import { schoolError } from './school-hooks'
import { confirmAction } from './confirmation'
import { Modal } from './components'
import { WorkIcon } from './work-icons'
import { schoolDays as days, periods, timetableStatus, schoolDate, schoolWeekDates, schoolWeekLabel, shiftDate } from './timetable-clock'
import { lessonColors, type WidgetDesign } from './home-layout'
import './teacher-timetables.css'

interface WeekGridProps {
  slots: string[]
  dates?: string[]
  annotations?: (TimetableLeg | null)[]
  today?: string
  currentSlot?: number | null
  onEdit?: (index: number, value: string) => void
  disabled?: boolean
  showPeriodTimes?: boolean
  colors?: Map<string, string>
}
function WeekGrid({ slots, dates, annotations, today = timetableStatus(Date.now()).today, currentSlot, onEdit, disabled, showPeriodTimes, colors }: WeekGridProps): React.JSX.Element {
  return <div className="tt-scroll"><table className="tt-week" aria-label="월요일부터 금요일까지의 주간 시간표">
    <thead><tr><th scope="col">교시</th>{days.map((day, index) =>
      <th scope="col" key={day} className={day === today ? 'tt-today' : ''} aria-current={day === today ? 'date' : undefined}>
        {day}{dates && <small className="tt-date">{dates[index].slice(5).replace('-', '.')}</small>}
        {day === today && <small className="tt-today-label">오늘</small>}
      </th>)}</tr></thead>
    <tbody>{periods.map(([start],period) => <tr key={period}><th scope="row">{period+1}<small>교시</small>{showPeriodTimes && <time>{start}</time>}</th>{days.map((day,d) => {
      const index = d * 7 + period
      const annotation = annotations?.[index]
      const value = slots[index] || annotation?.before || '', [subject,...detail] = value.split('\n')
      if (onEdit) return <td key={day}><textarea aria-label={`${day}요일 ${period + 1}교시`}
        value={value} rows={2} maxLength={200} disabled={disabled} onChange={event => onEdit(index, event.target.value)}/></td>
      const color = colors?.get(subject.trim())
      return <td key={day} data-subject={color ? subject.trim() : undefined} style={color ? { '--lesson': color } as React.CSSProperties : undefined}
        aria-current={index === currentSlot ? 'time' : undefined} className={[day === today ? 'tt-today' : '', annotation ? 'tt-adjusted' : '', annotation && !annotation.after ? 'tt-removed' : ''].join(' ')}>{annotation && <em>{annotation.label}</em>}{value ? <><b>{subject}</b>{detail.length > 0 && <small className="tt-detail">{detail.join('\n')}</small>}</> : <span className="tt-free" aria-label="공강">·</span>}{annotation?.peer && <small>{annotation.peer}</small>}</td>
    })}</tr>)}</tbody></table></div>
}

export function TimetableSettings({ name, enabled, onLinked, onClose }: {
  name: string; enabled: boolean; onLinked: () => Promise<void>; onClose: () => void
}): React.JSX.Element {
  const [choices, setChoices] = useState<TimetableChoices | null>(null)
  const [search, setSearch] = useState(''), [error, setError] = useState('')
  const [reload, setReload] = useState(0), [saving, setSaving] = useState(false)
  const submitting = useRef(false)
  useEffect(() => {
    let active = true
    window.coolcalendar.school.request<TimetableChoices>('timetable-choices')
      .then(result => { if (active) setChoices(result) })
      .catch(reason => { if (active) setError(schoolError(reason)) })
    return () => { active = false }
  }, [reload])
  async function select(row: TimetableChoice): Promise<void> {
    if (!choices || !enabled || submitting.current) return
    submitting.current = true
    setSaving(true); setError('')
    try {
      await window.coolcalendar.school.request('select-timetable', {
        number: row.number, name: row.name, previousNumber: choices.current?.number ?? null
      })
      await onLinked()
    } catch (reason) {
      setError(schoolError(reason)); setChoices(null); setReload(n => n + 1)
    } finally { submitting.current = false; setSaving(false) }
  }
  const query = search.trim()
  const matches = choices?.rows.filter(row => query
    ? row.name.includes(query) || String(row.number) === query
    : !choices.current && row.name.trim() === name.trim()) ?? []
  const results = matches.slice(0, 5)
  return <Modal title="내 시간표 설정" size="small" onClose={() => { if (!submitting.current) onClose() }}>
    <div className="tt-picker">
    {choices?.current && <p>현재 시간표 <b>{choices.current.name} · {choices.current.number}번</b><br/>다른 시간표를 연결하면 이 연결이 해제됩니다.</p>}
    <label>교사 이름 또는 엑셀 번호<input type="search" placeholder="이름이나 번호 입력" value={search} onChange={e => setSearch(e.target.value)} autoFocus/></label>
    {error && <p role="alert">{error} <button className="button secondary small" onClick={() => { setError(''); setChoices(null); setReload(n => n + 1) }}>새로고침</button></p>}
    {!choices ? !error && <p role="status">시간표를 불러오는 중…</p> : results.length ? <>
      {!query && <p>내 이름과 일치하는 시간표</p>}
      <ul aria-label="연결할 수 있는 시간표">{results.map(row =>
      <li key={row.number}><button disabled={!enabled || saving} onClick={() => void select(row)} aria-label={`${row.name} ${row.number}번 시간표 연결`}>
        <span><b>{row.name}</b><small>{row.number}번</small></span><span>연결</span>
      </button></li>)}</ul>
      {matches.length > results.length && <p role="status">검색 결과 {matches.length}개 중 5개를 표시합니다. 이름을 더 입력하거나 번호로 찾으세요.</p>}
    </> : !choices.rows.length ? <p role="status">현재 연결할 수 있는 시간표가 없습니다.</p>
      : query ? <p role="status">일치하는 미연결 시간표가 없습니다.</p> : null}
  </div></Modal>
}

export interface HomeTimetableProps {
  slots?: string[] | null
  online?: boolean
  changesEnabled?: boolean
  design?: WidgetDesign
  title?: string
}

function tableColors(design: WidgetDesign | undefined, slots: string[], current: string[] = []) {
  return design?.cells === 'blocks' || design?.cells === 'stripe'
    ? lessonColors([...slots, ...current], design.subjects) : undefined
}

export function TimetableSample({ design, title }: Pick<HomeTimetableProps, 'design' | 'title'>) {
  const slots = [
    '국어', '', '문학', '', '독서', '', '', '화법', '독서', '', '국어', '', '문학', '',
    '문학', '국어', '', '독서', '', '', '화법', '', '화법', '국어', '', '문학', '', '',
    '독서', '', '화법', '문학', '', '국어', ''
  ].map((name, index) => name && name + '\n' + (Math.floor(index / 7) + 1) + '반')
  return <section className="hub-card tt-home home-tt-example">
    {title && <h2 className="home-tt-title">{title}</h2>}
    <p>예시 시간표 · 연결 후 내 수업으로 표시됩니다</p>
    <WeekGrid showPeriodTimes slots={slots} colors={tableColors(design, slots)} today="수" currentSlot={15}/>
  </section>
}

export function HomeTimetable({ slots, online = true, ...options }: HomeTimetableProps): React.JSX.Element | null {
  return slots ? <LinkedTimetable slots={slots} online={online} {...options}/> : null
}

function LinkedTimetable({ slots, changesEnabled, online, design, title }: HomeTimetableProps & { online: boolean; slots: string[] }): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  const [offset, setOffset] = useState(0)
  const navigate = changesEnabled && !design?.hideWeekNav
  const weekOffset = navigate ? offset : 0
  const previous = useRef<HTMLButtonElement>(null)
  const [result, setResult] = useState<{ date: string; week: TimetableWeek | null; error: string }>()
  const date = shiftDate(schoolDate(), weekOffset * 7)
  const response = changesEnabled && result?.date === date ? result : undefined
  const week = response?.week
  const error = response?.error
  const loading = online && changesEnabled && !response
  useEffect(() => {
    if (!changesEnabled) return
    let live = true
    async function refresh(): Promise<void> {
      try {
        const week = await window.coolcalendar.school.request<TimetableWeek | null>('timetable-week', { date, offline: !online })
        if (live) setResult({ date, week, error: '' })
      } catch (e) {
        if (live) setResult(last => ({ date, week: last?.date === date ? last.week : null, error: schoolError(e) }))
      }
    }
    void refresh()
    const timer = online ? window.setInterval(() => void refresh(), 30000) : undefined
    return () => { live = false; window.clearInterval(timer) }
  }, [changesEnabled, date, online])
  useEffect(() => {
    let timer: number
    function sync(): void {
      window.clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      timer = window.setTimeout(sync, 60_000 - time % 60_000)
    }
    sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  const displaySlots = week?.slots ?? slots
  const status = timetableStatus(now, displaySlots)
  const current = weekOffset === 0
  const dates = week?.dates ?? (changesEnabled ? schoolWeekDates(date) : undefined)
  const description = current && !loading ? [status.label, status.detail].filter(Boolean).join(' · ') : undefined
  return <section className="hub-card tt-home" aria-label="내 시간표" aria-description={description}>
    {navigate && <nav className="tt-home-weeks" aria-label="시간표 주 이동">
      <button ref={previous} aria-label="이전 주" title="이전 주" onClick={() => setOffset(value => value - 1)}>
        <WorkIcon name="chevronLeft" size={18}/>
      </button>
      <button aria-label="다음 주" title="다음 주" onClick={() => setOffset(value => value + 1)}>
        <WorkIcon name="chevronRight" size={18}/>
      </button>
    </nav>}
    {(title || !current) && <div className="tt-home-heading">
      {title && <h2 className="home-tt-title">{title}</h2>}
      {!current && dates && <div className="tt-other-week">
        <span aria-live="polite" aria-atomic="true">{schoolWeekLabel(dates)}</span>
        <button className="tt-week-reset" onClick={event => {
          if (!event.detail) previous.current?.focus({ preventScroll: true })
          setOffset(0)
        }}><WorkIcon name="restore" size={14}/>이번 주로</button>
      </div>}
    </div>}
    {error && <p role="alert">{error}</p>}
    <div className="tt-home-grid" aria-busy={!!loading}>
      {loading && <p role="status">시간표를 불러오는 중…</p>}
      <WeekGrid showPeriodTimes colors={tableColors(design, slots, displaySlots)} slots={displaySlots}
        dates={dates} annotations={week?.annotations} today={current ? status.today : ''}
        currentSlot={current ? status.currentSlot : null}/>
    </div>
  </section>
}

interface ImportProps {
  users: SchoolUser[]; busy: boolean; onDirty: (dirty: boolean) => void
  onSave: (roster: TimetableRoster) => Promise<boolean>
}
export function TimetableManager({ users, busy, onDirty, onSave }: ImportProps): React.JSX.Element {
  const [saved,setSaved] = useState<TimetableRoster | null>(null), [draft,setDraft] = useState<TimetableRoster | null>(null)
  const [error,setError] = useState(''), [reading,setReading] = useState(false), [query,setQuery] = useState(''), [unlinked,setUnlinked] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false), [reviewPage, setReviewPage] = useState(0)
  const [reviewQuery, setReviewQuery] = useState('')
  const [preview,setPreview] = useState<number | null>(null)
  const [page, setPage] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const [downloadNotice, setDownloadNotice] = useState('')
  useEffect(() => {
    let live = true
    void window.coolcalendar.school.request<TimetableRoster>('admin-timetables').then(data => { if (live) { setSaved(data); setDraft(data) } })
      .catch(e => { if (live) setError(schoolError(e)) })
    return () => { live = false }
  }, [])
  const dirty = Boolean(saved && draft && saved !== draft)
  useEffect(() => { onDirty(dirty); return () => onDirty(false) }, [dirty,onDirty])
  const active = users.filter(u => u.active)
  async function choose(): Promise<void> {
    if (!saved) return
    setReading(true); setError('')
    try {
      const data = await window.coolcalendar.school.request<Pick<TimetableRoster,'rows'|'source'> | null>('choose-timetable')
      if (!data) return
      if (dirty && !await confirmAction({ title: '새 엑셀로 교체할까요?', description: '아직 저장하지 않은 시간표와 계정 연결 변경을 버립니다.', confirmLabel: '교체' })) return
      setDraft({ revision:saved.revision, source:data.source, rows:suggestTimetableAccounts(data.rows, saved.rows, users) })
      setQuery(''); setPreview(null); setUnlinked(false); setPage(0)
    } catch (reason) { setError(schoolError(reason)) } finally { setReading(false) }
  }
  async function download(kind: 'registered' | 'template'): Promise<void> {
    setDownloading(true); setDownloadNotice(''); setError('')
    try {
      const result = await window.coolcalendar.school.request<{ saved: boolean }>('export-timetable', { kind })
      if (result.saved) setDownloadNotice(kind === 'template' ? '빈 양식 엑셀을 저장했습니다.' : '등록된 시간표 엑셀을 저장했습니다.')
    } catch (reason) { setError(schoolError(reason)) }
    finally { setDownloading(false) }
  }
  const rows = draft?.rows || [], linked = rows.filter(r => active.some(u => u.id === r.userId)).length
  const linkedIds = new Set(rows.map(row => row.userId))
  const missing = active.filter(person => !linkedIds.has(person.id))
  const reviewTerms = reviewQuery.toLowerCase().trim().split(/\s+/)
  const reviewResults = missing.filter(person => {
    const text = [person.name, person.username, person.department].join(' ').toLowerCase()
    return reviewTerms.every(term => text.includes(term))
  })
  const lastReviewPage = Math.max(0, Math.ceil(reviewResults.length / 8) - 1)
  const reviewIndex = Math.min(reviewPage, lastReviewPage)
  const available = rows.filter(row => !active.some(person => person.id === row.userId))
  function autoMatch(): void {
    if (!draft) return
    const suggestions = suggestTimetableAccounts(rows, [], active)
    let count = 0
    const next = rows.map((row, i) => {
      const id = suggestions[i].userId
      if (!available.includes(row) || !id || linkedIds.has(id)) return row
      count++
      return { ...row, userId: id }
    })
    if (count) setDraft({ ...draft, rows: next })
    setDownloadNotice(count ? count + '명을 연결했습니다. 시간표 일괄 저장을 눌러 반영하세요.' : '자동으로 연결할 이름이 없습니다.')
  }
  function addTimetable(person: SchoolUser): void {
    if (!draft || rows.length >= 1000) return
    const number = Math.max(0, ...rows.map(row => row.number)) + 1
    setDraft({ ...draft, source: draft.source || '관리자 직접 입력', rows: [...rows, { number, name: person.name, userId: person.id, slots: Array(35).fill('') }] })
    setPreview(number)
    setQuery(''); setUnlinked(false)
  }
  const filtered = rows.filter(row => (row.name.includes(query.trim()) || String(row.number) === query.trim()) && (!unlinked || !active.some(u => u.id === row.userId)))
  const pageSize = 8
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pages - 1)
  const shown = filtered.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const selected = rows.find(r => r.number === preview)
  function assign(row: TeacherTimetable, userId: string): void {
    if (draft) setDraft({ ...draft, rows: rows.map(r => r.number === row.number ? { ...r, userId: userId || null } : r) })
  }
  function editSlot(index: number, value: string): void {
    setDraft(current => current && ({
      ...current,
      rows: current.rows.map(row => row.number === preview
        ? { ...row, slots: row.slots.map((slot, i) => i === index ? value : slot) }
        : row)
    }))
  }
  function save(): void {
    if (!draft) return
    const updated = rows.map(row => ({
      ...row,
      userId: active.some(user => user.id === row.userId) ? row.userId : null,
      slots: row.slots.map(value => value.trim())
    }))
    void onSave({ ...draft, rows: updated })
  }
  return <section className="school-control-card tt-admin">
    <div className="school-control-card-title"><div><h4>주간 시간표 일괄 등록</h4><p>엑셀의 ‘교사’ 시트에서 월~금 1~7교시를 가져옵니다. 이름이 유일하게 일치하면 계정을 미리 선택합니다.</p></div>
    </div><div className="tt-file-actions">
      <button className="button primary" disabled={!saved || reading || busy || downloading} onClick={() => void choose()}>{reading ? '엑셀 읽는 중…' : '엑셀 선택'}</button>
      <button className="button secondary" disabled={!saved?.rows.length || downloading || busy || reading} onClick={() => void download('registered')}>등록 시간표 다운로드</button>
      <button className="button secondary" disabled={!saved || downloading || busy || reading} onClick={() => void download('template')}>빈 양식 다운로드</button>
      {draft && !!rows.length && <button className="button secondary" disabled={busy || reading || !available.length} onClick={autoMatch}>이름으로 일괄 매칭</button>}
    </div>
    {draft && <section className="tt-account-review">
      <details onToggle={e => setReviewOpen(e.currentTarget.open)}><summary>시간표 미연결 계정 {missing.length}명</summary>
        {reviewOpen && <><input type="search" aria-label="미연결 계정 검색" placeholder="이름·아이디·부서 검색" value={reviewQuery} onChange={e => { setReviewQuery(e.target.value); setReviewPage(0) }}/>
        {reviewQuery.trim() && <p role="status">검색 결과 {reviewResults.length}명</p>}
        {reviewResults.length ? <div className="school-control-table-wrap"><table className="school-control-table"><thead><tr><th>교직원</th><th>확인 사항</th><th>시간표 연결</th></tr></thead><tbody>{reviewResults.slice(reviewIndex * 8, reviewIndex * 8 + 8).map(person => {
          const name = person.name.normalize('NFC').trim()
          const matches = rows.filter(row => row.name.normalize('NFC').trim() === name)
          const duplicate = matches.length > 1 || active.filter(user => user.name.normalize('NFC').trim() === name).length > 1
          return <tr key={person.id}><td>{person.name}<small>{person.department} · {person.username}</small></td><td>{duplicate ? '동명이인 확인' : !matches.length ? '같은 이름의 시간표 없음' : '연결 확인 필요'}</td><td><select aria-label={person.username + ' 시간표 선택'} value="" disabled={busy || reading || !available.length} onChange={e => { const row = available.find(item => item.number === Number(e.target.value)); if (row) assign(row, person.id) }}><option value="">기존 시간표 선택</option>{available.map(row => <option key={row.number} value={row.number}>{row.name} · {row.number}번</option>)}</select><button type="button" className="button secondary small" disabled={busy || reading || rows.length >= 1000} onClick={() => addTimetable(person)}>새 시간표 입력</button></td></tr>
        })}</tbody></table></div> : <p>{missing.length ? '검색 결과가 없습니다.' : '모든 계정에 시간표가 연결되었습니다.'}</p>}
        {lastReviewPage > 0 && <div className="tt-controls"><button className="button secondary small" disabled={!reviewIndex} onClick={() => setReviewPage(reviewIndex - 1)}>이전</button><span>{reviewIndex + 1} / {lastReviewPage + 1}쪽</span><button className="button secondary small" disabled={reviewIndex === lastReviewPage} onClick={() => setReviewPage(reviewIndex + 1)}>다음</button></div>}</>}
      </details>
    </section>}
    {downloadNotice && <p role="status" className="school-control-success">{downloadNotice}</p>}
    {error && <p className="school-control-error" role="alert">{error}</p>}
    {!draft ? !error && <p role="status">시간표를 불러오는 중…</p> : !rows.length ? <p>아직 등록된 시간표가 없습니다. .xlsm 또는 .xlsx 파일을 선택하세요.</p> : <>
      <div className="tt-import-info"><strong>{draft.source}</strong><span>교사 {rows.length}명 · 계정 연결 {linked}명 · 미연결 {rows.length-linked}명</span></div>
      {dirty && <p className="tt-import-note" role="status">아직 저장하지 않은 변경이 있습니다. 일괄 저장하면 현재 목록이 교사 홈과 다운로드 파일에 반영됩니다.</p>}
      <div className="tt-controls"><input aria-label="교사 이름 또는 번호 검색" type="search" value={query} placeholder="교사 이름 또는 번호 검색" onChange={e => { setQuery(e.target.value); setPage(0) }}/>
        <label><input type="checkbox" checked={unlinked} onChange={e => { setUnlinked(e.target.checked); setPage(0) }}/> 미연결만</label>
        <button className="button primary" disabled={!dirty || busy || reading || downloading} onClick={save}>{busy ? '저장 중…' : '시간표 일괄 저장'}</button></div>
      {selected && <section key={selected.number} className="tt-editor">
        <h4>{selected.name} · 시간표 수정</h4><p>과목과 학급은 Enter로 줄을 나누세요. 수업을 지우면 공강이 됩니다.</p>
        <WeekGrid slots={selected.slots} onEdit={editSlot} disabled={busy || reading}/>
      </section>}
      <div className="school-control-table-wrap tt-roster"><table className="school-control-table"><thead><tr><th>엑셀 교사</th><th>수업</th><th>연결할 학교 계정</th><th>시간표</th></tr></thead><tbody>{shown.map(r => <tr key={r.number}><td>{r.name}<small>번호 {r.number}</small></td><td>{r.slots.filter(Boolean).length}교시</td><td><select aria-label={`${r.number}번 ${r.name} 학교 계정`} disabled={busy || reading} value={active.some(u => u.id === r.userId) ? r.userId! : ''} onChange={e => assign(r,e.target.value)}><option value="">미연결</option>{active.map(u => <option key={u.id} value={u.id} disabled={rows.some(other => other.number !== r.number && other.userId === u.id)}>{u.name} ({u.username})</option>)}</select></td>
        <td><button className="button secondary small" aria-expanded={preview === r.number} onClick={() => setPreview(preview === r.number ? null : r.number)}>{preview === r.number ? '닫기' : '수정'}</button></td></tr>)}</tbody></table>{!shown.length && <p>조건에 맞는 교사가 없습니다.</p>}</div>
      {pages > 1 && <nav className="tt-controls" aria-label="교사 명단 페이지"><button className="button secondary small" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>이전</button>
        <span>{currentPage + 1} / {pages}쪽 · {filtered.length}명</span><button className="button secondary small" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>다음</button></nav>}
    </>}
  </section>
}
