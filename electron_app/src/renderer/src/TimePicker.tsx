import { positionPicker } from './date-picker-position'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { WorkIcon } from './work-icons'
import './date-picker.css'
import './time-picker.css'
import { normalizePickerTime } from './date-picker-utils'

const valid = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const pad = (value: number): string => String(value).padStart(2, '0')
const display = (value: string): string => valid(value) ? `${Number(value.slice(0,2)) < 12 ? '오전' : '오후'} ${Number(value.slice(0,2)) % 12 || 12}:${value.slice(3)}` : '시간 선택'
type Props = { quick?: boolean; initial?:string; value: string; onChange: (value: string) => void; label: string; required?: boolean; disabled?: boolean }

export function TimePicker({ quick=false, initial, value, onChange, label, required = false, disabled = false }: Props): React.JSX.Element {
  const id = useId(), trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), validation = useRef<HTMLInputElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null), [open, setOpen] = useState(false), [draft, setDraft] = useState(value), [error, setError] = useState('')
  const normalizedDraft=normalizePickerTime(draft)
  const selected = valid(normalizedDraft) ? normalizedDraft : '09:00', hour = Number(selected.slice(0,2)), minute = Number(selected.slice(3))
  useLayoutEffect(() => { setHost(trigger.current?.closest<HTMLElement>('[role="dialog"]') || document.body) }, [])
  useEffect(() => { validation.current?.setCustomValidity(value && !valid(value) ? '시간을 확인해 주세요.' : '') }, [value])
  function position():void {
    if (trigger.current && panel.current) positionPicker(trigger.current,panel.current)
  }
  function close(restore = true): void { panel.current?.hidePopover(); setOpen(false); if (restore) trigger.current?.focus({ preventScroll: true }) }
  function show(): void {
    if (disabled || trigger.current?.matches(':disabled')) return
    setDraft(valid(value) ? value : initial || '09:00'); setError(''); panel.current?.showPopover(); setOpen(true)
  }
  useLayoutEffect(() => { if (open) { position(); input.current?.focus({ preventScroll: true }); input.current?.select() } }, [open])
  useLayoutEffect(() => { if (open) position() }, [error])
  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', position); window.addEventListener('scroll', position, true)
    const observer = new MutationObserver(() => { if (trigger.current?.matches(':disabled')) close(false) })
    for (let el = trigger.current?.parentElement; el; el = el.parentElement) if (el.tagName === 'FIELDSET') observer.observe(el, { attributes: true, attributeFilter: ['disabled'] })
    return () => { observer.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true) }
  }, [open])
  useEffect(() => { if (disabled && open) close(false) }, [disabled, open])
  function apply(candidate = draft): void {
    if (disabled || trigger.current?.matches(':disabled')) { close(false); return }
    const normalized = normalizePickerTime(candidate)
    if ((!normalized && required) || (normalized && !valid(normalized))) { setError('24시간 형식으로 입력해 주세요. 예: 09:30, 16:45'); return }
    onChange(normalized); close()
  }
  function choose(h: number, m: number): void { setDraft(`${pad(h)}:${pad(m)}`); setError('') }
  function keys(event: KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); close() }
    if (event.key === 'Tab') {
      const fields = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')]
      if (event.shiftKey && document.activeElement === fields[0]) { event.preventDefault(); fields.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === fields.at(-1)) { event.preventDefault(); fields[0]?.focus() }
    }
  }
  return <span className="date-field time-field">
    <button ref={trigger} type="button" className={`date-field-trigger${value ? ' has-value' : ''}`} aria-label={`${label}: ${display(value)}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => open ? close() : show()}><span>{display(value)}</span><WorkIcon name="clock" size={16}/></button>
    <input ref={validation} className="date-field-validation" aria-hidden="true" tabIndex={-1} value={value} onChange={() => {}} required={required} disabled={disabled} onInvalid={event => { event.preventDefault(); show() }}/>
    {host && createPortal(<div ref={panel} id={id} className="date-picker-popover time-picker-popover" popover="auto" role="dialog" aria-label={`${label} 선택`} data-time-picker-popup data-quick={quick} data-handles-escape="true" onKeyDown={keys} onToggle={event => setOpen((event.nativeEvent as ToggleEvent).newState === 'open')}>
      <header className="date-picker-heading"><strong>{label}</strong><span className="time-picker-preview">{valid(normalizedDraft) ? display(selected) : '시간 입력'}</span></header>
      <div className="date-picker-manual"><input ref={input} aria-label="시간 직접 입력" placeholder="HH:MM" inputMode="numeric" maxLength={5} value={draft} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} onChange={event => { setDraft(event.target.value); setError('') }} onKeyDown={event => {
        if (event.key==='Enter') { event.preventDefault(); apply() }
        if (event.key==='ArrowUp' || event.key==='ArrowDown') {
          event.preventDefault()
          const total=(hour*60+minute+(event.key==='ArrowUp'?1:-1)*(event.shiftKey?5:1)+1440)%1440
          choose(Math.floor(total/60),total%60)
        }
      }}/></div>
      {error && <p id={`${id}-error`} role="alert" className="date-picker-error">{error}</p>}
      {quick ? <>
        <div className="time-picker-label">시 <span>24시간제 · 숫자 입력 예시 1430</span></div>
        <div className="time-picker-options" role="group" aria-label="시 선택">
          {Array.from({length:24},(_,h)=><button type="button" key={h} aria-label={h+'시'} aria-pressed={hour===h} onClick={()=>choose(h,minute)}>{pad(h)}</button>)}
        </div>
      </> : <>
      <div className="time-picker-period" role="group" aria-label="오전 또는 오후">{['오전','오후'].map((text, index) => <button type="button" key={text} aria-pressed={Math.floor(hour / 12) === index} onClick={() => choose(hour % 12 + index * 12, minute)}>{text}</button>)}</div>
      <div className="time-picker-label">시</div><div className="time-picker-options" role="group" aria-label="시 선택">{Array.from({ length: 12 }, (_, index) => index + 1).map(h => <button type="button" key={h} aria-label={`${h}시`} aria-pressed={(hour % 12 || 12) === h} onClick={() => choose(h % 12 + Math.floor(hour / 12) * 12, minute)}>{h}</button>)}</div>
      </>}
      <div className="time-picker-label">분 <span>{quick?'분을 선택하면 바로 적용':'1분 단위는 위에서 직접 입력'}</span></div><div className="time-picker-options" role="group" aria-label="분 선택">{Array.from({ length: 12 }, (_, index) => index * 5).map(m => <button type="button" key={m} aria-label={`${m}분`} aria-pressed={minute === m} onClick={() => quick ? apply(pad(hour)+':'+pad(m)) : choose(hour, m)}>{pad(m)}</button>)}</div>
      <footer className="time-picker-footer">{!required && <button type="button" onClick={() => apply('')}>시간 지우기</button>}<button type="button" onClick={() => close()}>취소</button><button type="button" className="time-picker-apply" onClick={() => apply()}>적용</button></footer>
    </div>, host)}
  </span>
}
