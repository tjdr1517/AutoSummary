import { find } from 'linkifyjs'
import { useState, type MouseEvent, type ReactNode } from 'react'

export function webAddress(value: string): string | null {
  if (!/^https?:\/\//i.test(value)) return null
  try {
    const address = new URL(value).href
    return address.length <= 4096 ? address : null
  } catch { return null }
}

export function MessageLink({ href, children }: { href: string; children: ReactNode }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  function open(event: MouseEvent<HTMLAnchorElement>): void {
    event.preventDefault()
    event.stopPropagation()
    setFailed(false)
    void window.coolcalendar.openExternal(href).catch(() => setFailed(true))
  }
  return <><a className="message-web-link" href={href} title={href} onClick={open}
    onAuxClick={event => { if (event.button === 1) open(event) }}>{children}</a>
    {failed && <small role="alert"> 링크를 열 수 없습니다.</small>}</>
}

export function linkMessageText(text: string, renderText: (part: string) => ReactNode = part => part): ReactNode {
  const parts: ReactNode[] = []
  let start = 0
  for (const match of find(text, 'url', { defaultProtocol: 'https' })) {
    const href = webAddress(match.href)
    if (!href) continue
    if (match.start > start) parts.push(renderText(text.slice(start, match.start)))
    parts.push(<MessageLink key={match.start} href={href}>{match.value}</MessageLink>)
    start = match.end
  }
  if (!parts.length) return renderText(text)
  if (start < text.length) parts.push(renderText(text.slice(start)))
  return parts
}
