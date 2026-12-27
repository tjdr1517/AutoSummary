import { useEffect, useMemo, useRef } from 'react'
import type { SchoolSnapshot } from '../../shared/school'
import { useStoredState } from './CollaborationTools'
import type { SchoolState } from './school-hooks'
import { defaultSchoolAlerts, newSchoolAlerts, unreadSchoolCount, type SchoolAlertCategory, type SchoolAlertPreferences, type SchoolDesktopAlert } from './school-notifications'

const reminderTitles = { chats: '읽지 않은 대화', tasks: '확인하지 않은 업무 알림', announcements: '확인하지 않은 학교 공지·일정' }
function category(alert: SchoolDesktopAlert): SchoolAlertCategory {
  return alert.kind === 'chat' ? 'chats' : alert.kind === 'announcement' || alert.kind === 'calendar' ? 'announcements' : 'tasks'
}

export function useSchoolDesktopAlerts({ connection, data, online }: SchoolState) {
  const scope = `school:${connection?.serverUrl || ''}:${data?.user.id || ''}`
  const [stored, setPreferences] = useStoredState<boolean | SchoolAlertPreferences>(scope + ':desktop-alerts', true)
  const preferences = useMemo(() => typeof stored === 'boolean' ? { ...defaultSchoolAlerts, enabled: stored } : stored, [stored])
  const last = useRef<{ scope: string; data: SchoolSnapshot } | null>(null)
  const reminders = useRef(new Map<SchoolAlertCategory, number>())
  const unread = useMemo(() => connection?.authenticated ? unreadSchoolCount(data, preferences) : 0, [connection?.authenticated, data, preferences])
  useEffect(() => {
    void window.coolcalendar.school.setUnreadBadge(unread).catch(() => undefined)
  }, [scope, unread])
  useEffect(() => { reminders.current.clear() }, [scope])
  useEffect(() => {
    if (!connection?.authenticated || !data || data.user.mustChangePassword) { last.current = null; return }
    if (!online || (last.current?.data === data && last.current.scope === scope)) return
    const previous = last.current
    last.current = { scope, data }
    if (previous?.scope !== scope) return
    for (const alert of newSchoolAlerts(previous.data, data, preferences)) {
      reminders.current.set(category(alert), Date.now())
      void window.coolcalendar.school.request('desktop-alert', { ...alert, serverUrl: connection.serverUrl, username: connection.username }).catch(() => undefined)
    }
  }, [scope, data, online, connection, preferences])
  useEffect(() => {
    const starts = reminders.current
    const intervals = preferences.reminders
    if (!data || !connection?.authenticated || !online || data.user.mustChangePassword || !preferences.enabled || !intervals) {
      starts.clear()
      return
    }
    // Compare with an empty inbox to reuse the same audience, read and mute filters as arrival alerts.
    const unread = newSchoolAlerts({ ...data, notifications: [], tasks: [], channels: [], threadActivity: [], mentions: [],
      notificationMessages: [], calendarAlerts: [], pendingAnnouncements: [], announcementNotifications: [], serverTime: '' }, data, preferences)
    const cleanups: Array<() => void> = []
    for (const key of Object.keys(reminderTitles) as SchoolAlertCategory[]) {
      const minutes = intervals[key] ?? 0
      const target = unread.find(alert => category(alert) === key)
      if (![5, 15, 30].includes(minutes) || !target) { starts.delete(key); continue }
      const alert = { ...target, title: reminderTitles[key], reminder: true, serverUrl: connection.serverUrl, username: connection.username }
      const start = starts.get(key) ?? Date.now()
      starts.set(key, start)
      let timer: number
      const repeat = (): void => {
        starts.set(key, Date.now())
        void window.coolcalendar.school.request('desktop-alert', alert).catch(() => undefined)
        timer = window.setTimeout(repeat, minutes * 60000)
      }
      timer = window.setTimeout(repeat, Math.max(0, start + minutes * 60000 - Date.now()))
      cleanups.push(() => window.clearTimeout(timer))
    }
    return () => cleanups.forEach(clean => clean())
  }, [scope, data, online, connection, preferences])
  return { scope, preferences, setPreferences }
}
