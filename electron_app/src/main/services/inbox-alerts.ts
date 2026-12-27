import { Notification } from 'electron'
import { desktopNotification, type DesktopNotice } from './desktop-notification'
import type { AppConfig, Message } from '../../shared/types'

export class InboxAlerts {
  private seen = new Set<string>()
  private unreadSince = 0
  private notice?: DesktopNotice
  constructor(private highKey?: number) {}

  get lastKey(): number | undefined { return this.highKey }

  update(messages: Message[], config: AppConfig, openInbox: (key?: number) => void, unreadCount = messages.filter(message => message.direction === 'recv' && message.unread && !message.recalled).length, onNew?: (count: number) => void): void {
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
    if (seen.size) this.seen = seen
    const minutes = config.memoNotifications ? config.memoReminderMinutes : 0
    const now = Date.now()
    const remind = !!minutes && unreadCount > 0 && this.unreadSince > 0 && now - this.unreadSince >= minutes * 60000 && !fresh.length
    if (!minutes || !unreadCount) this.unreadSince = 0
    else if (!this.unreadSince || fresh.length || remind) this.unreadSince = now
    if (config.memoNotifications && fresh.length) onNew?.(fresh.length)
    if (!config.memoNotifications || (!fresh.length && !remind) || (config.notificationMode === 'windows' && !Notification.isSupported())) return
    const latest = fresh.at(-1)!
    const preview = config.notificationPreview
    this.close()
    const notice = desktopNotification({
      kind: 'memo',
      title: remind ? '교무.zip · 읽지 않은 쪽지' : preview && fresh.length === 1 ? `교무.zip 새 쪽지 · ${latest.peer || '받은 쪽지'}`.slice(0, 80) : '교무.zip 새 쪽지',
      body: remind ? `받은 쪽지함에 읽지 않은 쪽지가 ${unreadCount}건 있습니다.` : fresh.length > 1 ? '새 쪽지가 여러 건 도착했습니다.' : preview ? (latest.title || latest.body || '새 쪽지가 도착했습니다.').slice(0, 180) : '새 쪽지가 도착했습니다.'
    }, config)
    this.notice = notice
    const target = fresh.length === 1 ? latest.key : undefined
    notice.once('click', () => { if (this.notice === notice) openInbox(target) })
    notice.once('close', () => { if (this.notice === notice) this.notice = undefined })
    notice.show()
  }

  close(): void {
    const notice = this.notice
    this.notice = undefined
    notice?.close()
  }
}
