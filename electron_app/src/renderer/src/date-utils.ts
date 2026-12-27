import type { CalendarEvent, EventInput, Message } from '../../shared/types'

export const todayIso = (): string => new Date().toLocaleDateString('sv-SE')

function validIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3])
}

export function isoDate(date: Date): string {
  return date.toLocaleDateString('sv-SE')
}

export function parseIso(value: string): Date {
  return new Date(`${value}T12:00:00`)
}

export function addDays(value: string, amount: number): string {
  const date = parseIso(value)
  date.setDate(date.getDate() + amount)
  return isoDate(date)
}

export function monthStart(value: string): string {
  const date = parseIso(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
}

export function shiftMonth(value: string, amount: number): string {
  const date = parseIso(value)
  date.setDate(1)
  date.setMonth(date.getMonth() + amount)
  return isoDate(date)
}

export function dateInMonth(month: string, preferredDate: string): string {
  const target = parseIso(monthStart(month))
  const preferredDay = Math.max(1, Number(preferredDate.slice(-2)) || 1)
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
  target.setDate(Math.min(preferredDay, lastDay))
  return isoDate(target)
}

export function monthTitle(value: string): string {
  const date = parseIso(value)
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월`
}

export function calendarDays(month: string): string[] {
  const first = parseIso(monthStart(month))
  const sunday = new Date(first)
  sunday.setDate(first.getDate() - first.getDay())
  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(sunday)
    day.setDate(sunday.getDate() + index)
    return isoDate(day)
  })
}

export function occursOn(event: CalendarEvent, date: string): boolean {
  if (date < event.date) return false
  if (!event.endDate || event.endDate <= event.date) return date === event.date
  const visibleEnd = lastOccupiedDay(event)
  return date <= visibleEnd
}

// Show each multi-day event once, on its first visible day.
export function calendarAgenda(events: CalendarEvent[], start: string, end: string) {
  return events.filter(event => event.date <= end && lastOccupiedDay(event) >= start)
    .map(event => ({
      date: event.date < start ? start : event.date,
      time: event.allDay || event.date < start ? '' : event.timeText,
      event
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
}

// ICS uses an exclusive end for all-day events; people enter and read the last day.
export function eventEndDate(event: Pick<CalendarEvent, 'date' | 'endDate' | 'allDay'>): string {
  if (!event.endDate || event.endDate <= event.date) return event.date
  return event.allDay ? addDays(event.endDate, -1) : event.endDate
}

export function eventInputForSave(form: EventInput): EventInput {
  return { ...form, endDate: form.allDay ? addDays(form.endDate || form.date, 1) : form.endDate }
}

export function eventTime(event: CalendarEvent): string {
  return event.allDay || event.timeText === '종일' ? '종일' : event.timeText
}

export function guessMessageDate(message: Message): string {
  const source = `${message.title}\n${message.body}`
  const baseMatch = message.whenText.match(/(\d{4})\/(\d{2})\/(\d{2})/)
  const parsedBase = baseMatch ? `${baseMatch[1]}-${baseMatch[2]}-${baseMatch[3]}` : ''
  const base = validIsoDate(parsedBase) ? parsedBase : todayIso()
  const full = source.match(/(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})/)
  if (full) {
    const candidate = `${full[1]}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`
    if (validIsoDate(candidate)) return candidate
  }
  const korean = source.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일?/)
  if (korean) {
    const baseYear = Number(base.slice(0, 4))
    let candidate = `${baseYear}-${korean[1].padStart(2, '0')}-${korean[2].padStart(2, '0')}`
    if (validIsoDate(candidate)) {
      const diff = (parseIso(candidate).getTime() - parseIso(base).getTime()) / 86_400_000
      if (diff < -180) candidate = `${baseYear + 1}${candidate.slice(4)}`
      if (validIsoDate(candidate)) return candidate
    }
  }
  if (source.includes('모레')) return addDays(base, 2)
  if (source.includes('내일')) return addDays(base, 1)
  return base
}

export function guessMessageTime(message: Message): string {
  const source = `${message.title}\n${message.body}`
  const colon = source.match(/(?<!\d)(\d{1,2}):(\d{2})(?!\d)/)
  if (colon && Number(colon[1]) <= 23 && Number(colon[2]) <= 59) return `${colon[1].padStart(2, '0')}:${colon[2]}`
  const korean = source.match(/(오전|오후)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분)?/)
  if (!korean) return ''
  let hour = Number(korean[2])
  const minute = Number(korean[3] || 0)
  if (minute > 59 || (korean[1] ? hour < 1 || hour > 12 : hour > 23)) return ''
  if (korean[1] === '오후' && hour < 12) hour += 12
  if (korean[1] === '오전' && hour === 12) hour = 0
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function shortDate(value: string): string {
  const date = parseIso(value)
  return `${date.getMonth() + 1}월 ${date.getDate()}일`
}

// A display bar only. Always resolve it to the original record before opening or editing.
export type CalendarBar = CalendarEvent & { dailyRecords?: ReadonlyMap<string, CalendarEvent> }

export function calendarBars(events: CalendarEvent[]): CalendarBar[] {
  const bars: CalendarBar[] = []
  const byTitle = new Map<string, CalendarEvent[]>()
  for (const event of events) {
    const title = event.title.trim()
    if (!title || event.schoolEvent?.kind !== 'official' || event.schoolEvent.importSource !== 'neis'
        || !event.allDay || eventEndDate(event) !== event.date) {
      bars.push(event)
      continue
    }
    const group = byTitle.get(title) ?? []
    group.push(event)
    byTitle.set(title,group)
  }
  for (const group of byTitle.values()) {
    group.sort((a,b) => a.date.localeCompare(b.date))
    for (let i = 0; i < group.length;) {
      const first = group[i++]
      const records = new Map([[first.date,first]])
      let last = first
      while (i < group.length && addDays(last.date,1) === group[i].date) {
        last = group[i++]
        records.set(last.date,last)
      }
      bars.push(records.size === 1 ? first : {
        ...first, endDate:addDays(last.date,1), dailyRecords:records,
        description:[...records.values()].every(item => item.description === first.description) ? first.description : ''
      })
    }
  }
  return bars
}

export function spanDates(start:string,end:string) {
  const compact=(value:string)=>Number(value.slice(5,7))+'.'+Number(value.slice(8,10))
  return compact(start)+' – '+compact(end)
}

export function recordOn(bar: CalendarBar, date: string): CalendarEvent {
  return bar.dailyRecords?.get(date) ?? bar.dailyRecords?.get(bar.date) ?? bar
}

// Start with equal weeks. Borrow only enough space for complete event rows,
// keeping quiet weeks at least 80% and busy weeks at most 125% of the mean.
export function monthRows(demand:number[],height:number,offset:number,pitch:number,compact=false) {
  if (!demand.length) return []
  const mean=height/demand.length
  const ceiling=Math.floor(mean*1.25)
  const limit=Math.max(0,Math.min(compact?2:4,Math.floor((ceiling-offset-2)/pitch)))
  const heights=demand.map(()=>Math.floor(mean*.8))
  let spare=height-heights[0]*demand.length
  const order=demand.map((count,i)=>({count,i})).sort((a,b)=>b.count-a.count)
  for(let level=1;level<=limit;level++){
    for(const {count,i} of order){
      if(count<level)break
      const extra=Math.max(0,offset+2+level*pitch-heights[i])
      if(extra<=spare){heights[i]+=extra;spare-=extra}
    }
  }
  // Allow one extra line for a long title without displacing another appointment.
  if(limit===4){
    const wrapped=Math.min(ceiling,offset+4*pitch+17)
    const busy=order.filter(({count,i})=>count>=4 && heights[i]>=offset+4*pitch+2 && heights[i]<wrapped)
    const cost=busy.reduce((total,{i})=>total+wrapped-heights[i],0)
    if(cost<=spare){
      for(const {i} of busy)heights[i]=wrapped
      spare-=cost
    }
  }
  // Share unused pixels among the shortest weeks first.
  const shortest=heights.map((h,i)=>({h,i})).sort((a,b)=>a.h-b.h)
  for(let n=1;n<=shortest.length;n++){
    const step=n===shortest.length?spare/n:Math.min(spare/n,shortest[n].h-shortest[n-1].h)
    for(let j=0;j<n;j++)heights[shortest[j].i]+=step
    spare-=step*n
    if(spare<.001)break
  }
  return heights.map(size=>({size,capacity:Math.max(0,Math.min(limit,Math.floor((size-offset-2)/pitch)))}))
}

export function longSpan(event:CalendarEvent) {
  return event.allDay && dayDistance(event.date,lastOccupiedDay(event))>=6
}

// Give each event one uninterrupted lane across the visible part of the week.
export function weekLayout(days: string[], events: CalendarEvent[], capacity: number, prioritizeContinuations=false, expandSpans=false) {
  const first = days[0], last = days[days.length - 1]
  const counts = days.map(() => 0)
  const hidden = days.map(() => 0)
  const overflowSpans: {event:CalendarEvent;end:string}[]=[]
  const used = days.map(()=>0)
  const ordered = events.filter(event => event.date <= last && (event.endDate || event.date) >= first)
    .map(event => ({ event, end: lastOccupiedDay(event) }))
    .filter(({ end }) => end >= first)
  for(const {event,end} of ordered){
    days.forEach((day,col)=>{ if(day>=event.date && day<=end)counts[col]++ })
  }
  // Reserve complete spans before filling the remaining space with one-day entries.
  const priority=(event:CalendarEvent,end:string)=>{
    if (!prioritizeContinuations) return 0
    if (longSpan(event)) return 5
    if (end>event.date) return event.date<first?4:end>last?3:2
    return event.filePath?.startsWith('school-task:') || (!event.allDay && event.timeText) ? 1 : 0
  }
  ordered.sort((a,b) => priority(b.event,b.end)-priority(a.event,a.end) || Number(b.end > b.event.date) - Number(a.end > a.event.date)
      || a.event.date.localeCompare(b.event.date) || b.end.localeCompare(a.end)
      || Number(b.event.allDay) - Number(a.event.allDay) || a.event.timeText.localeCompare(b.event.timeText))
  const segments: {event:CalendarEvent;end:string;startCol:number;endCol:number;lane:number}[]=[]
  for (const {event,end} of ordered) {
    const start = event.date < first ? 0 : days.indexOf(event.date)
    const finish = end > last ? days.length - 1 : days.indexOf(end)
    // A partial bar would imply a different start or end date.
    const fits=(expandSpans && end>event.date) || used.slice(start,finish+1).every(count=>count<capacity)
    if(!fits && end>event.date)overflowSpans.push({event,end})
    for(let col=start;col<=finish;col++){
      if(fits)used[col]++
      else hidden[col]++
    }
    if(fits)segments.push({event,end,startCol:start,endCol:finish,lane:0})
  }
  const laneLimit=expandSpans?Math.max(capacity,...used):capacity
  function place(items:typeof segments) {
    const lanes:number[]=[]
    for(const item of items){
      const mask=(1<<(item.endCol+1))-(1<<item.startCol)
      let lane=lanes.findIndex(bits=>!(bits & mask))
      if(lane<0)lane=lanes.length
      if(lane>=laneLimit)return false
      lanes[lane]=(lanes[lane]||0)|mask
      item.lane=lane
    }
    return true
  }
  // If preferred rows leave fragmented gaps, start-order placement always fits
  // the accepted intervals because no column exceeds capacity.
  if(!place(segments))place([...segments].sort((a,b)=>a.startCol-b.startCol))
  return { counts, hidden, segments, overflowSpans }
}

export function dayLayout(date: string, events: CalendarEvent[]) {
  const hours = Array.from({length: 24}, () => [] as CalendarEvent[])
  const untimed: CalendarEvent[] = []
  for (const event of events) {
    if (!occursOn(event, date)) continue
    const hour = event.date < date ? 0 : Number(event.timeText?.split(':')[0])
    if (event.allDay || !event.timeText || !hours[hour]) untimed.push(event)
    else hours[hour].push(event)
  }
  for (const list of hours) list.sort((a,b) => a.date.localeCompare(b.date) || a.timeText.localeCompare(b.timeText))
  return { hours, untimed }
}

export function calendarWeek(date: string): string[] {
  const offset = parseIso(date).getDay()
  return Array.from({length: 7}, (_, i) => addDays(date, i - offset))
}

function minuteOfDay(time: string): number {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}

// Allocate columns within each overlapping group. Reserve a legible hit area for short appointments.
export function timedBlocks(date: string, events: CalendarEvent[]) {
  const blocks = events.map(event => {
    const start = event.date < date ? 0 : minuteOfDay(event.timeText)
    const end = eventEndDate(event) > date ? 1440 : event.endTimeText ? minuteOfDay(event.endTimeText) : start + 60
    const top = start
    return {event, top, bottom: Math.min(1440, Math.max(end, top + 24)), lane: 0, columns: 1, group: 0}
  }).sort((a,b) => a.top - b.top || b.bottom - a.bottom)
  let groupStart = 0
  let groupEnd = 0
  const lanes: number[] = []
  function finishGroup(until: number) {
    for (let i = groupStart; i < until; i++) blocks[i].columns = lanes.length
    lanes.length = 0
    groupStart = until
  }
  blocks.forEach((block, i) => {
    if (block.top >= groupEnd) finishGroup(i)
    const available = lanes.findIndex(end => end <= block.top)
    block.group = groupStart
    block.lane = available < 0 ? lanes.length : available
    lanes[block.lane] = block.bottom
    groupEnd = Math.max(groupEnd, block.bottom)
  })
  finishGroup(blocks.length)
  return blocks
}

// Midnight belongs to the exclusive end boundary. Keep the original end for editing.
export function lastOccupiedDay(event: CalendarEvent): string {
  if (!event.allDay && event.endTimeText === '00:00' && event.endDate > event.date) return addDays(event.endDate,-1)
  return eventEndDate(event)
}

export function dayDistance(from: string, to: string): number {
  return Math.round((parseIso(to).getTime() - parseIso(from).getTime()) / 86400000)
}

export function shiftedTime(date: string, time: string, minutes: number) {
  const total = minuteOfDay(time) + minutes
  const clock = ((total % 1440) + 1440) % 1440
  return {date:addDays(date,Math.floor(total / 1440)),time:String(Math.floor(clock/60)).padStart(2,'0')+':'+String(clock%60).padStart(2,'0')}
}

export function shiftAppointment(event: CalendarEvent, minutes: number, resize = false): CalendarEvent | null {
  if (!minutes) return null
  if (event.allDay) {
    const days = Math.round(minutes / 1440)
    return {...event,date:addDays(event.date, days),endDate:event.endDate ? addDays(event.endDate,days) : ''}
  }
  const start = shiftedTime(event.date,event.timeText,resize ? 0 : minutes)
  const end = event.endTimeText ? shiftedTime(event.endDate || event.date,event.endTimeText,minutes)
    : resize ? shiftedTime(event.date,event.timeText,60+minutes) : null
  if (end && end.date + end.time <= start.date + start.time) return null
  return {...event,date:start.date,timeText:start.time,endDate:end?.date ?? (event.endDate ? addDays(event.endDate,dayDistance(event.date,start.date)) : ''),
    endTimeText:end?.time ?? ''}
}
