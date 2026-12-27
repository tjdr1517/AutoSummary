import { useEffect, useRef, useState, type ReactNode, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { CalendarEvent } from '../../shared/types'
import { calendarName,calendarSource } from './calendar-sources'
import { dayDistance,eventEndDate,recordOn,shiftAppointment,shortDate } from './date-utils'

export function appointmentLabel(event: CalendarEvent) {
  const end = eventEndDate(event)
  return [shortDate(event.date), !event.allDay && event.timeText,
    (end !== event.date || (!event.allDay && event.endTimeText)) && '–',
    end !== event.date && shortDate(end), event.allDay ? '종일' : event.endTimeText].filter(Boolean).join(' ')
}

type Tip = {event:CalendarEvent; x:number; y:number; moving?:boolean; resize?:boolean}
function cellAt(x:number,y:number) {
  return document.elementsFromPoint(x,y).find(el => el instanceof HTMLElement && el.dataset.day) as HTMLElement | undefined
}

export function CalendarInteraction({events,canEdit,edit,children}: {
  events: CalendarEvent[]
  canEdit: (event: CalendarEvent) => boolean
  edit: (event: CalendarEvent) => void
  children: ReactNode
}) {
  const [tip,setTip] = useState<Tip>()
  const timer = useRef<number | undefined>(undefined)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const swallow = useRef(false)
  function hide() { window.clearTimeout(timer.current); setTip(undefined) }
  useEffect(() => {
    const clear = () => { cancel.current?.(); hide() }
    window.addEventListener('blur',clear)
    window.addEventListener('scroll',hide,true)
    return () => {
      clear()
      window.removeEventListener('blur',clear)
      window.removeEventListener('scroll',hide,true)
    }
  },[])
  function find(target: EventTarget) {
    const button = (target as HTMLElement).closest<HTMLElement>('[data-event]')
    const event = button && events.find(e => e.filePath === button.dataset.event)
    return {button,event}
  }
  function start(p:PointerEvent<HTMLDivElement>) {
    swallow.current = false
    hide()
    if (!(p.target as HTMLElement).closest('.calendar-board')) return
    if (p.button !== 0 || !p.isPrimary || document.querySelector('.event-popover > .event-editor')) return
    const {button,event:bar} = find(p.target)
    if (!button || !bar) return
    if (p.pointerType==='touch' && !(p.target as HTMLElement).closest('.resize-edge')) return
    const x = p.clientX, y = p.clientY
    const origin = cellAt(x,y)
    if (!origin?.dataset.day) return
    const event = recordOn(bar,origin.dataset.day)
    if (!canEdit(event)) return
    cancel.current?.()
    const timeline = origin.classList.contains('time-column')
    const resize = !!(p.target as HTMLElement).closest('.resize-edge')
    const initialDay = origin.dataset.day
    const uniformMonth = origin.closest('.month-board[data-week-style=full]')
    const dayWidth = origin.getBoundingClientRect().width
    const offset = origin.getBoundingClientRect().top
    const scroll = origin.closest('.time-scroll')
    let target:CalendarEvent | null = null
    let dragging = false
    function move(e:globalThis.PointerEvent) {
      if (!dragging && Math.hypot(e.clientX-x,e.clientY-y) < 5) return
      dragging = true
      swallow.current = true
      button!.classList.add('is-moving')
      const cell = cellAt(e.clientX,e.clientY)
      if (!cell?.dataset.day || !cell.classList.contains(origin!.classList[0])) {
        target = null
        hide()
        return
      }
      if (timeline && scroll && e.type==='pointermove') {
        const bounds = scroll.getBoundingClientRect()
        if (e.clientY < bounds.top+20) scroll.scrollTop -= 12
        if (e.clientY > bounds.bottom-20) scroll.scrollTop += 12
      }
      const distance = dayDistance(initialDay,cell.dataset.day)
      // A spanning bar can be picked up right on a cell border. Snap its movement in whole cells.
      const dayShift = resize ? 0 : uniformMonth
        ? Math.round((e.clientX-x)/dayWidth) + 7*Math.round((cell.getBoundingClientRect().top-offset)/origin!.getBoundingClientRect().height)
        : distance
      const dy = e.clientY-y + offset-origin!.getBoundingClientRect().top
      const minutes = timeline ? Math.round(dy / origin!.getBoundingClientRect().height * 96)*15 : 0
      target = shiftAppointment(event!,dayShift*1440+minutes,resize)
      setTip(target ? {event:target,x:e.clientX+12,y:e.clientY+12,moving:true,resize} : undefined)
    }
    function stop() {
      window.removeEventListener('pointermove',move)
      window.removeEventListener('pointerup',finish)
      window.removeEventListener('pointercancel',stop)
      window.removeEventListener('keydown',escape,true)
      button!.classList.remove('is-moving')
      cancel.current = undefined
      hide()
    }
    function finish(e:globalThis.PointerEvent) {
      if (dragging) move(e)
      stop()
      if (target) edit(target)
    }
    function escape(e:KeyboardEvent) { if (e.key==='Escape') { e.stopPropagation(); stop() } }
    cancel.current = stop
    window.addEventListener('pointermove',move)
    window.addEventListener('pointerup',finish)
    window.addEventListener('pointercancel',stop)
    window.addEventListener('keydown',escape,true)
  }
  return <div style={{display:'contents'}} onPointerDownCapture={start}
    onClickCapture={e => { if (swallow.current && e.detail) { e.stopPropagation(); e.preventDefault() } swallow.current=false; hide() }}
    onPointerOver={e => {
      if (e.buttons || e.pointerType==='touch' || document.querySelector('.event-popover')) return
      const {button,event}=find(e.target)
      if (!button || !event || (e.relatedTarget instanceof Node && button.contains(e.relatedTarget))) return
      const rect=button.getBoundingClientRect()
      hide()
      timer.current=window.setTimeout(() => setTip({event,x:rect.left,y:rect.bottom+6}),300)
    }}
    onPointerOut={e => {
      if (!e.buttons && (!(e.relatedTarget instanceof Node) || !find(e.target).button?.contains(e.relatedTarget))) hide()
    }}>
    {children}
    {tip && createPortal(<div role="tooltip" data-calendar={calendarSource(tip.event)} data-group={tip.event.schoolEvent?.groupId} className="appointment-tip"
      style={{left:Math.max(8,Math.min(tip.x,window.innerWidth-296)),top:Math.max(6,Math.min(tip.y,window.innerHeight-190))}}>
      <small>{tip.moving ? (tip.resize ? '종료 시간 변경' : '일정 이동') : calendarName(tip.event)}</small>
      <b>{tip.event.title}</b><span>{appointmentLabel(tip.event)}</span>
      {!tip.moving && tip.event.description && <p>{tip.event.description}</p>}
    </div>,document.body)}
  </div>
}
