import type { CSSProperties } from 'react'
import { notificationExamples, notificationHeight, notificationInk, type PopupContent } from '../../shared/notification-style'
import { WorkIcon } from './work-icons'
import './notification-card.css'

export function NotificationCard({ content, onOpen, onDismiss }: { content: PopupContent; onOpen?: () => void; onDismiss?: () => void }): React.JSX.Element {
  const { style, title, body, kind } = content
  const ink = notificationInk(style.notificationBackground)
  const alpha = Math.round((100 - style.notificationTransparency) * 255 / 100).toString(16).padStart(2, '0')
  const halo = ink === '#ffffff' ? '0 0 0' : '255 255 255'
  const cardStyle = {
    width: style.notificationWidth, height: notificationHeight(style.notificationWidth),
    backgroundColor: style.notificationBackground + alpha, color: ink,
    '--notice-halo': `rgb(${halo} / ${style.notificationTransparency}%)`
  } as CSSProperties
  const icons = { memo: 'mail', task: 'tasks', announcement: 'announcement', chat: 'chat' }
  return <div className="cc-notice-card" data-kind={kind} data-font={style.notificationFont} style={cardStyle}>
    <span className="cc-notice-badge"><WorkIcon name={icons[kind]} size={20}/></span>
    <div className="cc-notice-copy">
      <div className="cc-notice-brand">교무.zip <span aria-hidden="true">·</span> {notificationExamples[kind]}</div>
      <strong>{title}</strong><p>{body}</p>
    </div>
    {onOpen && <button type="button" className="cc-notice-open" aria-label={title + ' 열기'} onClick={onOpen}/>}
    {onDismiss ? <button type="button" className="cc-notice-dismiss" aria-label="알림 닫기" onClick={onDismiss}><WorkIcon name="close" size={14}/></button> : <span className="cc-notice-dismiss" aria-hidden="true"><WorkIcon name="close" size={14}/></span>}
  </div>
}
