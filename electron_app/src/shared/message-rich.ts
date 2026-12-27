import type { RichNode } from './school'

export const MESSAGE_FONTS = ['맑은 고딕', '굴림', '돋움', '바탕', 'Arial']
export const MAX_RECENT_EMOTICONS = 24
export function photoWidth(value: unknown): number | undefined {
  const width = Number(value)
  return Number.isSafeInteger(width) && width > 0 && width <= 65535 ? width : undefined
}

export function escapeMessageText(value: string): string {
  // Gentoo pairs literal apostrophes when storing the HTML and deriving the
  // inbox preview. An HTML entity (&#39;) instead can leave a notification
  // without a stored memo. Use only for text and double-quoted attributes.
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
export function messageImageIds(node: RichNode): string[] {
  return node.type === 'image' || node.type === 'emoticon' ? [String(node.attrs?.fileId || '')] : (node.content || []).flatMap(messageImageIds)
}
// Serialize an allowlisted document, never arbitrary HTML from the renderer.
export function messageDocumentHtml(doc: RichNode, image: (id: string) => string, fallback = ''): string {
  let count = 0
  let visible = false
  function render(node: RichNode, depth = 0): string {
    if (++count > 10000 || depth > 30) throw new Error('본문이 너무 복잡합니다.')
    if (!node || typeof node !== 'object') throw new Error('본문 형식이 올바르지 않습니다.')
    if (node.type === 'image' || node.type === 'emoticon' || node.type === 'table' ||
        ((node.type === 'text' || node.type === 'replyQuote') && String(node.text || '').trim())) visible = true
    if (node.type === 'replyQuote') {
      const quote = escapeMessageText(String(node.text || '')).replace(/\r\n?|\n/g, '<br>')
      return `<hr><blockquote style="margin:12px 0;padding-left:12px;border-left:3px solid #aeb5be">${quote}</blockquote>`
    }
    if (node.type === 'text') {
      let value = escapeMessageText(String(node.text || ''))
      for (const mark of node.marks || []) {
        const tags: Record<string, string> = { bold: 'b', italic: 'i', underline: 'u', strike: 's' }
        if (tags[mark.type]) value = `<${tags[mark.type]}>${value}</${tags[mark.type]}>`
        if (mark.type === 'textStyle') {
          const attrs = mark.attrs || {}, styles: string[] = []
          if (MESSAGE_FONTS.includes(String(attrs.fontFamily))) styles.push(`font-family:${attrs.fontFamily}`)
          if (/^(12|14|16|18|20|24|28|32)px$/.test(String(attrs.fontSize))) styles.push(`font-size:${attrs.fontSize}`)
          if (/^#[0-9a-f]{6}$/i.test(String(attrs.color))) styles.push(`color:${attrs.color}`)
          value = `<span style="${styles.join(';')}">${value}</span>`
        }
      }
      return value
    }
    if (node.type === 'image' || node.type === 'emoticon') {
      const src = image(String(node.attrs?.fileId || ''))
      if (!/^data:image\/(png|jpeg);base64,[a-z0-9+/=]+$/i.test(src)) throw new Error('본문 사진 형식이 올바르지 않습니다.')
      if (node.type === 'emoticon') return `<img src="${src}" data-cool-emoticon="1" alt="이모티콘" style="vertical-align:middle;" />`
      const width = photoWidth(node.attrs?.width)
      return `<img src="${src}"${width ? ` width="${width}"` : ''} alt="${escapeMessageText(String(node.attrs?.alt || '사진'))}" style="max-width:100%;height:auto;" />`
    }
    const children = (node.content || []).map(child => render(child, depth + 1)).join('')
    if (node.type === 'table') return `<table cellspacing="0" style="border-collapse:collapse;table-layout:fixed"><tbody>${children}</tbody></table>`
    if (node.type === 'tableRow') {
      const height = photoWidth(node.attrs?.height)
      return `<tr${height ? ` height="${height}"` : ''}>${children}</tr>`
    }
    if (node.type === 'tableCell' || node.type === 'tableHeader') {
      const tag = node.type === 'tableCell' ? 'td' : 'th'
      const colspan = Math.min(1000, photoWidth(node.attrs?.colspan) || 1)
      const rowspan = Math.min(1000, photoWidth(node.attrs?.rowspan) || 1)
      const widths = Array.isArray(node.attrs?.colwidth) ? node.attrs.colwidth.slice(0, colspan).map(n => photoWidth(n) || 80) : []
      const width = widths.reduce((sum, n) => sum + n, 80 * (colspan - widths.length))
      return `<${tag} colspan="${colspan}" rowspan="${rowspan}" width="${width}"${widths.length ? ` colwidth="${widths.join(',')}"` : ''} style="border:1px solid #9ca3af;padding:5px 8px;vertical-align:top">${children}</${tag}>`
    }
    const tags: Record<string, string> = { paragraph: 'p', bulletList: 'ul', orderedList: 'ol', listItem: 'li', blockquote: 'blockquote' }
    if (node.type === 'doc') return children
    if (node.type === 'hardBreak') return '<br>'
    if (node.type === 'horizontalRule') return '<hr>'
    if (node.type === 'heading') return `<h3>${children}</h3>`
    if (tags[node.type]) return `<${tags[node.type]}${node.type === 'paragraph' ? ' style="margin:0 0 8px;"' : ''}>${children || '<br>'}</${tags[node.type]}>`
    throw new Error('지원하지 않는 본문 서식입니다.')
  }
  const content = render(doc)
  // The native client derives the inbox preview from HTML, even when the
  // message has a separate nonempty plain-text part.
  const html = visible || !fallback ? content : escapeMessageText(fallback).replace(/\r\n?|\n/g, '<br>')
  return `<div style="font-family:맑은 고딕;font-size:14px;line-height:1.6;">${html}</div>`
}
