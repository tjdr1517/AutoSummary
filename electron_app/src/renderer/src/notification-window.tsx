import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import type { PopupContent } from '../../shared/notification-style'
import { NotificationCard } from './NotificationCard'

declare global {
  interface Window {
    noticePopup: { content(): Promise<PopupContent>; ready(): void; open(): void; dismiss(): void; onSound(listener: (source: string) => void): void; onChange(listener: (content: PopupContent) => void): void }
  }
}
const api = window.noticePopup
api.onSound(source => { void new Audio(source).play().catch(() => undefined) })
void api.content().then(content => {
  const root = createRoot(document.getElementById('root')!)
  const render = (next: PopupContent): void => { flushSync(() => root.render(<NotificationCard content={next} onOpen={api.open} onDismiss={api.dismiss} />)) }
  api.onChange(render)
  render(content)
  api.ready()
})
