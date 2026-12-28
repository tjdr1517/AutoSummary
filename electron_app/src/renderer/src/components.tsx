import { calendarSource, calendarLabels, schoolKinds, canWrite, canEditShared, groupLabel, calendarSections, calendarOrigin, calendarName } from './calendar-sources'
import type { CalendarKind } from '../../shared/school'
import { schoolError, type SchoolState } from './school-hooks'
import { UploadMeter, messageFileSize } from './UploadMeter'
import type { UploadProgress } from '../../shared/upload-progress'
import { fileDrop } from './file-drop'
import { uniqueMessageFilenames, validMessageFilename } from '../../shared/message-filename'
import type { DraftContext, MessageDraft } from '../../shared/message-drafts'
import { localScheduleMinute, scheduleDelay, scheduleWindow } from '../../shared/message-schedule'
import { AppUpdates } from './AppUpdates'
import { NotificationAppearance, NotificationToneField } from './NotificationAppearance'
import type { SchoolAlertPreferences } from './school-notifications'
import { TimePicker } from './TimePicker'
import { DatePicker } from './DatePicker'
import { confirmAction } from './confirmation'
import { WorkIcon } from './work-icons'
import { FormattedMessageBody } from './FormattedMessageBody'
import { messageImageIds } from '../../shared/message-rich'
import { forwardedEditorHtml } from './message-forward'
import type { RichNode } from '../../shared/school'
import type { MessageComposeAsset } from '../../shared/types'
import './message-compose.css'
import { EventSchedule } from './EventSchedule'
import { filterRecipients, recipientIndex, toggleRecipients } from './message-recipients'
import { RecipientRoleSelector, RecipientStar, RecipientViews, recipientEmptyText, useRecipientTools } from './RecipientTools'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AppConfig, CalendarEvent, ConfigSecret, EventInput, Message, MessageAnalysis, MessengerContact, MessengerDirectory, RendererConfig, SendMessageResult, TrashedEvent } from '../../shared/types'
import { monthRows, longSpan, calendarDays, eventEndDate, eventInputForSave, eventTime, guessMessageDate, guessMessageTime, monthStart, monthTitle, recordOn, weekLayout, spanDates, shortDate, todayIso } from './date-utils'

function userErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  return message
    .replace(/^Error invoking remote method '[^']+': Error:\s*/i, '')
    .replace(/^Error:\s*/i, '')
}

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

type ActiveModal = {
  backdrop: HTMLDivElement
  dialog: HTMLElement
}

type ShellAccessibilityState = {
  inert: boolean
  ariaHidden: string | null
}

const activeModals: ActiveModal[] = []
const isolatedShells = new Map<HTMLElement, ShellAccessibilityState>()

function visibleFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => (
    !element.closest('[inert]')
    && element.getAttribute('aria-hidden') !== 'true'
    && element.getClientRects().length > 0
  ))
}

function focusModalStart(dialog: HTMLElement): void {
  const focusable = visibleFocusableElements(dialog)
  const preferred = focusable.find((element) => element.matches('[autofocus], [data-autofocus]'))
  ;(preferred ?? dialog).focus({ preventScroll: true })
}

function updateModalIsolation(): void {
  const topModal = activeModals.at(-1)

  if (topModal) {
    document.querySelectorAll<HTMLElement>('.app-shell, .overlay-shell').forEach((shell) => {
      if (!isolatedShells.has(shell)) {
        isolatedShells.set(shell, { inert: shell.inert, ariaHidden: shell.getAttribute('aria-hidden') })
      }
      shell.inert = true
      shell.setAttribute('aria-hidden', 'true')
    })
  } else {
    isolatedShells.forEach((state, shell) => {
      shell.inert = state.inert
      if (state.ariaHidden === null) shell.removeAttribute('aria-hidden')
      else shell.setAttribute('aria-hidden', state.ariaHidden)
    })
    isolatedShells.clear()
  }

  activeModals.forEach((modal, index) => {
    const isTop = modal === topModal
    modal.backdrop.inert = !isTop
    modal.backdrop.style.zIndex = String(1000 + index)
    if (isTop) modal.backdrop.removeAttribute('aria-hidden')
    else modal.backdrop.setAttribute('aria-hidden', 'true')
  })
}

export function WindowControls({ overlay = false }: { overlay?: boolean }): React.JSX.Element {
  return <div className="window-controls no-drag">
    <button type="button" className="window-minimize" title="최소화" aria-label="창 최소화" onClick={() => window.coolcalendar.windowAction('minimize')}>{overlay && '—'}</button>
    {!overlay && <button type="button" className="window-maximize" title="최대화 또는 이전 크기로 복원" aria-label="창 최대화 또는 복원" onClick={() => window.coolcalendar.windowAction('maximize')} />}
    <button type="button" className="window-close" title="닫기" aria-label="창 닫기" onClick={() => window.coolcalendar.windowAction('close')}>{overlay && '×'}</button>
  </div>
}

export function Modal({ title, subtitle, headerActions, children, onClose, size = 'medium' }: {
  title: string; subtitle?: string; headerActions?: ReactNode; children: ReactNode; onClose: () => void; size?: 'small' | 'medium' | 'large'
}): React.JSX.Element {
  const titleId = useId()
  const subtitleId = useId()
  const backdropRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
  )
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useLayoutEffect(() => {
    const backdrop = backdropRef.current
    const dialog = dialogRef.current
    if (!backdrop || !dialog) return

    const entry = { backdrop, dialog }
    activeModals.push(entry)
    focusModalStart(dialog)
    updateModalIsolation()

    const isTopModal = (): boolean => activeModals.at(-1) === entry
    const keydown = (event: KeyboardEvent): void => {
      if (!isTopModal()) return
      if (event.target instanceof Element && event.target.closest('[data-date-picker-popup], [data-time-picker-popup]')) return
      // Let the native picker handle Escape and Tab before the enclosing dialog.
      if (dialog.querySelector('select:open') || (event.key === 'Escape' && event.target instanceof Element && event.target.closest('select'))) return
      if (event.key === 'Escape' && dialog.querySelector(':popover-open:not([popover="manual"])')) return
      if (event.key === 'Escape' && event.target instanceof Element && event.target.closest('[data-handles-escape="true"]')) return
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        const manualPopover = dialog.querySelector<HTMLElement>('[popover="manual"]:popover-open')
        if (manualPopover) manualPopover.hidePopover()
        else onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const focusable = visibleFocusableElements(dialog)
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus({ preventScroll: true })
        return
      }

      const first = focusable[0]
      const last = focusable.at(-1)!
      const active = document.activeElement
      if (event.shiftKey && (active === dialog || active === first || !dialog.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === dialog || active === last || !dialog.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    const focusin = (event: FocusEvent): void => {
      if (!isTopModal() || !(event.target instanceof Node) || dialog.contains(event.target)) return
      focusModalStart(dialog)
    }

    document.addEventListener('keydown', keydown, true)
    document.addEventListener('focusin', focusin, true)
    return () => {
      document.removeEventListener('keydown', keydown, true)
      document.removeEventListener('focusin', focusin, true)
      const index = activeModals.indexOf(entry)
      const wasTopModal = index === activeModals.length - 1
      if (index >= 0) activeModals.splice(index, 1)
      updateModalIsolation()
      if (!wasTopModal) return
      const restoreTarget = restoreFocusRef.current
      queueMicrotask(() => {
        if (!restoreTarget?.isConnected) return
        const nextTop = activeModals.at(-1)
        if (!nextTop || nextTop.dialog.contains(restoreTarget)) restoreTarget.focus({ preventScroll: true })
      })
    }
  }, [])

  return createPortal(<div ref={backdropRef} className="modal-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget && activeModals.at(-1)?.backdrop === event.currentTarget
      && !dialogRef.current?.querySelector('[popover="manual"]:popover-open')) onCloseRef.current()
  }}>
    <section
      ref={dialogRef}
      className={`modal modal-${size}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={subtitle ? subtitleId : undefined}
      tabIndex={-1}
    >
      <header className="modal-head">
        <div><h2 id={titleId}>{title}</h2>{subtitle && <p id={subtitleId}>{subtitle}</p>}</div>
        {headerActions}
        <button className="icon-button" onClick={onClose} aria-label="닫기">×</button>
      </header>
      {children}
    </section>
  </div>, document.body)
}

// Spend only the spare vertical space between fixed multi-day bars. Never hide an
// additional appointment just to wrap the title of an earlier one.
function wrapMonthTitles(grid: HTMLElement) {
  const chips = Array.from(grid.querySelectorAll<HTMLElement>('.single-event'))
  const style = getComputedStyle(grid)
  const offset = parseInt(style.getPropertyValue('--month-offset')) || 32
  const line = parseInt(style.getPropertyValue('--title-line')) || 16
  const runs = new Map<string, typeof chips>()
  for (const chip of chips) {
    const key = chip.dataset.dayRun!
    if (!runs.has(key)) runs.set(key,[])
    runs.get(key)!.push(chip)
  }
  // Measure every title before changing layout, including when the side panel is toggled.
  grid.classList.add('measuring-titles')
  const needed = new Map(chips.map(chip => [chip, Math.min(3,Math.round(chip.querySelector('.event-chip-title')!.scrollHeight / line))]))
  const heights = new Map(Array.from(grid.querySelectorAll<HTMLElement>('.calendar-week'),week=>[week,week.querySelector<HTMLElement>('.day-cell')?.offsetHeight??week.clientHeight]))
  grid.classList.remove('measuring-titles')
  for (const run of runs.values()) {
    const last = run[run.length-1]
    const pitch=parseInt(getComputedStyle(last.parentElement!).getPropertyValue('--month-pitch'))||24
    const limit = Math.min(heights.get(last.parentElement!)!,offset + Number(last.dataset.nextLane)*pitch)
    let spare = Math.floor((limit - offset - (Number(last.dataset.lane)+1)*pitch) / line)
    const extra = run.map(()=>0)
    for (let pass=1;pass<=2 && spare>0;pass++) {
      run.forEach((chip,i)=>{
        if (spare>0 && needed.get(chip)!>pass) { extra[i]++; spare-- }
      })
    }
    let shift = 0
    run.forEach((chip,i)=>{
      // The last title can use any space left over, even after font rounding or a resize.
      const lines = Math.min(3,1+extra[i]+(chip===last ? Math.max(0,spare) : 0))
      chip.classList.toggle('tight-title',needed.get(chip)! > lines)
      chip.style.setProperty('--title-lines',String(lines))
      chip.style.setProperty('--title-shift',shift+'px')
      shift += extra[i]*line
    })
  }
}

export function CalendarBoard({ weekStyle, month, selectedDate, events, onSelectDate, onOpenEvent, header, compact = false, onMessageDrop, onShowMore }: {
  weekStyle: string; month: string; selectedDate: string; events: CalendarEvent[]; onSelectDate: (date: string) => void
  onOpenEvent: (event: CalendarEvent) => void; header: ReactNode; compact?: boolean
  onMessageDrop?: (date: string, messageKey: number) => void
  onShowMore?: (date: string,anchor:HTMLButtonElement,weekAction?:{expanded:boolean;toggle:()=>void}) => void
}): React.JSX.Element {
  const weekdays=weekStyle==='work' ? ['월','화','수','목','금'] : ['일','월','화','수','목','금','토']
  const columnCount=weekdays.length
  const gridTemplateColumns=weekStyle==='narrow'
    ? 'minmax(44px,.55fr) repeat(5,minmax(0,1fr)) minmax(44px,.55fr)'
    : `repeat(${columnCount},minmax(0,1fr))`
  const currentMonth = monthStart(month).slice(0, 7)
  const days = useMemo(() => {
    const grid = calendarDays(month)
    if (weekStyle==='work') {
      // Keep each row contiguous for weekLayout and omit weeks containing only out-of-month weekdays.
      return Array.from({length:6},(_,i)=>grid.slice(i*7+1,i*7+6))
        .filter(row=>row.some(day=>day.startsWith(currentMonth))).flat()
    }
    return grid[35].startsWith(currentMonth) ? grid : grid.slice(0, 35)
  }, [month,currentMonth,weekStyle])
  const weekCount = days.length / columnCount
  const today = todayIso()
  const defaultFocusDate = selectedDate.slice(0, 7) === currentMonth && days.includes(selectedDate)
    ? selectedDate
    : days.find((date) => date.slice(0, 7) === currentMonth) ?? days[0]
  const [tracedEvent, setTracedEvent] = useState<string>()
  const [focusedDate, setFocusedDate] = useState(defaultFocusDate)
  const [focusVisibleDate, setFocusVisibleDate] = useState<string | null>(null)
  const dayRefs = useRef(new Map<string, HTMLDivElement>())
  const gridRef = useRef<HTMLDivElement>(null)
  const [metrics,setMetrics]=useState({height:0,offset:32,pitch:24})
  useLayoutEffect(()=>{
    const grid=gridRef.current
    if(!grid)return
    const observer=new ResizeObserver(()=>{
      const css=getComputedStyle(grid)
      setMetrics({height:grid.clientHeight,offset:parseInt(css.getPropertyValue('--month-offset'))||32,
        pitch:parseInt(css.getPropertyValue('--month-pitch'))||24})
    })
    observer.observe(grid)
    return ()=>observer.disconnect()
  },[])
  const slices=useMemo(()=>Array.from({length:weekCount},(_,i)=>days.slice(i*columnCount,(i+1)*columnCount)),[days,weekCount,columnCount])
  const demand=useMemo(()=>slices.map(row=>Math.max(...weekLayout(row,events,Infinity,true).counts)),[slices,events])
  const [expandedDate,setExpandedDate]=useState<string>()
  useLayoutEffect(()=>{
    setExpandedDate(undefined)
    if(gridRef.current)gridRef.current.scrollTop=0
  },[currentMonth,weekStyle])
  const {weeks,gridTemplateRows}=useMemo(()=>{
    const {height,offset,pitch}=metrics
    const rows=monthRows(demand,height,offset,pitch,compact)
    const weeks=slices.map((row,i)=>{
      const {capacity,size}=rows[i]
      const base=weekLayout(row,events,capacity,true)
      const expanded=!!expandedDate && row.includes(expandedDate) && base.overflowSpans.length>0
      if(!expanded)return {...base,expanded,size}
      const layout=weekLayout(row,events,capacity,true,true)
      const lanes=layout.segments.reduce((max,segment)=>Math.max(max,segment.lane+1),0)
      return {...layout,expanded,size:Math.max(size,offset+lanes*pitch+4)}
    })
    return {weeks,gridTemplateRows:weeks.map(week=>week.size+'px').join(' ')}
  },[metrics,demand,slices,events,compact,expandedDate])
  useLayoutEffect(()=>{
    const grid=gridRef.current
    if(!grid || !expandedDate)return
    const row=grid.querySelector<HTMLElement>('.calendar-week[data-expanded]')
    if(!row){setExpandedDate(undefined);return}
    const observer=new ResizeObserver(()=>{
      const rect=row.getBoundingClientRect()
      const bounds=grid.getBoundingClientRect()
      if(rect.top<bounds.top || rect.bottom>bounds.bottom){
        row.scrollIntoView({block:rect.height>bounds.height?'start':'nearest',behavior:'instant'})
      }
    })
    observer.observe(row)
    return ()=>observer.disconnect()
  },[expandedDate,weeks])
  function toggleWeek(date:string,expanded:boolean){
    setExpandedDate(expanded?undefined:date)
    requestAnimationFrame(()=>dayRefs.current.get(date)?.querySelector<HTMLButtonElement>('.more-events')?.focus({preventScroll:true}))
  }
  useLayoutEffect(()=>{
    const grid=gridRef.current
    if(!grid || compact)return
    // Measure after the grid tracks and font metrics have settled.
    const observer=new ResizeObserver(()=>wrapMonthTitles(grid))
    grid.querySelectorAll('.calendar-week').forEach(row=>observer.observe(row))
    return ()=>observer.disconnect()
  },[weeks,compact])
  const dateFormatter = useMemo(() => new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
  }), [])
  const rovingDate = days.includes(focusedDate) ? focusedDate : defaultFocusDate

  useEffect(() => { setFocusedDate(defaultFocusDate) }, [defaultFocusDate])

  const moveDayFocus = (currentIndex: number, offset: number): void => {
    const targetIndex = Math.max(0, Math.min(days.length - 1, currentIndex + offset))
    const targetDate = days[targetIndex]
    if (!targetDate || targetDate === days[currentIndex]) return
    setFocusedDate(targetDate)
    requestAnimationFrame(() => dayRefs.current.get(targetDate)?.focus({ preventScroll: true }))
  }

  return <section data-week-style={weekStyle} className={`calendar-board month-board ${compact ? 'calendar-compact' : ''}`}>
    {header}
    <div className="weekday-row" style={{gridTemplateColumns}} aria-hidden="true">{weekdays.map((day) => <span key={day}>{day}</span>)}</div>
    <div ref={gridRef} className="calendar-grid" role="grid"
      onDragOver={e => { if (onMessageDrop) e.currentTarget.classList.add('dragging') }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('dragging') }}
      onDrop={e => e.currentTarget.classList.remove('dragging')} aria-label={`${monthTitle(month)} 달력`} aria-rowcount={weekCount} aria-colcount={columnCount} style={{gridTemplateRows}}>
      {weeks.map((week, rowIndex) => <div key={`week-${rowIndex}`} role="row" aria-rowindex={rowIndex + 1} className="calendar-week"
        data-expanded={week.expanded||undefined} style={{gridTemplateColumns}}
        onKeyDown={e=>{if(e.key==='Escape' && week.expanded && expandedDate){e.stopPropagation();toggleWeek(expandedDate,true)}}}>
        {days.slice(rowIndex * columnCount, (rowIndex+1) * columnCount).map((date, columnIndex) => {
          const index = rowIndex * columnCount + columnIndex
          const count = week.counts[columnIndex]
          const isOther = date.slice(0, 7) !== currentMonth
          const hidden = week.hidden[columnIndex]
          const dateLabel = `${dateFormatter.format(new Date(`${date}T12:00:00`))}, ${count > 0 ? `일정 ${count}개` : '일정 없음'}`
          return <div
            key={date}
            ref={(element) => {
              if (element) dayRefs.current.set(date, element)
              else dayRefs.current.delete(date)
            }}
            role="gridcell" data-day={date}
            aria-label={dateLabel}
            aria-current={date === today ? 'date' : undefined}
            aria-selected={date === selectedDate}
            aria-colindex={columnIndex + 1}
            tabIndex={date === rovingDate ? 0 : -1}
            className={`day-cell ${isOther ? 'day-other' : ''} ${date === selectedDate ? 'day-selected' : ''} ${date === today ? 'day-today' : ''}`}
            style={{ gridColumn: columnIndex + 1, outline: focusVisibleDate === date ? '2px solid var(--accent)' : undefined, outlineOffset: '-2px' }}
            onFocus={(event) => {
              if (event.target === event.currentTarget && event.currentTarget.matches(':focus-visible')) setFocusVisibleDate(date)
            }}
            onBlur={(event) => { if (event.target === event.currentTarget) setFocusVisibleDate(null) }}
            onClick={(event) => {
              setFocusedDate(date)
              onSelectDate(date)
              event.currentTarget.focus({ preventScroll: true })
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key === 'ArrowLeft') { event.preventDefault(); moveDayFocus(index, -1) }
              else if (event.key === 'ArrowRight') { event.preventDefault(); moveDayFocus(index, 1) }
              else if (event.key === 'ArrowUp') { event.preventDefault(); moveDayFocus(index, -columnCount) }
              else if (event.key === 'ArrowDown') { event.preventDefault(); moveDayFocus(index, columnCount) }
              else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelectDate(date) }
            }}
            onDragOver={(event) => { if (onMessageDrop) { event.preventDefault(); event.currentTarget.classList.add('drop-target') } }}
            onDragLeave={(event) => event.currentTarget.classList.remove('drop-target')}
            onDrop={(event) => {
              event.preventDefault()
              event.currentTarget.classList.remove('drop-target')
              const key = Number(event.dataTransfer.getData('application/x-coolcalendar-message'))
              if (key && onMessageDrop) onMessageDrop(date, key)
            }}
          >
            <span className={`day-number ${weekdays[columnIndex] === '일' ? 'sunday' : ''} ${weekdays[columnIndex] === '토' ? 'saturday' : ''}`}>{Number(date.slice(-2))}</span>
            {hidden>0 ? <button type="button" className="more-events" tabIndex={date===rovingDate?0:-1}
              aria-label={`추가 일정 ${hidden}개 모두 보기`} aria-haspopup="dialog"
              title={week.overflowSpans.filter(({event,end})=>event.date<=date && end>=date)
                .map(({event,end})=>event.title+' · '+spanDates(event.date,end)).join('\n') || '이 날짜의 일정 모두 보기'}
              onClick={e=>{
                e.stopPropagation()
                setFocusedDate(date)
                onSelectDate(date)
                onShowMore?.(date,e.currentTarget,week.expanded || week.overflowSpans.length
                  ? {expanded:week.expanded,toggle:()=>toggleWeek(date,week.expanded)} : undefined)
              }}>+{hidden}<span>개 더</span></button>
              : week.expanded && expandedDate===date && <button type="button" className="more-events week-collapse"
                aria-label="이 주 접기" title="이 주 접기 (Esc)" onClick={e=>{e.stopPropagation();toggleWeek(date,true)}}>
                <WorkIcon name="chevronUp" size={14}/>
              </button>}
          </div>
        })}
        {week.segments.map(({event, end, startCol, endCol, lane}) => {
          const start = days[rowIndex * columnCount + startCol]
          const last = days[rowIndex * columnCount + endCol]
          const continues = event.date < start
          const next = end > last
          const resumed=continues && weeks[rowIndex-1]?.overflowSpans.some(item=>item.event===event)
          const range = end > event.date ? `${shortDate(event.date)} ~ ${shortDate(end)}` : shortDate(start)
          const label = `${range} · ${eventTime(event)} ${event.title} · ${calendarName(event)}`
          const nextLane = end === event.date ? week.segments.reduce((limit,item) =>
            item.lane > lane && item.startCol <= startCol && startCol <= item.endCol && item.end > item.event.date
              ? Math.min(limit,item.lane) : limit, Infinity) : undefined
          return <button type="button" key={event.filePath+start} data-resumed={resumed||undefined} data-event={event.filePath} data-long={longSpan(event)||undefined}
            data-traced={tracedEvent===event.filePath || undefined}
            onMouseEnter={()=>{ if (continues || next) setTracedEvent(event.filePath) }}
            onMouseLeave={()=>setTracedEvent(undefined)}
            onFocus={e=>{ if ((continues || next) && e.currentTarget.matches(':focus-visible')) setTracedEvent(event.filePath) }}
            onBlur={()=>setTracedEvent(undefined)}
            data-weekend={weekdays[startCol]==='일' || weekdays[startCol]==='토'}
            data-day-run={end === event.date ? start+'-'+nextLane : undefined} data-lane={lane} data-next-lane={nextLane} data-calendar={calendarSource(event)} data-group={event.schoolEvent?.groupId}
            className={`event-chip ${end > event.date ? 'span-event' : 'single-event'} ${event.allDay ? 'all-day' : 'timed'} ${event.completed ? 'completed' : ''} ${continues ? 'from-prev' : ''} ${next ? 'to-next' : ''}`}
            style={{gridColumn: `${startCol + 1} / ${endCol + 2}`, marginTop: `calc(var(--month-offset, 29px) + ${lane} * var(--month-pitch, 24px) + var(--title-shift, 0px))`}}
            tabIndex={rovingDate >= start && rovingDate <= last ? 0 : -1}
            aria-label={label} aria-haspopup="dialog"
            onClick={e => {
              const clicked=e.detail && document.elementsFromPoint(e.clientX,e.clientY)
                .find(el=>el.matches('.day-cell'))?.getAttribute('data-day')
              const date=clicked || (rovingDate>=start && rovingDate<=last ? rovingDate : start)
              setFocusedDate(date)
              onSelectDate(date)
              onOpenEvent(recordOn(event,date))
            }}>
            <span className="event-chip-title">{!event.allDay && !continues && <b>{eventTime(event)} </b>}{event.filePath.startsWith('school-task:') ? event.title.replace(/^\[업무\]\s*/, '') : event.title}</span>
            {((next && (!continues || rowIndex===0)) || resumed || (week.expanded && end>event.date)) && <span className="span-dates">{spanDates(event.date,end)}</span>}
          </button>
        })}
      </div>)}
    </div>
  </section>
}

export function AiEventSuggestionModal({ message, analysis, remaining, onClose, onReview }: {
  message: Message; analysis: MessageAnalysis; remaining: number; onClose: () => void; onReview: () => void
}): React.JSX.Element {
  const proposedTitle = analysis.eventTitle || message.title || '메시지 일정'
  return <Modal
    title="일정 후보를 찾았습니다"
    subtitle={`${message.peer.replace(/;\s*$/, '') || '받은 메시지'}의 날짜와 내용을 저장 전에 확인해 주세요.`}
    onClose={onClose}
    size="small"
  >
    <div className="ai-suggestion-body">
      <div className="ai-suggestion-kicker"><span aria-hidden="true">일정</span><b>일정으로 등록할까요?</b></div>
      <section className="ai-suggestion-card" aria-label="일정 후보">
        <div className="ai-suggestion-date"><b>{shortDate(analysis.dueDate)}</b><span>{analysis.allDay ? '종일' : analysis.dueTime || '시간 미정'}</span></div>
        <div><h3>{proposedTitle}</h3><p>{analysis.summary || message.body || '메시지에서 일정 후보를 찾았습니다.'}</p></div>
      </section>
      {analysis.reason && <details className="ai-suggestion-reason"><summary>정리 기준</summary><p>{analysis.reason}</p></details>}
      <p className="ai-suggestion-note"><b>등록 전 확인</b><span>날짜와 시간을 확인한 뒤 직접 저장합니다. 확인 없이 등록되지는 않습니다.</span></p>
      {remaining > 0 && <p className="ai-suggestion-remaining">확인할 일정 후보가 {remaining}개 더 있습니다.</p>}
      <footer className="modal-actions ai-suggestion-actions"><button type="button" className="button secondary" onClick={onClose}>나중에</button><button type="button" className="button primary" data-autofocus onClick={onReview}>일정 검토</button></footer>
    </div>
  </Modal>
}

function suggestionDescription(message: Message, analysis: MessageAnalysis): string {
  const analysisLines = [
    analysis.summary && `메시지 정리: ${analysis.summary}`,
    analysis.reason && `판단 근거: ${analysis.reason}`
  ].filter(Boolean)
  const sourceLines = [
    `보낸 사람: ${message.peer.replace(/;\s*$/, '') || '알 수 없음'}`,
    message.title && `메시지 제목: ${message.title}`,
    message.body && `원문: ${message.body}`
  ].filter(Boolean)
  return [...analysisLines, ...(analysisLines.length && sourceLines.length ? [''] : []), ...sourceLines].join('\n').trim()
}

export function EventEditor({ event, date, initialTime, message, suggestion, onClose, onSaved, school, onSharedSaved, onAnnouncement, inline }: {
  inline?: { cancel:()=>void; showUnsaved:boolean }
  initialTime?: string
  onAnnouncement?: (id: string) => void
  school?: SchoolState; onSharedSaved?: (date: string, kind: CalendarKind, groupId?:string) => void
  event?: CalendarEvent; date?: string; message?: Message; suggestion?: MessageAnalysis; onClose: () => void; onSaved: (event: CalendarEvent) => void
}): React.JSX.Element {
  const shared = event?.schoolEvent
  const [kind, setKind] = useState<CalendarKind | 'personal'>(shared?.kind ?? 'personal')
  const data = school?.data
  const [groupId,setGroupId] = useState(shared?.groupId)
  const group = data?.calendar?.groups?.find(g=>g.id===groupId)
  const audience = group ? group.name + ' 구성원과 관리자' : shared?.selectedAudience ? '원본 공지 대상과 게시자·관리자' : '전 교직원'
  const noticeLink = shared?.announcementId && <button type="button" className="button secondary small" disabled={!school?.online}
    onClick={()=>{onClose();onAnnouncement?.(shared.announcementId!)}}>원본 공지 및 첨부파일 보기</button>
  const writable = kind === 'personal' || (school?.online && canWrite(data ?? null, kind, groupId)
    && (!shared || canEditShared(data ?? null,shared)))
  const author = data?.users.find(user => user.id === shared?.author)?.name || '교직원'
  const guessedTime = suggestion ? (suggestion.allDay ? '' : suggestion.dueTime) : message ? guessMessageTime(message) : initialTime || ''
  const dateWasGuessed = Boolean(message && !event && !date && !suggestion)
  const errorId = useId()
  const [form, setForm] = useState<EventInput>({
    filePath: event?.filePath,
    date: event?.date || suggestion?.dueDate || date || (message ? guessMessageDate(message) : todayIso()),
    title: event?.title || suggestion?.eventTitle || message?.title || '',
    description: event?.description || (message && suggestion ? suggestionDescription(message, suggestion) : ''),
    allDay: event?.allDay ?? suggestion?.allDay ?? !guessedTime,
    timeText: event ? (event.allDay ? '' : event.timeText) : suggestion?.allDay ? '' : guessedTime,
    endDate: event?.endDate ? eventEndDate(event) : '',
    endTimeText: event?.endTimeText || '',
    messageKey: event?.sourceMessageKey || (message?.archiveScope ? undefined : message?.key),
    messageDbId: event?.sourceMessageDbId
  })
  const [noteOpen,setNoteOpen]=useState(Boolean(form.description || message))
  const original=useRef(form).current
  const dirty=inline && (Object.keys(original) as (keyof EventInput)[]).some(key=>original[key]!==form[key])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof EventInput>(key: K, value: EventInput[K]): void => setForm((previous) => ({ ...previous, [key]: value }))
  const submit = async (submitEvent: FormEvent): Promise<void> => {
    submitEvent.preventDefault()
    if (!form.title.trim()) { setError('일정 제목을 입력해 주세요.'); return }
    if (form.endDate && form.endDate < form.date) { setError('종료 날짜는 시작 날짜보다 빠를 수 없습니다.'); return }
    if (!form.allDay && (!form.endDate || form.endDate === form.date) && form.endTimeText && form.timeText && form.endTimeText <= form.timeText) { setError('종료 시간이 시작 시간보다 늦어야 합니다. 자정을 넘기면 종료 날짜를 다음 날로 선택하세요.'); return }
    setSaving(true)
    try {
      const input = eventInputForSave(form)
      if (kind === 'personal') onSaved(await window.coolcalendar.saveEvent(input))
      else {
        if (!school || !writable) throw new Error('학교 연결과 등록 권한을 확인하세요.')
        const {title, description, date, endDate, allDay, timeText, endTimeText} = input
        await window.coolcalendar.school.request('change-calendar', {
          action: shared ? 'update' : 'create', id: shared?.id, version: shared?.version, kind, groupId,
          title, description, date, endDate, allDay, timeText, endTimeText
        })
        await school.refresh()
        onSharedSaved?.(date, kind, groupId)
      }
      onClose()
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }
  async function removeShared() {
    if (!shared || !school || !await confirmAction({title:'학교 일정을 삭제할까요?', description:'공유 대상 모두의 캘린더에서 삭제되며 복원할 수 없습니다.', confirmLabel:'일정 삭제', destructive:true})) return
    setSaving(true)
    try {
      await window.coolcalendar.school.request('change-calendar', {action:'delete', kind, groupId, id:shared.id, version:shared.version})
      await school.refresh()
      onClose()
    } catch (reason) { setError(schoolError(reason)); setSaving(false) }
  }
  if (!inline && shared && !writable && event) return <Modal title={calendarLabels[kind]} subtitle={audience+' · 작성자 '+author} onClose={onClose}>
    <section className="form-stack school-event-info">
      <strong>{event.title}</strong>
      {noticeLink}
      <span>{event.date} {eventTime(event)}{eventEndDate(event) !== event.date ? ' ~ '+eventEndDate(event) : ''}{event.endTimeText && ' ~ '+event.endTimeText}</span>
      {event.description && <div>{event.description}</div>}
      <footer className="modal-actions"><button className="button secondary" onClick={onClose}>닫기</button></footer>
    </section>
  </Modal>
  function updateSchedule(fields: Partial<EventInput>) {
    setForm(previous=>({...previous,...fields}))
    setError('')
  }
  const destination=<div className="event-destination" data-calendar={kind} data-group={groupId}>
    {!event && !message && data?.calendar && <label className="event-calendar"><i aria-hidden="true"/>
      <select aria-label="캘린더" className="calendar-select" value={groupId || kind} onChange={e => {
        const target = data.calendar?.groups?.find(g=>g.id===e.target.value)
        setGroupId(target?.id); setKind(target?.kind ?? e.target.value as typeof kind)
      }}>
        <option value="personal">개인 일정</option>
        {schoolKinds.map(key => <option key={key} value={key} disabled={!school?.online || !canWrite(data,key)}>
          {calendarLabels[key]}{school?.online && canWrite(data,key) ? '' : ' · 읽기 전용'}
        </option>)}
        {calendarSections(data).filter(section=>section.title!=='보관').map(section=><optgroup key={section.title} label={section.title}>
          {section.groups.map(g=><option key={g.id} value={g.id} disabled={!school?.online || !canWrite(data,g.kind,g.id)}>
            {groupLabel(data,g)}{calendarOrigin(data,g)==='겸임'?' · 겸임':''}{canWrite(data,g.kind,g.id)?'':' · 읽기 전용'}
          </option>)}
        </optgroup>)}
      </select></label>}
    {(event || message || !data?.calendar) && <strong>{group?.name || calendarLabels[kind]}</strong>}
    {shared && <span className="event-author" title={'작성자 '+author}>· {author}</span>}
    <span className="event-access"><WorkIcon name={kind==='personal'?'lock':'people'} size={15}/>
      {kind==='personal'?'나만 보기':audience+'에게 공개'}
    </span>
  </div>
  const body=<form className="event-editor" data-dirty={dirty} aria-busy={saving} data-calendar={kind} data-group={groupId} onSubmit={formEvent=>void submit(formEvent)}
      onKeyDown={e=>{
        if(e.key!=='Enter' || e.nativeEvent.isComposing)return
        if(e.ctrlKey || e.metaKey || (e.target instanceof HTMLTextAreaElement && e.target.classList.contains('event-title-input'))){
          e.preventDefault()
          if(!saving && writable)e.currentTarget.requestSubmit()
        }
      }}>
      <div className="event-fields">
        <textarea className="event-title-input" rows={1} autoFocus data-autofocus required aria-label="일정 제목"
          aria-invalid={Boolean(error && !form.title.trim())} aria-describedby={error ? errorId : undefined}
          value={form.title} onChange={e=>updateSchedule({title:e.target.value.replace(/[\r\n]+/g,' ')})}
          placeholder="일정 제목"/>
        {!event && destination}
        {!inline && noticeLink}
        <EventSchedule editor form={form} updateSchedule={updateSchedule} dateWasGuessed={dateWasGuessed}/>
        {noteOpen ? <label className="event-note"><span>메모</span>
          <textarea rows={2} autoFocus={!original.description && !message} value={form.description}
            onChange={e=>set('description',e.target.value)}
            placeholder={message?'비워 두면 원본 메시지가 자동으로 들어갑니다.':'메모 입력'}/>
        </label> : <button type="button" className="event-add-note" onClick={()=>setNoteOpen(true)}>
          <WorkIcon name="plus" size={16}/>메모 추가
        </button>}
      </div>
      <footer className="modal-actions">
        {error && <p id={errorId} className="form-error" role="alert">{error}</p>}
        {inline && !error && !writable && <p className="form-error" role="alert">학교 연결과 편집 권한을 확인해 주세요.</p>}
        {inline?.showUnsaved && dirty && writable && !error && <p className="event-unsaved" role="status">변경사항을 저장하거나 취소한 뒤 이동해 주세요.</p>}
        {shared && <button type="button" className="button event-remove" disabled={saving || !writable} onClick={() => void removeShared()}>
          <WorkIcon name="trash" size={16}/>삭제
        </button>}
        <button type="button" className="button event-cancel" disabled={saving} onClick={inline?.cancel ?? onClose}>취소</button>
        <button className="button primary" title="저장 (Ctrl+Enter)" disabled={saving || !writable}>{saving ? '저장 중…' : '저장'}</button>
      </footer>
    </form>
  if(inline)return <>
    <header className="modal-head">
      {destination}
      <button className="icon-button" aria-label="편집 취소" disabled={saving} onClick={inline.cancel}>×</button>
    </header>
    {body}
  </>
  return <Modal title={event ? '일정 수정' : suggestion ? '일정 후보 확인' : '일정 추가'}
    subtitle={suggestion ? '날짜와 내용을 확인하고 필요한 부분을 수정해 주세요.' : message ? `${message.peer}님의 메시지에서 일정을 만듭니다.` : undefined}
    headerActions={event ? destination : undefined} onClose={onClose}>
    {body}
  </Modal>
}

function NoticePolicyRow({ label, enabled, minutes, onChange, setting }: {
  setting?: string
  label: string; enabled: boolean; minutes: number; onChange: (enabled: boolean, minutes: number) => void
}): React.JSX.Element {
  return <label className="notice-policy-row"><span>{label}</span>
    <select data-setting={setting} aria-label={label + ' 수신 방식'} value={enabled ? minutes : 'off'} onChange={event => {
      const value = event.target.value
      onChange(value !== 'off', value === 'off' ? minutes : Number(value))
    }}>
      <option value="off">받지 않기</option><option value={0}>도착할 때만</option>
      {[5, 15, 30].map(value => <option key={value} value={value}>{value}분마다 재알림</option>)}
    </select>
  </label>
}

const settingsTabs = [['appearance', '화면', 'palette'], ['mail', '쪽지', 'mail'], ['notifications', '알림', 'activity'], ['general', '일반', 'settings'], ['labs', '실험실', 'tiles']] as const
type SettingsTab = typeof settingsTabs[number][0]
const settingsIndex: [SettingsTab, string, string, string][] = [
  ['appearance', '화면 테마', 'theme', '라이트 다크 모드 밝게 어둡게'],
  ['appearance', '글꼴과 글자 크기', 'font', '폰트 확대 축소 글씨 배율'],
  ['mail', '쪽지함 열기 방식', 'mail', '팝업 별도 창 읽기 통합 오른쪽 새 창'],
  ['mail', '쪽지 목록 간격', 'density', '메시지 읽기 환경 밀도 좁게 넓게 간결하게 편안하게'],
  ['mail', '쪽지 첨부파일', 'files', '자동 다운로드 저장 폴더 경로'],
  ['general', '앱 업데이트', 'update', '버전'],
  ['general', '데이터 연결', 'data', '쿨메신저 UDB 일정 폴더 캘린더'],
  ['general', '시작과 새로고침', 'startup', '주기 Windows 자동 실행 로그인'],
  ['general', '문제 해결', 'diagnostics', '쪽지 송수신 진단'],
  ['notifications', '쿨메신저 쪽지 알림', 'memo-alerts', '재알림 수신 방식'],
  ['notifications', '종류별 알림', 'policy', '재알림 학교 활동 대화 업무 공지'],
  ['notifications', '알림창 모양과 소리', 'notice', '미리보기 배경색 위치 크기 테스트 알림음'],
  ['labs', '메시지 정리', 'analysis', 'AI OpenAI API 키 모델 일정 후보 자동'],
  ['labs', '바탕화면 오버레이', 'overlay', '달력 불투명도 테마 글자 크기']
]

export function SettingsModal({ config, mailboxLocked, deliveryDiagnostics, schoolAlerts, onSaveSchoolAlerts, onClose, onSaved, notify }: {
  mailboxLocked?: boolean
  deliveryDiagnostics?: ReactNode
  schoolAlerts?: SchoolAlertPreferences; onSaveSchoolAlerts: (preferences: SchoolAlertPreferences) => void
  config: RendererConfig; onClose: () => void; onSaved: (config: RendererConfig) => void; notify: (message: string, kind?: 'success' | 'error') => void
}): React.JSX.Element {
  const [tab, setTab] = useState<SettingsTab>('appearance')
  const [draft, setDraft] = useState(config)
  const [schoolDraft, setSchoolDraft] = useState(schoolAlerts)
  const [secretEdits, setSecretEdits] = useState<Partial<Record<ConfigSecret, string>>>({})
  const [saving, setSaving] = useState(false)
  const appearanceCommitted = useRef(false)
  const settingsPanelId = useId()
  const pane = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const [destination, setDestination] = useState('')
  const [saveError, setSaveError] = useState('')
  const [horizontal, setHorizontal] = useState(() => window.matchMedia('(max-width: 680px)').matches)
  const [refresh, setRefresh] = useState(String(config.refreshSeconds))
  const invalidRefresh = !Number.isInteger(Number(refresh)) || Number(refresh) < 3 || Number(refresh) > 3600
  const changed = refresh !== String(config.refreshSeconds) || Object.keys(secretEdits).length > 0 ||
    JSON.stringify(draft) !== JSON.stringify(config) || JSON.stringify(schoolDraft) !== JSON.stringify(schoolAlerts)
  const searching = Boolean(search.trim())
  const keywords = search.trim().toLowerCase().split(/\s+/)
  const hits = settingsIndex.filter(([key, title, id, terms]) => (id !== 'diagnostics' || deliveryDiagnostics) &&
    keywords.every(word => [settingsTabs.find(t => t[0] === key)?.[1], title, terms].join(' ').toLowerCase().includes(word)))
  function visit(next: SettingsTab, id = ''): void {
    setSearch('')
    setTab(next)
    setDestination(id)
  }
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 680px)')
    const update = (): void => setHorizontal(mq.matches)
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  useLayoutEffect(() => {
    const panel = pane.current
    if (!panel || searching) return
    panel.scrollTop = 0
    if (!destination) return
    const target = panel.querySelector<HTMLElement>('[data-setting="' + destination + '"]')
    if (!target) return
    if (target instanceof HTMLDetailsElement) target.open = true
    if (!(target instanceof HTMLSelectElement)) target.tabIndex = -1
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }, [tab, searching, destination])
  async function requestClose(): Promise<void> {
    if (saving) return
    if (!changed || await confirmAction({ title: '변경한 설정을 버릴까요?', description: '저장하지 않은 모든 탭의 변경 사항이 사라집니다.', cancelLabel: '계속 편집', confirmLabel: '변경 버리기', destructive: true })) onClose()
  }
  const patch = <K extends keyof AppConfig>(key: K, value: AppConfig[K]): void => setDraft((current) => ({ ...current, [key]: value }))
  const selectTheme = (theme: AppConfig['uiTheme']): void => {
    patch('uiTheme', theme)
    document.documentElement.dataset.theme = theme
  }
  const selectDensity = (density: AppConfig['messageDensity']): void => {
    patch('messageDensity', density)
    document.documentElement.dataset.density = density
  }
  useEffect(() => () => {
    if (!appearanceCommitted.current) {
      document.documentElement.dataset.theme = config.uiTheme
      document.documentElement.dataset.density = config.messageDensity
    }
  }, [config.uiTheme, config.messageDensity])
  const choose = async (kind: 'db' | 'eventDir' | 'attachmentDir' | 'credentials', key: 'dbPath' | 'eventDir' | 'attachmentSaveDir' | 'googleCredentialsPath'): Promise<void> => {
    const path = await window.coolcalendar.choosePath(kind)
    if (path) patch(key, path)
  }
  function changeSecret(key: ConfigSecret, value: string | undefined): void {
    setSecretEdits(current => {
      const next = { ...current }
      if (value === undefined) delete next[key]
      else next[key] = value
      return next
    })
  }
  const saveDraft = async (): Promise<RendererConfig> => {
    const { openaiApiKey: _key, googleOauthClientSecret: _secret, ...settings } = draft
    const saved = await window.coolcalendar.saveConfig({ ...settings, refreshSeconds: Number(refresh), ...secretEdits })
    setSecretEdits({})
    return saved
  }
  const secretField = (key: ConfigSecret, label: string, stored: boolean, placeholder?: string): React.JSX.Element => {
    const removing = secretEdits[key] === ''
    return <>
      <label><span>{label}</span><input type="password" autoComplete="off" value={secretEdits[key] ?? ''} onChange={(event) => changeSecret(key, event.target.value || undefined)} placeholder={removing ? '저장 시 삭제' : stored ? '저장됨 · 교체하려면 입력' : placeholder} /></label>
      {stored && <button type="button" className="button secondary small align-start" onClick={() => changeSecret(key, removing ? undefined : '')}>{removing ? '삭제 취소' : `저장된 ${label} 삭제`}</button>}
    </>
  }
  const save = async (): Promise<void> => {
    if (saving) return
    if (invalidRefresh) {
      visit('general', 'startup')
      requestAnimationFrame(() => pane.current?.querySelector<HTMLInputElement>('.settings-refresh input')?.focus())
      return
    }
    setSaveError('')
    setSaving(true)
    try { const value = await saveDraft(); if (schoolDraft) onSaveSchoolAlerts(schoolDraft); appearanceCommitted.current = true; document.documentElement.dataset.theme = value.uiTheme; document.documentElement.dataset.density = value.messageDensity; onSaved(value); notify('설정을 저장했습니다.', 'success'); onClose() }
    catch (reason) { setSaveError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }
  return <Modal title="설정" onClose={() => void requestClose()} size="large" headerActions={
    <div className="settings-search">
      <WorkIcon name="search" size={16}/>
      <input aria-label="설정 검색" type="search" placeholder="설정 검색" value={search} disabled={saving}
        data-handles-escape={search ? 'true' : undefined}
        onChange={event => { setSearch(event.target.value); setDestination('') }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape' && search) { event.preventDefault(); setSearch('') }
          if (event.key === 'Enter' && searching && hits.length) visit(hits[0][0], hits[0][2])
        }}/>
    </div>
  }>
    <div className="settings-layout" inert={saving}>
      <nav className="settings-nav" role="tablist" aria-label="설정 영역" aria-orientation={horizontal ? 'horizontal' : 'vertical'}>
        {settingsTabs.map(([key, label, icon], index) => <button key={key} id={`${settingsPanelId}-${key}-tab`} role="tab" aria-selected={tab === key} aria-controls={`${settingsPanelId}-panel`} tabIndex={tab === key ? 0 : -1} className={tab === key ? 'active' : ''} onClick={() => visit(key)} onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 : (index + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + settingsTabs.length) % settingsTabs.length
          const next = settingsTabs[nextIndex][0]
          visit(next)
          requestAnimationFrame(() => document.getElementById(`${settingsPanelId}-${next}-tab`)?.focus())
        }}><WorkIcon name={icon} size={17}/>{label}</button>)}
      </nav>
      {searching && <div className="settings-results">
        <p role="status">{hits.length ? '검색 결과 ' + hits.length + '개' : '일치하는 설정이 없습니다. 다른 단어로 검색해 주세요.'}</p>
        {hits.map(([key, title, id]) => <button key={id} onClick={() => visit(key, id)}>
          <small>{settingsTabs.find(t => t[0] === key)?.[1]}</small>{title}<WorkIcon name="chevronRight" size={16}/>
        </button>)}
      </div>}
      <div ref={pane} hidden={searching} className="settings-pane" id={`${settingsPanelId}-panel`} role="tabpanel" aria-labelledby={`${settingsPanelId}-${tab}-tab`}>
        {tab === 'appearance' && <>
          <h3 data-setting="theme">화면 테마</h3><p className="setting-help">선택하면 바로 미리 볼 수 있습니다. 취소하면 원래 테마로 돌아갑니다.</p>
          <div className="theme-options">
            <button className={draft.uiTheme === 'light' ? 'active' : ''} onClick={() => selectTheme('light')} aria-pressed={draft.uiTheme === 'light'}>
              <span className="theme-preview theme-preview-light"><i /><i /><i /></span><span><b>밝게</b><small>기본</small></span>
            </button>
            <button className={draft.uiTheme === 'dark' ? 'active' : ''} onClick={() => selectTheme('dark')} aria-pressed={draft.uiTheme === 'dark'}>
              <span className="theme-preview theme-preview-dark"><i /><i /><i /></span><span><b>어둡게</b><small>저조도 환경</small></span>
            </button>
          </div>
          <section data-setting="font" className="typography-settings">
            <div>
              <h3>글자</h3>
              <p className="setting-help">저장하면 앱 전체에 적용됩니다.</p>
            </div>
            <div className="form-row typography-controls">
              <label><span>글꼴</span><select value={draft.uiFontFamily} onChange={(e) => patch('uiFontFamily', e.target.value as AppConfig['uiFontFamily'])}>
                <option value="coolcalendar">교무.zip 기본 글꼴</option>
                <option value="malgun">맑은 고딕</option>
                <option value="system">Windows 시스템 글꼴</option>
              </select></label>
              <RangeField label="글자 크기" value={draft.uiFontScale} min={90} max={135} unit="%" onChange={(value) => patch('uiFontScale', value)} />
            </div>
            <div className={`font-preview font-preview-${draft.uiFontFamily}`} style={{ fontSize: `${draft.uiFontScale / 100}rem` }}>
              <b>일정과 메시지를 편안하게 읽어보세요</b>
              <span>가나다라마바사 · ABC 123</span>
            </div>
          </section>
        </>}
        {tab === 'mail' && <>
          <section data-setting="mail" className="mail-preferences">
            <div className="mail-preferences-heading">
              <h3>쪽지함 열기 방식</h3>
              <button className="mail-notice-link" onClick={() => visit('notifications', 'memo-alerts')}>
                <WorkIcon name="activity" size={15}/>쪽지 알림
                <span>{!draft.memoNotifications ? '꺼짐' : draft.memoReminderMinutes ? draft.memoReminderMinutes + '분마다 재알림' : '도착할 때만'}</span>
                <WorkIcon name="chevronRight" size={14}/>
              </button>
            </div>
            <div className="density-options" role="group" aria-label="쪽지 열기 방식">
              <button type="button" className={draft.mailWindowMode !== 'popup' ? 'active' : ''} aria-pressed={draft.mailWindowMode !== 'popup'} onClick={() => patch('mailWindowMode', 'integrated')}><b>통합 모드</b><small>앱 안에서 쪽지함 열기</small></button>
              <button type="button" className={draft.mailWindowMode === 'popup' ? 'active' : ''} aria-pressed={draft.mailWindowMode === 'popup'} onClick={() => patch('mailWindowMode', 'popup')}><b>팝업 모드</b><small>별도 창에서 쪽지함 열기</small></button>
            </div>
            {draft.mailWindowMode === 'popup' && <>
              <h4>팝업에서 쪽지 읽기</h4>
              <div className="density-options" role="group" aria-label="팝업에서 쪽지 읽기">
                <button type="button" className={draft.popupReaderMode !== 'right' ? 'active' : ''} aria-pressed={draft.popupReaderMode !== 'right'} onClick={() => patch('popupReaderMode', 'window')}><b>새 창으로 열기</b><small>쪽지마다 따로 보기</small></button>
                <button type="button" className={draft.popupReaderMode === 'right' ? 'active' : ''} aria-pressed={draft.popupReaderMode === 'right'} onClick={() => patch('popupReaderMode', 'right')}><b>오른쪽에 붙여 보기</b><small>목록 옆에서 바로 읽기</small></button>
              </div>
              <p className="setting-help">↑ ↓ 키로 이전 쪽지와 다음 쪽지를 읽을 수 있습니다.</p>
            </>}
          </section>
          <section data-setting="density" className="mail-preferences">
            <h3>쪽지 목록 간격</h3>
            <div className="density-options" role="group" aria-label="쪽지 목록 간격">
              <button className={draft.messageDensity === 'comfortable' ? 'active' : ''} aria-pressed={draft.messageDensity === 'comfortable'} onClick={() => selectDensity('comfortable')}><b>편안하게</b><small>본문 두 줄</small></button>
              <button className={draft.messageDensity === 'compact' ? 'active' : ''} aria-pressed={draft.messageDensity === 'compact'} onClick={() => selectDensity('compact')}><b>간결하게</b><small>본문 한 줄</small></button>
            </div>
          </section>
          <section data-setting="files" className="mail-preferences">
            <h3>첨부파일</h3>
            <ToggleRow label="받은 쪽지 첨부파일 자동 다운로드" description="새 쪽지가 도착하면 첨부파일을 지정한 폴더에 한 번만 저장합니다." value={draft.autoSaveAttachments} onChange={(value) => patch('autoSaveAttachments', value)} />
            <PathField label="쪽지 첨부파일 저장 폴더" value={draft.attachmentSaveDir} onChoose={() => void choose('attachmentDir', 'attachmentSaveDir')} />
            <p className="setting-help">다른 폴더에 저장하려면 파일 옆의 ▾에서 ‘다른 이름으로 저장’을 선택하세요.</p>
          </section>
        </>}
        {tab === 'notifications' && <>
          <section data-setting="policy" className="notice-policies" aria-label="종류별 알림">
            <h3>종류별 알림</h3>
            <p className="setting-help">재알림을 선택하면 읽을 때까지 선택한 간격으로 알려드려요.</p>
            <NoticePolicyRow setting="memo-alerts" label="쿨메신저 쪽지" enabled={draft.memoNotifications} minutes={draft.memoReminderMinutes}
              onChange={(memoNotifications, memoReminderMinutes) => setDraft(current => ({ ...current, memoNotifications, memoReminderMinutes }))}/>
            {schoolDraft && <div className="notice-school">
              <ToggleRow label="학교 활동 알림" description="이 학교 계정의 대화·업무·공지" value={schoolDraft.enabled}
                onChange={enabled => setSchoolDraft({ ...schoolDraft, enabled })}/>
              {schoolDraft.enabled && ([['chats', '대화와 멘션'], ['tasks', '업무 배정과 변경'], ['announcements', '학교 공지와 일정']] as const).map(([key, label]) =>
                <NoticePolicyRow key={key} label={label} enabled={schoolDraft[key]} minutes={schoolDraft.reminders?.[key] ?? 0}
                  onChange={(enabled, minutes) => setSchoolDraft({ ...schoolDraft, [key]: enabled, reminders: { ...schoolDraft.reminders, [key]: minutes } })}/>)}
            </div>}
          </section>
          <details data-setting="notice" className="notice-options">
            <summary>알림창 모양과 소리<WorkIcon name="chevronDown" size={16}/></summary>
            <div className="notice-options-body">
              <ToggleRow label="내용 미리보기" description="알림에 보낸 사람과 내용을 표시합니다." value={draft.notificationPreview} onChange={value => patch('notificationPreview', value)}/>
              <ToggleRow label="알림 소리" description="알림이 도착하면 소리를 냅니다." value={draft.notificationSound} onChange={value => patch('notificationSound', value)}/>
              <NotificationToneField style={draft} onChange={tone => patch('notificationTone', tone)}/>
              <NotificationAppearance style={draft} onChange={changes => setDraft(current => ({ ...current, ...changes }))}/>
            </div>
          </details>
        </>}
        {tab === 'general' && <>
          <div data-setting="update"><AppUpdates /></div>
          <div className="settings-section-divider" />
          <h3 data-setting="data">데이터 연결</h3><p className="setting-help">기존 CoolMessenger 데이터와 ICS 일정 폴더를 그대로 사용합니다.</p>
          {!mailboxLocked && <PathField label="CoolMessenger UDB" value={draft.dbPath} onChoose={() => void choose('db', 'dbPath')} />}
          {draft.googleCalendarEnabled ? <p>Google 캘린더 연결 중에는 계정별 일정 폴더를 사용합니다. 캘린더 상단에서 연결을 관리하세요.</p> :
            <PathField label="일정 폴더" value={draft.eventDir} onChoose={() => void choose('eventDir', 'eventDir')} />}
          <div className="settings-section-divider" />
          <h3 data-setting="startup">시작과 새로고침</h3>
          <label className="settings-refresh"><span>새로고침 주기 (3~3,600초)</span>
            <input type="number" min={3} max={3600} aria-invalid={invalidRefresh} value={refresh} onChange={e => setRefresh(e.target.value)}/>
          </label>
          {invalidRefresh && <p className="work-form-error" role="alert">3~3,600 사이의 정수를 입력해 주세요.</p>}
          <ToggleRow label="Windows 시작 시 자동 실행" description="로그인하면 교무.zip을 백그라운드에서 시작합니다." value={draft.launchAtLogin} onChange={(value) => patch('launchAtLogin', value)} />
          {deliveryDiagnostics && <>
            <div className="settings-section-divider" />
            <h3 data-setting="diagnostics">문제 해결</h3>
            {deliveryDiagnostics}
          </>}
        </>}
        {tab === 'labs' && <>
          <h3>실험실</h3><p className="setting-help">아직 시험 중인 기능입니다. 사용할 기능을 켜고 설정을 저장하세요.</p>
          <section data-setting="analysis" className="lab-feature">
            <ToggleRow label="메시지 정리" description="쪽지에서 핵심 내용과 일정 후보를 확인합니다." value={draft.messageAnalysisEnabled} onChange={value => patch('messageAnalysisEnabled', value)} />
            {draft.messageAnalysisEnabled && <div className="lab-options">
          {secretField('openaiApiKey', 'OpenAI API 키', config.hasOpenaiApiKey, '환경 변수 OPENAI_API_KEY도 사용할 수 있습니다.')}
          <label><span>모델</span><input value={draft.openaiModel} onChange={(e) => patch('openaiModel', e.target.value)} /></label>
          <ToggleRow label="새 메시지 자동 정리" description="켜 둔 동안 도착한 메시지를 처리하며, 앱을 다시 열면 이어서 정리합니다." value={draft.aiAutoEnabled} onChange={(value) => patch('aiAutoEnabled', value)} />
          <ToggleRow label="일정 후보 알림" description="등록할 수 있는 일정 후보가 있으면 저장 전에 확인 창을 엽니다." value={draft.aiEventSuggestionPopup} onChange={(value) => patch('aiEventSuggestionPopup', value)} />
            </div>}
          </section>
          <section data-setting="overlay" className="lab-feature">
            <ToggleRow label="바탕화면 오버레이" description="상단에 바탕화면 버튼을 표시해 월간 캘린더를 열 수 있습니다." value={draft.overlayEnabled} onChange={value => patch('overlayEnabled', value)} />
            {draft.overlayEnabled && <div className="lab-options">
          <label><span>테마</span><select value={draft.overlayTheme} onChange={(e) => patch('overlayTheme', e.target.value as AppConfig['overlayTheme'])}><option value="black">블랙</option><option value="navy">네이비</option><option value="glass">글래스</option></select></label>
          <RangeField label="불투명도" value={draft.overlayOpacity} min={20} max={100} unit="%" onChange={(value) => patch('overlayOpacity', value)} />
          <RangeField label="글자 크기" value={draft.overlayFontScale} min={75} max={150} unit="%" onChange={(value) => patch('overlayFontScale', value)} />
            </div>}
          </section>
        </>}
      </div>
    </div>
    {saveError && <div className="settings-save-error" role="alert">{saveError}</div>}
    <footer className="modal-actions settings-actions">
      <span role="status">{invalidRefresh ? '새로고침 주기를 확인해 주세요.' : changed ? '저장하지 않은 변경 사항이 있습니다.' : ''}</span>
      <button className="button secondary" disabled={saving} onClick={onClose}>취소</button>
      <button className="button primary" disabled={saving} onClick={() => void save()}>{saving ? '저장 중…' : invalidRefresh ? '입력 확인' : '설정 저장'}</button>
    </footer>
  </Modal>
}

function PathField({ label, value, onChoose }: { label: string; value: string; onChoose: () => void }): React.JSX.Element {
  return <label><span>{label}</span><div className="path-field"><input value={value} title={value} readOnly /><button type="button" onClick={onChoose}>찾기</button></div></label>
}

function ToggleRow({ label, description, value, onChange }: { label: string; description: string; value: boolean; onChange: (value: boolean) => void }): React.JSX.Element {
  const labelId = useId()
  const descriptionId = useId()
  return <div className="toggle-row"><div><b id={labelId}>{label}</b><span id={descriptionId}>{description}</span></div><button type="button" role="switch" aria-checked={value} aria-labelledby={labelId} aria-describedby={descriptionId} className={`switch ${value ? 'on' : ''}`} onClick={() => onChange(!value)}><i aria-hidden="true" /></button></div>
}

function RangeField({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit: string; onChange: (value: number) => void }): React.JSX.Element {
  return <label><span>{label} · {value}{unit}</span><input className="range" type="range" value={value} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} /></label>
}

export function ComposeMessageModal({ editor: MessageRichEditor, directory, mailboxId, initialRecipientKey, original, workspace, onClose, onSent }: {
  editor: typeof import('./MessageRichEditor').MessageRichEditor
  directory: MessengerDirectory
  mailboxId: string
  initialRecipientKey?: number
  original?: Message
  workspace?: DraftContext
  onClose: () => void
  onSent: (result: SendMessageResult) => void
}): React.JSX.Element {
  const initial = workspace?.draft
  const forwarding = workspace?.forward === true
  const forwardContent = workspace?.forwardContent
  const resending = workspace?.resend === true
  const reply = forwarding || resending ? undefined : original
  const restored = useMemo(() => {
    if (!initial && original && forwardContent) return forwardedEditorHtml(original, forwardContent, !resending)
    const byId = new Map(workspace?.assets.map(asset => [asset.id, asset]))
    function hydrate(node: RichNode): RichNode {
      if (node.type === 'image' || node.type === 'emoticon') return { ...node, attrs: { ...node.attrs, src: byId.get(String(node.attrs?.fileId))?.dataUrl } }
      return node.content ? { ...node, content: node.content.map(hydrate) } : node
    }
    return initial ? hydrate(initial.richBody) : undefined
  }, [initial, original, forwardContent, resending, workspace?.assets])
  const [pinned, setPinned] = useState(Boolean(workspace?.pinned))
  const [saveStatus, setSaveStatus] = useState(initial ? '임시저장됨' : '')
  const [selectedKeys, setSelectedKeys] = useState<number[]>(() => initial?.recipientKeys ?? workspace?.recipientKeys ?? (directory.contacts.some((contact) => contact.key === initialRecipientKey) ? [initialRecipientKey!] : []))
  const [ccKeys, setCcKeys] = useState<number[]>(() => initial ? initial.ccKeys ?? [] :
    resending ? original?.receipts.filter(r => r.cc).map(r => r.memberKey) ?? [] : [])
  const [cc, setCc] = useState(false)
  const [title, setTitle] = useState(() => {
    if (initial) return initial.title
    if (!original) return ''
    if (resending) return original.title
    if (forwarding) return (/^fwd?:/i.test(original.title) ? original.title : `FW: ${original.title || '(제목 없음)'}`).slice(0, 200)
    return /^re:/i.test(original.title) ? original.title : `Re: ${original.title || '(제목 없음)'}`
  })
  const [includeOriginal, setIncludeOriginal] = useState(initial?.includeOriginal ?? true)
  const [scheduled, setScheduled] = useState(initial?.scheduled ?? false)
  const [reservation, setReservation] = useState(initial?.reservation ?? '')
  const bounds = scheduleWindow()
  const [reservationDate, reservationTime] = reservation.split('T')
  const [originalText, setOriginalText] = useState<string | null>(null)
  const [body, setBody] = useState(initial?.body ?? '')
  const [richBody, setRichBody] = useState<RichNode>(initial?.richBody ?? { type: 'doc', content: [{ type: 'paragraph' }] })
  const [files, setFiles] = useState<MessageComposeAsset[]>(() => {
    const items = workspace?.assets || []
    if (!initial) return items.filter(item => forwardContent && !item.dataUrl)
    const byId = new Map(items.map(item => [item.id, item]))
    return initial.attachmentIds.flatMap(id => byId.get(id) || [])
  })
  const [attachmentNames, setAttachmentNames] = useState<Record<string, string>>(initial?.attachmentNames || {})
  const [acknowledgeMissingFiles, setAcknowledgeMissingFiles] = useState(false)
  const [acknowledgeIncompleteRecipients, setAcknowledgeIncompleteRecipients] = useState(false)
  const incompleteRecipients = resending && original?.incompleteRecipients
  const pendingReview = Boolean((workspace?.forwardMissingFiles?.length && !acknowledgeMissingFiles) ||
    (incompleteRecipients && !acknowledgeIncompleteRecipients))
  useEffect(() => setAcknowledgeIncompleteRecipients(false), [selectedKeys, ccKeys])
  const requestedNames = useMemo(() => files.map(file => attachmentNames[file.id] ?? file.name), [files, attachmentNames])
  const deliveryNames = useMemo(() => uniqueMessageFilenames(requestedNames), [requestedNames])
  const [editingFile, setEditingFile] = useState<{ id: string; before: string } | null>(null)
  const [picking, setPicking] = useState(false)
  const [peopleOpen, setPeopleOpen] = useState(() => !(initialRecipientKey || initial?.recipientKeys.length) && !window.matchMedia('(max-width: 700px)').matches)
  const [allChips, setAllChips] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const directoryToggle = useRef<HTMLButtonElement>(null)
  const peoplePanelId = useId()
  const attachmentListId = useId()
  const focusPeopleControl = useRef(false)
  useLayoutEffect(() => {
    if (!focusPeopleControl.current) return
    focusPeopleControl.current = false
    ;(peopleOpen ? searchRef.current : directoryToggle.current)?.focus()
  }, [peopleOpen])
  const showPeople = useCallback((open: boolean) => {
    focusPeopleControl.current = true
    setPeopleOpen(open)
  }, [])
  const assets = useRef<string[]>([])
  const mounted = useRef(true)
  const sendingRef = useRef(false)
  const dirtyRef = useRef(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [sendFailed, setSendFailed] = useState(Boolean(workspace?.uncertain))
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (!workspace) void window.coolcalendar.discardMessageAssets(assets.current).catch(() => undefined) } }, [])
  const inlineImages = messageImageIds(richBody).length
  const containsTable = richBody.content?.some(node => node.type === 'table')
  const hasContent = Boolean(body.trim() || inlineImages || containsTable || files.length)
  const quoting = Boolean(reply && includeOriginal)
  const quote = reply && includeOriginal ? [
    '원문 쪽지', `보낸 사람: ${reply.peer || '알 수 없음'}`,
    ...(reply.whenText ? [reply.whenText] : []),
    `제목: ${reply.title || '(제목 없음)'}`, '', originalText ?? reply.body
  ].join('\n').trimEnd() : ''
  const replyBody = body.trim() || (inlineImages ? '[사진]' : containsTable ? '[표]' : files.length ? '[첨부파일]' : '')
  const sendBody = quoting ? `${replyBody}\n\n─────\n${quote}` : replyBody
  const tooLong = body.length > 20_000 || sendBody.length > 20_000
  const bodyNotice = tooLong ? (quoting ? '원문 포함을 해제하거나 답장을 줄여 주세요.' : '본문은 20,000자까지 보낼 수 있습니다.')
    : quoting ? '원문 포함' : inlineImages ? `본문 이미지 ${inlineImages}개` : ''
  dirtyRef.current = hasContent || Boolean(title.trim())
  const draft = useMemo<MessageDraft>(() => ({ recipientKeys: selectedKeys, ccKeys, title, body, richBody, attachmentIds: files.map(file => file.id), attachmentNames, scheduled, reservation, includeOriginal }),
    [selectedKeys, ccKeys, title, body, richBody, files, attachmentNames, scheduled, reservation, includeOriginal])
  const lastSaved = useRef<MessageDraft | undefined>(initial ? draft : undefined)
  const firstDraft = useRef(draft)
  const latest = useRef(draft)
  latest.current = draft
  const worthSaving = Boolean(initial || draft !== firstDraft.current)
  const closing = useRef(false)
  const closePending = useRef(false)
  async function saveDraft(value: MessageDraft, force = false): Promise<void> {
    if (!workspace || sendFailed || (!force && (lastSaved.current === value || (!worthSaving && !lastSaved.current)))) return
    setSaveStatus('저장 중…')
    try {
      await window.coolcalendar.drafts.save(value)
      lastSaved.current = value
      if (mounted.current && latest.current === value) setSaveStatus('임시저장됨')
    } catch (reason) {
      if (mounted.current) setSaveStatus('저장 실패')
      throw reason
    }
  }
  useEffect(() => {
    if (!workspace || closing.current || sendingRef.current || sendFailed || draft === lastSaved.current || (!worthSaving && !lastSaved.current)) return
    setSaveStatus('저장 중…')
    const timer = setTimeout(() => { if (!closing.current && !sendingRef.current) void saveDraft(draft).catch(reason => setError(userErrorMessage(reason))) }, 400)
    return () => clearTimeout(timer)
  }, [draft, workspace, sendFailed])
  async function closeDraft(): Promise<void> {
    if (closing.current) return
    if (sendingRef.current || picking) { closePending.current = true; return }
    closing.current = true
    try { await saveDraft(latest.current); await window.coolcalendar.drafts.close() }
    catch (reason) { closing.current = false; setError(userErrorMessage(reason)) }
  }
  const requestClose = (): void => {
    if (workspace) { void closeDraft(); return }
    if (sendingRef.current || picking) return
    if (dirtyRef.current) setDiscardOpen(true); else onClose()
  }
  const handleClose = useRef(requestClose)
  handleClose.current = requestClose
  useLayoutEffect(() => workspace ? window.coolcalendar.on('composer-close-request', () => handleClose.current()) : undefined, [workspace])
  async function chooseAssets(kind: 'image' | 'file' | { emoticon: string }, dropped?: File[]): Promise<MessageComposeAsset[]> {
    if (picking || sendingRef.current) return []
    setPicking(true); setError('')
    try {
      const chosen = typeof kind === 'object' ? [await window.coolcalendar.prepareMessageEmoticon(kind.emoticon)] : await window.coolcalendar.chooseMessageAssets(kind, dropped)
      if (!mounted.current) { if (!workspace) await window.coolcalendar.discardMessageAssets(chosen.map(file => file.id)); return [] }
      assets.current.push(...chosen.map(file => file.id))
      if (kind === 'file') setFiles(current => [...current, ...chosen])
      return chosen
    } catch (reason) { setError(userErrorMessage(reason)); return [] }
    finally { if (mounted.current) setPicking(false) }
  }
  function removeFile(file: MessageComposeAsset): void {
    setFiles(current => current.filter(item => item.id !== file.id))
    renameFile(file, file.name)
    assets.current = assets.current.filter(id => id !== file.id)
    if (!workspace) void window.coolcalendar.discardMessageAssets([file.id]).catch(() => undefined)
  }

  function renameFile(file: MessageComposeAsset, name: string): void {
    setAttachmentNames(current => {
      const next = { ...current }
      if (name === file.name) delete next[file.id]
      else next[file.id] = name
      return next
    })
  }

  function moveFile(id: string, offset: number): void {
    setFiles(current => {
      const from = current.findIndex(file => file.id === id)
      const to = from + offset
      if (from < 0 || to < 0 || to >= current.length) return current
      const next = [...current]
      next.splice(to, 0, ...next.splice(from, 1))
      return next
    })
  }

  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null)
  const [sending, setSending] = useState(false)
  useEffect(() => {
    if (!picking && !sending && closePending.current) { closePending.current = false; handleClose.current() }
  }, [picking, sending])
  const [error, setError] = useState(workspace?.uncertain ? '발송 결과 확인이 필요한 초안입니다. 보낸 쪽지에서 전송 여부를 확인해 주세요.' : '')
  const [clientSendId] = useState(() => workspace?.id || crypto.randomUUID())
  const index = useMemo(() => recipientIndex(directory), [directory.contacts, directory.groups, directory.currentUserKey])
  const { selected, missing } = useMemo(() => {
    const keys = new Set(selectedKeys)
    const available = index.contacts.filter(contact => keys.has(contact.key))
    const missing = [...selectedKeys, ...ccKeys].filter(key => !index.byKey.has(key))
    const unknown = missing.filter(key => keys.has(key)).map(key => ({
      key, name: (resending && original?.receipts.find(receipt => receipt.memberKey === key)?.recipient) || `미확인 수신자 ${key}`
    }))
    return { selected: [...available, ...unknown], missing }
  }, [index, selectedKeys, ccKeys, resending, original?.receipts])
  const locked = sending || sendFailed
  const recipientFields = useMemo(() => {
    const shownContacts = allChips ? selected : selected.slice(0, 3)
    return <>
      <div className="compose-selected">
        <span className="compose-field-label">받는 사람</span>
        <div className="compose-recipient-chips">
          {selected.length === 0 && peopleOpen && <small>조직도에서 선택하세요</small>}
          {shownContacts.map(contact => <button type="button" disabled={locked} key={contact.key} aria-label={`${contact.name} 받는 사람에서 제거`} onClick={() => setSelectedKeys(keys => keys.filter(key => key !== contact.key))}>{contact.name}<WorkIcon name="close" size={11}/></button>)}
          {selected.length > 3 && <button type="button" className="compose-more-recipients" aria-expanded={allChips} onClick={() => setAllChips(open => !open)}>{allChips ? '접기' : `외 ${selected.length - 3}명`}</button>}
        </div>
        <button type="button" className="compose-people-toggle" ref={directoryToggle} aria-controls={peoplePanelId} aria-expanded={peopleOpen} onClick={() => { setCc(false); showPeople(!peopleOpen || cc) }}>
          <WorkIcon name="people" size={15}/>{peopleOpen && cc ? '받는 사람 선택' : peopleOpen ? '조직도 접기' : selected.length ? '조직도' : '받는 사람 선택'}
        </button>
      </div>
      <div className="compose-selected compose-cc">
        <span className="compose-field-label">참조</span>
        <div className="compose-recipient-chips">
          {ccKeys.map(key => {
            const name = index.byKey.get(key)?.name ?? original?.receipts.find(r => r.memberKey === key)?.recipient ?? `미확인 수신자 ${key}`
            return <button type="button" disabled={locked} key={key} aria-label={name + ' 참조에서 제거'}
              onClick={() => setCcKeys(keys => keys.filter(k => k !== key))}>{name}<WorkIcon name="close" size={11}/></button>
          })}
        </div>
        <button type="button" className="compose-people-toggle" disabled={locked} aria-controls={peoplePanelId}
          aria-pressed={cc && peopleOpen} onClick={() => { setCc(true); showPeople(true); if (peopleOpen) searchRef.current?.focus() }}>
          <WorkIcon name="plus" size={14}/>참조 추가
        </button>
      </div>
    </>
  }, [allChips, selected, peopleOpen, locked, peoplePanelId, cc, showPeople, ccKeys, index, original?.receipts])

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (sendingRef.current || picking || sendFailed || pendingReview) return
    if (missing.length) { setError('조직도에서 확인할 수 없는 받는 사람을 제거한 뒤 보내 주세요.'); return }
    if (selected.length === 0) { setError('받는 사람을 선택해 주세요.'); return }
    if (!hasContent) { setError('내용을 입력하거나 사진·파일을 첨부해 주세요.'); return }
    const invalidFile = files.find(file => attachmentNames[file.id] !== undefined && !validMessageFilename(attachmentNames[file.id]))
    if (invalidFile) {
      setEditingFile({ id: invalidFile.id, before: attachmentNames[invalidFile.id] })
      setError('첨부파일 이름을 확인해 주세요. Windows에서 사용할 수 있는 파일 이름을 입력하세요.')
      return
    }
    if (quoting && originalText === null) return
    if (tooLong) { setError('본문은 원문을 포함해 20,000자까지 보낼 수 있습니다.'); return }
    let scheduledFor: string | undefined
    if (scheduled) {
      try {
        scheduleDelay(reservation)
        scheduledFor = new Date(reservation).toISOString()
      } catch (reason) { setError(userErrorMessage(reason)); return }
    }
    setUploadProgress(null)
    sendingRef.current = true
    setSending(true)
    setError('')
    try {
      if (workspace) await saveDraft(draft, true)
      const blocks = richBody.content ?? []
      // A file-only reply replaces the editor's blank paragraphs with its
      // caption. Keep actual formatting, tables and inline images intact.
      const fileOnly = files.length > 0 && !body.trim() && blocks.every(block =>
        block.type === 'paragraph' && (block.content ?? []).every(child =>
          child.type === 'hardBreak' || (child.type === 'text' && !child.text?.trim())))
      const result = await window.coolcalendar.sendMessage({
        recipientKeys: selected.map((contact) => contact.key),
        ccKeys,
        title: title.trim() || body.trim().split(/\r?\n/, 1)[0].slice(0, 80) || (inlineImages ? '사진을 보냈습니다' : containsTable ? '표를 보냈습니다' : '파일을 보냈습니다'),
        body: sendBody,
        richBody: quoting ? { ...richBody, content: [
          ...(fileOnly ? [] : blocks),
          ...(!body.trim() && !inlineImages ? [{ type: 'paragraph', content: [{ type: 'text', text: replyBody }] }] : []),
          { type: 'replyQuote', text: quote }
        ] } : richBody,
        ...(scheduledFor && { scheduledFor }),
        attachmentIds: files.map(file => file.id),
        attachmentNames,
        acknowledgeMissingFiles,
        acknowledgeIncompleteRecipients,
        clientSendId
      }, files.length ? setUploadProgress : undefined)
      if (workspace) closing.current = true
      onSent(result)
    } catch (reason) {
      const message = userErrorMessage(reason)
      const uncertain = message.includes('발송 결과 확인 필요:')
      setSendFailed(uncertain)
      setError(message + (uncertain ? ' 보낸 쪽지에서 전송 여부를 확인해 주세요.' : ''))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return <Modal title={resending ? '쪽지 재전송' : forwarding ? '쪽지 전달' : reply ? '쪽지 답장' : '새쪽지'} subtitle={!workspace && reply ? `${reply.peer || '보낸 사람'}님의 쪽지에 답장합니다.` : undefined} onClose={requestClose} size="large" headerActions={workspace && <div className="draft-window-tools">
    <span role="status">{saveStatus}</span>
    <button type="button" aria-label="상단 고정" aria-pressed={pinned} className="button secondary small draft-pin" onClick={() => void window.coolcalendar.drafts.pin(!pinned).then(setPinned).catch(reason => setError(userErrorMessage(reason)))}>
      <WorkIcon name="pin" size={14}/>{pinned ? '상단 고정 중' : '상단 고정'}
    </button>
  </div>}>
    <form {...fileDrop(files => chooseAssets('file', files), locked || picking || discardOpen)} className={`compose-layout compose-modern ${peopleOpen ? 'people-open' : 'people-closed'}`} onSubmit={(event) => void send(event)}>
      <ComposeDirectory directory={directory} index={index} peoplePanelId={peoplePanelId} peopleOpen={peopleOpen}
        showPeople={showPeople} searchRef={searchRef} cc={cc} setCc={setCc} locked={locked} setError={setError}
        selectedKeys={selectedKeys} setSelectedKeys={setSelectedKeys} ccKeys={ccKeys} setCcKeys={setCcKeys}/>
      {peopleOpen && <ComposeDivider panelId={peoplePanelId}/>}
      <section className="compose-editor">
        {recipientFields}
        <label className="compose-title-field"><span className="compose-field-label">제목</span><input disabled={locked} value={title} maxLength={200} onChange={event => setTitle(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.currentTarget.form?.querySelector<HTMLElement>('.message-rich-content [contenteditable=true]')?.focus()
        }} placeholder="제목 입력 (선택)" title="제목을 비워두면 본문의 첫 줄을 사용합니다." /></label>
        <div className="compose-body">
          <MessageRichEditor initialContent={restored} focusBody={Boolean(initialRecipientKey || initial?.recipientKeys.length)} onFile={() => void chooseAssets('file')} mailboxId={mailboxId} disabled={locked || picking} onChange={(text, doc) => { setBody(text); setRichBody(doc); if (!sendFailed) setError('') }} onImage={images => chooseAssets('image', images)} onEmoticon={id => chooseAssets({ emoticon: id })} />
          {bodyNotice && <div className={`compose-body-status${tooLong ? ' over-limit' : ''}`}>{bodyNotice}</div>}
        </div>
        {reply && <section className="compose-original" aria-label="원문 쪽지">
          <header>
            <b>원문 쪽지</b>
            <label className="compose-original-option">
              <input type="checkbox" checked={includeOriginal} disabled={locked} onChange={event => setIncludeOriginal(event.target.checked)} />
              <span>원문 텍스트 포함</span>
            </label>
          </header>
          <div className="compose-original-scroll">
            <strong>{reply.title || '(제목 없음)'}</strong>
            <p>{[reply.peer, reply.whenText].filter(Boolean).join(' · ')}</p>
            <FormattedMessageBody message={reply} onTextReady={setOriginalText}/>
          </div>
        </section>}
        {files.length > 0 && <section className="compose-attachments" aria-label="첨부파일">
          <ComposeDivider panelId={attachmentListId} attachmentCount={files.length}/>
          <div className="compose-attachment-heading"><b>첨부파일 {files.length}개{deliveryNames.some((name, i) => name !== requestedNames[i]) && ' · 같은 이름에 번호를 붙였습니다'}</b><span>{messageFileSize(files.reduce((sum, file) => sum + file.size, 0))}</span></div>
          <ul id={attachmentListId}>{files.map((file, index) => {
            const name = editingFile?.id === file.id ? requestedNames[index] : deliveryNames[index]
            return <li data-attachment-row key={file.id}><WorkIcon name="file" size={16}/>
              {editingFile?.id === file.id ? <input className="compose-file-name" aria-label="첨부파일 이름" autoFocus maxLength={255}
                value={name} disabled={locked} onFocus={e => e.currentTarget.setSelectionRange(0, name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length)}
                onChange={e => renameFile(file, e.target.value)} onBlur={() => setEditingFile(null)}
                onKeyDown={e => {
                  if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
                  e.preventDefault(); e.stopPropagation()
                  if (e.key === 'Escape') renameFile(file, editingFile.before)
                  setEditingFile(null)
                }}/> : <span className="compose-file-name" title={name}>{name}</span>}
              <small>{messageFileSize(file.size)}</small>
              <button type="button" title="이름 변경" aria-label={`${name} 이름 변경`} disabled={locked}
                onClick={() => setEditingFile({ id: file.id, before: requestedNames[index] })}><WorkIcon name="edit" size={14}/></button>
              <button type="button" title="위로 이동" aria-label={`${name} 위로 이동`} disabled={locked || index === 0}
                onClick={() => moveFile(file.id, -1)}><WorkIcon name="chevronUp" size={15}/></button>
              <button type="button" title="아래로 이동" aria-label={`${name} 아래로 이동`} disabled={locked || index === files.length - 1}
                onClick={() => moveFile(file.id, 1)}><WorkIcon name="chevronDown" size={15}/></button>
              <button type="button" aria-label={`${name} 첨부 취소`} disabled={locked} onClick={() => removeFile(file)}><WorkIcon name="close" size={14}/></button>
            </li>
          })}</ul>
        </section>}
        {incompleteRecipients && <div className="compose-draft-notice compose-forward-missing compose-incomplete-recipients">
          <strong role="alert">원본의 수신자 명단을 전부 불러오지 못했습니다. 빠진 사람을 조직도에서 추가해 주세요.</strong>
          <label><input type="checkbox" checked={acknowledgeIncompleteRecipients} disabled={locked}
            onChange={event => setAcknowledgeIncompleteRecipients(event.target.checked)}/> 받는 사람 {selectedKeys.length}명과 참조 {ccKeys.length}명을 확인했습니다.</label>
        </div>}
        {resending && !incompleteRecipients && !original?.receipts.length && !selected.length && <p className="compose-draft-notice" role="status">원래 받는 사람의 계정 정보를 찾을 수 없습니다. 받는 사람을 선택해 주세요.</p>}
        {!!workspace?.forwardMissingFiles?.length && <div className="compose-draft-notice compose-forward-missing">
          <strong role="alert">원본에서 불러오지 못한 파일 {workspace.forwardMissingFiles.length}개 · {workspace.forwardMissingFiles.join(', ')}</strong>
          <label><input type="checkbox" checked={acknowledgeMissingFiles} disabled={locked}
            onChange={event => setAcknowledgeMissingFiles(event.target.checked)}/> 빠진 파일을 확인했으며 현재 첨부 목록으로 보냅니다.</label>
        </div>}
        {picking && <p className="compose-preparing" role="status">파일 준비 중…</p>}
      </section>
      <footer className="modal-actions compose-actions">
        {sending && files.length > 0 && <UploadMeter progress={uploadProgress} />}
        {workspace && directory.connected && !error && missing.length > 0 && <p className="compose-draft-notice">조직도에서 확인할 수 없는 받는 사람이 있습니다. 수신자를 확인해 주세요.</p>}
        {error && <p className="form-error compose-error" role="alert">{error}</p>}
        <div className="compose-reservation">
          <label className="compose-schedule-label"><input type="checkbox" checked={scheduled} disabled={locked} onChange={event => {
            setScheduled(event.target.checked)
            if (event.target.checked && !reservation) setReservation(localScheduleMinute(Date.now() + 10 * 60_000))
            setError('')
          }} /><WorkIcon name="clock" size={15}/>예약 발송</label>
          {scheduled && <>
            <DatePicker label="예약 발송 날짜" required disabled={locked} value={reservationDate}
              min={localScheduleMinute(Math.ceil(bounds.earliest / 60_000) * 60_000).slice(0, 10)} max={localScheduleMinute(bounds.latest).slice(0, 10)}
              onChange={date => setReservation(`${date}T${reservationTime || '09:00'}`)} />
            <TimePicker label="예약 발송 시간" required disabled={locked} value={reservationTime || ''}
              onChange={time => setReservation(`${reservationDate || localScheduleMinute(bounds.earliest).slice(0, 10)}T${time}`)} />
          </>}
        </div>
        {workspace && <button type="button" className="button secondary" disabled={sending || picking || sendFailed} onClick={() => void saveDraft(draft, true).catch(reason => setError(userErrorMessage(reason)))}>임시저장</button>}
        <button type="button" className="button secondary" disabled={sending || picking} onClick={requestClose}>닫기</button>
        <button type="submit" className="button primary" disabled={sending || picking || sendFailed || pendingReview || (workspace && !directory.connected) || missing.length > 0 || selected.length === 0 || !hasContent || tooLong || (quoting && originalText === null)}>{sending ? <><i className="spinner" /> {scheduled ? '예약 중…' : '전송 중…'}</> : <><WorkIcon name={scheduled ? 'clock' : 'send'} size={15}/>{scheduled ? '예약하기' : '쪽지 보내기'}</>}</button>
      </footer>
    </form>
    {discardOpen && <div className="compose-discard" role="alert"><div><b>작성 중인 쪽지를 닫을까요?</b><span>내용과 첨부파일 선택이 사라집니다.</span></div><button type="button" className="button secondary" onClick={() => setDiscardOpen(false)}>계속 작성</button><button type="button" className="button danger" onClick={onClose}>닫기</button></div>}
  </Modal>
}


function ComposeDivider({ panelId, attachmentCount }: { panelId: string; attachmentCount?: number }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ start: number; size: number } | null>(null)
  const attachments = attachmentCount !== undefined
  const minimum = attachments ? 40 : 180
  const storageKey = attachments ? 'coolcalendar:compose-attachment-height' : 'coolcalendar:compose-address-book-width'
  const [preferred, setPreferred] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey))
      return Number.isFinite(saved) && saved >= minimum ? saved : null
    } catch { return null }
  })
  const [maximum, setMaximum] = useState(480)
  const [defaultSize, setDefaultSize] = useState(attachments ? 40 : 250)
  const size = Math.min(preferred ?? defaultSize, maximum)
  useLayoutEffect(() => {
    const owner = ref.current!.parentElement!
    const container = attachments ? owner.parentElement! : owner
    const measure = (): void => {
      if (attachmentCount !== undefined) {
        setMaximum(Math.max(minimum, Math.floor(container.clientHeight * .5) - 52))
        setDefaultSize(Math.min(160, attachmentCount * 42 - 2))
      } else {
        setMaximum(Math.max(minimum, Math.min(480, container.clientWidth - 360)))
        setDefaultSize(window.innerWidth <= 800 ? 218 : 250)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [attachmentCount, attachments, minimum])
  useLayoutEffect(() => {
    const owner = ref.current!.parentElement!
    const property = attachments ? '--attachment-list-height' : '--address-book-width'
    owner.style.setProperty(property, `${size}px`)
    return () => { owner.style.removeProperty(property) }
  }, [attachments, size])
  function change(value: number): void {
    const next = Math.round(Math.max(minimum, Math.min(maximum, value)))
    setPreferred(next)
    try { localStorage.setItem(storageKey, String(next)) } catch { /* Storage is optional. */ }
  }
  const increaseKey = attachments ? 'ArrowUp' : 'ArrowRight'
  const decreaseKey = attachments ? 'ArrowDown' : 'ArrowLeft'
  return <div ref={ref} className={attachments ? 'compose-attachment-divider' : 'compose-divider'} role="separator" aria-controls={panelId}
    aria-label={attachments ? '첨부파일 목록 높이' : '조직도 너비'} aria-orientation={attachments ? 'horizontal' : 'vertical'} aria-valuemin={minimum} aria-valuemax={maximum}
    aria-valuenow={size} tabIndex={0} title={attachments ? '드래그하거나 위아래 방향키로 첨부파일 목록 높이 조절' : '드래그하거나 좌우 방향키로 조직도 너비 조절'}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      event.currentTarget.focus()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { start: attachments ? -event.clientY : event.clientX, size }
    }}
    onPointerMove={event => {
      if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
        const position = attachments ? -event.clientY : event.clientX
        change(drag.current.size + position - drag.current.start)
      }
    }}
    onLostPointerCapture={() => { drag.current = null }}
    onKeyDown={event => {
      if (![increaseKey, decreaseKey, 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      change(event.key === 'Home' ? minimum : event.key === 'End' ? maximum : size + (event.key === increaseKey ? 16 : -16))
    }}/>
}

const ComposeDirectory = memo(function ComposeDirectory({
  directory, index, peoplePanelId, peopleOpen, showPeople, searchRef, cc, setCc, locked, setError,
  selectedKeys, setSelectedKeys, ccKeys, setCcKeys
}: {
  directory: MessengerDirectory
  index: ReturnType<typeof recipientIndex>
  peoplePanelId: string
  peopleOpen: boolean
  showPeople: (open: boolean) => void
  searchRef: React.RefObject<HTMLInputElement | null>
  cc: boolean
  setCc: (cc: boolean) => void
  locked: boolean
  setError: (error: string) => void
  selectedKeys: number[]
  setSelectedKeys: Dispatch<SetStateAction<number[]>>
  ccKeys: number[]
  setCcKeys: Dispatch<SetStateAction<number[]>>
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const activeKeys = cc ? ccKeys : selectedKeys
  const otherKeys = cc ? selectedKeys : ccKeys
  const setActiveKeys = cc ? setCcKeys : setSelectedKeys
  const tools = useRecipientTools(directory)
  const groups = useMemo(() => filterRecipients(index, query, tools.view, directory.shortcuts),
    [index, query, tools.view, directory.shortcuts])
  const searching = Boolean(query.trim())
  const checkedKeys = useMemo(() => new Set(activeKeys), [activeKeys])
  const assignedKeys = useMemo(() => new Set(otherKeys), [otherKeys])
  const visibleKeys = useMemo(() => [...new Set(groups.flatMap(group => group.visible.map(person => person.key)))].filter(key => !assignedKeys.has(key)), [groups, assignedKeys])
  const toggleMany = (keys: number[]): void => {
    setActiveKeys(current => toggleRecipients(current, keys.filter(key => !assignedKeys.has(key))))
    setError('')
  }
  const toggle = (key: number): void => toggleMany([key])
  function contactButton(contact: MessengerContact): React.JSX.Element {
    const checked = checkedKeys.has(contact.key)
    const assigned = assignedKeys.has(contact.key)
    const detail = [contact.role || (contact.displayName !== contact.name ? contact.displayName : ''), contact.extension].filter(Boolean).join(' · ')
    const entry = <button type="button" disabled={locked || assigned} aria-pressed={checked} aria-label={[contact.name, detail, presenceLabel(contact.status)].filter(Boolean).join(', ')} className={`compose-contact ${checked ? 'selected' : ''}`} key={contact.key} onClick={() => toggle(contact.key)}>
      <span className="compose-check" aria-hidden="true">{checked && <WorkIcon name="check" size={12} />}</span>
      <b>{contact.name}</b>
      {assigned ? <small>{cc ? '받는 사람' : '참조'}</small> : detail && <small title={detail}>{detail}</small>}
      <span className={`presence-dot ${contact.status}`} title={presenceLabel(contact.status)} />
    </button>
    return tools.save ? <div key={contact.key} className="recipient-line">{entry}
      <RecipientStar person={contact} favorite={tools.favorites.has(contact.key)} save={tools.save}/>
    </div> : entry
  }

  return <aside id={peoplePanelId} className="compose-recipients" hidden={!peopleOpen} aria-label="조직도">
    <div className="compose-people-heading"><b><WorkIcon name="people" size={16} />조직도</b><button type="button" aria-label="조직도 접기" onClick={() => showPeople(false)}>완료</button></div>
    <RecipientRoleSelector cc={cc} onChange={setCc} toCount={selectedKeys.length} ccCount={ccKeys.length} disabled={locked}/>
    <label className="directory-search"><WorkIcon name="search" size={15} /><input ref={searchRef} data-autofocus={peopleOpen || undefined} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
      event.preventDefault()
      if (!locked && searching && visibleKeys.length === 1 && !checkedKeys.has(visibleKeys[0])) toggle(visibleKeys[0])
    }} placeholder="이름·초성·부서 검색" aria-label="받는 사람 검색" /></label>
    {tools.save && <RecipientViews view={tools.view} onChange={tools.setView} error={tools.error}/>}
    <div className="compose-bulk-actions">
      <RecipientCheckbox label={`${searching ? '검색 결과 선택' : '전체 선택'} (${visibleKeys.length}명)`} keys={visibleKeys} selectedKeys={checkedKeys} disabled={locked} onToggle={toggleMany} />
      {activeKeys.length > 0 && <button type="button" disabled={locked} onClick={() => { setActiveKeys([]); setError('') }}>전체 해제</button>}
    </div>
    <div className="compose-contact-list" key={tools.view}>
      {tools.view !== 'all' ? groups[0]?.visible.map(contactButton) : groups.map(group => <div className="compose-group" key={group.id}>
        <RecipientCheckbox label={`${group.name} ${searching && group.visible.length !== group.contacts.length ? '검색 결과 선택' : '전체 선택'}`} keys={group.visible.map(contact => contact.key).filter(key => !assignedKeys.has(key))} selectedKeys={checkedKeys} disabled={locked} onToggle={toggleMany} compact />
        <details open={Boolean(query.trim()) || groups.length < 5}>
          <summary><span className="directory-chevron"><WorkIcon name="chevronRight" size={14}/></span><b>{group.name}</b><small>{group.visible.length}명</small></summary>
          <div className="compose-group-members">{group.visible.map(contactButton)}</div>
        </details>
      </div>)}
      {groups.length === 0 && <p className="compose-no-result">{recipientEmptyText(tools.view, query, directory.syncing)}</p>}
    </div>
  </aside>
})

function RecipientCheckbox({ label, keys, selectedKeys, disabled, compact, onToggle }: {
  label: string; keys: number[]; selectedKeys: ReadonlySet<number>; disabled: boolean; compact?: boolean; onToggle: (keys: number[]) => void
}): React.JSX.Element {
  const count = keys.filter(key => selectedKeys.has(key)).length
  return <label className={`compose-bulk-check ${compact ? 'compact' : ''}`} title={label}>
    <input type="checkbox" aria-label={label} checked={keys.length > 0 && count === keys.length} ref={input => { if (input) input.indeterminate = count > 0 && count < keys.length }} disabled={disabled || keys.length === 0} onChange={() => onToggle(keys)} />
    {!compact && <span>{label}</span>}
  </label>
}

function presenceLabel(status: 'online' | 'away' | 'offline' | 'unknown'): string {
  if (status === 'online') return '온라인'
  if (status === 'away') return '자리 비움'
  if (status === 'offline') return '오프라인'
  return '상태 확인 중'
}

export function TrashModal({ onClose, onChanged, notify }: { onClose: () => void; onChanged: () => void; notify: (message: string, kind?: 'success' | 'error') => void }): React.JSX.Element {
  const [items, setItems] = useState<TrashedEvent[]>([])
  const load = (): void => { void window.coolcalendar.listTrash().then(setItems) }
  useEffect(load, [])
  const restore = async (path: string): Promise<void> => {
    try { await window.coolcalendar.restoreEvent(path); load(); onChanged(); notify('일정을 복원했습니다.', 'success') } catch (error) { notify(String(error), 'error') }
  }
  const remove = async (path: string): Promise<void> => {
    if (!await confirmAction({ title: '일정을 영구 삭제할까요?', description: '삭제한 일정은 복원할 수 없습니다.', confirmLabel: '영구 삭제', destructive: true })) return
    try { await window.coolcalendar.deleteForever(path); load(); notify('일정을 완전히 삭제했습니다.', 'success') } catch (error) { notify(String(error), 'error') }
  }
  return <Modal title="휴지통" subtitle={`${items.length}개의 삭제된 일정`} onClose={onClose}>
    <div className="trash-list">{items.length === 0 ? <EmptyState title="휴지통이 비어 있습니다" detail="삭제한 일정은 여기에서 복원할 수 있습니다." /> : items.map(({ event, deletedAt }) => <article className="trash-row" key={event.filePath}>
      <div><b>{event.title}</b><span>{event.date} · {new Date(deletedAt).toLocaleString('ko-KR')}</span></div>
      <div><button className="button secondary small" onClick={() => void restore(event.filePath)}>복원</button><button className="button danger small" onClick={() => void remove(event.filePath)}>완전 삭제</button></div>
    </article>)}</div>
  </Modal>
}

export function EmptyState({ title, detail }: { title: string; detail: string }): React.JSX.Element {
  return <div className="empty-state"><span>◇</span><b>{title}</b><p>{detail}</p></div>
}

export function Toast({ message, kind, onClose, undo }: { undo?:()=>void; message: string; kind: 'success' | 'error' | 'info'; onClose: () => void }): React.JSX.Element {
  const [paused, setPaused] = useState(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (paused || kind === 'error') return
    const timer = setTimeout(() => onCloseRef.current(), undo ? 7000 : kind === 'success' ? 3600 : 5000)
    return () => clearTimeout(timer)
  }, [kind, message, paused, undo])
  return <div
    className={`toast toast-${kind}`}
    role={kind === 'error' ? 'alert' : 'status'}
    aria-live={kind === 'error' ? 'assertive' : 'polite'}
    aria-atomic="true"
    onMouseEnter={() => setPaused(true)}
    onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false) }}
  ><span aria-hidden="true">{kind === 'success' ? '✓' : kind === 'error' ? '!' : '·'}</span><p>{message}</p>{undo && <button className="toast-undo" onClick={()=>{undo();onClose()}}>실행 취소</button>}<button aria-label="알림 닫기" onClick={onClose}>×</button></div>
}


type GoogleSource = import('../../shared/types').GoogleSource
const googleKinds:GoogleSource[]=['personal','official','staff','grade','department','task']

export function GoogleCalendarModal({ syncing, onClose }: { syncing: boolean; onClose: () => void }): React.JSX.Element {
  const [status, setStatus] = useState<import('../../shared/types').GoogleStatus>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [copy, setCopy] = useState(false)
  const [draft,setDraft]=useState<GoogleSource[]>()
  const sources=draft ?? status?.sources ?? ['personal']
  const changed=!!draft && googleKinds.some(k=>draft.includes(k)!==status?.sources.includes(k))
  const [confirm, setConfirm] = useState(false)
  const api = window.coolcalendar
  const disabled = !!busy || syncing
  const refresh = () => api.googleStatus().then(setStatus).catch(reason => setError(String(reason)))
  useEffect(() => { if (!syncing) void refresh() }, [syncing])
  async function run(message: string, task: () => Promise<unknown>) {
    setBusy(message)
    setError('')
    try { await task(); setConfirm(false); await refresh() }
    catch (reason) { setError(reason instanceof Error ? reason.message.replace(/^.*?Error: /, '') : String(reason)) }
    finally { setBusy('') }
  }
  const connect = () => void run('브라우저에서 Google 계정을 선택하고 일정 접근을 허용해 주세요.', () => api.connectGoogle(copy && !status?.connected))
  return <Modal title="Google 캘린더" subtitle="기본 설정은 개인 일정만 양방향으로 동기화합니다." onClose={onClose}>
    <div className="google-panel">
      {status?.unreadable && <p role="alert">저장된 인증 정보를 읽을 수 없습니다. 같은 Windows 계정에서 다시 연결해 주세요.</p>}
      {status && !status.configured && <p role="alert">이 앱에는 아직 Google 연결 설정이 없습니다. 앱 관리자에게 문의해 주세요.</p>}
      {status?.connected ? <>
        <strong>연결됨 · {status.email || 'Google 계정'}</strong>
        <p>마지막 동기화　{status.lastSync ? new Date(status.lastSync).toLocaleString('ko-KR') : '아직 동기화하지 않았습니다.'}</p>
        <fieldset className="google-sources" disabled={disabled}>
          <legend>동기화할 일정</legend>
          {googleKinds.map(key=><label key={key}>
            <input type="checkbox" value={key} checked={sources.includes(key)} disabled={key!=='personal' && !status.schoolScope}
              onChange={e=>setDraft(e.target.checked?[...sources,key]:sources.filter(item=>item!==key))}/>
            {calendarLabels[key]}{key==='personal' && <small>양방향</small>}
          </label>)}
        </fieldset>
        <p className="google-source-note">{status.schoolScope?
          '학교 일정과 업무 마감은 제목과 일시만 Google 기본 캘린더에 비공개로 보냅니다. Google에서 바꿔도 학교 원본은 그대로입니다. 선택을 해제하면 기존 사본은 남습니다.':
          '학교 일정은 학교 계정에 로그인한 뒤 선택할 수 있습니다.'}</p>
        {changed && <div className="google-save">
          {!sources.length && <small>한 가지 이상 선택하세요.</small>}
          <button className="button secondary" disabled={disabled} onClick={()=>setDraft(undefined)}>취소</button>
          <button className="button primary" disabled={disabled || !sources.length} onClick={()=>void run('설정 저장 중…',async()=>{
            await api.googleSources(sources,status.schoolScope)
            setDraft(undefined)
          })}>선택 저장</button>
        </div>}
        <label><input type="checkbox" disabled={disabled || changed} checked={status.auto} onChange={e => { const value = e.target.checked; void run('설정 저장 중…', () => api.googleAuto(value)) }} /> 앱 실행 중 5분마다, 개인 일정 변경 시 자동 동기화</label>
        <p>계정을 바꾸거나 연결을 해제해도 Google 일정과 이 PC의 계정별 일정 파일은 유지됩니다.</p>
        {confirm ? <><b>이 PC에서 연결을 해제하고 기존 일정 폴더로 돌아갈까요?</b>
          <div><button className="button secondary" onClick={() => setConfirm(false)}>취소</button>
          <button className="button primary" disabled={disabled} onClick={() => void run('해제 중…', api.disconnectGoogle)}>이 PC에서 해제</button></div></> :
          <div><button className="button primary" disabled={disabled || !status.configured} onClick={() => void run('동기화 중…', api.syncGoogle)}>지금 동기화</button>
          <button className="button secondary" disabled={disabled || changed || !status.configured} onClick={connect}>계정 변경</button>
          <button className="button secondary" disabled={disabled || changed} onClick={() => setConfirm(true)}>연결 해제</button></div>}
      </> : status && <>
        <p>연결하면 계정 전용 일정 폴더로 전환합니다. 학교 일정과 업무 마감은 연결 후 직접 선택한 경우에만 Google로 보냅니다.</p>
        <label><input type="checkbox" checked={copy} disabled={disabled || !status.configured} onChange={e => setCopy(e.target.checked)} /> 이 계정을 처음 연결할 때 기존 로컬 일정도 복사해 Google에 올리기</label>
        <button className="button primary align-start" disabled={disabled || !status.configured} onClick={connect}>Google 계정으로 연결</button>
      </>}
      <span role="status">{busy || (syncing ? '동기화 중…' : '')}</span>
      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>
}
