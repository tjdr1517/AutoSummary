import { useState } from 'react'
import type { TimetableDay } from '../../shared/school'

type Row = TimetableDay['rows'][number]
const periods = Array.from({ length: 7 }, (_, i) => i + 1)
const workload = (row: Row): number => row.slots.filter(slot => slot.trim()).length

export function TimetableCandidatePicker({ rows, kind, sourcePeriod, targetNumber, targetPeriod, busy, problem, onSelect }: {
  rows: Row[]; kind: 'cover' | 'exchange'; sourcePeriod: number; targetNumber: string; targetPeriod: number; busy: boolean
  problem: (row: Row, period: number) => string; onSelect: (number: number, period: number) => void
}): React.JSX.Element {
  const [view, setView] = useState<'table' | 'list'>(() => {
    try { return localStorage.getItem('timetable-candidate-view') === 'list' ? 'list' : 'table' } catch { return 'table' }
  })
  const [query, setQuery] = useState(''), [onlyAvailable, setOnlyAvailable] = useState(true)
  const [periodFilter, setPeriodFilter] = useState('all'), [sort, setSort] = useState('name')
  const relevantPeriods = kind === 'cover' ? [sourcePeriod] : periodFilter === 'all' ? periods : [Number(periodFilter)]
  const hasAvailable = (row: Row): boolean => relevantPeriods.some(period => !problem(row, period))
  const availableCount = rows.filter(hasAvailable).length
  const keywords = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matches = rows.filter(row => keywords.every(word => `${row.name} ${row.slots.join(' ')}`.toLocaleLowerCase().includes(word)))
  const shown = matches.filter(row => !onlyAvailable || hasAvailable(row)).sort((a, b) => (sort === 'load' ? workload(a) - workload(b) : 0) || a.name.localeCompare(b.name, 'ko') || a.number - b.number)
  const selected = rows.find(row => String(row.number) === targetNumber)
  const selectedHidden = selected && !shown.some(row => row.number === selected.number)
  function switchView(value: 'table' | 'list'): void {
    setView(value)
    try { localStorage.setItem('timetable-candidate-view', value) } catch { /* Viewing still works without storage. */ }
  }
  function cell(row: Row, period: number): React.JSX.Element {
    const slot = row.slots[period - 1], annotation = row.annotations[period - 1]
    const relevant = relevantPeriods.includes(period), issue = problem(row, period)
    const chosen = targetNumber === String(row.number) && targetPeriod === period
    return <button type="button" className={`tt-pick-cell${chosen ? ' is-selected' : relevant && !issue ? ' is-available' : ''}${!relevant ? ' is-context' : ''}`} aria-pressed={chosen} disabled={busy || !relevant || Boolean(issue)} title={`${row.name} · ${period}교시 · ${issue || '선택 가능'}`} aria-label={`${row.name} ${period}교시 ${slot.replace(/\n/g, ' ') || '공강'} ${issue || '선택 가능'}`} onClick={() => onSelect(row.number, period)}>
      <span>{slot || (annotation ? annotation.before : '공강')}</span>
      <small>{chosen ? '✓ 선택됨' : annotation ? annotation.label : relevant && !issue ? kind === 'cover' ? '보강 가능' : '교환 가능' : relevant && issue !== '공강' && issue !== '수업 있음' ? issue.includes('받을 시간') ? '시간 겹침' : issue : ''}</small>
    </button>
  }
  return <section className="tt-assignee" aria-label={kind === 'cover' ? '대체 교사 선택' : '교환 수업 선택'}>
    <div className="tt-assignee-heading"><div><h3>{kind === 'cover' ? '대체 교사 선택' : '교환 수업 선택'}</h3><p>{kind === 'cover' ? `${sourcePeriod}교시의 공강 칸을 선택하세요.` : '교사의 시간표에서 바꿀 수업을 선택하세요.'}</p></div><div className="tt-view-switch" aria-label="교사 보기 방식"><button aria-pressed={view === 'table'} onClick={() => switchView('table')}>시간표</button><button aria-pressed={view === 'list'} onClick={() => switchView('list')}>리스트</button></div></div>
    <div className="tt-assignee-filters"><input type="search" aria-label="배정할 교사 검색" placeholder="교사 이름 · 과목 · 학급 검색" value={query} onChange={e => setQuery(e.target.value)}/>{kind === 'exchange' && <select aria-label="교환 교시 필터" value={periodFilter} onChange={e => setPeriodFilter(e.target.value)}><option value="all">모든 교시</option>{periods.map(period => <option key={period} value={period}>{period}교시</option>)}</select>}<select aria-label="교사 정렬" value={sort} onChange={e => setSort(e.target.value)}><option value="name">이름순</option><option value="load">수업 적은 순</option></select></div>
    <div className="tt-assignee-meta"><label><input type="checkbox" checked={onlyAvailable} onChange={e => setOnlyAvailable(e.target.checked)}/>배정 가능한 교사만</label><span aria-live="polite">{shown.length}명 표시 · 배정 가능 {availableCount} / 전체 {rows.length}명</span></div>
    {selectedHidden && <div className="tt-selection-hidden">선택한 {selected.name} 선생님은 현재 검색·필터에서 숨겨져 있습니다.</div>}
    <div className={`tt-assignee-scroll ${view === 'table' ? 'tt-assignee-table' : 'tt-assignee-list'}`} key={`${view}-${query}-${periodFilter}-${sort}-${onlyAvailable}`} tabIndex={0} aria-label="교사 목록 스크롤">
      {!shown.length ? <div className="tt-assignee-empty"><b>{matches.length ? '조건에 맞는 교사가 없습니다.' : '검색 결과가 없습니다.'}</b><p>다른 이름으로 검색하거나 배정 가능 필터를 해제해 보세요.</p><button className="button secondary" onClick={() => { setQuery(''); setOnlyAvailable(false); setPeriodFilter('all') }}>전체 교사 보기</button></div> : view === 'table' ? <table><caption className="sr-only">교사별 시간표. 선택 가능한 칸을 누르면 배정 대상으로 지정합니다.</caption><colgroup><col className="tt-assignee-name-col"/>{periods.map(period => <col key={period}/>)}</colgroup><thead><tr><th scope="col">교사 <small>당일 수업</small></th>{periods.map(period => <th scope="col" key={period} className={kind === 'cover' && period === sourcePeriod ? 'is-target-period' : ''}>{period}교시{kind === 'cover' && period === sourcePeriod && <small>보강할 시간</small>}</th>)}</tr></thead><tbody>{shown.map(row => <tr key={row.number} className={targetNumber === String(row.number) ? 'is-selected-row' : ''}><th scope="row"><b>{row.name}</b><small>{workload(row)}개{!row.userId && ' · 계정 미연결'}</small></th>{periods.map(period => <td key={period} className={kind === 'cover' && period === sourcePeriod ? 'is-target-period' : ''}>{cell(row, period)}</td>)}</tr>)}</tbody></table> : shown.map(row => <article key={row.number} className={`tt-assignee-list-row${targetNumber === String(row.number) ? ' is-selected-row' : ''}`}><header><b>{row.name}</b><small>당일 수업 {workload(row)}개{!row.userId && ' · 계정 미연결'}</small></header><div>{relevantPeriods.filter(period => !onlyAvailable || !problem(row, period)).map(period => <div key={period} className="tt-list-lesson"><span>{period}교시</span>{cell(row, period)}</div>)}</div></article>)}
    </div>
    <div className="tt-assignee-legend"><span><i className="available"/>배정 가능</span><span><i className="selected"/>선택한 수업</span><span>변경된 수업은 중복 배정할 수 없습니다.</span></div>
  </section>
}
