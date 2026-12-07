import { Notification } from 'electron'
import { NotificationPopup } from './notification-popup'
import { normalizeNotificationStyle, notificationExamples, sampleNotification, type NotificationExample, type NotificationStyle } from '../../shared/notification-style'

export interface DesktopNotice {
  once(event: 'show' | 'close' | 'click' | 'failed', listener: () => void): unknown
  show(): void
  close(): void
}

function xml(value: string): string {
  return value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function desktopNotification(text: { title: string; body: string; kind: NotificationExample }, preferences: Partial<NotificationStyle>, test = false): DesktopNotice {
  const style = normalizeNotificationStyle(preferences)
  if (style.notificationMode === 'custom') return new NotificationPopup({ ...text, style }, test)
  const options: Electron.NotificationConstructorOptions = { title: text.title, body: text.body, silent: !style.notificationSound }
  if (process.platform === 'win32' && style.notificationSound && style.notificationTone !== 'system') {
    const sounds = { system: 'Default', message: 'IM', mail: 'Mail' }
    const audio = '<audio src="ms-winsoundevent:Notification.' + sounds[style.notificationTone] + '"/>'
    options.toastXml = '<toast><visual><binding template="ToastGeneric"><text>' + xml(text.title) + '</text><text>' + xml(text.body) + '</text></binding></visual>' + audio + '</toast>'
  }
  return new Notification(options)
}

let testNotice: DesktopNotice | undefined
export function updateTestNotification(kind: NotificationExample | null, preferences?: Partial<NotificationStyle>): void {
  if (!testNotice) return
  if (kind === null) { testNotice.close(); return }
  if (typeof kind !== 'string' || !Object.hasOwn(notificationExamples, kind) || !preferences || typeof preferences !== 'object') return
  const style = normalizeNotificationStyle(preferences)
  if (testNotice instanceof NotificationPopup && style.notificationMode === 'custom') {
    const sample = sampleNotification(kind, style.notificationPreview)
    testNotice.updateSample({ title: '[테스트] ' + sample.title, body: sample.body, kind, style })
  } else if ((testNotice instanceof NotificationPopup) !== (style.notificationMode === 'custom')) testNotice.close()
}

export function testNotification(kind: NotificationExample, preferences: Partial<NotificationStyle>): Promise<void> {
  if (typeof kind !== 'string' || !Object.hasOwn(notificationExamples, kind) || !preferences || typeof preferences !== 'object') throw new Error('알림 예시를 선택해 주세요.')
  const style = normalizeNotificationStyle(preferences)
  if (style.notificationMode === 'windows' && !Notification.isSupported()) throw new Error('이 PC에서는 Windows 알림을 사용할 수 없습니다.')
  const sample = sampleNotification(kind, style.notificationPreview)
  testNotice?.close()
  const notice = desktopNotification({ title: '[테스트] ' + sample.title, body: sample.body, kind }, style, true)
  testNotice = notice
  const forget = (): void => { if (testNotice === notice) testNotice = undefined }
  notice.once('close', forget)
  notice.once('click', forget)
  return new Promise((resolve, reject) => {
    const failed = (): void => {
      clearTimeout(timer)
      forget()
      reject(new Error('테스트 알림을 표시하지 못했습니다.'))
    }
    const timer = setTimeout(failed, 12000)
    notice.once('show', () => { clearTimeout(timer); resolve() })
    notice.once('close', failed)
    notice.once('failed', failed)
    try { notice.show() } catch { failed() }
  })
}
