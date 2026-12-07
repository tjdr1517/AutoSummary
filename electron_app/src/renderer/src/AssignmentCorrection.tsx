import { useId, useRef, useState } from 'react'
import type { AssignmentCorrection, SchoolTask, SchoolUser } from '../../shared/school'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import './assignment-correction.css'

export function canRequestCorrection(task: SchoolTask, userId: string): boolean {
  return !!task.pendingCorrections && !task.archived && task.status !== 'done' && task.creatorId !== userId
    && task.members.some(m => m.userId === userId && m.role === 'assignee' && m.status !== 'done')
}

export function AssignmentMenu({ title, onRequest, archive }: { title: string; onRequest: () => void; archive: React.ReactNode }): React.JSX.Element {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  return <div className="assignment-menu">
    <button className="task-filing-button" type="button" title="업무 더 보기" aria-label={`${title} · 더 보기`} popoverTarget={id}><WorkIcon name="more" size={17}/></button>
    <div ref={menu} id={id} popover="auto" className="assignment-options">
      <button type="button" onClick={() => { menu.current?.hidePopover(); onRequest() }}>배정 정정 요청</button>
      {archive}
    </div>
  </div>
}

const reasons = { wrong: '다른 담당자의 업무', exempt: '제출 대상이 아님' }
type Decision = 'replace' | 'exclude' | 'keep'
export function AssignmentDialog({ task, request, creating, review, users, online, onChoose, onClose, onSaved }: {
  task: SchoolTask; request?: AssignmentCorrection; creating: boolean; review: boolean; users: SchoolUser[]; online: boolean
  onChoose: (id: string) => void; onClose: () => void; onSaved: () => Promise<void>
}): React.JSX.Element {
  const [id] = useState(() => crypto.randomUUID())
  const [reason, setReason] = useState<'wrong'|'exempt'>('wrong')
  const [decision, setDecision] = useState<Decision>(request?.reason === 'exempt' ? 'exclude' : 'replace')
  const [person, setPerson] = useState(request?.suggestedId || '')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const name = (userId: string) => users.find(u => u.id === userId)?.name || '교직원'
  const choices = users.filter(u => u.active && !task.members.some(m => m.userId === u.id && m.role === 'assignee'))
  const stale = !!task.archived || task.status === 'done' || (!creating && !request)
  const readOnly = stale || (!review && !!request)
  const showPeople = review ? decision === 'replace' : reason === 'wrong'
  const target = choices.some(u => u.id === person) ? person : ''
  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (inFlight.current || readOnly || !online) return
    inFlight.current = true; setSaving(true); setError('')
    try {
      if (review && request) {
        await window.coolcalendar.school.request('resolve-assignment-correction', {
          taskId: task.id, id: request.id, decision, replacementId: decision === 'replace' ? target : undefined, reply: decision === 'keep' ? note.trim() : ''
        })
      } else {
        await window.coolcalendar.school.request('request-assignment-correction', {
          taskId: task.id, id, reason, note: note.trim(), suggestedId: showPeople && target ? target : undefined
        })
      }
      await onSaved()
    } catch (e) { setError(schoolError(e)) }
    finally { inFlight.current = false; setSaving(false) }
  }
  return <Modal title={review ? '배정 정정 검토' : request ? '배정 확인 중' : '배정 정정 요청'} subtitle={task.title} size="small" onClose={() => { if (!inFlight.current) onClose() }}>
    <form className="correction-form" onSubmit={submit}>
      {review && (task.pendingCorrections?.length || 0) > 1 && <label>검토할 요청<select value={request?.id || ''} disabled={saving} onChange={e => onChoose(e.target.value)}>
        {task.pendingCorrections!.map(r => <option key={r.id} value={r.id}>{name(r.requesterId)}</option>)}
      </select></label>}
      {request && <div className="correction-summary"><strong>{name(request.requesterId)} · {reasons[request.reason]}</strong>
        {request.suggestedId && <span>제안한 담당자 · {name(request.suggestedId)}</span>}
        {request.note && <p>{request.note}</p>}
      </div>}
      {readOnly ? <p>{stale ? '배정 상태가 변경되었습니다. 최신 업무 내용과 알림을 확인해 주세요.' : '업무 요청자가 확인 중입니다. 처리 결과는 알림으로 알려드립니다.'}</p> : <>
        {review ? <label>처리 방식<select disabled={saving} value={decision} onChange={e => setDecision(e.target.value as Decision)}>
          <option value="replace">담당자 변경</option>{task.kind === 'submission' && <option value="exclude">제출 대상에서 제외</option>}<option value="keep">배정 유지</option>
        </select></label> : task.kind === 'submission' && <label>요청 유형<select disabled={saving} value={reason} onChange={e => setReason(e.target.value as typeof reason)}>
          <option value="wrong">{reasons.wrong}</option><option value="exempt">{reasons.exempt}</option>
        </select></label>}
        {showPeople && <label>{review ? '새 담당자' : '담당자 제안 (선택)'}<select disabled={saving} required={review} value={target} onChange={e => setPerson(e.target.value)}>
          <option value="">{review ? '교직원 선택' : '지정하지 않음'}</option>
          {choices.map(u => <option key={u.id} value={u.id}>{u.name}{u.department && ` · ${u.department}`} ({u.username})</option>)}
        </select></label>}
        {(!review || decision === 'keep') && <label>{review ? '배정을 유지하는 이유' : '요청 사유 (선택)'}
          <textarea disabled={saving} value={note} required={review} maxLength={240} rows={2} onChange={e => setNote(e.target.value)} />
        </label>}
        {review && decision === 'exclude' && task.members.filter(m => m.role === 'assignee').length === 1 && <p>마지막 제출 대상을 제외하면 이 업무는 완료됩니다.</p>}
        {!review && <p>요청자에게 알려드리고, 확인하는 동안 내 마감 알림을 잠시 멈춥니다.</p>}
      </>}
      {error && <div className="work-alert" role="alert">{error}</div>}
      <footer className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>{readOnly ? '닫기' : '취소'}</button>
        {!readOnly && <button className="button primary" disabled={!online || saving || (review && (decision === 'keep' ? !note.trim() : decision === 'replace' && !target))}>
          {saving ? '저장 중…' : review ? {replace:'담당자 변경', exclude:'대상에서 제외', keep:'배정 유지'}[decision] : '정정 요청 보내기'}
        </button>}
      </footer>
    </form>
  </Modal>
}
