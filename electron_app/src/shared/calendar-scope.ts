import type { SchoolSnapshot } from './school'

// Older servers return every group to admins, but omit them from linked member lists.
export function personalCalendar(data: SchoolSnapshot) {
  const { user, calendar } = data
  if (user.role !== 'admin' || !calendar || calendar.memberScope) return data
  const pending = data.users.find(u => u.id === user.id)?.calendarPending
  const linked = new Set(data.organization?.groups?.filter(g => g.userIds.includes(user.id)).map(g => g.name))
  const groups = (calendar.groups ?? []).filter(g => {
    if (g.source === 'archive') return false
    if (g.members.includes(user.id) || g.ownerId === user.id) return true
    if (!g.source) return false
    if (g.source === 'grade') return !pending && !!user.profile?.grade && g.name === user.profile.grade + '학년'
    if (g.source === 'department' && g.name === user.department) return !pending
    return linked.has(g.name)
  })
  const ids = new Set(groups.map(g => g.id))
  const visible = (item: {groupId?:string}) => !item.groupId || ids.has(item.groupId)
  return { ...data, calendar: { ...calendar, groups, events: calendar.events.filter(visible) },
    calendarAlerts: data.calendarAlerts?.filter(visible) }
}
