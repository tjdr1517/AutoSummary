import { positionPicker } from './date-picker-position'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { normalizePickerDate, pickerAddDays, pickerAllowed, pickerDays, pickerIso, pickerMonth, parsePickerDate } from './date-picker-utils'
import { WorkIcon } from './work-icons'
import './date-picker.css'

type Props = {rangeStart?:string;caption?:string;value:string;onChange:(value:string)=>void;label:string;min?:string;max?:string;required?:boolean;disabled?:boolean}
export function DatePicker({rangeStart,caption,value,onChange,label,min,max,required=false,disabled=false}:Props):React.JSX.Element {
  const id=useId(),trigger=useRef<HTMLButtonElement>(null),popup=useRef<HTMLDivElement>(null),validation=useRef<HTMLInputElement>(null)
  const today=pickerIso(new Date())
  const bounded=(day:string):string=>min&&day<min?min:max&&day>max?max:day
  const initial=bounded(parsePickerDate(value)?value:today)
  const [open,setOpen]=useState(false),[host,setHost]=useState<HTMLElement|null>(null)
  const [month,setMonth]=useState(pickerMonth(initial,0)),[active,setActive]=useState(initial),[typed,setTyped]=useState(value),[error,setError]=useState('')
  const [hover,setHover]=useState('')
  const focusDay=useRef(false)
  useLayoutEffect(()=>{setHost(trigger.current?.closest<HTMLElement>('[role="dialog"]')||document.body)},[])
  useEffect(()=>{validation.current?.setCustomValidity(value&&!pickerAllowed(value,min,max)?'선택 가능한 날짜를 확인해 주세요.':'')},[value,min,max])
  function position():void {
    if (trigger.current && popup.current) positionPicker(trigger.current,popup.current)
  }
  function show():void {
    if(disabled||trigger.current?.matches(':disabled')||!popup.current)return
    const start=bounded(parsePickerDate(value)?value:today)
    setMonth(pickerMonth(start,0));setActive(start);setHover('');setTyped(value);setError('');focusDay.current=true
    popup.current.showPopover();setOpen(true)
  }
  function close(restore=true):void { popup.current?.hidePopover();setOpen(false);if(restore)trigger.current?.focus({preventScroll:true}) }
  function select(day:string):void {
    if(disabled||trigger.current?.matches(':disabled')){close(false);return}
    if(day&&!pickerAllowed(day,min,max))return
    if(!day&&required)return
    onChange(day);close()
  }
  useLayoutEffect(()=>{
    if(!open)return
    position()
    if(focusDay.current){popup.current?.querySelector<HTMLButtonElement>(`[data-date="${active}"]`)?.focus({preventScroll:true});focusDay.current=false}
  },[open,month,active,error])
  useEffect(()=>{
    if(!open)return
    window.addEventListener('resize',position);window.addEventListener('scroll',position,true)
    const fieldset=trigger.current?.closest('fieldset'),observer=new MutationObserver(()=>{if(trigger.current?.matches(':disabled'))close(false)})
    if(fieldset)observer.observe(fieldset,{attributes:true,attributeFilter:['disabled']})
    return()=>{window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true);observer.disconnect()}
  },[open])
  useEffect(()=>{if(disabled&&open)close(false)},[disabled])
  function move(day:string):void {
    const next=bounded(day);if(!parsePickerDate(next))return
    focusDay.current=true;setActive(next);setMonth(pickerMonth(next,0))
  }
  function browse(month:string):void {
    const next=bounded(month)
    setMonth(pickerMonth(next,0));setActive(next);setHover('');setError('')
  }
  function keys(event:KeyboardEvent<HTMLDivElement>):void {
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();return}
    // This popover is inside the parent dialog's DOM, and owns its keyboard navigation.
    event.stopPropagation()
    if(event.key==='Tab'){
      const fields=[...popup.current!.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]),input:not(:disabled),select:not(:disabled)')].filter(el=>el.getClientRects().length)
      const first=fields[0],last=fields.at(-1)
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
      return
    }
    if(event.target instanceof HTMLElement && event.target.hasAttribute('data-date') && /^[0-9]$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey){
      event.preventDefault();setTyped(event.key);setError('')
      popup.current?.querySelector<HTMLInputElement>('.date-picker-manual input')?.focus()
      return
    }
    if(!(event.target instanceof HTMLElement)||!event.target.hasAttribute('data-date'))return
    const offsets:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}
    if(event.key in offsets){event.preventDefault();move(pickerAddDays(active,offsets[event.key]))}
    else if(event.key==='PageUp'||event.key==='PageDown'){event.preventDefault();move(pickerMonth(active,event.key==='PageUp'?-1:1))}
    else if(event.key==='Home'||event.key==='End'){event.preventDefault();const weekday=parsePickerDate(active)!.getDay();move(pickerAddDays(active,event.key==='Home'?-weekday:6-weekday))}
  }
  function applyTyped():void {
    const candidate=normalizePickerDate(typed,month.slice(0,4))
    if(!candidate&&!required){select('');return}
    if(!pickerAllowed(candidate,min,max)){setError(min||max?`날짜를 확인해 주세요. ${min||'제한 없음'} ~ ${max||'제한 없음'}`:'날짜를 YYYY-MM-DD 형식으로 입력해 주세요.');return}
    select(candidate)
  }
  const monthDate=parsePickerDate(month)!
  const year=monthDate.getFullYear()
  const yearStart=Math.max(1,year-10)
  const days=pickerDays(month)
  const shortcuts=rangeStart?[[0,'시작일과 같게'],[1,'다음 날'],[7,'일주일 뒤']]:[[0,'오늘'],[1,'내일'],[7,'일주일 뒤']]
  const previous=pickerMonth(month,-1),next=pickerMonth(month,1)
  return <span className="date-field">
    <button ref={trigger} type="button" className={`date-field-trigger${value?' has-value':''}`} aria-label={`${label}: ${value||'선택 안 함'}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} aria-required={required} disabled={disabled} onClick={()=>open?close():show()}><span>{caption||value||'날짜 선택'}</span><WorkIcon name={caption?'chevronDown':'calendar'} size={16}/></button>
    <input ref={validation} className="date-field-validation" aria-hidden="true" tabIndex={-1} type="text" value={value} onChange={()=>{}} required={required} disabled={disabled} onInvalid={event=>{event.preventDefault();show()}}/>
    {host&&createPortal(<div ref={popup} id={id} className="date-picker-popover" popover="auto" role="dialog" aria-label={`${label} 선택`} data-date-picker-popup data-handles-escape="true" onKeyDown={keys} onToggle={event=>{const isOpen=(event.nativeEvent as ToggleEvent).newState==='open';setOpen(isOpen)}}>
      <header className="date-picker-heading">
        <div className="picker-jump">
          <select aria-label="연도" value={year} onChange={e=>browse(e.target.value.padStart(4,'0')+month.slice(4))}>
            {Array.from({length:Math.min(9999,year+10)-yearStart+1},(_,i)=>yearStart+i).map(y=>
              <option key={y} value={y} disabled={!!(min && y<Number(min.slice(0,4)) || max && y>Number(max.slice(0,4)))}>{y}년</option>)}
          </select>
          <select aria-label="월" value={month} onChange={e=>browse(e.target.value)}>
            {Array.from({length:12},(_,i)=>{
              const start=month.slice(0,5)+String(i+1).padStart(2,'0')+'-01'
              return <option key={start} value={start} disabled={!!(min && start<pickerMonth(min,0) || max && start>max)}>{i+1}월</option>
            })}
          </select>
        </div>
        <div>
          <button type="button" aria-label="이전 달" disabled={!parsePickerDate(previous)||Boolean(min&&pickerMonth(min,0)>previous)} onClick={()=>browse(previous)}><WorkIcon name="chevronLeft" size={17}/></button>
          <button type="button" aria-label="다음 달" disabled={!parsePickerDate(next)||Boolean(max&&pickerMonth(max,0)<next)} onClick={()=>browse(next)}><WorkIcon name="chevronRight" size={17}/></button>
        </div>
      </header>
      <div className="date-picker-week" aria-hidden="true">{['일','월','화','수','목','금','토'].map(day=><span key={day}>{day}</span>)}</div>
      <div className="date-picker-days" role="grid" aria-label="날짜" onMouseLeave={()=>setHover('')}>{Array.from({length:6},(_,week)=><div role="row" key={week}>{days.slice(week*7,week*7+7).map(day=><button type="button" role="gridcell" key={day} data-date={day} data-start={day===rangeStart} data-range={!!rangeStart && day>rangeStart && day<=(hover||value)} onMouseEnter={()=>{if(rangeStart)setHover(day)}} aria-label={day} aria-selected={value===day} aria-current={day===today?'date':undefined} tabIndex={active===day?0:-1} disabled={!pickerAllowed(day,min,max)} className={`${day.slice(0,7)!==month.slice(0,7)?'outside':''} ${value===day?'selected':''} ${day===today?'today':''}`} onFocus={()=>setActive(day)} onClick={()=>select(day)}>{Number(day.slice(-2))}</button>)}</div>)}</div>
      <div className="date-picker-shortcuts">{shortcuts.map(([offset,text])=><button type="button" key={text} disabled={!pickerAllowed(pickerAddDays(rangeStart||today,Number(offset)),min,max)} onClick={()=>select(pickerAddDays(rangeStart||today,Number(offset)))}>{text}</button>)}{!required&&!rangeStart&&<button type="button" onClick={()=>select('')}>날짜 지우기</button>}</div>
      <div className="date-picker-manual"><input type="text" aria-label="날짜 직접 입력" placeholder="예시 20271224" onFocus={e=>e.target.select()} maxLength={10} value={typed} aria-invalid={Boolean(error)} aria-describedby={error?`${id}-error`:undefined} onChange={event=>{setTyped(event.target.value);setError('')}} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();applyTyped()}}}/><button type="button" onClick={applyTyped}>적용</button></div>
      {error&&<p id={`${id}-error`} role="alert" className="date-picker-error">{error}</p>}
    </div>,host)}
  </span>
}
