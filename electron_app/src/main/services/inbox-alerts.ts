import { Notification } from 'electron'
import { desktopNotification, type DesktopNotice } from './desktop-notification'
import type { AppConfig, Message } from '../../shared/types'

export class InboxAlerts {
  private seen = new Set<string>()
  private notice?: DesktopNotice
  constructor(private highKey?: number) {}

  update(messages: Message[], config: AppConfig, openInbox: () => void): void {
    const previous = this.highKey
    const seen = new Set<string>()
    const fresh: Message[] = []
    for (const message of messages) {
      if (message.direction !== 'recv') continue
      const id = message.memoId && message.senderKey ? `${message.senderKey}:${message.memoId}` : `row:${message.key}`
      const arrived = previous !== undefined && message.key > previous && !this.seen.has(id) && !seen.has(id)
      if (arrived && message.unread && !message.recalled) fresh.push(message)
      seen.add(id)
      this.highKey = Math.max(this.highKey ?? 0, message.key)
    }
    this.highKey ??= 0
    this.seen = seen
    if (!config.memoNotifications || !fresh.length || (config.notificationMode === 'windows' && !Notification.isSupported())) return
    const latest = fresh.at(-1)!
    const preview = config.notificationPreview
    this.close()
    const notice = desktopNotification({
      kind: 'memo',
      title: preview && fresh.length === 1 ? `새 쪽지 · ${latest.peer || '쿨메신저'}`.slice(0, 80) : '쿨메신저 새 쪽지',
      body: fresh.length > 1 ? '새 쪽지가 여러 건 도착했습니다.' : preview ? (latest.title || latest.body || '새 쪽지가 도착했습니다.').slice(0, 180) : '새 쪽지가 도착했습니다.'
    }, config)
    this.notice = notice
    notice.once('click', () => { if (this.notice === notice) openInbox() })
    notice.once('close', () => { if (this.notice === notice) this.notice = undefined })
    notice.show()
  }

  close(): void {
    const notice = this.notice
    this.notice = undefined
    notice?.close()
  }
}
