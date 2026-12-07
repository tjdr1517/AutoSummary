import { photoWidth } from '../../shared/message-rich'
import { createElement, useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import type { Message, MessageRichContent } from '../../shared/types'

const formatTags = new Set('div p span font b strong i em u s strike del sub sup small big mark br hr pre code blockquote h1 h2 h3 h4 h5 h6 ul ol li table caption colgroup col thead tbody tfoot tr th td center'.split(' '))
const omitTags = new Set('head script style link meta base iframe frame object embed template noscript textarea input select button canvas audio video'.split(' '))
const styleProperties = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'color', 'backgroundColor',
  'textDecorationLine', 'textDecorationColor', 'textDecorationStyle', 'textAlign',
  'verticalAlign', 'lineHeight', 'letterSpacing', 'wordSpacing', 'whiteSpace', 'textIndent',
  'borderCollapse', 'borderSpacing', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft',
  'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'paddingTop', 'paddingBottom',
  'paddingLeft', 'paddingRight'
] as const
const tableTags = new Set(['table', 'td', 'th', 'col', 'colgroup', 'tr'])
const tableAttributes = ['rowSpan', 'colSpan', 'span', 'border', 'cellSpacing', 'cellPadding', 'width', 'height']

function formattedBody({ html, images }: MessageRichContent): ReactNode {
  if (!html.trim()) return null
  // Parse in a document without a browsing context. Only new presentation elements enter the app.
  const source = document.implementation.createHTMLDocument('')
  source.documentElement.innerHTML = html
  if (!source.body.children.length) {
    const text = source.body.textContent
    return text?.trim() ? <span style={{ whiteSpace: 'pre-wrap' }}>{text}</span> : null
  }
  let count = 0
  let hasContent = false
  function render(node: Node, key: number, depth: number): ReactNode {
    if (++count > 50000 || depth > 256) throw new Error('쪽지 서식이 너무 복잡합니다.')
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || ''
      if (text.trim()) hasContent = true
      return text
    }
    if (!(node instanceof HTMLElement)) return null
    const tag = node.localName
    if (omitTags.has(tag) || node.hidden || node.style.display === 'none' || node.style.visibility === 'hidden' || node.id === 'CoolMessengerSurveyID') return null
    if (tag === 'img') {
      const index = node.getAttribute('data-message-image')
      const src = index !== null && /^\d+$/.test(index) ? images[Number(index)] : ''
      if (!src) return null
      hasContent = true
      if (node.hasAttribute('data-cool-emoticon')) return <img key={key} className="message-inline-emoticon" src={src} alt="이모티콘" />
      return <img key={key} src={src} width={photoWidth(node.getAttribute('width'))} alt="메시지 본문 이미지" />
    }
    const style: CSSProperties = {}
    for (const property of styleProperties) {
      const value = node.style[property]
      if (value) Object.assign(style, { [property]: value })
    }
    const attrs: Record<string, string> = {}
    const keep = (attr: string): void => {
      const value = node.getAttribute(attr)
      if (value !== null) attrs[attr] = value
    }
    for (const attr of ['align', 'valign', 'dir']) keep(attr)
    if (!style.backgroundColor && node.hasAttribute('bgcolor')) style.backgroundColor = node.getAttribute('bgcolor')!
    if (tag === 'body' && node.hasAttribute('text') && !style.color) style.color = node.getAttribute('text')!
    if (tag === 'font') {
      for (const attr of ['face', 'size', 'color']) keep(attr)
    }
    if (tableTags.has(tag)) {
      for (const attr of tableAttributes) keep(attr)
      if (node.style.width) style.width = node.style.width
      if (node.style.height) style.height = node.style.height
    }
    if (tag === 'ol') keep('start')
    if (tag === 'li') keep('value')
    const props = { key, style, ...attrs }
    if (tag === 'hr') hasContent = true
    if (tag === 'br' || tag === 'hr' || tag === 'col') return createElement(tag, props)
    const children = Array.from(node.childNodes, (child, i) => render(child, i, depth + 1))
    return createElement(tag === 'body' ? 'div' : formatTags.has(tag) ? tag : 'span', props, children)
  }
  const result = render(source.body, 0, 0)
  return hasContent ? result : null
}

export function FormattedMessageBody({ message, onTextReady, onBodyReady }: {
  message: Message; onTextReady?: (text: string) => void; onBodyReady?: (body: HTMLDivElement | null) => void
}): React.JSX.Element {
  const [content, setContent] = useState<ReactNode>(undefined)
  useEffect(() => {
    let active = true
    void window.coolcalendar.getMessageContent(message.archivedBody?.key ?? message.key, message.direction, message.archivedBody?.scope ?? message.archiveScope).then(value => {
      if (active) setContent(formattedBody(value))
    }).catch(() => { if (active) setContent(null) })
    return () => { active = false }
  }, [message.key, message.direction, message.body, message.archiveScope, message.archivedBody?.key, message.archivedBody?.scope])
  const bodyRef = useCallback((node: HTMLDivElement | null) => {
    onBodyReady?.(content === undefined ? null : node)
    if (node && onTextReady && content !== undefined) {
      const text = content ? node.innerText.trim() : message.body.trim()
      onTextReady(text || (node.querySelector('.message-inline-emoticon') ? '[이모티콘]' : node.querySelector('img') ? '[본문 사진]' : ''))
    }
  }, [content, message.body, onTextReady, onBodyReady])
  return <div className={content ? 'message-body received-message-document' : 'message-body'} ref={bodyRef}>{content || message.body || '내용이 없습니다.'}</div>
}
