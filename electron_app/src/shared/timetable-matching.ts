import type { TeacherTimetable, SchoolUser } from './school'

// An imported name is only a suggestion. The confirmed binding is an account ID.
export function suggestTimetableAccounts(rows: TeacherTimetable[], previous: TeacherTimetable[], users: Pick<SchoolUser,'id'|'active'|'name'>[]): TeacherTimetable[] {
  const key = (name: string): string => name.normalize('NFC').trim()
  const active = users.filter(u => u.active)
  const used = new Set<string>()
  const result = rows.map(row => {
    const name = key(row.name), old = previous.filter(r => key(r.name) === name)
    const unique = rows.filter(r => key(r.name) === name).length === 1
    const id = unique && old.length === 1 && active.some(u => u.id === old[0].userId) ? old[0].userId : null
    if (id) used.add(id)
    return { ...row, userId: id }
  })
  for (const row of result) {
    const name = key(row.name)
    if (row.userId || result.filter(r => key(r.name) === name).length !== 1) continue
    const matches = active.filter(u => key(u.name) === name)
    if (matches.length === 1 && !used.has(matches[0].id)) { row.userId = matches[0].id; used.add(row.userId) }
  }
  return result
}
