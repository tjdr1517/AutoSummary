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
import { MessageRichEditor } from './MessageRichEditor'
import { FormattedMessageBody } from './FormattedMessageBody'
import { messageImageIds } from '../../shared/message-rich'
import { forwardedEditorHtml } from './message-forward'
import type { RichNode } from '../../shared/school'
import type { MessageComposeAsset } from '../../shared/types'
import './message-compose.css'
import { recipientGroups, toggleRecipients } from './message-recipients'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AppConfig, CalendarEvent, ConfigSecret, EventInput, Message, MessageAnalysis, MessengerContact, MessengerDirectory, RendererConfig, SendMessageResult, TrashedEvent } from '../../shared/types'
import { calendarDays, eventEndDate, eventInputForSave, eventTime, guessMessageDate, guessMessageTime, monthStart, monthTitle, occursOn, shortDate, todayIso } from './date-utils'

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
        last.focus({ preventScroll: true })
      } else if (!event.shiftKey && (active === dialog || active === last || !dialog.contains(active))) {
        event.preventDefault()
        first.focus({ preventScroll: true })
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

export function CalendarBoard({ month, selectedDate, events, onSelectDate, onEditEvent, onPrev, onNext, compact = false, onMessageDrop, onShowDay }: {
  month: string; selectedDate: string; events: CalendarEvent[]; onSelectDate: (date: string) => void
  onEditEvent: (event: CalendarEvent) => void; onPrev: () => void; onNext: () => void; compact?: boolean
  onMessageDrop?: (date: string, messageKey: number) => void
  onShowDay?: (date: string) => void
}): React.JSX.Element {
  const days = useMemo(() => calendarDays(month), [month])
  const currentMonth = monthStart(month).slice(0, 7)
  const today = todayIso()
  const defaultFocusDate = selectedDate.slice(0, 7) === currentMonth && days.includes(selectedDate)
    ? selectedDate
    : days.find((date) => date.slice(0, 7) === currentMonth) ?? days[0]
  const [focusedDate, setFocusedDate] = useState(defaultFocusDate)
  const [focusVisibleDate, setFocusVisibleDate] = useState<string | null>(null)
  const dayRefs = useRef(new Map<string, HTMLDivElement>())
  const [eventRows, setEventRows] = useState(1)
  useLayoutEffect(() => {
    const cell = dayRefs.current.values().next().value as HTMLDivElement | undefined
    if (!cell) return
    const observer = new ResizeObserver(() => {
      setEventRows(Math.max(0, Math.min(compact ? 2 : 3, Math.floor((cell.clientHeight - 34) / 24))))
    })
    observer.observe(cell)
    return () => observer.disconnect()
  }, [month, compact])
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

  return <section className={`calendar-board ${compact ? 'calendar-compact' : ''}`}>
    <header className="calendar-head">
      <div>
        <span className="eyebrow">월간 일정</span>
        <h2>{monthTitle(month)}</h2>
      </div>
      <div className="calendar-nav">
        <button onClick={onPrev} aria-label="이전 달">‹</button>
        <button onClick={() => onSelectDate(todayIso())}>오늘</button>
        <button onClick={onNext} aria-label="다음 달">›</button>
      </div>
    </header>
    <div className="weekday-row" aria-hidden="true">{['일', '월', '화', '수', '목', '금', '토'].map((day) => <span key={day}>{day}</span>)}</div>
    <div className="calendar-grid" role="grid" aria-label={`${monthTitle(month)} 달력`} aria-rowcount={6} aria-colcount={7}>
      {Array.from({ length: 6 }, (_, rowIndex) => <div key={`week-${rowIndex}`} role="row" aria-rowindex={rowIndex + 1} style={{ display: 'contents' }}>
        {days.slice(rowIndex * 7, rowIndex * 7 + 7).map((date, columnIndex) => {
          const index = rowIndex * 7 + columnIndex
          const dayEvents = events.filter((event) => occursOn(event, date))
          const isOther = date.slice(0, 7) !== currentMonth
          const visibleEventCount = eventRows
          const dateLabel = `${dateFormatter.format(new Date(`${date}T12:00:00`))}, ${dayEvents.length > 0 ? `일정 ${dayEvents.length}개` : '일정 없음'}`
          return <div
            key={date}
            ref={(element) => {
              if (element) dayRefs.current.set(date, element)
              else dayRefs.current.delete(date)
            }}
            role="gridcell"
            aria-label={dateLabel}
            aria-current={date === today ? 'date' : undefined}
            aria-selected={date === selectedDate}
            aria-colindex={columnIndex + 1}
            tabIndex={date === rovingDate ? 0 : -1}
            className={`day-cell ${isOther ? 'day-other' : ''} ${date === selectedDate ? 'day-selected' : ''} ${date === today ? 'day-today' : ''}`}
            style={focusVisibleDate === date ? { outline: '2px solid var(--accent)', outlineOffset: '-2px' } : undefined}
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
              else if (event.key === 'ArrowUp') { event.preventDefault(); moveDayFocus(index, -7) }
              else if (event.key === 'ArrowDown') { event.preventDefault(); moveDayFocus(index, 7) }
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
            <span className={`day-number ${columnIndex === 0 ? 'sunday' : ''} ${columnIndex === 6 ? 'saturday' : ''}`}>{Number(date.slice(-2))}</span>
            {dayEvents.length > visibleEventCount && <button type="button" className="more-events" tabIndex={date===rovingDate?0:-1} aria-label={`추가 일정 ${dayEvents.length - visibleEventCount}개 모두 보기`} title="선택한 날짜의 모든 일정 보기" onClick={e=>{e.stopPropagation();setFocusedDate(date);(onShowDay || onSelectDate)(date)}}>+{dayEvents.length - visibleEventCount}</button>}
            <div className="day-events">
              {dayEvents.slice(0, visibleEventCount).map((calendarEvent) => <button
                type="button"
                key={calendarEvent.filePath}
                className={`event-chip ${calendarEvent.allDay ? 'all-day' : 'timed'} ${calendarEvent.completed ? 'completed' : ''}`}
                tabIndex={date === rovingDate ? 0 : -1}
                aria-label={`${eventTime(calendarEvent)} ${calendarEvent.title} 일정 편집`}
                aria-haspopup="dialog"
                title={`${eventTime(calendarEvent)} ${calendarEvent.title} · 편집`}
                style={{ width: '100%', borderTop: 0, borderRight: 0, borderBottom: 0, outlineOffset: '-2px', textAlign: 'left', cursor: 'pointer' }}
                onClick={(mouseEvent) => {
                  mouseEvent.stopPropagation()
                  setFocusedDate(date)
                  onSelectDate(date)
                  onEditEvent(calendarEvent)
                }}
              ><span className="event-chip-title">{calendarEvent.filePath.startsWith('school-task:') ? calendarEvent.title.replace(/^\[업무\]\s*/, '') : calendarEvent.title}</span>{!calendarEvent.allDay && <b>{eventTime(calendarEvent)}</b>}</button>)}
            </div>
          </div>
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

export function EventEditor({ event, date, message, suggestion, onClose, onSaved }: {
  event?: CalendarEvent; date?: string; message?: Message; suggestion?: MessageAnalysis; onClose: () => void; onSaved: (event: CalendarEvent) => void
}): React.JSX.Element {
  const guessedTime = suggestion ? (suggestion.allDay ? '' : suggestion.dueTime) : message ? guessMessageTime(message) : ''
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
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof EventInput>(key: K, value: EventInput[K]): void => setForm((previous) => ({ ...previous, [key]: value }))
  const submit = async (submitEvent: FormEvent): Promise<void> => {
    submitEvent.preventDefault()
    if (!form.title.trim()) { setError('일정 제목을 입력해 주세요.'); return }
    if (form.endDate && form.endDate < form.date) { setError('종료 날짜는 시작 날짜보다 빠를 수 없습니다.'); return }
    if (!form.allDay && form.endDate === form.date && form.endTimeText && form.timeText && form.endTimeText <= form.timeText) { setError('종료 시간은 시작 시간보다 늦어야 합니다.'); return }
    setSaving(true)
    try { onSaved(await window.coolcalendar.saveEvent(eventInputForSave(form))); onClose() }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setSaving(false) }
  }
  return <Modal title={event ? '일정 편집' : suggestion ? '일정 후보 확인' : '새 일정'} subtitle={suggestion ? '날짜와 내용을 확인하고 필요한 부분을 수정해 주세요.' : message ? `${message.peer}님의 메시지에서 일정을 만듭니다.` : shortDate(form.date)} onClose={onClose}>
    <form className="form-stack" onSubmit={(formEvent) => void submit(formEvent)}>
      <label><span>제목</span><input autoFocus data-autofocus required aria-invalid={Boolean(error && !form.title.trim())} aria-describedby={error ? errorId : undefined} value={form.title} onChange={(e) => { set('title', e.target.value); if (error) setError('') }} placeholder="일정 제목" /></label>
      <div className="form-row">
        <label><span>날짜 {dateWasGuessed && <small className="field-hint">메시지에서 추정</small>}</span><DatePicker label="일정 날짜" required value={form.date} onChange={value => { setForm(previous=>({...previous,date:value,endDate:previous.endDate===previous.date?value:previous.endDate})); if (error) setError('') }} /></label>
        <label className="switch-label"><span>종일</span><button type="button" role="switch" aria-checked={form.allDay} aria-label="종일 일정" className={`switch ${form.allDay ? 'on' : ''}`} onClick={() => set('allDay', !form.allDay)}><i aria-hidden="true" /></button></label>
        {!form.allDay && <label><span>시작 시간</span><TimePicker label="시작 시간" value={form.timeText} onChange={value => set('timeText', value)} required /></label>}
      </div>
      <details className="end-options"><summary>{form.allDay ? '여러 날에 걸친 일정' : '종료 시각 설정'}</summary><div className="form-row">
        <label><span>{form.allDay ? '마지막 날짜 (이 날까지 포함)' : '종료 날짜'}</span><DatePicker label={form.allDay ? '마지막 날짜' : '종료 날짜'} min={form.date} value={form.endDate || ''} onChange={value => set('endDate', value)} /></label>
        {!form.allDay && <label><span>종료 시간</span><TimePicker label="종료 시간" value={form.endTimeText || ''} onChange={value => set('endTimeText', value)} /></label>}
      </div></details>
      <label><span>메모</span><textarea rows={8} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder={message ? '비워 두면 원본 메시지가 자동으로 들어갑니다.' : '일정에 필요한 내용을 적어 주세요.'} /></label>
      {error && <p id={errorId} className="form-error" role="alert">{error}</p>}
      <footer className="modal-actions"><button type="button" className="button secondary" onClick={onClose}>취소</button><button className="button primary" disabled={saving}>{saving ? '저장 중…' : '저장'}</button></footer>
    </form>
  </Modal>
}

function NoticePolicyRow({ label, enabled, minutes, onChange }: {
  label: string; enabled: boolean; minutes: number; onChange: (enabled: boolean, minutes: number) => void
}): React.JSX.Element {
  return <label className="notice-policy-row"><span>{label}</span>
    <select aria-label={label + ' 수신 방식'} value={enabled ? minutes : 'off'} onChange={event => {
      const value = event.target.value
      onChange(value !== 'off', value === 'off' ? minutes : Number(value))
    }}>
      <option value="off">받지 않기</option><option value={0}>도착할 때만</option>
      {[5, 15, 30].map(value => <option key={value} value={value}>{value}분마다 재알림</option>)}
    </select>
  </label>
}

export function SettingsModal({ config, mailboxLocked, deliveryDiagnostics, schoolAlerts, onSaveSchoolAlerts, onClose, onSaved, notify }: {
  mailboxLocked?: boolean
  deliveryDiagnostics?: ReactNode
  schoolAlerts?: SchoolAlertPreferences; onSaveSchoolAlerts: (preferences: SchoolAlertPreferences) => void
  config: RendererConfig; onClose: () => void; onSaved: (config: RendererConfig) => void; notify: (message: string, kind?: 'success' | 'error') => void
}): React.JSX.Element {
  const [tab, setTab] = useState<'appearance' | 'general' | 'notifications' | 'labs'>('appearance')
  const [draft, setDraft] = useState(config)
  const [schoolDraft, setSchoolDraft] = useState(schoolAlerts)
  const [secretEdits, setSecretEdits] = useState<Partial<Record<ConfigSecret, string>>>({})
  const [saving, setSaving] = useState(false)
  const appearanceCommitted = useRef(false)
  const settingsPanelId = useId()
  const settingsTabs = [['appearance', '화면'], ['general', '일반'], ['notifications', '알림'], ['labs', '실험실']] as const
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
    const saved = await window.coolcalendar.saveConfig({ ...settings, ...secretEdits })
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
    setSaving(true)
    try { const value = await saveDraft(); if (schoolDraft) onSaveSchoolAlerts(schoolDraft); appearanceCommitted.current = true; document.documentElement.dataset.theme = value.uiTheme; document.documentElement.dataset.density = value.messageDensity; onSaved(value); notify('설정을 저장했습니다.', 'success'); onClose() }
    catch (reason) { notify(reason instanceof Error ? reason.message : String(reason), 'error') }
    finally { setSaving(false) }
  }
  const connect = async (): Promise<void> => {
    try {
      const saved = await saveDraft()
      onSaved(saved)
      await window.coolcalendar.connectGoogle()
      notify('Google Calendar 연결이 완료되었습니다.', 'success')
    } catch (reason) { notify(reason instanceof Error ? reason.message : String(reason), 'error') }
  }
  return <Modal title="설정" subtitle="앱 연결과 자동화를 관리합니다." onClose={onClose} size="large">
    <div className="settings-layout">
      <nav className="settings-nav" role="tablist" aria-label="설정 영역" aria-orientation="vertical">
        {settingsTabs.map(([key, label], index) => <button key={key} id={`${settingsPanelId}-${key}-tab`} role="tab" aria-selected={tab === key} aria-controls={`${settingsPanelId}-panel`} tabIndex={tab === key ? 0 : -1} className={tab === key ? 'active' : ''} onClick={() => setTab(key)} onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? settingsTabs.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + settingsTabs.length) % settingsTabs.length
          const next = settingsTabs[nextIndex][0]
          setTab(next)
          requestAnimationFrame(() => document.getElementById(`${settingsPanelId}-${next}-tab`)?.focus())
        }}>{label}</button>)}
      </nav>
      <div className="settings-pane" id={`${settingsPanelId}-panel`} role="tabpanel" aria-labelledby={`${settingsPanelId}-${tab}-tab`}>
        {tab === 'appearance' && <>
          <h3>화면 테마</h3><p className="setting-help">눈에 편한 밝은 화면을 기본으로 사용합니다. 선택한 테마는 앱을 다시 열어도 유지됩니다.</p>
          <div className="theme-options">
            <button className={draft.uiTheme === 'light' ? 'active' : ''} onClick={() => selectTheme('light')} aria-pressed={draft.uiTheme === 'light'}>
              <span className="theme-preview theme-preview-light"><i /><i /><i /></span><span><b>밝게</b><small>기본</small></span>
            </button>
            <button className={draft.uiTheme === 'dark' ? 'active' : ''} onClick={() => selectTheme('dark')} aria-pressed={draft.uiTheme === 'dark'}>
              <span className="theme-preview theme-preview-dark"><i /><i /><i /></span><span><b>어둡게</b><small>저조도 환경</small></span>
            </button>
          </div>
          <section className="typography-settings">
            <div>
              <h3>글자</h3>
              <p className="setting-help">앱 전체의 글꼴과 글자 크기를 조정합니다. 일정, 메시지, 조직도와 설정 화면에 함께 적용됩니다.</p>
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
          <section className="density-settings">
            <div><h3>메시지 목록 간격</h3><p className="setting-help">내용을 편하게 읽거나 한 화면에 더 많이 표시할 수 있습니다.</p></div>
            <div className="density-options" role="group" aria-label="메시지 목록 간격">
              <button className={draft.messageDensity === 'comfortable' ? 'active' : ''} aria-pressed={draft.messageDensity === 'comfortable'} onClick={() => selectDensity('comfortable')}><b>편안하게</b><small>본문 두 줄</small></button>
              <button className={draft.messageDensity === 'compact' ? 'active' : ''} aria-pressed={draft.messageDensity === 'compact'} onClick={() => selectDensity('compact')}><b>간결하게</b><small>본문 한 줄</small></button>
            </div>
          </section>
          <div className="appearance-note"><b>절제된 화면</b><span>중성 색상과 얇은 구분선을 사용해 콘텐츠에 집중하도록 구성했습니다.</span></div>
        </>}
        {tab === 'notifications' && <>
          <section className="notice-policies" aria-label="종류별 알림">
            <h3>종류별 알림</h3>
            <p className="setting-help">재알림을 선택하면 읽을 때까지 선택한 간격으로 알려드려요.</p>
            <NoticePolicyRow label="쿨메신저 쪽지" enabled={draft.memoNotifications} minutes={draft.memoReminderMinutes}
              onChange={(memoNotifications, memoReminderMinutes) => setDraft(current => ({ ...current, memoNotifications, memoReminderMinutes }))}/>
            {schoolDraft && <div className="notice-school">
              <ToggleRow label="학교 활동 알림" description="이 학교 계정의 대화·업무·공지" value={schoolDraft.enabled}
                onChange={enabled => setSchoolDraft({ ...schoolDraft, enabled })}/>
              {schoolDraft.enabled && ([['chats', '대화와 멘션'], ['tasks', '업무 배정과 변경'], ['announcements', '학교 공지']] as const).map(([key, label]) =>
                <NoticePolicyRow key={key} label={label} enabled={schoolDraft[key]} minutes={schoolDraft.reminders?.[key] ?? 0}
                  onChange={(enabled, minutes) => setSchoolDraft({ ...schoolDraft, [key]: enabled, reminders: { ...schoolDraft.reminders, [key]: minutes } })}/>)}
            </div>}
          </section>
          <details className="notice-options">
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
          <AppUpdates />
          <div className="settings-section-divider" />
          <h3>데이터 연결</h3><p className="setting-help">기존 CoolMessenger 데이터와 ICS 일정 폴더를 그대로 사용합니다.</p>
          {!mailboxLocked && <PathField label="CoolMessenger UDB" value={draft.dbPath} onChoose={() => void choose('db', 'dbPath')} />}
          <PathField label="일정 폴더" value={draft.eventDir} onChoose={() => void choose('eventDir', 'eventDir')} />
          <div className="settings-section-divider" />
          <h3>쪽지 첨부파일</h3><p className="setting-help">다운로드를 누르면 아래 폴더에 저장합니다. 파일 옆의 ▾에서 ‘다른 이름으로 저장’을 선택하면 파일 이름과 위치를 바꿀 수 있습니다.</p>
          <ToggleRow label="받은 쪽지 첨부파일 자동 다운로드" description="새 쪽지가 도착하면 첨부파일을 지정한 폴더에 한 번만 저장합니다." value={draft.autoSaveAttachments} onChange={(value) => patch('autoSaveAttachments', value)} />
          <PathField label="쪽지 첨부파일 저장 폴더" value={draft.attachmentSaveDir} onChoose={() => void choose('attachmentDir', 'attachmentSaveDir')} />
          <div className="settings-section-divider" />
          <label><span>새로고침 주기(초)</span><input type="number" min={3} max={3600} value={draft.refreshSeconds} onChange={(e) => patch('refreshSeconds', Number(e.target.value))} /></label>
          <ToggleRow label="Windows 시작 시 자동 실행" description="로그인하면 교무.zip을 백그라운드에서 시작합니다." value={draft.launchAtLogin} onChange={(value) => patch('launchAtLogin', value)} />
          {deliveryDiagnostics && <>
            <div className="settings-section-divider" />
            <h3>문제 해결</h3>
            {deliveryDiagnostics}
          </>}
        </>}
        {tab === 'labs' && <>
          <h3>실험실</h3><p className="setting-help">아직 시험 중인 기능입니다. 사용할 기능을 켜고 설정을 저장하세요.</p>
          <section className="lab-feature">
            <ToggleRow label="메시지 정리" description="쪽지에서 핵심 내용과 일정 후보를 확인합니다." value={draft.messageAnalysisEnabled} onChange={value => patch('messageAnalysisEnabled', value)} />
            {draft.messageAnalysisEnabled && <div className="lab-options">
          {secretField('openaiApiKey', 'OpenAI API 키', config.hasOpenaiApiKey, '환경 변수 OPENAI_API_KEY도 사용할 수 있습니다.')}
          <label><span>모델</span><input value={draft.openaiModel} onChange={(e) => patch('openaiModel', e.target.value)} /></label>
          <ToggleRow label="새 메시지 자동 정리" description="켜 둔 동안 도착한 메시지를 처리하며, 앱을 다시 열면 이어서 정리합니다." value={draft.aiAutoEnabled} onChange={(value) => patch('aiAutoEnabled', value)} />
          <ToggleRow label="일정 후보 알림" description="등록할 수 있는 일정 후보가 있으면 저장 전에 확인 창을 엽니다." value={draft.aiEventSuggestionPopup} onChange={(value) => patch('aiEventSuggestionPopup', value)} />
            </div>}
          </section>
          <section className="lab-feature">
            <ToggleRow label="Google Calendar" description="학교 일정 폴더의 일정을 Google Calendar와 동기화합니다." value={draft.googleCalendarEnabled} onChange={value => patch('googleCalendarEnabled', value)} />
            {draft.googleCalendarEnabled && <div className="lab-options">
          <label><span>OAuth Client ID</span><input value={draft.googleOauthClientId} onChange={(e) => patch('googleOauthClientId', e.target.value)} /></label>
          {secretField('googleOauthClientSecret', 'OAuth Client Secret', config.hasGoogleOauthClientSecret)}
          <PathField label="또는 credentials.json" value={draft.googleCredentialsPath} onChoose={() => void choose('credentials', 'googleCredentialsPath')} />
          <div className="form-row"><label><span>캘린더 ID</span><input value={draft.googleCalendarId} onChange={(e) => patch('googleCalendarId', e.target.value)} /></label><label><span>시간대</span><input value={draft.googleTimezone} onChange={(e) => patch('googleTimezone', e.target.value)} /></label></div>
          <button className="button secondary align-start" onClick={() => void connect()}>브라우저에서 Google 연결</button>
            </div>}
          </section>
          <section className="lab-feature">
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
    <footer className="modal-actions settings-actions"><button className="button secondary" onClick={onClose}>취소</button><button className="button primary" disabled={saving} onClick={() => void save()}>{saving ? '저장 중…' : '설정 저장'}</button></footer>
  </Modal>
}

function PathField({ label, value, onChoose }: { label: string; value: string; onChoose: () => void }): React.JSX.Element {
  return <label><span>{label}</span><div className="path-field"><input value={value} readOnly /><button type="button" onClick={onChoose}>찾기</button></div></label>
}

function ToggleRow({ label, description, value, onChange }: { label: string; description: string; value: boolean; onChange: (value: boolean) => void }): React.JSX.Element {
  const labelId = useId()
  const descriptionId = useId()
  return <div className="toggle-row"><div><b id={labelId}>{label}</b><span id={descriptionId}>{description}</span></div><button type="button" role="switch" aria-checked={value} aria-labelledby={labelId} aria-describedby={descriptionId} className={`switch ${value ? 'on' : ''}`} onClick={() => onChange(!value)}><i aria-hidden="true" /></button></div>
}

function RangeField({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit: string; onChange: (value: number) => void }): React.JSX.Element {
  return <label><span>{label} · {value}{unit}</span><input className="range" type="range" value={value} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} /></label>
}

export function ComposeMessageModal({ directory, mailboxId, initialRecipientKey, original, workspace, onClose, onSent }: {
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
  const [query, setQuery] = useState('')
  const [selectedKeys, setSelectedKeys] = useState<number[]>(() => initial?.recipientKeys ?? workspace?.recipientKeys ?? (directory.contacts.some((contact) => contact.key === initialRecipientKey) ? [initialRecipientKey!] : []))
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
  const pendingFiles = Boolean(workspace?.forwardMissingFiles?.length && !acknowledgeMissingFiles)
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
  function showPeople(open: boolean): void {
    focusPeopleControl.current = true
    setPeopleOpen(open)
  }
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
  const draft = useMemo<MessageDraft>(() => ({ recipientKeys: selectedKeys, title, body, richBody, attachmentIds: files.map(file => file.id), attachmentNames, scheduled, reservation, includeOriginal }),
    [selectedKeys, title, body, richBody, files, attachmentNames, scheduled, reservation, includeOriginal])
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
  const { contacts, groups } = useMemo(() => recipientGroups(directory, query), [directory, query])
  const available = useMemo(() => contacts.filter(contact => selectedKeys.includes(contact.key)), [contacts, selectedKeys])
  const missing = selectedKeys.filter(key => !available.some(contact => contact.key === key))
  const selected = [...available, ...missing.map(key => ({ key, name: (resending && original?.receipts.find(receipt => receipt.memberKey === key)?.recipient) || `미확인 수신자 ${key}` }))]
  const locked = sending || sendFailed
  const searching = Boolean(query.trim())
  const visibleKeys = useMemo(() => [...new Set(groups.flatMap(group => group.visible.map(person => person.key)))], [groups])
  const shownContacts = allChips ? selected : selected.slice(0, 3)
  const toggleMany = (keys: number[]): void => {
    setSelectedKeys(current => toggleRecipients(current, keys))
    setError('')
  }
  const toggle = (key: number): void => toggleMany([key])
  function contactButton(contact: MessengerContact): React.JSX.Element {
    const checked = selectedKeys.includes(contact.key)
    const detail = [contact.role || (contact.displayName !== contact.name ? contact.displayName : ''), contact.extension].filter(Boolean).join(' · ')
    return <button type="button" disabled={locked} aria-pressed={checked} aria-label={[contact.name, detail, presenceLabel(contact.status)].filter(Boolean).join(', ')} className={`compose-contact ${checked ? 'selected' : ''}`} key={contact.key} onClick={() => toggle(contact.key)}>
      <span className="compose-check" aria-hidden="true">{checked && <WorkIcon name="check" size={12} />}</span>
      <b>{contact.name}</b>
      {detail && <small title={detail}>{detail}</small>}
      <span className={`presence-dot ${contact.status}`} title={presenceLabel(contact.status)} />
    </button>
  }

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (sendingRef.current || picking || sendFailed || pendingFiles) return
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
      <aside id={peoplePanelId} className="compose-recipients" hidden={!peopleOpen} aria-label="조직도">
        <div className="compose-people-heading"><b><WorkIcon name="people" size={16} />조직도</b><button type="button" aria-label="조직도 접기" onClick={() => showPeople(false)}>완료</button></div>
        <label className="directory-search"><WorkIcon name="search" size={15} /><input ref={searchRef} data-autofocus={peopleOpen || undefined} value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!sending && searching && visibleKeys.length === 1 && !selectedKeys.includes(visibleKeys[0])) toggle(visibleKeys[0])
        }} placeholder="이름·부서 검색" aria-label="받는 사람 검색" /></label>
        <div className="compose-bulk-actions">
          <RecipientCheckbox label={`${searching ? '검색 결과 선택' : '전체 선택'} (${visibleKeys.length}명)`} keys={visibleKeys} selectedKeys={selectedKeys} disabled={locked} onToggle={toggleMany} />
          {selected.length > 0 && <button type="button" disabled={locked} onClick={() => { setSelectedKeys([]); setError('') }}>전체 해제</button>}
        </div>
        <div className="compose-contact-list">
          {groups.map(group => <div className="compose-group" key={group.id}>
            <RecipientCheckbox label={`${group.name} ${searching && group.visible.length !== group.contacts.length ? '검색 결과 선택' : '전체 선택'}`} keys={group.visible.map(contact => contact.key)} selectedKeys={selectedKeys} disabled={locked} onToggle={toggleMany} compact />
            <details open={Boolean(query.trim()) || groups.length < 5}>
              <summary><span className="directory-chevron"><WorkIcon name="chevronRight" size={14}/></span><b>{group.name}</b><small>{group.visible.length}명</small></summary>
              <div className="compose-group-members">{group.visible.map(contactButton)}</div>
            </details>
          </div>)}
          {groups.length === 0 && <p className="compose-no-result">검색 결과가 없습니다.</p>}
        </div>
      </aside>
      {peopleOpen && <ComposeDivider panelId={peoplePanelId}/>}
      <section className="compose-editor">
        <div className="compose-selected">
          <span className="compose-field-label">받는 사람</span>
          <div className="compose-recipient-chips">
            {selected.length === 0 && peopleOpen && <small>조직도에서 선택하세요</small>}
            {shownContacts.map(contact => <button type="button" disabled={locked} key={contact.key} aria-label={`${contact.name} 받는 사람에서 제거`} onClick={() => toggle(contact.key)}>{contact.name}<WorkIcon name="close" size={11}/></button>)}
            {selected.length > 3 && <button type="button" className="compose-more-recipients" aria-expanded={allChips} onClick={() => setAllChips(open => !open)}>{allChips ? '접기' : `외 ${selected.length - 3}명`}</button>}
          </div>
          <button type="button" className="compose-people-toggle" ref={directoryToggle} aria-controls={peoplePanelId} aria-expanded={peopleOpen} onClick={() => showPeople(!peopleOpen)}>
            <WorkIcon name="people" size={15}/>{peopleOpen ? '조직도 접기' : selected.length ? '조직도' : '받는 사람 선택'}
          </button>
        </div>
        <label className="compose-title-field"><span className="compose-field-label">제목</span><input disabled={locked} value={title} maxLength={200} onChange={event => setTitle(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.currentTarget.form?.querySelector<HTMLElement>('.message-rich-content [contenteditable=true]')?.focus()
        }} placeholder="제목 입력 (선택)" title="제목을 비워두면 본문의 첫 줄을 사용합니다." /></label>
        <div className="compose-body">
          <MessageRichEditor initialContent={restored} focusBody={Boolean(initialRecipientKey || initial?.recipientKeys.length)} onFile={() => void chooseAssets('file')} mailboxId={mailboxId} disabled={locked || picking} onChange={(text, doc) => { setBody(text); setRichBody(doc); if (!sendFailed) setError('') }} onImage={() => chooseAssets('image')} onEmoticon={id => chooseAssets({ emoticon: id })} />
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
        {resending && !original?.receipts.length && !selected.length && <p className="compose-draft-notice" role="status">원래 받는 사람의 계정 정보를 찾을 수 없습니다. 받는 사람을 선택해 주세요.</p>}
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
        <button type="submit" className="button primary" disabled={sending || picking || sendFailed || pendingFiles || (workspace && !directory.connected) || missing.length > 0 || selected.length === 0 || !hasContent || tooLong || (quoting && originalText === null)}>{sending ? <><i className="spinner" /> {scheduled ? '예약 중…' : '전송 중…'}</> : <><WorkIcon name={scheduled ? 'clock' : 'send'} size={15}/>{scheduled ? '예약하기' : '쪽지 보내기'}</>}</button>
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

function RecipientCheckbox({ label, keys, selectedKeys, disabled, compact, onToggle }: {
  label: string; keys: number[]; selectedKeys: number[]; disabled: boolean; compact?: boolean; onToggle: (keys: number[]) => void
}): React.JSX.Element {
  const count = keys.filter(key => selectedKeys.includes(key)).length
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

export function Toast({ message, kind, onClose }: { message: string; kind: 'success' | 'error' | 'info'; onClose: () => void }): React.JSX.Element {
  const [paused, setPaused] = useState(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (paused || kind === 'error') return
    const timer = setTimeout(() => onCloseRef.current(), kind === 'success' ? 3600 : 5000)
    return () => clearTimeout(timer)
  }, [kind, message, paused])
  return <div
    className={`toast toast-${kind}`}
    role={kind === 'error' ? 'alert' : 'status'}
    aria-live={kind === 'error' ? 'assertive' : 'polite'}
    aria-atomic="true"
    onMouseEnter={() => setPaused(true)}
    onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false) }}
  ><span aria-hidden="true">{kind === 'success' ? '✓' : kind === 'error' ? '!' : '·'}</span><p>{message}</p><button aria-label="알림 닫기" onClick={onClose}>×</button></div>
}
