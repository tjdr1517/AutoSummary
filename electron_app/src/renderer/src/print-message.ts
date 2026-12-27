import type { Message } from '../../shared/types'
import './message-print.css'

export function createMessagePrintout(message: Message, peerLabel: string, displayedBody: HTMLDivElement): HTMLElement {
  const page = document.createElement('article')
  page.className = 'received-message-printout'
  const title = document.createElement('h1')
  title.textContent = message.title || '(제목 없음)'
  const metadata = document.createElement('dl')
  const fields: [string, string | undefined][] = [
    ['보낸 사람', message.direction === 'recv' ? peerLabel : undefined],
    [message.direction === 'recv' ? '받은 시각' : '보낸 시각', message.whenText],
    ['링크', message.linkUrl]
  ]
  for (const [label, value] of fields) {
    if (!value) continue
    const row = document.createElement('div')
    const term = document.createElement('dt')
    const detail = document.createElement('dd')
    term.textContent = label
    detail.textContent = value
    row.append(term, detail)
    metadata.append(row)
  }
  // Snapshot the displayed, sanitized document before the user can switch messages.
  const body = displayedBody.cloneNode(true) as HTMLDivElement
  for (const image of body.querySelectorAll('img')) image.loading = 'eager'
  body.className = displayedBody.classList.contains('received-message-document') ? 'print-rich-body' : 'print-plain-body'
  page.append(title, metadata, body)
  return page
}
