import type { OrganizationRoster, OrganizationUnit } from '../../shared/school'

type Person = OrganizationRoster['users'][number]

export function readDepartmentPlan(text: string, people: Person[], departments: string[]) {
  const errors: string[] = []
  const updates = new Map<string, string>()
  const known = new Set(departments)
  const matches = new Map<string, Set<string>>()
  function register(key: string, id: string) {
    const ids = matches.get(key) ?? new Set<string>()
    ids.add(id)
    matches.set(key, ids)
  }
  for (const user of people) {
    if (!user.active) continue
    register(user.name, user.id)
    register(user.username, user.id)
    register('@' + user.username, user.id)
  }
  const seen = new Set<string>()
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return
    const cells = line.split('\t').map(value => value.trim())
    const [who, dept] = cells
    const ids = matches.get(who)
    const fail = (message: string) => errors.push((i + 1) + '행 · ' + message)
    if (cells.length !== 2 || !who || !dept) return fail('교직원과 부서 두 열을 모두 입력해 주세요.')
    if (!ids) return fail('사용 중인 계정을 찾을 수 없습니다. ' + who)
    if (ids.size !== 1) return fail('‘' + who + '’에 여러 계정이 해당합니다. @아이디를 사용하세요.')
    const [id] = ids
    if (seen.has(id)) return fail('이미 입력한 교직원입니다. ' + who)
    seen.add(id)
    if (!known.has(dept)) return fail('등록되지 않은 부서입니다. ' + dept)
    updates.set(id, dept)
  })
  if (errors.length) updates.clear()
  return { errors, updates }
}

// Keep inactive accounts, group membership and the original draft references intact.
export function applyDepartmentPlan<T extends OrganizationUnit>(units: T[], updates: Map<string, string>): T[] {
  const incoming = new Map<string, string[]>()
  for (const [id, dept] of updates) {
    if (!dept) continue
    const ids = incoming.get(dept) ?? []
    ids.push(id)
    incoming.set(dept, ids)
  }
  return units.map(unit => unit.kind === 'group' ? unit : {
    ...unit, userIds: [...unit.userIds.filter(id => !updates.has(id)), ...(incoming.get(unit.name) ?? [])]
  })
}
