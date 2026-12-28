import { useState } from 'react'
import type { EventInput } from '../../shared/types'
import { DatePicker } from './DatePicker'
import { TimePicker } from './TimePicker'
import { WorkIcon } from './work-icons'
import { addDays, dayDistance, shiftedTime } from './date-utils'
import { parsePickerDate } from './date-picker-utils'
import './event-editor.css'

type Schedule = Pick<EventInput,'date'|'endDate'|'allDay'|'timeText'|'endTimeText'>
export function EventSchedule({form,updateSchedule,dateWasGuessed,editor}: {
  form: Schedule
  updateSchedule: (fields:Partial<Schedule>)=>void
  dateWasGuessed?: boolean
  editor?: boolean
}) {
  const end=form.endDate || form.date
  const validStart=parsePickerDate(form.date),validEnd=parsePickerDate(end)
  const validTime=/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(form.timeText)
  const days=validStart && validEnd ? dayDistance(form.date,end) : 0
  const [range,setRange]=useState(false)
  const [quick,setQuick]=useState(false)
  const single=editor && form.allDay && end===form.date && !range
  const durations=editor ? [30,60,90,120] : [30,60,120]
  function dateCaption(value:string) {
    const date=parsePickerDate(value)
    if(editor && date)return date.getFullYear()+'년 '+(date.getMonth()+1)+'월 '+date.getDate()+'일 ('+'일월화수목금토'[date.getDay()]+')'
    return date ? value.replaceAll('-', '.')+' ('+'일월화수목금토'[date.getDay()]+')' : value || '날짜 선택'
  }
  return <section className="event-when" data-all-day={form.allDay} aria-label="일정 기간">
    <div className="event-timing">
      <div className="event-modes" role="group" aria-label="시간 설정">
        <button type="button" aria-pressed={form.allDay} onClick={()=>updateSchedule({allDay:true})}>종일</button>
        <button type="button" aria-pressed={!form.allDay} onClick={()=>updateSchedule({allDay:false})}><WorkIcon name="clock" size={15}/>시간 지정</button>
      </div>
      {editor && form.allDay && end===form.date ?
        <button type="button" className="event-range-toggle" aria-expanded={range} onClick={()=>setRange(!range)}>
          <WorkIcon name={range?'chevronDown':'plus'} size={15}/>{range?'기간 접기':'기간 지정'}
        </button> : form.allDay ? <span>{!validStart || !validEnd || days<0 ? '날짜를 확인하세요' : days>0 ? (editor?'총 ':'마지막 날 포함 ')+(days+1)+'일':'하루 일정'}</span> :
        editor && !quick ? <button type="button" className="event-duration-toggle" aria-expanded={false} onClick={()=>setQuick(true)}>소요 시간<WorkIcon name="chevronDown" size={14}/></button> :
        <div className="event-lengths" role="group" aria-label="소요 시간">
          {(!validStart || !validTime) && <span>{validStart?'시작 시간을 선택하세요':'시작일을 선택하세요'}</span>}
          {validStart && validTime && durations.map(minutes=>{
            const until=shiftedTime(form.date,form.timeText,minutes)
            return <button key={minutes} type="button" aria-pressed={end===until.date && form.endTimeText===until.time}
              onClick={()=>updateSchedule({endDate:until.date,endTimeText:until.time})}>{minutes%60 ? minutes+'분' : minutes/60+'시간'}</button>
          })}
          {editor && <button type="button" aria-label="소요 시간 접기" aria-expanded onClick={()=>setQuick(false)}>×</button>}
        </div>}
    </div>
    <div className="event-range">
      <div><strong>{single?'날짜':'시작'}{dateWasGuessed && <small>메시지에서 추정</small>}</strong>
        <DatePicker label="일정 날짜" caption={dateCaption(form.date)} required value={form.date}
          onChange={value=>updateSchedule({date:value,endDate:form.endDate && validStart && validEnd && days>=0 ? addDays(value,days) : form.endDate || ''})}/>
        {!form.allDay && <TimePicker quick label="시작 시간" required value={form.timeText} onChange={value=>updateSchedule({timeText:value})}/>}
      </div>
      {!single && <><WorkIcon name="arrow" size={18}/>
      <div><strong>{form.allDay?'마지막 날':'종료'}</strong>
        <DatePicker rangeStart={validStart ? form.date : undefined} label={form.allDay?'마지막 날짜':'종료 날짜'} caption={dateCaption(end)} min={validStart ? form.date : undefined} value={end}
          onChange={value=>updateSchedule({endDate:value})}/>
        {!form.allDay && <TimePicker quick initial={validTime ? form.timeText : undefined} label="종료 시간" value={form.endTimeText || ''} onChange={value=>updateSchedule({endTimeText:value})}/>}
      </div></>}
    </div>
  </section>
}
