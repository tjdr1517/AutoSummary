import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { ChannelDrafts } from './channel-drafts'
import type { ChannelFile, SchoolUser } from '../../shared/school'
import { WorkIcon } from './work-icons'
import { mentionsEveryone, toggleEveryoneMention } from '../../shared/mentions'

export type PendingChannelFile = ChannelFile & { preview?: File }

function ImagePreview({ file }: { file: File }): React.JSX.Element {
  const image = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    if (image.current) image.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img ref={image} width={48} height={48} alt="첨부 이미지 미리보기" />
}

export function ChannelComposer({ onPoll, drafts, draftKey, files, onRemove, onAttach, onSend, busy, uploading, online, canAttach, users, channelName, direct, oneToOne, thread, canNotifyEveryone, recipientCount, announcementDiscussion = false }: {
  drafts: ChannelDrafts; draftKey: string; files: PendingChannelFile[]; onRemove: (id: string) => void
  onAttach: (files?: File[]) => void; onSend: (text: string) => void; busy: boolean; uploading: boolean; online: boolean; canAttach: boolean
  users: SchoolUser[]; channelName: string; direct?: boolean; oneToOne?: boolean; thread: boolean
  canNotifyEveryone: boolean; recipientCount: number
  onPoll?: () => void
  announcementDiscussion?: boolean
}): React.JSX.Element {
  const input = useRef<HTMLTextAreaElement>(null)
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.read(draftKey))
  const onChange = (text: string): void => drafts.write(draftKey, text)
  useEffect(() => drafts.flush, [drafts])
  const [caret, setCaret] = useState(draft.length), [active, setActive] = useState(0), [dismissed, setDismissed] = useState(false)
  const listId = useId()
  const notifyEveryone = mentionsEveryone(draft)
  const everyoneHintId = useId()
  function toggleEveryone(): void {
    const text = toggleEveryoneMention(draft)
    onChange(text); setDismissed(true); setCaret(text.length)
    requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(text.length, text.length) })
  }
  function startMention(): void {
    const at = input.current?.selectionStart ?? draft.length
    const token = at && !/\s/.test(draft[at - 1]) ? ' @' : '@'
    const nextCaret = at + token.length
    onChange(draft.slice(0, at) + token + draft.slice(at))
    setCaret(nextCaret); setActive(0); setDismissed(false)
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(nextCaret, nextCaret) })
  }
  const showEveryone = !thread && canNotifyEveryone
  const toolbarStatus = uploading ? '파일을 첨부하는 중…' : !online ? '서버 연결을 확인해 주세요' : ''
  const sendLabel = announcementDiscussion ? '질문·답변 등록' : thread ? '답글 보내기' : '메시지 보내기'
  const prefix = draft.slice(0, caret), match = prefix.match(/(?:^|\s)@([^\s@]*)$/)
  const query = match?.[1].toLocaleLowerCase() ?? ''
  const people = match ? users.filter(u => u.active && `${u.name} ${u.username} ${u.department}`.toLocaleLowerCase().includes(query)).slice(0, 6) : []
  const departments = match ? [...new Set(users.filter(u => u.active && u.department && u.department.toLocaleLowerCase().includes(query)).map(u => u.department))].slice(0, 2) : []
  const options = [...people.map(u => ({ id: u.id, label: u.name, detail: u.department, tokens: '@' + u.username })), ...departments.map(dept => ({ id: 'dept:' + dept, label: dept + ' 참여자 모두', detail: '현재 대화 참여자에게 알림', tokens: users.filter(u => u.active && u.department === dept).map(u => '@' + u.username).join(' ') }))]
  const expanded = Boolean(match && !dismissed && options.length)
  const selected = Math.min(active, Math.max(0, options.length - 1))
  const wasBusy = useRef(false)
  useEffect(() => { if (!announcementDiscussion) input.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => { if (!busy && (!announcementDiscussion || wasBusy.current)) input.current?.focus({ preventScroll: true }); wasBusy.current = busy }, [busy, announcementDiscussion])
  useEffect(() => { document.getElementById(`${listId}-${selected}`)?.scrollIntoView({ block: 'nearest' }) }, [selected, expanded, listId])
  function insert(index: number): void {
    const option = options[index]; if (!option) return
    const before = prefix.slice(0, prefix.lastIndexOf('@')), text = before + option.tokens + ' '
    onChange(text + draft.slice(caret)); setCaret(text.length); setDismissed(true)
    requestAnimationFrame(() => { input.current?.focus({ preventScroll: true }); input.current?.setSelectionRange(text.length, text.length) })
  }
  return <form className="channel-composer" onSubmit={e => { e.preventDefault(); onSend(draft) }}>
    {notifyEveryone && <div className="composer-everyone-notice" id={everyoneHintId} role="status"><WorkIcon name="people" size={18} /><span><b>모두에게 알림</b><small>{thread ? '대화방의 새 메시지에서 사용할 수 있어요.' : !canNotifyEveryone ? '학교 서버를 업데이트한 뒤 사용할 수 있어요.' : `보내면 ‘${channelName}’의 나를 제외한 참여자 ${recipientCount}명에게 알림이 갑니다.`}</small></span><button type="button" disabled={busy} onClick={toggleEveryone} aria-label="모두에게 알림 취소">취소</button></div>}
    {expanded && <div className="composer-mentions" id={listId} role="listbox" aria-label="멘션 대상">{options.map((option, index) => <button id={`${listId}-${index}`} role="option" aria-selected={selected === index} tabIndex={-1} type="button" key={option.id} onMouseDown={e => e.preventDefault()} onClick={() => insert(index)}><span className="work-avatar">{option.label.slice(0, 1)}</span><span><b>{option.label}</b><small>{option.detail}</small></span></button>)}<small className="mention-key-help">↑ ↓ 선택 · Enter 삽입 · Esc 닫기</small></div>}
    <textarea ref={input} id={announcementDiscussion ? 'notice-question-input' : thread ? 'thread-message-input' : 'channel-message-input'} aria-label={announcementDiscussion ? '공지 질문·답변 작성' : thread ? '답글 메시지' : direct ? '개인 대화 메시지' : '채널 메시지'} aria-describedby={notifyEveryone ? everyoneHintId : undefined} aria-autocomplete="list" aria-controls={expanded ? listId : undefined} aria-expanded={expanded} aria-activedescendant={expanded ? `${listId}-${selected}` : undefined} rows={1} maxLength={5000} readOnly={busy} value={draft} placeholder={announcementDiscussion ? '질문·답변 입력' : thread ? '답글 남기기' : oneToOne ? `${channelName}님에게 메시지 보내기` : direct ? '메시지 입력' : `${channelName}에 메시지 보내기`} onPaste={event => {
      const pasted = Array.from(event.clipboardData.files)
      if (!pasted.length) return
      event.preventDefault()
      if (!busy && !uploading && online && canAttach) onAttach(pasted)
    }} onSelect={e => setCaret(e.currentTarget.selectionStart)} onChange={e => { onChange(e.target.value); setCaret(e.target.selectionStart); setActive(0); setDismissed(false) }} onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (expanded && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key) && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault(); e.stopPropagation()
        if (e.key === 'Escape') setDismissed(true)
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((selected + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
        else insert(selected)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { e.preventDefault(); onSend(draft) }
    }} />
    {files.length > 0 && <div className="channel-pending-files" aria-label="보낼 첨부파일">{files.map(file => <div data-attachment-row className="channel-pending-file" key={file.id}>{file.preview ? <ImagePreview file={file.preview} /> : <WorkIcon name="file" size={18} />}<span><b>{file.name}</b><small>전송 대기</small></span><button type="button" disabled={busy} aria-label={`${file.name} 첨부 빼기`} onClick={() => onRemove(file.id)}><WorkIcon name="close" size={15} /></button></div>)}</div>}
    <p className="composer-status" role="status">{toolbarStatus}</p>
    <footer>
      <div className="channel-composer-tools">
        <div className="composer-tool-group">
          <button type="button" className="composer-tool composer-tool-icon" aria-label="파일 첨부" title="파일 첨부 · 이미지 붙여넣기 Ctrl+V · 파일당 20 MB, 최대 5개" disabled={busy || uploading || !online || !canAttach || files.length >= 5} onClick={() => onAttach()}>
            <WorkIcon name="plus" size={19} />
          </button>
          <button type="button" className="composer-tool composer-tool-icon composer-at" aria-label="교직원 멘션" title="교직원 멘션" disabled={busy || !users.length} onClick={startMention}>@</button>
        </div>
        {(onPoll || showEveryone) && <div className="composer-tool-group">
          {onPoll && <button type="button" className="composer-tool" disabled={!online || busy} onClick={onPoll} aria-label="투표 만들기">
            <WorkIcon name="tasks" size={16} /><span>투표</span>
          </button>}
          {showEveryone && <button type="button" className="composer-tool" aria-pressed={notifyEveryone} title={`이 대화방의 참여자 ${recipientCount}명에게 알림`} disabled={busy || !online || (!notifyEveryone && (!recipientCount || draft.length + 4 > 5000))} onClick={toggleEveryone}>
            <WorkIcon name="people" size={17} /><span>모두에게 알림</span>
          </button>}
        </div>}
      </div>
      <div className="composer-send-controls">
        {!toolbarStatus && !announcementDiscussion && <span className="composer-shortcuts"><kbd>Enter</kbd> 전송 <span aria-hidden="true">·</span> <kbd>Shift+Enter</kbd> 줄바꿈</span>}
        <button type="submit" className="button primary" aria-label={sendLabel} title={`${sendLabel} (Enter) · 줄바꿈 (Shift+Enter)`} disabled={busy || uploading || !online || (!draft.trim() && !files.length)}>
          <WorkIcon name="send" size={17} /><span>{busy ? '전송 중…' : announcementDiscussion ? '등록' : '보내기'}</span>
        </button>
      </div>
    </footer>
  </form>
}

