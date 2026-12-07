import type { SchoolSnapshot, SchoolMessageNotification, SchoolNotificationTarget } from '../../shared/school'

export function messageNotifications(data: SchoolSnapshot | null): SchoolMessageNotification[] {
  if (!data) return []
  if (data.notificationMessages) return data.notificationMessages
  // Older servers can still show mentions and followed-thread alerts.
  const mentions: SchoolMessageNotification[] = (data.mentions || []).map(m => ({ ...m, seq: 0, kind: 'mention' }))
  const replies: SchoolMessageNotification[] = (data.threadActivity || []).filter(t => t.unread > 0).map(t => ({ messageId: `thread:${t.rootId}:${t.lastReplyAt}`, channelId: t.channelId, rootId: t.rootId, body: t.body, authorId: t.authorId, seq: 0, kind: 'reply' }))
  const direct: SchoolMessageNotification[] = (data.channels || []).filter(c => c.direct && c.unread > 0 && c.lastMessage && c.lastMessage.authorId !== data.user.id).map(c => ({ messageId: `dm:${c.id}:${c.lastMessage?.createdAt}`, channelId: c.id, rootId: '', body: c.lastMessage?.body || '', authorId: c.lastMessage?.authorId || '', seq: 0, kind: 'direct' }))
  return [...mentions, ...replies, ...direct]
}

export type ChannelAlertMode = 'all' | 'mentions' | 'off'
export function allowsChannelAlert(mode: ChannelAlertMode | undefined, kind?: string): boolean {
  return mode !== 'off' && (mode !== 'mentions' || kind === 'mention')
}
export interface SchoolAlertPreferences { channels?: Record<string,ChannelAlertMode>; enabled: boolean; chats: boolean; tasks: boolean; announcements: boolean }
export const defaultSchoolAlerts: SchoolAlertPreferences = { enabled: true, chats: true, tasks: true, announcements: true }
export interface SchoolDesktopAlert extends SchoolNotificationTarget {
  kind: 'chat' | 'task' | 'assignment' | 'announcement'
  title: string
  body: string
  announcementId?: string
}

export function newSchoolAlerts(previous: SchoolSnapshot, data: SchoolSnapshot, prefs: SchoolAlertPreferences): SchoolDesktopAlert[] {
  if (!prefs.enabled || data.user.mustChangePassword || data.user.id !== previous.user.id) return []
  const alerts: SchoolDesktopAlert[] = []
  if (prefs.announcements) {
    const announcements = (snapshot: SchoolSnapshot) => [...(snapshot.announcementNotifications || []), ...(snapshot.pendingAnnouncements || [])]
    const known = new Set(announcements(previous).map(item => item.id))
    for (const item of announcements(data)) {
      if (!allowsChannelAlert(prefs.channels?.[item.channelId]) || known.has(item.id) || item.authorId === data.user.id || item.archived || item.isRead) continue
      known.add(item.id)
      alerts.push({ kind: 'announcement', title: '새 학교 공지', body: item.title, announcementId: item.id })
    }
  }
  if (prefs.tasks) {
    const known = new Set(previous.notifications.map(item => item.id))
    const tasks = new Map(data.tasks.map(task => [task.id, task]))
    const previousTasks = new Map(previous.tasks.map(task => [task.id, task]))
    const assigned = (task: typeof data.tasks[number] | undefined) => task?.members.some(member => member.userId === data.user.id && member.role === 'assignee')
    const included = new Set<string>()
    for (const note of data.notifications) {
      if (known.has(note.id) || included.has(note.taskId)) continue
      included.add(note.taskId)
      const task = tasks.get(note.taskId)
      const assignment = assigned(task) && !assigned(previousTasks.get(note.taskId))
      const label = assignment ? '새 업무 배정' : '업무 새 소식'
      alerts.push({ kind: assignment ? 'assignment' : 'task', title: task ? label + ' · ' + task.title : label, body: note.message, taskId: note.taskId })
    }
  }
  if (prefs.chats) {
    const known = new Set(messageNotifications(previous).map(item => item.messageId))
    const channels = new Map(data.channels?.map(channel => [channel.id, channel]))
    const previousChannels = new Map(previous.channels?.map(channel => [channel.id, channel]))
    const people = new Map(data.users.map(user => [user.id, user.name]))
    const grouped = new Map<string, SchoolDesktopAlert>()
    const messages = messageNotifications(data)
    const topLevel = new Set(messages.filter(item => item.messageId === item.rootId).map(item => item.messageId))
    const legacyAlertChannels = new Set<string>()
    for (const message of messages) {
      if (!allowsChannelAlert(prefs.channels?.[message.channelId], message.kind) || known.has(message.messageId)) continue
      const channel = channels.get(message.channelId)
      if (!channel || channel.archived || channel.joined === false) continue
      const rootId = message.kind === 'direct' || (message.messageId === message.rootId && channel.direct) ? undefined : message.rootId
      const target = channel.id + '/' + (rootId || '')
      if (grouped.has(target)) continue
      if (message.messageId === message.rootId) legacyAlertChannels.add(channel.id)
      const label = message.kind === 'reply' ? '새 답글' : message.kind === 'mention' ? '새 멘션' : (channel.memberIds?.length || 0) > 2 ? '새 그룹 대화' : '새 개인 대화'
      grouped.set(target, { kind: 'chat', title: label + ' · ' + channel.name, body: (people.get(message.authorId) || '교직원') + ' · ' + (message.body || '첨부파일'), channelId: channel.id, rootId })
    }
    for (const channel of channels.values()) {
      if (!allowsChannelAlert(prefs.channels?.[channel.id]) || !channel.unread || channel.direct || channel.announcements || channel.archived || channel.joined === false) continue
      const old = previousChannels.get(channel.id)
      const latest = channel.latestUnreadMessage
      // Servers predating latestUnreadMessage only supply a channel preview.
      const message = latest === undefined ? channel.lastMessage : latest
      if (!message || message.authorId === data.user.id) continue
      if (latest) {
        if (topLevel.has(latest.id) || latest.seq <= Math.max(old?.lastReadSeq || 0, old?.latestUnreadMessage?.seq || 0)) continue
      } else if (legacyAlertChannels.has(channel.id) || (old?.lastMessage && message.createdAt <= old.lastMessage.createdAt)) continue
      if (!old && message.createdAt < previous.serverTime) continue
      grouped.set(channel.id + '/', { kind: 'chat', title: '새 대화 · ' + channel.name, body: (people.get(message.authorId) || '교직원') + ' · ' + (message.body || '첨부파일'), channelId: channel.id })
    }
    alerts.push(...grouped.values())
  }
  return alerts
}

export function channelAttention(messages: SchoolMessageNotification[], channelId: string): SchoolMessageNotification[] {
  return messages.filter(m => m.channelId === channelId)
}
