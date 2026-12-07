import { schoolDate, shiftDate } from './timetable-clock'
import { useEffect, useRef, useState } from 'react'
import type { TimetableDay, TimetableChange } from '../../shared/school'
import { TimetableManager } from './TeacherTimetables'
import { schoolError, type SchoolState } from './school-hooks'
import { WorkIcon } from './work-icons'
import { confirmAction } from './confirmation'
import { Modal } from './components'
import { TimetableCandidatePicker } from './TimetableCandidatePicker'
import { candidateProblem } from './timetable-candidates'
import './timetable-workspace.css'

const kinds = { cover: '결보강', cancel: '결강', exchange: '수업 교환' } as const

export function TimetableWorkspace({ school, onDirty }: { school: SchoolState; onDirty: (dirty: boolean) => void }): React.JSX.Element {
  const [tab, setTab] = useState<'day' | 'base'>('day')
  const [date, setDate] = useState(schoolDate), [query, setQuery] = useState('')
  const [day, setDay] = useState<TimetableDay | null>(null), [targetDay, setTargetDay] = useState<TimetableDay | null>(null)
  const [selected, setSelected] = useState<{ number: number; period: number } | null>(null)
  const [kind, setKind] = useState<TimetableChange['kind']>('cover')
  const [targetNumber, setTargetNumber] = useState(''), [targetDate, setTargetDate] = useState(date), [targetPeriod, setTargetPeriod] = useState(1)
  const [dayError, setDayError] = useState(''), [targetError, setTargetError] = useState('')
  const [targetAttempt, setTargetAttempt] = useState(0)
  const [reason, setReason] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0), [busy, setBusy] = useState(false), [baseDirty, setBaseDirty] = useState(false)
  const lock = useRef(false)
  const [detailId, setDetailId] = useState<string | null>(null)
  const detail = day?.changes.find(change => change.id === detailId)
  useEffect(() => { onDirty(baseDirty || busy || Boolean(selected)); return () => onDirty(false) }, [baseDirty, busy, selected, onDirty])
  const enabled = school.online && (!school.data?.organization?.readOnly || school.data.user.role === 'admin')
  useEffect(() => {
    let live = true
    setDay(null); setSelected(null); setDetailId(null); setDayError('')
    if (date) void window.coolcalendar.school.request<TimetableDay>('timetable-day', { date }).then(result => { if (live) setDay(result) }).catch(e => { if (live) setDayError(schoolError(e)) })
    return () => { live = false }
  }, [date, revision])
  useEffect(() => { setNotice('') }, [date])
  useEffect(() => {
    let live = true
    setTargetDay(null); setTargetError('')
    if (kind === 'exchange' && targetDate) void window.coolcalendar.school.request<TimetableDay>('timetable-day', { date: targetDate }).then(result => { if (live) setTargetDay(result) }).catch(e => { if (live) setTargetError(schoolError(e)) })
    return () => { live = false }
  }, [kind, targetDate, revision, targetAttempt])
  const shownRows = day?.rows.filter(row => row.name.includes(query.trim())) ?? []
  const weekday = new Intl.DateTimeFormat('ko-KR', { weekday: 'long', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'))
  const weekend = [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay())
  const source = day?.rows.find(row => row.number === selected?.number)
  const target = (kind === 'exchange' ? targetDay : day)?.rows.find(row => row.number === Number(targetNumber))
  const eligible = (kind === 'exchange' ? targetDay : day)?.rows.filter(row => row.number !== source?.number) ?? []
  function targetProblem(row: TimetableDay['rows'][number], period = kind === 'exchange' ? targetPeriod : selected?.period ?? 1): string {
    if (!selected || !day) return '수업을 선택하세요'
    return candidateProblem({ row, period, kind, sourceNumber: selected.number, sourcePeriod: selected.period, date, targetDate, day, targetDay })
  }
  async function save(): Promise<void> {
    if (!day || !source || !selected || lock.current || !enabled || (kind !== 'cancel' && (!target || targetProblem(target)))) return
    lock.current = true; setBusy(true); setError(''); setNotice('')
    try {
      await window.coolcalendar.school.request('change-timetable', { id: crypto.randomUUID(), revision: day.revision, kind, date, ...selected, targetNumber: Number(targetNumber), targetDate, targetPeriod, reason })
      setNotice(`${source.name} · ${selected.period}교시 ${kinds[kind]}을 등록했습니다.${kind === 'cover' && target ? ` ${target.name} 선생님이 보강합니다.` : ''}`); setReason(''); setRevision(value => value + 1)
      await school.refresh()
    } catch (e) { setError(schoolError(e)) } finally { lock.current = false; setBusy(false) }
  }
  async function cancel(change: TimetableChange): Promise<void> {
    if (!day || lock.current || !await confirmAction({ title: '시간표 변경을 취소할까요?', description: change.legs.map(leg => `${leg.date} ${leg.period}교시 · ${leg.name}`).join('\n'), confirmLabel: '변경 취소' })) return
    lock.current = true; setBusy(true); setError('')
    try {
      await window.coolcalendar.school.request('cancel-timetable-change', { id: change.id, revision: day.revision })
      setRevision(value => value + 1); setNotice('원래 시간표로 복원했습니다.'); await school.refresh()
    } catch (e) { setError(schoolError(e)) } finally { lock.current = false; setBusy(false) }
  }
  function choose(number: number, period: number): void {
    setNotice(''); setSelected({ number, period }); setTargetNumber(''); setTargetDate(date); setTargetPeriod(period); setReason(''); setError('')
  }
  return <div className="tt-workspace">
    <header className="tt-workspace-heading">
      <h2>시간표 관리</h2>
      <nav className="tt-workspace-tabs" aria-label="시간표 관리 메뉴">
        {(['day', 'base'] as const).map(value => <button key={value} aria-current={tab === value ? 'page' : undefined} disabled={busy || baseDirty} onClick={() => { setTab(value); setError(''); setNotice('') }}>
          {value === 'day' ? '결보강·수업 교환' : '기본 시간표'}
        </button>)}
      </nav>
    </header>
    {error && !selected && !detail && <p role="alert" className="work-alert">{error}</p>}{notice && <p role="status" className="tt-notice">{notice}<button aria-label="알림 닫기" onClick={() => setNotice('')}>×</button></p>}
    {tab === 'base' ? <TimetableManager key={revision} users={school.data?.users ?? []} busy={busy || !enabled} onDirty={setBaseDirty} onSave={async roster => {
      setBusy(true); setError('')
      try { await window.coolcalendar.school.request('save-timetables', { ...roster }); setRevision(value => value + 1); setNotice('기본 시간표를 저장했습니다.'); await school.refresh(); return true }
      catch (e) { setError(schoolError(e)); return false } finally { setBusy(false) }
    }}/> : !day ? <section className="tt-state" aria-live="polite">
      {dayError ? <><h3>시간표를 불러오지 못했습니다</h3><p role="alert">{dayError}</p><button className="button secondary" onClick={() => setRevision(value => value + 1)}>다시 불러오기</button></> : <p role="status">시간표를 불러오는 중…</p>}
    </section> : !day.rows.length ? <section className="tt-setup">
      <div className="tt-setup-icon"><WorkIcon name="calendar" size={28}/></div>
      <h3>기본 시간표를 등록해 주세요</h3>
      <p>교사별 주간 시간표를 엑셀로 등록하고 계정을 연결하면<br/>날짜별 결보강과 수업 교환을 배정할 수 있습니다.</p>
      <button className="button primary" onClick={() => setTab('base')}><WorkIcon name="plus" size={17}/>시간표 등록</button>
      <small>지원 파일 .xlsx, .xlsm · 양식은 기본 시간표에서 내려받을 수 있습니다.</small>
    </section> : <>
      <div className="tt-day-controls">
        <div className="tt-date-navigation">
          <button className="tt-date-arrow" disabled={busy} onClick={() => setDate(shiftDate(date, -1))} aria-label="이전 날짜">‹</button>
          <input type="date" aria-label="시간표 날짜" value={date} disabled={busy} onChange={e => { if (e.target.value) setDate(e.target.value) }}/>
          <span className="tt-weekday">{weekday}</span>
          <button className="tt-date-arrow" disabled={busy} onClick={() => setDate(shiftDate(date, 1))} aria-label="다음 날짜">›</button>
        </div>
        <button className="button secondary" disabled={busy || date === schoolDate()} onClick={() => setDate(schoolDate())}>오늘</button>
        <label className="tt-teacher-search"><WorkIcon name="search" size={17}/><input type="search" aria-label="교사 검색" placeholder="교사 이름 검색" value={query} onChange={e => setQuery(e.target.value)}/></label>
        <button className="tt-refresh" title="시간표 새로고침" aria-label="시간표 새로고침" disabled={busy} onClick={() => { setError(''); setRevision(value => value + 1) }}>↻</button>
      </div>
      <div className="tt-table-heading"><span>{weekend ? '주말에는 정규 수업이 없습니다.' : '변경할 수업을 선택하세요.'}</span><span>교사 {shownRows.length}명</span></div>
      <div className="tt-day-layout"><div className="tt-day-table"><table><thead><tr><th>교사</th>{Array.from({ length: 7 }, (_, i) => <th key={i}>{i + 1}교시</th>)}</tr></thead><tbody>{shownRows.map(row => <tr key={row.number}><th scope="row">{row.name}{!row.userId && <small>계정 미연결</small>}</th>{row.slots.map((slot, i) => <td key={i}><button className={row.annotations[i] ? 'tt-cell changed' : 'tt-cell'} aria-pressed={selected?.number === row.number && selected.period === i + 1} disabled={busy || (!row.annotations[i] && (!enabled || !row.userId || !slot.trim()))} onClick={() => { if (row.annotations[i]?.changeId) { setError(''); setDetailId(row.annotations[i]!.changeId!) } else choose(row.number, i + 1) }} aria-label={`${row.name} ${i + 1}교시 ${slot || '공강'} ${row.annotations[i]?.label ?? ''}`}>
        {row.annotations[i] && <em>{row.annotations[i]!.label}</em>}<span className={row.annotations[i] && !slot ? 'tt-removed-lesson' : undefined}>{slot || (row.annotations[i] ? row.annotations[i]!.before : '—')}</span>{row.annotations[i]?.peer && <small>{row.annotations[i]!.peer}</small>}
      </button></td>)}</tr>)}</tbody></table>{!shownRows.length && <div className="tt-no-results"><p>‘{query}’에 해당하는 교사가 없습니다.</p><button className="button secondary small" onClick={() => setQuery('')}>검색 지우기</button></div>}</div>
      </div>
      {source && selected && <Modal title="결보강·수업 교환" subtitle={`${date} · ${selected.period}교시 · ${source.name}`} size="large" onClose={() => { if (!busy) setSelected(null) }}>
        <div className="tt-assignment tt-assignment-expanded">
          <div className="tt-assignment-layout">
            <aside className="tt-assignment-sidebar">
              <section className="tt-lesson-card"><small>변경할 수업</small><b>{source.name}</b><span>{date} · {selected.period}교시</span><p>{source.slots[selected.period - 1].replace(/\n/g, ' · ')}</p></section>
              <div className="tt-change-kinds" aria-label="변경 종류">{Object.entries(kinds).map(([value, label]) => <button key={value} aria-pressed={kind === value} disabled={busy} onClick={() => { setKind(value as TimetableChange['kind']); setTargetNumber(''); setError('') }}><b>{label}</b><small>{value === 'cover' ? '다른 교사가 대신 수업' : value === 'cancel' ? '대체 수업 없이 결강' : '두 교사의 수업 맞교환'}</small></button>)}</div>
              {kind === 'exchange' && <label className="tt-target-date">교환할 날짜<input aria-label="교환할 날짜" type="date" value={targetDate} disabled={busy} onChange={e => { if (e.target.value) { setTargetDate(e.target.value); setTargetNumber('') } }}/></label>}
              {kind !== 'cancel' && <section className={`tt-lesson-card tt-target-card${target ? ' has-target' : ''}`} aria-live="polite"><small>{kind === 'cover' ? '보강할 교사' : '교환할 수업'}</small>{target ? <><b>{target.name}</b><span>{kind === 'cover' ? date : targetDate} · {kind === 'cover' ? selected.period : targetPeriod}교시</span><p>{(kind === 'cover' ? source.slots[selected.period - 1] : target.slots[targetPeriod - 1]).replace(/\n/g, ' · ')}</p><button disabled={busy} onClick={() => setTargetNumber('')}>선택 해제</button></> : <p>오른쪽에서 {kind === 'cover' ? '공강 칸이나 교사' : '교환할 수업'}를 선택하세요.</p>}</section>}
              <label className="tt-reason">사유 <small>선택</small><input maxLength={300} placeholder="사유 입력" value={reason} disabled={busy} onChange={e => setReason(e.target.value)}/></label>
              <div className="tt-reason-presets">{['출장', '연가', '병가', '학교 행사'].map(value => <button key={value} disabled={busy} aria-pressed={reason === value} onClick={() => setReason(reason === value ? '' : value)}>{value}</button>)}</div>
            </aside>
            <div className="tt-assignment-main">
              {kind === 'cancel' ? <div className="tt-cancel-summary"><h3>이 수업을 결강으로 처리합니다</h3><p>{date} · {selected.period}교시 · {source.name}</p><b>{source.slots[selected.period - 1].replace(/\n/g, ' · ')}</b><p>해당 날짜에만 결강으로 표시됩니다.<br/>대체 교사는 배정하지 않습니다.</p></div> : kind === 'exchange' && !targetDay ? <div className="tt-assignee-empty">{targetError ? <><p role="alert">{targetError}</p><button className="button secondary" onClick={() => setTargetAttempt(value => value + 1)}>다시 불러오기</button></> : <p role="status">교환할 시간표를 불러오는 중…</p>}</div> : <TimetableCandidatePicker key={`${selected.number}-${selected.period}-${kind}-${targetDate}`} rows={eligible} kind={kind} sourcePeriod={selected.period} targetNumber={targetNumber} targetPeriod={kind === 'cover' ? selected.period : targetPeriod} busy={busy} problem={targetProblem} onSelect={(number, period) => { setTargetNumber(String(number)); setTargetPeriod(period); setError('') }}/>}
            </div>
          </div>
          {error && <p role="alert" className="work-alert tt-assignment-error">{error}</p>}
          <footer className="tt-assignment-footer"><p aria-live="polite">{kind === 'cancel' ? `${source.name} · ${selected.period}교시 결강` : target ? kind === 'cover' ? `${source.name} → ${target.name} · ${selected.period}교시 보강` : `${source.name} ${date.slice(5)} ${selected.period}교시 ↔ ${target.name} ${targetDate.slice(5)} ${targetPeriod}교시` : kind === 'cover' ? '수업을 대신할 교사를 선택하세요.' : '교환할 수업을 선택하세요.'}</p><div><button className="button secondary" disabled={busy} onClick={() => setSelected(null)}>닫기</button><button className="button primary" disabled={busy || !enabled || (kind !== 'cancel' && (!target || Boolean(targetProblem(target))))} onClick={() => void save()}>{busy ? '저장 중…' : `${kinds[kind]} 등록`}</button></div></footer>
        </div>
      </Modal>}
      {detail && <Modal title={`${kinds[detail.kind]} 내역`} subtitle={detail.cancelledAt ? '취소된 변경입니다.' : '변경된 수업과 담당 교사를 확인하세요.'} onClose={() => { if (!busy) setDetailId(null) }}>
        <div className="tt-assignment"><div className="tt-assignment-body tt-change-detail">{detail.legs.map((leg, i) => <div key={i}><span>{leg.date} · {leg.period}교시 <em>{leg.label}</em></span><b>{leg.name}</b><p>{(leg.after || leg.before).replace(/\n/g, ' · ')}</p>{leg.peer && <small>{leg.peer}</small>}</div>)}{detail.reason && <p>사유 · {detail.reason}</p>}{error && <p role="alert" className="work-alert">{error}</p>}</div><footer className="tt-assignment-footer"><p>{detail.cancelledAt ? '취소되어 원래 시간표가 적용 중입니다.' : '변경을 취소하면 원래 시간표로 돌아갑니다.'}</p><div><button className="button secondary" disabled={busy} onClick={() => setDetailId(null)}>닫기</button>{!detail.cancelledAt && <button className="button secondary" disabled={busy || !enabled} onClick={() => void cancel(detail)}>변경 취소</button>}</div></footer></div>
      </Modal>}
      <details className="tt-change-history" open={day.changes.length > 0}><summary>변경 기록 <span>{day.changes.filter(change => !change.cancelledAt).length}건 적용 중 · 전체 {day.changes.length}건</span></summary>{day.changes.length ? day.changes.map(change => <article key={change.id} className={change.cancelledAt ? 'cancelled' : ''}><div><b>{kinds[change.kind]}{change.cancelledAt && ' · 취소됨'}</b><p>{change.legs[0]?.period}교시 · {Array.from(new Set(change.legs.map(leg => leg.name))).join(change.kind === 'exchange' ? ' ↔ ' : ' → ')}{change.reason && ` · ${change.reason}`}</p><small>{school.data?.users.find(user => user.id === change.createdBy)?.name ?? '관리자'} · {new Date(change.createdAt).toLocaleString('ko-KR')}</small></div><button className="button secondary" disabled={busy} onClick={() => { setError(''); setDetailId(change.id) }}>내역 보기</button></article>) : <p>이 날짜에 등록된 변경이 없습니다.</p>}</details>
    </>}
  </div>
}
