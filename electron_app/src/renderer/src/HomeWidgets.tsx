import { cloneElement, isValidElement, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CalendarGroup, SchoolTask } from '../../shared/school'
import type { CalendarEvent } from '../../shared/types'
import { pickerAddDays, pickerDays, pickerMonth, pickerWeek } from './date-picker-utils'
import { calendarAgenda, occursOn } from './date-utils'
import { dayLabel, destinations, widgetTypes, type Destination, type OriginalKind, type Widget } from './home-layout'
import { HomeClock } from './HomeClock'
import { Mountains } from './HomeArt'
import { HomeTimetable, type HomeTimetableProps } from './TeacherTimetables'
import { WorkIcon } from './work-icons'

export type HomeCalendar = {
  schoolEvents?: CalendarEvent[]
  groups?: CalendarGroup[]
  openSchoolEvent?: (id:string) => void
  events: CalendarEvent[]; selectDate: (date: string) => void }
export interface HomeData {
  original: Record<OriginalKind, ReactNode>
  tasks: SchoolTask[]
  unread: number
  mailUnread: number
  calendar?: HomeCalendar
  openTask: (id: string) => void
  navigate: (destination: Destination) => void
}
type WidgetProps = { item: Widget; change: (patch: Partial<Widget>) => void }

export function linkedTimetable(node: ReactNode) {
  return isValidElement<HomeTimetableProps>(node) && node.type === HomeTimetable ? node : undefined
}

function Checklist({ item, change }: WidgetProps) {
  const items = item.items || []
  const [draft, setDraft] = useState('')
  const done = items.filter(task => task.done).length
  return <>
    <header><WorkIcon name="tasks" size={17}/><b>{item.title || '체크리스트'}</b><small>{done} / {items.length}</small></header>
    {!item.design?.hideProgress && items.length > 0 && <div className="home-check-progress"><div style={{ width: 100 * done / items.length + '%' }}/></div>}
    <div className="home-check-list">{items.map((task, index) => <div key={index}>
      <label><input type="checkbox" checked={task.done} onChange={() => change({
        items: items.map((row, i) => i === index ? { ...row, done: !row.done } : row)
      })}/><span>{task.text}</span></label>
      <button aria-label={task.text + ' 삭제'} onClick={() => change({ items: items.filter((_, i) => index !== i) })}><WorkIcon name="close" size={15}/></button>
    </div>)}</div>
    <form className="home-check-add" onSubmit={event => {
      event.preventDefault()
      if (!draft.trim()) return
      change({ items: [...items, { text: draft.trim(), done: false }] })
      setDraft('')
    }}>
      <input aria-label="할 일 입력" placeholder="할 일 추가" maxLength={200} value={draft} onChange={event => setDraft(event.target.value)}/>
      <button aria-label="할 일 추가" disabled={!draft.trim()}><WorkIcon name="plus" size={17}/></button>
    </form>
  </>
}

function MiniCalendar({ today, data, item }: { today: string; data: HomeData; item: Widget }) {
  const [offset, setOffset] = useState(0)
  const { weekOnly, mondayFirst, hideAgenda } = item.design || {}
  const anchor = weekOnly ? pickerAddDays(today, offset * 7) : pickerMonth(today, offset)
  const events = data.calendar?.events
  const days = useMemo(() => (weekOnly ? pickerWeek(anchor, mondayFirst) : pickerDays(anchor, mondayFirst))
    .map(date => ({ date, marked: events?.some(event => occursOn(event, date)) })), [anchor, events, weekOnly, mondayFirst])
  const agenda = useMemo(() => weekOnly && !hideAgenda && events
    ? calendarAgenda(events, days[0].date, days[6].date) : undefined, [weekOnly, hideAgenda, events, days])
  const openDate = (date: string) => {
    data.calendar?.selectDate(date)
    data.navigate('calendar')
  }
  const shortDate = (value: string) => Number(value.slice(5, 7)) + '.' + Number(value.slice(-2))
  const label = weekOnly ? shortDate(days[0].date) + ' – ' + shortDate(days[6].date) :
    Number(anchor.slice(0, 4)) + '년 ' + Number(anchor.slice(5, 7)) + '월'
  const unit = weekOnly ? '주' : '달'
  return <>
    <header>
      <button aria-label={'이전 ' + unit} onClick={() => setOffset(offset - 1)}><WorkIcon name="chevronLeft" size={16}/></button>
      <button title={'이번 ' + unit + '로 이동'} onClick={() => setOffset(0)}>{label}</button>
      <button aria-label={'다음 ' + unit} onClick={() => setOffset(offset + 1)}><WorkIcon name="chevronRight" size={16}/></button>
    </header>
    <div className="home-month" data-monday={mondayFirst}>
      {[...(mondayFirst ? '월화수목금토일' : '일월화수목금토')].map(day => <span key={day}>{day}</span>)}
      {days.map(({ date, marked }) =>
        <button key={date} className={weekOnly || date.slice(0, 7) === anchor.slice(0, 7) ? '' : 'outside'}
          aria-current={date === today ? 'date' : undefined} data-marked={marked}
          title={date + (marked ? ' · 일정 있음' : '')} aria-label={date + ' 캘린더 열기'}
          onClick={() => openDate(date)}>{Number(date.slice(-2))}</button>)}
    </div>
    {agenda && <div className="home-week-agenda" key={anchor}>
      {agenda.map(({ date, event, time }) => <button key={event.filePath} onClick={() => openDate(date)} title={event.title}>
        <time dateTime={date}>{shortDate(date)}</time><span>{event.title}</span>{time && <small>{time}</small>}
      </button>)}
      {!agenda.length && <p>이 주에 등록된 일정이 없습니다.</p>}
    </div>}
  </>
}

function Timer({ item, change }: WidgetProps) {
  const [, tick] = useState(0)
  const duration = (item.minutes || 25) * 60
  const remaining = item.endsAt ? Math.ceil((item.endsAt - Date.now()) / 1000) : item.remaining ?? duration
  const left = Math.max(0, Math.min(duration, remaining))
  const running = Boolean(item.endsAt && left)
  useEffect(() => {
    if (!running) return
    const interval = window.setInterval(() => tick(value => value + 1), 500)
    return () => window.clearInterval(interval)
  }, [running])
  const style = item.design?.timerStyle || 'ticks'
  return <div className="home-digits home-timer" data-timer={style}>
    {style === 'ticks' && <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="46" fill="none" stroke="var(--line)" strokeWidth="5" pathLength="60" strokeDasharray=".44 .56" transform="rotate(-90 50 50)"/>
      <circle cx="50" cy="50" r="46" fill="none" stroke="currentColor" strokeWidth="5" pathLength="60"
        strokeDasharray={'.44 .56 '.repeat(Math.ceil(60 * left / duration)) + '0 60'} transform="rotate(-90 50 50)"/>
    </svg>}
    {style === 'ring' && <svg viewBox="0 0 100 100" aria-hidden="true" fill="none" strokeWidth="5">
      <circle cx="50" cy="50" r="46" stroke="var(--line)"/>
      <circle cx="50" cy="50" r="46" stroke="currentColor" pathLength="1" strokeLinecap="round"
        strokeDasharray={left / duration + ' 1'} transform="rotate(-90 50 50)"/>
    </svg>}
    <strong>{String(Math.floor(left / 60)).padStart(2, '0')}:{String(left % 60).padStart(2, '0')}</strong>
    {style === 'bar' && <div className="home-check-progress"><div style={{ width: 100 * left / duration + '%' }}/></div>}
    <div className="home-timer-buttons">
      <button onClick={() => change(running ? { endsAt: undefined, remaining: left } :
        { endsAt: Date.now() + (left || duration) * 1000, remaining: undefined })}>
        <WorkIcon name={running ? 'pause' : 'play'} size={12}/>{running ? '일시 정지' : !left ? '다시 시작' : left === duration ? '시작' : '계속'}
      </button>
      <button aria-label="타이머 초기화" onClick={() => change({ endsAt: undefined, remaining: undefined })}><WorkIcon name="refresh" size={15}/></button>
    </div>
    {!left && <small role="status">집중 시간이 끝났어요</small>}
  </div>
}

function Decoration({ art = 'hills', align }: Pick<Widget, 'art' | 'align'>) {
  if (art === 'none') return null
  if (art === 'hills') return <Mountains/>
  return <svg className="home-landscape" data-art={art} data-align={align} aria-hidden="true" viewBox="0 0 320 130" preserveAspectRatio="xMaxYMax meet" fill="currentColor">
    {art === 'stars' && <>
      <path d="M56 95 96 46 153 81 192 24 221 92 275 52" stroke="currentColor" strokeDasharray="3 3" fill="none" opacity=".4"/>
      {[[56, 95, 7], [96, 46, 11], [153, 81, 6], [192, 24, 8], [221, 92, 16], [275, 52, 12]].map(([x, y, r]) =>
        <path key={x} transform={`translate(${x} ${y}) scale(${r})`} opacity=".6" d="M0-1Q.05-.05 1 0Q.05.05 0 1Q-.05.05-1 0Q-.05-.05 0-1Z"/>)}
      <path d="M253 8a21 21 0 1 0 22 26A26 26 0 0 1 253 8Z" opacity=".35"/>
    </>}
    {art === 'flowers' && [[65, 119, .62], [137, 82, 1], [205, 108, .75], [266, 47, .92], [302, 109, .55]].map(([x, y, scale]) =>
      <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
        <path d="M0 0Q-6 60 25 120M3 56Q20 28 36 33Q30 50 3 56" fill="none" stroke="currentColor" strokeWidth="2" opacity=".42"/>
        <g opacity=".24">{Array.from({ length: 7 }, (_, i) =>
          <ellipse key={i} rx="12" ry="21" cy="-24" transform={`rotate(${i * 360 / 7})`}/>)}</g>
        <circle r="12" opacity=".52"/>
      </g>)}
  </svg>
}

export function HomeWidget({ item, change, today, data }: WidgetProps & { today: string; data: HomeData }): ReactNode {
  const { kind } = item
  if (Object.hasOwn(data.original, kind)) {
    const content = data.original[kind as OriginalKind]
    const timetable = kind === 'timetable' && linkedTimetable(content)
    if (timetable) return cloneElement(timetable, { design: item.design, title: item.title })
    if (!content) return <div className="home-inactive"><WorkIcon name={widgetTypes[kind].icon} size={18}/>{kind === 'notices' ? '확인할 공지가 있을 때 표시됩니다.' : '시간표를 사용할 수 있을 때 표시됩니다.'}</div>
    return kind === 'notices' || kind === 'timetable' ? content : <div className="hub-stats">{content}</div>
  }
  const meta = widgetTypes[kind]
  const heading = <header><WorkIcon name={meta.icon} size={17}/><b>{item.title || meta.label}</b></header>
  switch (kind) {
    case 'memo':
      return <>{heading}<textarea style={{ textAlign: item.align }} data-lined={item.lined} aria-label={item.title || '메모'}
        placeholder="여기에 메모를 남겨 보세요." value={item.text || ''} maxLength={20000}
        onChange={event => change({ text: event.target.value })}/></>
    case 'checklist':
      return <Checklist item={item} change={change}/>
    case 'calendar':
      return <MiniCalendar key={item.design?.weekOnly ? 'week' : 'month'} today={today} data={data} item={item}/>
    case 'timer':
      return <>{heading}<Timer item={item} change={change}/></>
    case 'clock':
      return <HomeClock item={item}><Decoration art={item.art} align={item.align}/></HomeClock>
    case 'banner':
      return <><Decoration art={item.art} align={item.align}/><strong style={{ textAlign: item.align }}>{item.text || '오늘도 좋은 하루 보내세요'}</strong></>
    case 'countdown':
      return <>{heading}<div className="home-digits home-countdown" data-weeks={item.design?.asWeeks}>
        <strong>{item.date ? dayLabel(item.date, today, item.design?.asWeeks) : 'D–'}</strong>
        {(!item.date || !item.design?.hideDate) && <span>{item.date ? item.date.replaceAll('-', '. ') : '기준일을 설정하세요'}</span>}
      </div></>
    case 'shortcuts':
      return <>{heading}<div className="home-shortcuts">{item.links?.map(link => {
        const [label, icon] = destinations[link]
        const count = link === 'activity' ? data.unread : link === 'messages' ? data.mailUnread : 0
        return <button key={link} data-link={link} onClick={() => data.navigate(link)}><span><WorkIcon name={icon} size={18}/></span>{label}
          {count > 0 && <small>{count > 99 ? '99+' : count}</small>}</button>
      })}</div></>
    case 'deadlines': {
      const tasks = data.tasks.filter(task => task.dueDate).sort((a, b) =>
        a.dueDate.localeCompare(b.dueDate) || (a.dueTime || '24:00').localeCompare(b.dueTime || '24:00'))
      return <>{heading}<div className="home-deadlines">
        {tasks.map(task => <button key={task.id} onClick={() => data.openTask(task.id)} title={[task.title, task.dueDate, task.dueTime].filter(Boolean).join(' · ')}>
          <span>{task.title}</span><small data-overdue={task.dueDate < today}>{task.dueDate < today ? '기한 지남' :
            task.dueDate === today ? '오늘 ' + (task.dueTime || '') : dayLabel(task.dueDate, today)}</small>
        </button>)}
        {!tasks.length && <p>마감일이 있는 업무가 없습니다.</p>}
      </div></>
    }
  }
}
