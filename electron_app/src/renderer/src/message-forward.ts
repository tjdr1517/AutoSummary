import type { ForwardContent } from '../../shared/message-drafts'
import { photoWidth } from '../../shared/message-rich'
import type { Message } from '../../shared/types'
import { messageBodyDocument } from './message-body-document'

const omitted = 'script, style, link, meta, base, iframe, frame, object, embed, template, noscript, textarea, input, select, button, canvas, audio, video, [hidden], #CoolMessengerSurveyID'

export function forwardedEditorHtml(message: Message, { html, images }: ForwardContent, includeHeading = true): string {
  const document = messageBodyDocument(html, message.body)
  const body = document.body
  for (const node of body.querySelectorAll(`${omitted}, [style]`)) {
    const style = (node as HTMLElement).style
    if (node.matches(omitted) || style?.display === 'none' || style?.visibility === 'hidden') node.remove()
  }
  for (const node of body.querySelectorAll('img')) {
    const index = node.getAttribute('data-message-image')
    const asset = index !== null && /^\d+$/.test(index) ? images[Number(index)] : null
    if (!asset?.dataUrl) { node.remove(); continue }
    const image = document.createElement('img')
    image.dataset.forwardAsset = asset.id
    image.src = asset.dataUrl
    image.alt = '원문 사진'
    if (node.hasAttribute('data-cool-emoticon')) {
      image.dataset.forwardEmoticon = 'true'
      image.alt = '이모티콘'
    }
    const width = photoWidth(node.getAttribute('width'))
    if (width) image.width = width
    node.replaceWith(image)
  }
  const paragraph = (text: string): HTMLParagraphElement => {
    const node = document.createElement('p')
    node.textContent = text
    return node
  }
  if (!body.textContent?.trim() && !body.querySelector('img, table')) {
    body.replaceChildren(...message.body.split(/\r\n?|\n/).map(paragraph))
  }
  if (includeHeading) {
    const heading = paragraph('')
    const label = document.createElement('strong')
    label.textContent = '원문 쪽지'
    heading.append(label)
    const peerLabel = message.direction === 'recv' ? '보낸 사람' : '받는 사람'
    body.prepend(paragraph(''), document.createElement('hr'), heading,
      ...[message.peer && `${peerLabel}: ${message.peer}`, message.whenText, `제목: ${message.title || '(제목 없음)'}`].filter(Boolean).map(paragraph))
  }
  if (/^https?:\/\//i.test(message.linkUrl)) body.append(paragraph(message.linkUrl))
  // Only the rich editor's schema parses this detached markup into the draft.
  return body.innerHTML
}
