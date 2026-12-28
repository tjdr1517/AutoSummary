import type { MessengerGroup } from '../../shared/types'
import type { CoolImport, CoolRow, CoolRoster, RosterUser } from '../../shared/cool-directory'
export type { CoolRow, CoolRoster, RosterUser } from '../../shared/cool-directory'

export function mergeDirectory(saved: CoolRoster, incoming: CoolImport): CoolRoster {
  if (saved.source && incoming.source !== saved.source) throw new Error('기존 조직도와 다른 쿨메신저 서버입니다. 연결 주소를 확인해 주세요.')
  const keys = new Set(incoming.contacts.map(p => p.key))
  if (!keys.size || keys.size !== incoming.contacts.length || incoming.contacts.some(p => !p.name)) throw new Error('명단이 비었거나 구성원 정보가 중복되었습니다.')
  if (new Set(incoming.groups.map(g => g.key)).size !== incoming.groups.length ||
    incoming.groups.some(g => !g.name.trim() || g.memberKeys.some(k => !keys.has(k)))) throw new Error('그룹 또는 소속 정보가 불완전합니다. 조직도를 다시 불러와 주세요.')
  const old = new Map(saved.contacts.map(c => [c.key, c]))
  const contacts: CoolRow[] = incoming.contacts.map(c => {
    const prior = old.get(c.key)
    const review = Boolean(prior && (prior.name !== c.name || prior.missing))
    return { ...c, userId: prior?.userId ?? null, excluded: prior?.excluded ?? false, missing: false, review }
  })
  for (const prev of saved.contacts) if (!keys.has(prev.key)) contacts.push({ ...prev, missing: true })
  const shared = new Map(saved.groups.filter(g => g.published).map(g => [g.key, g.name]))
  const groups = incoming.groups.map(g => ({...g, name:g.name.trim(), published: shared.get(g.key) === g.name.trim()}))
  return { ...saved, ...incoming, groups, contacts }
}

function memberships(groups: MessengerGroup[]) {
  const map = new Map<number, MessengerGroup[]>()
  for (const g of groups) for (const k of g.memberKeys) {
    const list = map.get(k) ?? []
    list.push(g)
    map.set(k, list)
  }
  return map
}
const nameKey = (s: string) => s.normalize('NFC').trim().toLowerCase()
const groupKey = (groups: MessengerGroup[]) => JSON.stringify(groups.map(g => [g.key, g.name]).sort())

export function compareDirectory(saved: CoolRoster, draft: CoolRoster) {
  const old = new Map(saved.contacts.map(c => [c.key, c]))
  const before = memberships(saved.groups), after = memberships(draft.groups)
  const byId = new Map(draft.users.map(u => [u.id, u]))
  const taken = new Set(draft.contacts.flatMap(c => c.userId ? [c.userId] : []))
  const byName = new Map<string, RosterUser[]>(), counts = new Map<string, number>()
  for (const u of draft.users) {
    const key = nameKey(u.name)
    byName.set(key, [...(byName.get(key) || []), u])
  }
  for (const c of draft.contacts) if (!c.missing) {
    const key = nameKey(c.name)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const selected = new Set(draft.departmentGroups)
  const rows = draft.contacts.map(c => {
    const prev = old.get(c.key), groups = after.get(c.key) || [], previousGroups = before.get(c.key) || []
    const current = c.userId ? byId.get(c.userId) : undefined
    const choices = groups.filter(g => selected.has(g.key))
    const eligible = !c.missing && !c.excluded && (current?.active || c.account)
    if (eligible && !c.keepDepartment && c.departmentKey === undefined && choices.length === 1 && choices[0].name !== current?.department) {
      c = { ...c, departmentKey: choices[0].key }
    }
    const key = nameKey(c.name), matches = byName.get(key) ?? []
    const ambiguous = matches.length > 1 || (counts.get(key) || 0) > 1
    const candidate = !c.missing && !c.review && !c.excluded && !c.account && !current && !ambiguous &&
      matches[0]?.active && !taken.has(matches[0].id) ? matches[0] : undefined
    const status = c.review ? '재확인' : c.missing ? '명단에서 빠짐' : c.excluded ? '연동 제외' :
      c.account ? '신규 등록' : current ? current.active ? '연결' : '사용 중지' :
      ambiguous ? '동명이인' : candidate ? '연결 추천' : '미연결'
    const change = !prev ? '새 구성원' : c.missing !== prev.missing ? c.missing ? '명단에서 빠짐' : '재등장' :
      prev.name !== c.name || prev.displayName !== c.displayName ? '이름 변경' :
      groupKey(previousGroups) !== groupKey(groups) ? '소속 변경' : ''
    const changed = Boolean(change || c.account || c.departmentKey !== undefined || prev?.userId !== c.userId || prev?.excluded !== c.excluded)
    const multiple = eligible && choices.length > 1 && c.departmentKey === undefined && !c.keepDepartment
    return { c, current, prev, groups, previousGroups, status, change, changed, candidate, multiple }
  })
  return { rows, taken, byId }
}

export function rosterPayload(draft: CoolRoster) {
  return {
    source: draft.source, revision: draft.revision, usersVersion: draft.usersVersion,
    groups: draft.groups,
    departmentGroups: draft.departmentGroups,
    contacts: draft.contacts.map(({key, name, displayName, missing, excluded, userId}) => ({key, name, displayName, missing, excluded, userId})),
    accounts: draft.contacts.flatMap(c => c.account ? [{ key: c.key, ...c.account }] : []),
    departments: draft.contacts.flatMap(c => c.departmentKey === undefined ? [] : [{ key: c.key, groupKey: c.departmentKey }])
  }
}
