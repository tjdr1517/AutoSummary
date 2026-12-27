import { memo, useEffect, useRef } from 'react'
import type { Message, MessageAnalysis, MessageArchiveFolder } from '../../shared/types'
import { FolderMark } from './MessageArchivePicker'
import { WorkIcon } from './work-icons'

function messageStamp(value: string, today: string): string {
  const date = value.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/)
  const time = value.match(/\d{1,2}:\d{2}/)?.[0]
  if (!date) return time || value
  const [, year, month, day] = date
  const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')
  if (iso === today && time) return time
  return today.startsWith(year) ? `${Number(month)}월 ${Number(day)}일` : iso.replaceAll('-', '.')
}

function highlight(text: string, pattern?: RegExp): React.ReactNode {
  if (!pattern) return text
  return text.split(pattern).map((part, index) =>
    index % 2 ? <mark className="mail-search-match" key={index}>{part}</mark> : part)
}

function preview(message: Message, analysis?: MessageAnalysis, pattern?: RegExp): string {
  if (pattern) {
    const file = message.attachments.find(item => item.name.search(pattern) >= 0)
    const text = file?.name || message.body || message.attachments[0]?.name || '내용 없음'
    const offset = Math.max(0, text.search(pattern) - 10)
    return (offset ? '…' : '') + text.slice(offset, offset + 240)
  }
  return analysis?.summary || message.body || message.attachments[0]?.name || '내용 없음'
}

interface RowProps {
  index: number
  measure?: (node: HTMLElement | null) => void
  message: Message
  peer: string
  today: string
  selected: boolean
  pattern?: RegExp
  analysis?: MessageAnalysis
  linked: boolean
  folders?: MessageArchiveFolder[]
  onSelect: (message: Message) => void
  onOpenWindow?: (message: Message) => void
  removesOnRead?: boolean
}

export const MessageListRow = memo(function MessageListRow({ index, measure, message, peer, today, selected, pattern, analysis, linked, folders, onSelect, onOpenWindow, removesOnRead }: RowProps): React.JSX.Element {
  const pending = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(pending.current), [onSelect])
  const sent = message.direction === 'send'
  const filed = folders?.length ? '보관됨 · ' + folders.map(folder => folder.name).join(', ') : ''
  const files = message.attachments.length
  const title = message.title || '(제목 없음)'
  return <button type="button" ref={measure} data-index={index} className={`message-row${message.unread ? ' unread' : ''}${selected ? ' selected' : ''}`}
    aria-current={selected || undefined} draggable={!message.archiveScope && !sent}
    onDragStart={event => {
      event.dataTransfer.setData('application/x-coolcalendar-message', String(message.key))
      event.dataTransfer.effectAllowed = 'copy'
    }} onClick={event => {
      // In the unread-only list and on small screens a single click removes
      // the target. Keep it in place until the second pointer click arrives.
      window.clearTimeout(pending.current)
      if (event.detail > 1) return
      if (event.detail === 1 && onOpenWindow && (removesOnRead || window.matchMedia('(max-width: 800px)').matches)) {
        pending.current = window.setTimeout(() => onSelect(message), 400)
      } else onSelect(message)
    }} onDoubleClick={onOpenWindow ? () => { window.clearTimeout(pending.current); onOpenWindow(message) } : undefined}
    title={onOpenWindow ? '더블클릭하여 새 창으로 열기' : undefined}>
    <span className="message-meta">
      {message.unread && <span className="mail-unread-dot" role="img" aria-label="안 읽음"/>}
      {sent && <span className="mail-sent-mark" role="img" aria-label="보낸 쪽지"><WorkIcon name="send" size={14}/></span>}
      <b title={peer}>{highlight(peer, pattern)}</b>
      <span className="mail-row-stamp">
        {files > 0 && <span className="mail-file-count" role="img" title={message.attachments.map(file => file.name).join('\n')} aria-label={`첨부파일 ${files}개`}>
          <WorkIcon name="paperclip" size={14}/>{files > 1 && files}
        </span>}
        {filed && <span className="mail-filing-mark" role="img" title={filed} aria-label={filed}>
          <FolderMark folder={folders?.[0]} size={14}/>
        </span>}
        <time title={message.whenText}>{messageStamp(message.whenText, today)}</time>
      </span>
    </span>
    <strong title={title}>{highlight(title, pattern)}</strong>
    <small>{highlight(preview(message, analysis, pattern), pattern)}</small>
    {(sent || message.scheduledFor || analysis?.hasActionItem || linked || analysis?.shouldCreateEvent) &&
      <span className="message-badges">
        {sent && <span className="message-direction-badge">{message.recalled ? '회수됨' : !message.memoId ? '접수 미확인' : `읽음 ${message.receipts.filter(receipt => receipt.received).length}/${message.receipts.length}`}</span>}
        {message.scheduledFor && <i title={new Date(message.scheduledFor).toLocaleString('ko-KR')}>예약 발송</i>}
        {analysis?.hasActionItem && <span>할 일</span>}
        {linked ? <span>일정 등록됨</span> : analysis?.shouldCreateEvent && <span>일정 후보</span>}
      </span>}
  </button>
})
