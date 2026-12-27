import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CalendarEvent } from '../../shared/types'
import { DatePicker } from './DatePicker'
import { CalendarInteraction, appointmentLabel } from './CalendarInteraction'
import { CalendarBoard, EventEditor, Modal } from './components'
import { dayDistance, longSpan, type CalendarBar, addDays, calendarBars, calendarWeek, recordOn, dayLayout, eventEndDate, monthTitle, occursOn, parseIso, shortDate, spanDates, timedBlocks, todayIso, weekLayout } from './date-utils'
import { calendarLabels, calendarSource, calendarName } from './calendar-sources'
import { WorkIcon } from './work-icons'
import './calendar-views.css'

const modes = {month:'월', week:'주', day:'일'}
export type CalendarMode = keyof typeof modes
type Props = {
  visibility:ReturnType<typeof import('./calendar-visibility').useCalendarVisibility>
  onRestore:()=>void
  filters?: React.ReactNode
  tools?: React.ReactNode
  mode: CalendarMode
  change: (mode: CalendarMode) => void
  date: string
  month: string
  events: CalendarEvent[]
  select: (date: string) => void
  moveMonth: (amount: number) => void
  open: (event: CalendarEvent) => void
  add: (date: string, time?: string) => void
  drop?: (date: string, key: number) => void
  compact?: boolean
  agendaOpen?: boolean
  toggleAgenda?: () => void
  edit: (event: CalendarEvent) => void
  canEdit: (event: CalendarEvent) => boolean
}

function dateLabel(date: string) {
  return parseIso(date).toLocaleDateString('ko-KR', {year:'numeric',month:'long',day:'numeric',weekday:'short'})
}

function timeRange(event: CalendarEvent) {
  return event.allDay ? '종일' : [event.timeText,event.endTimeText].filter(Boolean).join(' – ') || '시간 미정'
}

export function agendaOrder(a: CalendarEvent,b: CalendarEvent) {
  return Number(b.allDay)-Number(a.allDay) || a.date.localeCompare(b.date) || a.timeText.localeCompare(b.timeText) || a.title.localeCompare(b.title,'ko')
}

function EventList({events,choose,expand=false,compact=false}: {compact?:boolean;events:CalendarBar[];choose:(event:CalendarBar)=>void;expand?:boolean}) {
  return <div className="appointment-list">{events.map(event =>
    <div className="appointment-result" key={event.filePath}>
      <button data-calendar={calendarSource(event)} data-group={event.schoolEvent?.groupId} onClick={()=>choose(expand?recordOn(event,event.date):event)}>
        <small>{compact ? (eventEndDate(event)===event.date ? timeRange(event) : spanDates(event.date,eventEndDate(event)))
          : event.dailyRecords ? dateLabel(event.date)+' – '+dateLabel(eventEndDate(event))+' · '+event.dailyRecords.size+'일간'
          : event.date.slice(0,4)+'년 '+appointmentLabel(event)} · {calendarName(event)}</small>
        <b>{event.completed && '✓ '}{event.title}</b>
        {event.description && <span>{event.description}</span>}
      </button>
      {expand && event.dailyRecords && <details>
        <summary>날짜별 일정 보기</summary>
        {[...event.dailyRecords.values()].map(day=><button key={day.filePath} onClick={()=>choose(day)}>
          {dateLabel(day.date)}{day.description && ' · '+day.description}
        </button>)}
      </details>}
    </div>)}</div>
}

type DayMenu = {date:string;anchor:HTMLButtonElement;weekAction?:{expanded:boolean;toggle:()=>void}}

function MoreEvents({anchor,date,events,close,choose,showDay,weekAction}:DayMenu & {
  events:CalendarBar[];close:()=>void;choose:(item:CalendarEvent)=>void;showDay:(date:string)=>void
}){
  const ref=useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    const panel=ref.current!
    panel.showPopover()
    const position=()=>{
      if(!anchor.isConnected){panel.hidePopover();return}
      const rect=anchor.getBoundingClientRect()
      const left=rect.right+panel.offsetWidth+8<innerWidth?rect.right+6:rect.left-panel.offsetWidth-6
      panel.style.left=Math.max(8,left)+'px'
      panel.style.top=Math.max(8,Math.min(rect.top-8,innerHeight-panel.offsetHeight-10))+'px'
    }
    position()
    const observer=new ResizeObserver(position)
    observer.observe(panel)
    window.addEventListener('resize',position)
    window.addEventListener('scroll',position,true)
    panel.querySelector('button')?.focus({preventScroll:true})
    return ()=>{
      observer.disconnect()
      window.removeEventListener('resize',position)
      window.removeEventListener('scroll',position,true)
    }
  },[anchor])
  return <div ref={ref} popover="auto" role="dialog" aria-label={dateLabel(date)} data-handles-escape="true" className="date-agenda"
    onToggle={e=>{if(e.newState==='closed')close()}}>
    <header><strong>{dateLabel(date)}</strong><button aria-label="목록 닫기" onClick={()=>{close();anchor.focus()}}><WorkIcon name="close" size={16}/></button></header>
    <EventList compact events={events.filter(item=>occursOn(item,date)).sort((a,b)=>Number(a.allDay)-Number(b.allDay)||agendaOrder(a,b))} choose={item=>{
      close();choose(recordOn(item,date))
    }}/>
    <footer>
      {weekAction && <button className="week-action" onClick={()=>{close();weekAction.toggle()}}>
        <WorkIcon name={weekAction.expanded?'chevronUp':'chevronDown'} size={14}/>
        {weekAction.expanded?'이 주 접기':'이 주의 연속 일정 모두 보기'}
      </button>}
      <button className="button secondary small" onClick={()=>{close();showDay(date)}}>일간 보기</button>
    </footer>
  </div>
}

function EventSearch({events,close,choose}: {events:CalendarEvent[]; close:()=>void; choose:(event:CalendarEvent)=>void}) {
  const [query,setQuery] = useState('')
  const [limit,setLimit] = useState(60)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() },[])
  const words = query.toLowerCase().trim().split(/\s+/)
  const result = calendarBars(events.filter(event => words.every(word => (event.title+' '+event.description).toLowerCase().includes(word))))
    .sort((a,b) => a.date.localeCompare(b.date) || a.timeText.localeCompare(b.timeText))
  return <Modal title="일정 검색" onClose={close}>
    <div className="calendar-search">
      <input aria-label="일정 제목이나 메모 검색" ref={input} type="search" placeholder="제목이나 메모 검색" value={query}
        onChange={e => {setQuery(e.target.value);setLimit(60)}} onKeyDown={e => {
          if (e.key==='Enter' && !e.nativeEvent.isComposing && result.length===1) choose(recordOn(result[0],result[0].date))
        }}/>
      <small aria-live="polite">{result.length ? '선택한 캘린더에서 '+result.length+'개' : '일치하는 일정이 없습니다.'}</small>
      <EventList expand events={result.slice(0,limit)} choose={choose}/>
      {result.length>limit && <button className="button secondary" onClick={()=>setLimit(limit+60)}>더 보기</button>}
    </div>
  </Modal>
}

export function CalendarViews({visibility,onRestore,mode,change,date,month,events,select,moveMonth,open,add,drop,compact,edit,canEdit,agendaOpen,toggleAgenda,filters,tools}: Props) {
  const week = mode === 'week'
  const bars = useMemo(() => calendarBars(events), [events])
  const [more,setMore]=useState<DayMenu>()
  const hiddenBars=useMemo(()=>calendarBars(visibility.hidden),[visibility.hidden])
  const [search,setSearch] = useState(false)
  const optionsId=useId()
  const [managingHidden,setManagingHidden]=useState(false)
  const [weekStyle,setWeekStyle] = useState(() => localStorage.getItem('calendar.weekStyle') || 'full')
  const [startHour,setStartHour] = useState(() => Number(localStorage.getItem('calendar.startHour') ?? 8))
  const [jump,setJump] = useState<{day:string; minute:number}>()
  const weekend = (value:string) => [0,6].includes(parseIso(value).getDay())
  const days = useMemo(() => {
    if (!week) return [date]
    const all = calendarWeek(date)
    return weekStyle==='work' ? all.slice(1,6) : all
  }, [date,week,weekStyle])
  useLayoutEffect(()=>{
    if (mode!=='month' || weekStyle!=='work' || !weekend(date)) return
    // Keep the selected weekday inside the displayed month, including at month boundaries.
    const saturday=parseIso(date).getDay()===6
    const nearest=addDays(date,saturday?-1:1)
    select(nearest.slice(0,7)===date.slice(0,7)?nearest:addDays(date,saturday?2:-2))
  },[mode,weekStyle,date,select])
  function chooseWeekStyle(key:string) {
    setWeekStyle(key)
    localStorage.setItem('calendar.weekStyle',key)
    if (key==='work' && mode!=='month' && weekend(date)) select(calendarWeek(date)[1])
    if (mode==='day') {
      document.getElementById(optionsId)?.hidePopover()
      setJump(undefined)
      change('week')
    }
  }
  function chooseHour(hour:number) {
    setJump(undefined)
    setStartHour(hour)
    localStorage.setItem('calendar.startHour',String(hour))
    if (mode==='month') change('day')
  }
  function navigate(value:string) {
    if (week && weekStyle==='work' && weekend(value)) setWeekStyle('full')
    select(value)
  }
  function jumpTo(day:string, minute:number) {
    navigate(day)
    setJump({day,minute})
  }
  const start = days[0], end = days[days.length - 1]
  const title = mode === 'month' ? monthTitle(month) : week ?
    `${start.slice(0,4)}년 ${shortDate(start)} – ${start.slice(0,4) !== end.slice(0,4) ? end.slice(0,4)+'년 ' : ''}${shortDate(end)}` : dateLabel(date)
  const move = (n:number) => {
    setJump(undefined)
    if (mode==='month') moveMonth(n)
    else select(addDays(date,week ? n*7 : n))
  }
  const unit = mode === 'month' ? '달' : week ? '주' : '날'
  const showDay = (value:string) => { setJump(undefined); select(value); change('day') }
  function switchMode(key: CalendarMode) {
    setJump(undefined)
    if (key==='week' && weekStyle==='work' && weekend(date)) select(calendarWeek(date)[1])
    change(key)
  }
  const header = <><header className="calendar-head view-toolbar">
    <div className="view-period">
      {filters}
      <DatePicker caption={title} value={date} label="날짜 이동" required onChange={navigate}/>
      <div className="calendar-nav">
        <button onClick={() => move(-1)} aria-label={'이전 '+unit}><WorkIcon name="chevronLeft" size={16}/></button>
        <button onClick={() => { const now=new Date(); jumpTo(todayIso(),now.getHours()*60+now.getMinutes()) }}>오늘</button>
        <button onClick={() => move(1)} aria-label={'다음 '+unit}><WorkIcon name="chevronRight" size={16}/></button>
      </div>
    </div>
    <div role="group" aria-label="캘린더 보기" className="calendar-switch">
      {(Object.keys(modes) as CalendarMode[]).map(key => <button key={key} aria-pressed={mode===key}
        title={modes[key]+'간 보기'} onClick={() => switchMode(key)}>{modes[key]}</button>)}
    </div>
    <div className="calendar-controls" role="group" aria-label="일정 도구">
      {mode==='month' && toggleAgenda && <button className="view-tool agenda-toggle" aria-controls="calendar-agenda"
        aria-expanded={agendaOpen} aria-label={agendaOpen?'일정 목록 접기':'일정 목록 펼치기'}
        title={agendaOpen?'일정 목록 접기':'일정 목록 펼치기'} onClick={toggleAgenda}>
        <WorkIcon name="agendaPanel" size={18}/>
      </button>}
      <button className="view-tool" aria-label="일정 검색" title="일정 검색" onClick={() => setSearch(true)}><WorkIcon name="search" size={18}/></button>
      <button className="view-tool view-options-trigger" aria-label="보기 설정" title="보기 설정" aria-haspopup="dialog" popoverTarget={optionsId}><WorkIcon name="settings" size={18}/></button>
      {tools}
      {!compact && <button className="button primary small" aria-label="일정 추가" title="일정 추가" onClick={() => add(date)}><WorkIcon name="plus" size={16}/><span>일정 추가</span></button>}
    </div>
  </header>
  {more && mode==='month' && <MoreEvents {...more} events={bars} close={()=>setMore(undefined)} choose={open} showDay={showDay}/>}
  {search && <EventSearch events={events} close={() => setSearch(false)} choose={event => {
    setSearch(false)
    const [h,m] = (event.timeText || '08:00').split(':').map(Number)
    jumpTo(event.date,event.allDay ? startHour*60 : h*60+m)
    open(event)
  }}/>}
  <div id={optionsId} className="calendar-options" role="dialog" aria-label="보기 설정" popover="auto" data-handles-escape="true">
    <div className="view-prefs-title">
      <strong>보기 설정</strong>
      <button aria-label="보기 설정 닫기" popoverTarget={optionsId} popoverTargetAction="hide"><WorkIcon name="close" size={16}/></button>
    </div>
    <div className="view-week-setting" role="group" aria-label="월간·주간 요일 표시">
      <b>월간·주간 요일 표시</b>{mode==='day' && <small>선택하면 주간으로 이동</small>}
      <div className="view-week-choices">
        {[['full','전체','일요일부터 토요일까지 같은 너비로 표시'],['narrow','주말 축소','토요일과 일요일을 좁게 표시'],['work','평일만','월요일부터 금요일까지 표시']].map(([key,label,hint]) =>
          <button key={key} title={hint} aria-pressed={key===weekStyle} onClick={()=>chooseWeekStyle(key)}>
            <span aria-hidden="true" className="week-sample" data-layout={key}>
              {Array.from({length:key==='work'?5:7},(_,i)=><i key={i}/>)}
            </span>{label}
          </button>)}
      </div>
    </div>
    <div className="view-time-setting">
      <div><b>첫 표시 시각</b><small>{mode==='month'?'변경하면 일간으로 이동':'주간·일간 보기'}</small></div>
      <div className="view-hour-picker">
        <button aria-label="한 시간 앞당기기" disabled={startHour===0} onClick={()=>chooseHour(startHour-1)}>−</button>
        <select aria-label="첫 표시 시각" value={startHour} onChange={e=>chooseHour(Number(e.target.value))}>
          {times.map((time,i)=><option key={time} value={i}>{time}</option>)}
        </select>
        <button aria-label="한 시간 늦추기" disabled={startHour===23} onClick={()=>chooseHour(startHour+1)}>+</button>
      </div>
    </div>
    {visibility.hidden.length>0 && <button className="hidden-events-link" onClick={()=>{
      document.getElementById(optionsId)?.hidePopover()
      setManagingHidden(true)
    }}>숨긴 일정 {hiddenBars.length}건<WorkIcon name="chevronRight" size={16}/></button>}
  </div>
  {managingHidden && <Modal title="숨긴 일정" subtitle="이 PC의 내 달력에서만 숨겨집니다. 공유 원본과 Google 동기화는 유지됩니다." onClose={()=>setManagingHidden(false)}>
    <div className="hidden-events-list">
      {!visibility.hidden.length && <p>숨긴 일정이 없습니다.</p>}
      {hiddenBars.map(event=><div key={event.filePath}>
        <div><strong>{event.title}</strong><small>{appointmentLabel(event)} · {calendarName(event)}</small></div>
        <button className="button secondary small" onClick={()=>{visibility.setHidden(event.dailyRecords?[...event.dailyRecords.values()]:event,false);onRestore()}}>다시 표시</button>
      </div>)}
    </div>
  </Modal>}</>
  return <CalendarInteraction events={bars} edit={edit} canEdit={canEdit}>
    {mode === 'month' ? <CalendarBoard weekStyle={weekStyle} header={header} month={month} selectedDate={date} events={bars}
      onSelectDate={select} onShowMore={(date,anchor,weekAction)=>setMore({date,anchor,weekAction})} onOpenEvent={open} compact={compact} onMessageDrop={drop}/> :
      <section className="calendar-board time-board">
        {header}
        <Timeline days={days} date={date} events={bars} select={select} showDay={showDay} add={add} jump={jump}
          canEdit={canEdit} startHour={startHour} narrow={weekStyle==='narrow'}
          open={(event,value) => { select(value); open(recordOn(event,value)) }}/>
      </section>}
  </CalendarInteraction>
}

const hourHeight = 60
const times = Array.from({length:24},(_,hour) => String(hour).padStart(2,'0')+':00')

const slots = times.flatMap(hour => [hour,hour.slice(0,3)+'30'])

function Timeline({days,date,events,select,showDay,open,add,jump,startHour,narrow,canEdit}: Pick<Props,'date'|'events'|'select'|'add'|'canEdit'> & {
  jump?: {day:string;minute:number}
  startHour: number
  narrow: boolean
  days: string[]
  showDay: (date: string) => void
  open: (event: CalendarEvent,date: string) => void
}) {
  const [now,setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()),30000)
    return () => window.clearInterval(timer)
  }, [])
  const today = todayIso()
  const week = days.length > 1
  const {blocks,segments} = useMemo(() => {
    const layouts = days.map(day => dayLayout(day,events))
    const untimed = [...new Set(layouts.flatMap(layout => layout.untimed))]
    return {
      blocks: layouts.map((layout,i) => timedBlocks(days[i],layout.hours.flat())),
      segments: weekLayout(days,untimed,Infinity).segments
    }
  }, [days,events])
  const scroll = useRef<HTMLDivElement>(null)
  const [columnLimit,setColumnLimit] = useState(3)
  useLayoutEffect(() => {
    const column = scroll.current?.querySelector<HTMLElement>('.time-column')
    if (!column) return
    const observer = new ResizeObserver(([entry]) => {
      setColumnLimit(week ? Math.max(1,Math.floor(entry.contentRect.width/102)) : Math.max(2,Math.floor(entry.contentRect.width / 174)))
    })
    observer.observe(column)
    return () => observer.disconnect()
  },[week,days[0]])
  const [expanded,setExpanded] = useState(false)
  const [group,setGroup] = useState<{day:string;events:CalendarEvent[]}>()
  const [listing,setListing] = useState(false)
  const previousJump = useRef<typeof jump>(undefined)
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = startHour * hourHeight
    setExpanded(false)
  }, [days[0],week,startHour])
  useLayoutEffect(() => {
    if (!scroll.current || !jump || previousJump.current === jump) return
    previousJump.current = jump
    if (days.includes(jump.day)) scroll.current.scrollTop = hourHeight*jump.minute/60 - scroll.current.clientHeight/3
  },[jump,days])
  const [active,setActive] = useState({column:0,row:startHour*2})
  useEffect(()=>setActive({column:0,row:startHour*2}),[startHour])
  const rowCount = Math.max(1,...segments.map(segment => segment.lane+1))
  const hiddenCount = segments.filter(item=>item.lane>=2).length
  const visible = [...new Set([...segments.map(item=>item.event),...blocks.flat().map(block=>block.event)])]
    .sort((a,b)=>a.date.localeCompare(b.date) || a.timeText.localeCompare(b.timeText))
  const columns = {gridTemplateColumns:week && narrow ? '52px minmax(48px,.55fr) repeat(5,minmax(0,1fr)) minmax(48px,.55fr)' : `52px repeat(${days.length},minmax(0,1fr))`}
  return <div className={`time-view ${week ? 'week-view' : 'day-view'}`}>
    {week && <div className="time-dates" style={columns}>
      <button className="week-list" title="이 주의 전체 일정" aria-label="주간 일정 목록" onClick={()=>setListing(true)}>
        <WorkIcon name="calendar" size={15}/>{visible.length}
      </button>
      {days.map(day => <button key={day} onClick={() => select(day)} aria-pressed={day===date} aria-current={day===today ? 'date' : undefined}
        data-weekday={parseIso(day).getDay()} className={day===date ? 'selected' : ''} title={dateLabel(day)+' 선택'}>
        {'일월화수목금토'[parseIso(day).getDay()]} <b>{Number(day.slice(-2))}</b>
      </button>)}
    </div>}
    <div className={'time-allday '+(expanded?'is-expanded':'')} style={columns}>
      {rowCount>2 ? <button title={expanded?'종일 일정 접기':'종일 일정 '+hiddenCount+'개 더 보기'} className="allday-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        <span>종일</span><small>{expanded?'접기':'+'+hiddenCount+' 더'}</small></button> : <span>종일</span>}
      {days.map((day,i) => <button className="time-add" key={day} data-day={day} style={{gridColumn:i+2, gridRow:'1 / span '+rowCount}}
        aria-label={shortDate(day)+' 종일 일정 추가'} onClick={() => add(day)}>＋</button>)}
      {segments.filter(segment=>expanded || segment.lane<2).map(({event,startCol,endCol,lane,end}) => <button key={event.filePath} data-calendar={calendarSource(event)} data-group={event.schoolEvent?.groupId} data-event={event.filePath} data-long={longSpan(event)||undefined}
        aria-label={event.title+' '+appointmentLabel(event)} className={'time-event '+(event.completed?'completed ':'')+(end>event.date?'span-event ':'')+
          (event.date<days[0]?'from-prev ':'')+(end>days[days.length-1]?'to-next':'')}
        style={{gridColumn:`${startCol+2} / ${endCol+3}`,gridRow:lane+1}}
        onClick={e => {
          const day = e.detail ? document.elementsFromPoint(e.clientX,e.clientY)
            .find(el => el.matches('.time-allday .time-add'))?.getAttribute('data-day') : date
          open(event,day && days.slice(startCol,endCol+1).includes(day) ? day : days[startCol])
        }}>
        <span className="event-chip-title">{event.title}</span>
        {(event.date < days[0] || end > days[days.length-1]) && <span className="span-dates">{spanDates(event.date,end)}</span>}
      </button>)}
    </div>
    <div ref={scroll} className="time-scroll">
      <div className="time-grid" style={{...columns,height:24*hourHeight}}>
        <div className="time-scale">{times.map(time => <span key={time}>{time}</span>)}</div>
        {days.map((day,i) => <div key={day} data-day={day} className={`time-column ${day===today?'is-today':''} ${week && day===date?'is-selected':''}`}>
          {slots.map((time,row) => <button key={time} className="time-add" onClick={() => add(day,time)}
            tabIndex={Math.min(active.column,days.length-1)===i && active.row===row ? 0 : -1}
            onFocus={() => setActive({column:i,row})}
            onKeyDown={e => {
              const column = i + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
              const next = row + Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
              if (column === i && next === row) return
              e.preventDefault()
              const target = scroll.current?.querySelectorAll('.time-column')[column]?.querySelectorAll<HTMLButtonElement>('.time-add')[next]
              target?.focus()
            }}
            aria-label={shortDate(day)+' '+time+' 일정 추가'}>＋ {time}</button>)}
          {blocks[i].map(({event,top,bottom,lane,columns:count,group:cluster}) => {
            const columns = Math.min(count,columnLimit)
            // Reserve the last lane for a list only when the cards would become unreadable.
            if (count>columns && lane>=columns-1) {
              if (lane!==columns-1) return null
              const list = blocks[i].filter(item=>item.group===cluster)
              const overflow = list.filter(item=>item.lane>=columns-1)
              if (overflow[0].event !== event) return null
              const finish = Math.max(...overflow.map(item=>item.bottom))
              return <button key={cluster} className="time-event overlap-group" aria-haspopup="dialog"
                aria-label={`겹치는 일정 ${list.length}개 모두 보기`}
                style={{top:top*hourHeight/60,height:Math.max(24,(finish-top)*hourHeight/60-2),
                  left:`calc(${100*lane/columns}% + 2px)`,width:`calc(${100/columns}% - 4px)`}}
                title={list.map(item=>item.event.title+' · '+timeRange(item.event)).join('\n')}
                onClick={()=>setGroup({day,events:list.map(item=>item.event)})}>
                <b>{week ? `일정 ${list.length}개` : `+${overflow.length}개 더 보기`}</b>
                {overflow.map(({event:item}) => <small key={item.filePath} data-calendar={calendarSource(item)} data-group={item.schoolEvent?.groupId}>{item.timeText}{item.endTimeText && '–'+item.endTimeText} {item.title}</small>)}
              </button>
            }
            const range = (day > event.date ? '00:00' : event.timeText) + (day < eventEndDate(event) ? ' – 24:00' : event.endTimeText ? ' – '+event.endTimeText : '')
            return <button className={'time-event '+(event.completed?'completed ':'')+(bottom-top<44?'short-block ':'')+(count>1?'parallel-event':'')} key={event.filePath} data-calendar={calendarSource(event)} data-group={event.schoolEvent?.groupId}
              aria-label={range+' · '+event.title} data-event={event.filePath} onClick={() => open(event,day)}
              style={{top:top*hourHeight/60,height:Math.max(24,(bottom-top)*hourHeight/60-2),left:`calc(${100*lane/columns}% + 2px)`,width:`calc(${100/columns}% - 4px)`}}>
              <b>{bottom-top<44 && <time>{range.slice(0,5)} </time>}{event.title}</b><small>{range}{!week && count===1 && ' · '+calendarName(event)}</small>
              {canEdit(event) && (eventEndDate(event)===day || (event.endTimeText==='00:00' && event.endDate===addDays(day,1))) &&
                <span className="resize-edge" aria-label="종료 시간 조절"/>}
            </button>
          })}
          {day===today && <div className="time-now" data-time={now.toTimeString().slice(0,5)} style={{top:hourHeight*(now.getHours()+now.getMinutes()/60)}}/>}
        </div>)}
      </div>
      {/* Allow the last hour to reach the top even on tall screens. */}
      <div className="time-tail" aria-hidden="true" style={{height:`max(24px, 100% - ${(24-startHour)*hourHeight}px)`}}/>
    </div>
    {listing && <Modal title={'주간 일정 · '+visible.length+'개'} onClose={()=>setListing(false)}>
      <div className="calendar-search">
        {!visible.length && <small>이 주에 등록된 일정이 없습니다.</small>}
        <EventList events={visible} choose={event=>{
          setListing(false)
          const block = blocks.flat().find(item=>item.event===event)
          if (scroll.current && block) scroll.current.scrollTop = block.top*hourHeight/60 - 50
          open(event,event.date < days[0] ? days[0] : event.date)
        }}/>
      </div>
    </Modal>}
    {group && <Modal title={shortDate(group.day)+' · 겹치는 일정 '+group.events.length+'개'} onClose={()=>setGroup(undefined)}>
      <div className="calendar-search">
        <EventList compact events={group.events} choose={event=>{setGroup(undefined);open(event,group.day)}}/>
        {week && <button className="button secondary" onClick={()=>{setGroup(undefined);showDay(group.day)}}>일간 보기</button>}
      </div>
    </Modal>}
  </div>
}

function previewDay(value:string,withYear=true) {
  const day=parseIso(value)
  return (withYear?day.getFullYear()+'년 ':'')+(day.getMonth()+1)+'월 '+day.getDate()+'일 ('+'일월화수목금토'[day.getDay()]+')'
}

const previewTrigger = '.calendar-board [data-event], .agenda-item, .overlay-event-open, .overlay-upcoming-row'

type PreviewEdit = { event:CalendarEvent; rect:DOMRect; above:boolean; viewportWidth:number; viewportHeight:number }

function positionEventPreview(dialog:HTMLElement, anchor:HTMLElement | null, edit?:PreviewEdit){
  const w=dialog.offsetWidth, h=dialog.offsetHeight
  const margin=16, gap=10, top=48
  const right=innerWidth-margin, bottom=innerHeight-margin
  let x=(innerWidth-w)/2, y=(innerHeight-h)/2
  const r=anchor?.getBoundingClientRect()
  if(edit && edit.viewportWidth===innerWidth && edit.viewportHeight===innerHeight){
    // Keep the original corner as the form grows. A card above a bar grows upwards.
    x=edit.rect.left
    y=edit.above ? edit.rect.bottom-h : edit.rect.top
  }else if(anchor && r?.width && r.bottom>top && r.top<bottom){
    const board=anchor.closest('.calendar-board')
    const day=anchor.matches('.span-event')
      ? board?.querySelector('.day-selected, .time-column.is-selected')?.getBoundingClientRect()
      : undefined
    const center=day && day.left>=r.left-10 && day.right<=r.right+10
      ? (day.left+day.right)/2 : (r.left+r.right)/2
    const leftFits=r.left-gap-w>=margin
    const rightFits=r.right+gap+w<=right
    // For a wide range, align to the chosen day instead of the far end of the bar.
    const wide=day && r.width>day.width*2
    const above=r.top-gap-h, below=r.bottom+gap
    if((leftFits || rightFits) && !(wide && (above>=top || below+h<=bottom))){
      const boardRight=board?.getBoundingClientRect().right ?? right
      x=rightFits && (!leftFits || r.right+gap+w<=boardRight) ? r.right+gap : r.left-gap-w
      // Leave breathing room below when opening an appointment in the last row.
      const middle=(r.top+r.bottom)/2
      y=middle-h*Math.max(.35,Math.min(.8,middle/innerHeight))
    }else{
      x=center-w/2
      y=r.top-top>bottom-r.bottom ? above : below
    }
  }
  dialog.style.left=Math.max(margin,Math.min(x,right-w))+'px'
  dialog.style.top=Math.max(top,Math.min(y,bottom-h))+'px'
}

// The calendar stays interactive. Switching appointments reuses the same panel.
function useEventPreview(event:CalendarEvent, close:()=>void){
  const panel=useRef<HTMLElement>(null)
  const [anchor,setAnchor]=useState(()=>document.activeElement?.closest<HTMLElement>(previewTrigger) ?? null)
  const [editing,setEditing]=useState<PreviewEdit>()
  const [showUnsaved,setShowUnsaved]=useState(false)
  const edit=editing?.event.filePath===event.filePath ? editing : undefined
  function startEdit(){
    const rect=panel.current!.getBoundingClientRect()
    setEditing({event,rect,above:!!anchor && rect.bottom<=anchor.getBoundingClientRect().top,
      viewportWidth:innerWidth,viewportHeight:innerHeight})
    setShowUnsaved(false)
  }
  function cancel(){setEditing(undefined)}
  function dismiss(){
    close()
    anchor?.focus({preventScroll:true})
  }
  useLayoutEffect(()=>{
    const dialog=panel.current!
    anchor?.setAttribute('aria-expanded','true')
    if(!edit){
      dialog.querySelector<HTMLElement>(':popover-open')?.hidePopover()
      dialog.querySelector('.event-preview')!.scrollTop=0
      dialog.focus({preventScroll:true})
    }
    const position=()=>positionEventPreview(dialog,anchor,edit)
    position()
    const observer=new ResizeObserver(position)
    observer.observe(dialog)
    if(anchor)observer.observe(anchor)
    window.addEventListener('resize',position)
    window.addEventListener('scroll',position,true)
    return ()=>{
      anchor?.removeAttribute('aria-expanded')
      observer.disconnect()
      window.removeEventListener('resize',position)
      window.removeEventListener('scroll',position,true)
    }
  },[event.filePath,anchor,edit])

  useEffect(()=>{
    function outside(e:MouseEvent){
      const target=e.target
      if(!(target instanceof Element) || panel.current?.contains(target) || target.closest('.modal-backdrop'))return
      if(edit && panel.current?.querySelector('.event-editor:is([data-dirty=true],[aria-busy=true])')){
        e.preventDefault()
        e.stopPropagation()
        setShowUnsaved(true)
        return
      }
      const next=target.closest<HTMLElement>(previewTrigger)
      if(next){
        cancel()
        setAnchor(next)
      }else close()
    }
    function escape(e:KeyboardEvent){
      if(e.key!=='Escape' || e.isComposing || document.querySelector('.modal-backdrop, :popover-open'))return
      e.preventDefault()
      e.stopPropagation()
      if(!edit)dismiss()
      else if(!panel.current?.querySelector('[aria-busy=true]'))cancel()
    }
    document.addEventListener('click',outside,true)
    document.addEventListener('keydown',escape,true)
    return ()=>{
      document.removeEventListener('click',outside,true)
      document.removeEventListener('keydown',escape,true)
    }
  },[close,anchor,edit])
  return {panel,dismiss,startEdit,edit,cancel,showUnsaved}
}

function PreviewMemo({text}:{text:string}){
  const id=useId()
  const ref=useRef<HTMLParagraphElement>(null)
  const [expanded,setExpanded]=useState(false)
  const [overflow,setOverflow]=useState(false)
  useLayoutEffect(()=>{
    const memo=ref.current!
    if(expanded)return
    const measure=()=>setOverflow(memo.scrollHeight>memo.clientHeight+1)
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(memo)
    return ()=>observer.disconnect()
  },[text,expanded])
  return <div className="preview-notes">
    <p id={id} ref={ref} className="preview-memo" data-expanded={expanded}>{text}</p>
    {overflow && <button className="preview-memo-toggle" aria-controls={id} aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}>
      {expanded?'접기':'더보기'}<WorkIcon name={expanded?'chevronUp':'chevronDown'} size={14}/>
    </button>}
  </div>
}

export function EventPreview({event,series,close,editor,editable,complete,trash,author,source,children,hidden,toggleHidden}: {
  series?:CalendarEvent
  hidden?:boolean
  toggleHidden?:(whole?:boolean)=>void
  event: CalendarEvent
  close: () => void
  editor: Pick<React.ComponentProps<typeof EventEditor>, 'school'|'onSharedSaved'|'onSaved'>
  editable?: boolean
  complete?: () => void
  trash?: () => void
  author?: string
  source?: string
  children?: React.ReactNode
}) {
  const {panel,dismiss,startEdit,edit,cancel,showUnsaved}=useEventPreview(event,close)
  const titleId=useId()
  const menu=useId()
  const kind=calendarSource(event)
  const title=kind==='task'?event.title.replace(/^\[업무\]\s*/,''):event.title
  const start=series?.date ?? event.date
  const end=eventEndDate(series ?? event)
  const sameDay=start===end
  const span=dayDistance(start,end)+1
  const selected=previewDay(event.date,false)
  return createPortal(<section className="modal event-popover" ref={panel} role="dialog" tabIndex={-1}
    aria-label={edit?'일정 편집':undefined} aria-labelledby={edit?undefined:titleId}>
    {edit ? <EventEditor {...editor} inline={{cancel,showUnsaved}} event={edit.event} onClose={close}/> : <>
      <header className="modal-head">
        <div className="preview-kind" data-calendar={kind} data-group={event.schoolEvent?.groupId}>
          <strong>{source || calendarLabels[kind]}</strong>{author && <span>· {author}</span>}
        </div>
        <div className="preview-actions">
          {editable && <button className="preview-edit" onClick={startEdit} title={series?selected+' 일정 편집':'일정 편집'}>
            <WorkIcon name="edit" size={15}/>{series?'이 날짜 편집':'편집'}
          </button>}
          {(toggleHidden || trash) && <>
            <button className="preview-more" aria-label="일정 더보기" title="일정 더보기" popoverTarget={menu}>
              <WorkIcon name="more" size={19}/>
            </button>
            <div id={menu} className="preview-menu" popover="auto" role="group" aria-label="일정 관리">
              {toggleHidden && <button className="hide-calendar-event" onClick={()=>toggleHidden()} title="공유 원본과 Google 동기화는 그대로 유지됩니다">
                <WorkIcon name={hidden?'eye':'eyeOff'} size={16}/>{hidden?'내 달력에 다시 표시':series?selected+'만 숨기기':'내 달력에서 숨기기'}
              </button>}
              {toggleHidden && series && !hidden && <button className="hide-calendar-event hide-series" onClick={()=>toggleHidden(true)}>
                <WorkIcon name="eyeOff" size={16}/>전체 기간 숨기기
              </button>}
              {trash && <button className="preview-trash" popoverTarget={menu} popoverTargetAction="hide" onClick={trash}>
                <WorkIcon name="trash" size={16}/>휴지통으로 이동
              </button>}
            </div>
          </>}
        </div>
        <button className="icon-button" onClick={dismiss} aria-label="닫기">×</button>
      </header>
      <div className="event-preview" data-calendar={kind} data-group={event.schoolEvent?.groupId}>
        <h2 id={titleId}>{title}</h2>
        <div className="preview-date">
          <WorkIcon name="calendar" size={17}/>
          <div>
            <time dateTime={start}>{previewDay(start)}{!sameDay && !event.allDay && ' '+event.timeText}</time>
            {!sameDay && <> – <time dateTime={end}>{previewDay(end,start.slice(0,4)!==end.slice(0,4))}{!event.allDay && ' '+event.endTimeText}</time></>}
            {event.allDay && <span>{sameDay?'종일':span+'일간'}</span>}
          </div>
        </div>
        {sameDay && !event.allDay && <div className="preview-time"><WorkIcon name="clock" size={17}/>{timeRange(event)}</div>}
        {series && <div className="preview-selection">선택한 날짜 · {selected}</div>}
        {event.description?.trim() && <PreviewMemo key={event.filePath} text={event.description.trim()}/>}
        {children}
        {complete && <button className={'complete-row '+(event.completed?'completed':'')} aria-pressed={event.completed} onClick={complete}>
          <span>{event.completed && <WorkIcon name="check" size={13}/>}</span>{event.completed?'완료 취소':'완료로 표시'}
        </button>}
      </div>
    </>}
  </section>,document.body)
}
