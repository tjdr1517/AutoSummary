import { highlightMailBody } from './mail-search-highlight'
import { linkMessageText, MessageLink, webAddress } from './message-links'
import { WorkIcon } from './work-icons'
import { photoWidth } from '../../shared/message-rich'
import { createElement, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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

export function formattedBody({ html, images }: MessageRichContent): ReactNode {
  if (!html.trim()) return null
  // Parse in a document without a browsing context. Only new presentation elements enter the app.
  const source = document.implementation.createHTMLDocument('')
  source.documentElement.innerHTML = html
  if (!source.body.children.length) {
    const text = source.body.textContent
    return text?.trim() ? <span style={{ whiteSpace: 'pre-wrap' }}>{linkMessageText(text)}</span> : null
  }
  let count = 0
  let hasContent = false
  function render(node: Node, key: number, depth: number, insideAnchor = false): ReactNode {
    if (++count > 50000 || depth > 256) throw new Error('쪽지 서식이 너무 복잡합니다.')
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || ''
      if (text.trim()) hasContent = true
      return insideAnchor ? text : linkMessageText(text)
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
    if (tag === 'hr' || tag === 'table') hasContent = true
    if (tag === 'br' || tag === 'hr' || tag === 'col') return createElement(tag, props)
    const children = Array.from(node.childNodes, (child, i) => render(child, i, depth + 1, insideAnchor || tag === 'a'))
    if (tag === 'a' && !insideAnchor) {
      const href = webAddress((node.getAttribute('href') || '').trim())
      if (href) return <MessageLink key={key} href={href}>{children}</MessageLink>
    }
    return createElement(tag === 'body' ? 'div' : formatTags.has(tag) ? tag : 'span', props, children)
  }
  const result = render(source.body, 0, 0)
  return hasContent ? result : null
}

export function FormattedMessageBody({ message, searchTerm, onTextReady, onBodyReady }: {
  message: Message; searchTerm?: string; onTextReady?: (text: string) => void; onBodyReady?: (body: HTMLDivElement | null) => void
}): React.JSX.Element {
  const [content, setContent] = useState<ReactNode>(undefined)
  useEffect(() => {
    let active = true
    void window.coolcalendar.getMessageContent(message.archivedBody?.key ?? message.key, message.direction, message.archivedBody?.scope ?? message.archiveScope).then(value => {
      if (active) setContent(formattedBody(value))
    }).catch(() => { if (active) setContent(null) })
    return () => { active = false }
  }, [message.key, message.direction, message.body, message.archiveScope, message.archivedBody?.key, message.archivedBody?.scope])
  const bodyElement = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (bodyElement.current && searchTerm) return highlightMailBody(bodyElement.current, searchTerm)
  }, [content, message.body, searchTerm])
  const bodyRef = useCallback((node: HTMLDivElement | null) => {
    bodyElement.current = node
    onBodyReady?.(content === undefined ? null : node)
    if (node && onTextReady && content !== undefined) {
      const text = content ? node.innerText.trim() : message.body.trim()
      onTextReady(text || (node.querySelector('.message-inline-emoticon') ? '[이모티콘]' : node.querySelector('img') ? '[본문 사진]' : ''))
    }
  }, [content, message.body, onTextReady, onBodyReady])
  const menu = useRef<HTMLDivElement>(null)
  const selectedRange = useRef<Range | null>(null)

  useEffect(() => {
    const close = () => menu.current?.hidePopover()
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', close, true)
    }
  }, [])

  function showCopyMenu(event: React.MouseEvent<HTMLDivElement>): void {
    const selection = window.getSelection()
    const popup = menu.current
    if (!popup || !selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!event.currentTarget.contains(range.commonAncestorContainer)) return
    event.preventDefault()
    selectedRange.current = range.cloneRange()
    popup.showPopover()
    const bounds = popup.getBoundingClientRect()
    const anchor = range.getBoundingClientRect()
    const x = event.clientX || anchor.left
    const y = event.clientY || anchor.bottom
    popup.style.left = Math.max(4, Math.min(x, window.innerWidth - bounds.width - 4)) + 'px'
    popup.style.top = Math.max(4, y + bounds.height + 4 <= window.innerHeight ? y + 2 : y - bounds.height - 2) + 'px'
    popup.querySelector('button')?.focus({ preventScroll: true })
  }

  function copySelection(): void {
    const range = selectedRange.current
    menu.current?.hidePopover()
    const selection = window.getSelection()
    if (!range || !selection || !bodyElement.current?.contains(range.commonAncestorContainer)) return
    selection.removeAllRanges()
    selection.addRange(range)
    document.execCommand('copy')
  }

  return <>
    <div className={content ? 'message-body received-message-document' : 'message-body'} ref={bodyRef}
      onContextMenu={showCopyMenu}>{content || linkMessageText(message.body || '내용이 없습니다.')}</div>
    <div ref={menu} popover="auto" className="mail-copy-menu" role="menu" aria-label="선택한 텍스트"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          menu.current?.hidePopover()
        }
      }}>
      <button type="button" role="menuitem" onMouseDown={event => event.preventDefault()} onClick={copySelection}>
        <WorkIcon name="copy" size={16}/><span>복사</span><kbd>Ctrl+C</kbd>
      </button>
    </div>
  </>
}
