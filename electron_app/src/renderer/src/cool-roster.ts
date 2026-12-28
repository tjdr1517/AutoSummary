import type { MessengerGroup } from '../../shared/types'
import type { OrganizationRoster } from '../../shared/school'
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

export function departmentOptions(draft: CoolRoster) {
  const reserved = new Set(draft.schoolGroupNames)
  return draft.groups.map(g => ({ ...g, reason: g.name.length > 60 ? '60자 초과' : reserved.has(g.name) ? '학교 그룹과 이름 중복' : '' }))
}

export function importDirectory(saved: CoolRoster, incoming: CoolImport): CoolRoster {
  const draft = mergeDirectory(saved, incoming)
  const { rows } = compareDirectory(saved, draft)
  return {
    ...draft,
    groups: draft.groups.map(group => ({ ...group, published: true })),
    departmentGroups: departmentOptions(draft).filter(g => !g.reason).map(g => g.key),
    contacts: rows.map(({c, candidate}) => candidate ? {...c, userId:candidate.id} : c)
  }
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
  const selectedNames = new Set(draft.groups.filter(g => selected.has(g.key)).map(g => g.name))
  const untouched = new Set(draft.groups.filter(g => !selectedNames.has(g.name)).map(g => g.name))
  const rows = draft.contacts.map(c => {
    const prev = old.get(c.key), groups = after.get(c.key) || [], previousGroups = before.get(c.key) || []
    const current = c.userId ? byId.get(c.userId) : undefined
    const choices = [...new Map(groups.filter(g => selected.has(g.key)).map(g => [g.name, g])).values()]
    const eligible = !c.missing && !c.excluded && (current?.active || c.account)
    const preferred = choices.find(g => g.name === current?.department) ?? choices.find(g => g.name.endsWith('부')) ?? choices[0]
    if (eligible && !c.keepDepartment && c.departmentKey === undefined && preferred && preferred.name !== current?.department) {
      c = { ...c, departmentKey: preferred.key }
    }
    const primary = groups.find(g => g.key === c.departmentKey)?.name ?? current?.department
    const priorSecondary = current?.secondary ?? []
    const syncing = selected.size > 0 && !c.keepDepartment
    const retained = priorSecondary.filter(name => !syncing || untouched.has(name) || !current?.importedSecondary?.includes(name))
    const additional = eligible && syncing ? choices.map(g => g.name) : []
    const secondary = [...new Set([...retained, ...additional])].filter(name => name !== primary)
    const secondaryChanged = secondary.length !== priorSecondary.length || secondary.some(name => !priorSecondary.includes(name))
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
    const changed = Boolean(change || secondaryChanged || c.account || c.departmentKey !== undefined || prev?.userId !== c.userId || prev?.excluded !== c.excluded)
    return { c, current, prev, groups, previousGroups, status, change, changed, candidate, secondary, secondaryChanged }
  })
  return { rows, taken, byId }
}

export function rosterPayload(draft: CoolRoster) {
  return {
    source: draft.source, revision: draft.revision, usersVersion: draft.usersVersion,
    groups: draft.groups,
    departmentGroups: draft.departmentGroups,
    syncSecondary: !!draft.departmentGroups?.length && draft.supportsSecondaryImport === true,
    keepDepartments: draft.contacts.filter(c => c.keepDepartment).map(c => c.key),
    contacts: draft.contacts.map(({key, name, displayName, missing, excluded, userId}) => ({key, name, displayName, missing, excluded, userId})),
    accounts: draft.contacts.flatMap(c => c.account ? [{ key: c.key, ...c.account }] : []),
    departments: draft.contacts.flatMap(c => c.departmentKey === undefined ? [] : [{ key: c.key, groupKey: c.departmentKey }])
  }
}

// Older servers support secondary roles through the organization editor only.
// They have no source tracking, so keep all previous assignments.
export function withOrganization(roster: CoolRoster, org: OrganizationRoster): CoolRoster {
  const byId = new Map<string,string[]>()
  for (const unit of org.units) for (const id of unit.secondaryIds ?? []) {
    byId.set(id, [...(byId.get(id) ?? []),unit.name])
  }
  return { ...roster, schoolGroupNames: org.units.filter(u => u.kind === 'group').map(u => u.name),
    users:roster.users.map(u => ({...u,secondary:byId.get(u.id)})) }
}

export function legacyAssignments(org: OrganizationRoster, saved: CoolRoster, draft: CoolRoster) {
  const selected = new Set(draft.departmentGroups)
  const keep = new Set(draft.contacts.filter(c => c.keepDepartment).map(c => c.key))
  const ids = new Map(saved.contacts.map(c => [c.key,c.userId]))
  const users = new Map(org.users.filter(u => u.active).map(u => [u.id,u]))
  const units = new Map(org.units.map(u => [u.name,u]))
  for (const group of saved.groups) {
    if (!selected.has(group.key)) continue
    const unit = units.get(group.name) ?? {kind:'department',name:group.name,userIds:[]}
    if (unit.kind !== 'department') throw new Error(group.name + ' 이름이 학교 그룹과 중복됩니다.')
    const secondary = new Set(unit.secondaryIds)
    for (const key of group.memberKeys) {
      const id = ids.get(key)
      if (id && !keep.has(key) && users.has(id) && users.get(id)?.department !== group.name) secondary.add(id)
    }
    units.set(group.name,{...unit,secondaryIds:[...secondary]})
  }
  return {version:org.version,units:[...units.values()]}
}
