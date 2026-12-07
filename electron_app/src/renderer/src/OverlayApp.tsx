import brandIcon from '../../../build/icon.png'
import { useEffect, useMemo, useState } from 'react'
import type { CalendarEvent } from '../../shared/types'
import { CalendarBoard, EmptyState, EventEditor, Toast, WindowControls } from './components'
import { dateInMonth, eventTime, monthStart, occursOn, shiftMonth, shortDate, todayIso } from './date-utils'
import { useOverlaySnapshot } from './hooks'

function eventOrder(left: CalendarEvent, right: CalendarEvent): number {
  const dateDifference = left.date.localeCompare(right.date)
  if (dateDifference !== 0) return dateDifference
  if (left.allDay !== right.allDay) return left.allDay ? -1 : 1
  const timeDifference = left.timeText.localeCompare(right.timeText)
  if (timeDifference !== 0) return timeDifference
  return left.title.localeCompare(right.title, 'ko')
}

export function OverlayApp(): React.JSX.Element {
  const snapshot = useOverlaySnapshot()
  const [selectedDate, setSelectedDate] = useState(todayIso())
  const [month, setMonth] = useState(monthStart(todayIso()))
  const [editor, setEditor] = useState<CalendarEvent | null | undefined>(undefined)
  const [toast, setToast] = useState('')
  const [now, setNow] = useState(() => new Date())
  const events = snapshot?.events ?? []
  const today = todayIso()
  const dayEvents = useMemo(
    () => events.filter((event) => occursOn(event, selectedDate)).sort(eventOrder),
    [events, selectedDate]
  )
  const upcomingEvents = useMemo(
    () => events
      .filter((event) => !event.completed && (event.endDate || event.date) >= today && !occursOn(event, selectedDate))
      .sort(eventOrder)
      .slice(0, 6),
    [events, selectedDate, today]
  )
  const remainingCount = dayEvents.filter((event) => !event.completed).length
  const timeLabel = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now)
  const todayLabel = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' }).format(now)

  useEffect(() => {
    if (!snapshot) return
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.style.setProperty('--overlay-font-scale', String(snapshot.config.overlayFontScale / 100))
  }, [snapshot])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  if (!snapshot) return <div className="overlay-loading" />

  const selectDate = (date: string): void => {
    setSelectedDate(date)
    setMonth(monthStart(date))
  }
  const moveMonth = (amount: number): void => {
    setMonth((current) => {
      const next = shiftMonth(current, amount)
      setSelectedDate((date) => dateInMonth(next, date))
      return next
    })
  }
  const selectedIsToday = selectedDate === today

  return <div className={`overlay-shell overlay-${snapshot.config.overlayTheme}`}>
    <header className="overlay-titlebar drag-region">
      <div className="brand"><img className="brand-mark" src={brandIcon} alt=""/><div><b>교무.zip</b><small>바탕화면 캘린더</small></div></div>
      <div className="overlay-clock no-drag">
        <time dateTime={now.toISOString()}>{timeLabel}</time>
        <span>{todayLabel}</span>
      </div>
      <div className="overlay-actions no-drag">
        <button disabled={selectedIsToday} onClick={() => selectDate(today)}>오늘</button>
        <button onClick={() => void window.coolcalendar.showMain()}>앱 열기</button>
        <button className="overlay-primary-action" onClick={() => setEditor(null)}>＋ 새 일정</button>
        <WindowControls overlay />
      </div>
    </header>
    <main className="overlay-content">
      <CalendarBoard
        month={month}
        selectedDate={selectedDate}
        events={events}
        onSelectDate={selectDate}
        onEditEvent={(event) => setEditor(event)}
        onPrev={() => moveMonth(-1)}
        onNext={() => moveMonth(1)}
        compact
      />
      <aside className="overlay-agenda">
        <header className="overlay-agenda-head">
          <div>
            <span className="eyebrow">{selectedIsToday ? '오늘의 일정' : '선택한 날짜'}</span>
            <h2>{shortDate(selectedDate)}</h2>
            <p>전체 {dayEvents.length}개 · 남은 일정 {remainingCount}개</p>
          </div>
          <button type="button" aria-label={`${shortDate(selectedDate)}에 일정 추가`} onClick={() => setEditor(null)}>＋</button>
        </header>
        <div className="overlay-agenda-scroll">
          <section className="overlay-day-events" aria-label={`${shortDate(selectedDate)} 일정`}>
            {dayEvents.length === 0
              ? <div className="overlay-empty"><EmptyState title="일정이 없습니다" detail="이 날짜에 일정을 추가할 수 있습니다." /><button className="button secondary small" onClick={() => setEditor(null)}>일정 추가</button></div>
              : dayEvents.map((event) => <article key={event.filePath} className={`overlay-event-row ${event.completed ? 'completed' : ''}`}>
                <button
                  className="overlay-check"
                  aria-label={`${event.title} ${event.completed ? '미완료로 변경' : '완료로 변경'}`}
                  aria-pressed={event.completed}
                  onClick={() => void window.coolcalendar.setCompleted(event.filePath, !event.completed)}
                >{event.completed ? '✓' : ''}</button>
                <button type="button" className="overlay-event-open" onClick={() => setEditor(event)}>
                  <small>{eventTime(event)}</small>
                  <b>{event.title}</b>
                  <p>{event.description.split('\n').find(Boolean) || '메모 없음'}</p>
                </button>
              </article>)}
          </section>
          {upcomingEvents.length > 0 && <section className="overlay-upcoming" aria-label="다가오는 일정">
            <header><b>다가오는 일정</b><span>{upcomingEvents.length}개</span></header>
            {upcomingEvents.map((event) => <button
              type="button"
              key={event.filePath}
              className="overlay-upcoming-row"
              onClick={() => { selectDate(event.date); setEditor(event) }}
            >
              <span><b>{event.date.slice(5).replace('-', '.')}</b><small>{eventTime(event)}</small></span>
              <span><b>{event.title}</b><small>{event.description.split('\n').find(Boolean) || '메모 없음'}</small></span>
              <i aria-hidden="true">›</i>
            </button>)}
          </section>}
        </div>
      </aside>
    </main>
    {editor !== undefined && <EventEditor event={editor || undefined} date={selectedDate} onClose={() => setEditor(undefined)} onSaved={(event) => { setSelectedDate(event.date); setMonth(monthStart(event.date)); setToast('일정을 저장했습니다.') }} />}
    {toast && <Toast message={toast} kind="success" onClose={() => setToast('')} />}
  </div>
}
