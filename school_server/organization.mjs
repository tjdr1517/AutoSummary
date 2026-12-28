import { createHash } from 'node:crypto'
import { publishedGroups } from './cool-directory.mjs'

export function installOrganization(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS school_organization (
    id INTEGER PRIMARY KEY CHECK (id=1), departments TEXT NOT NULL, groups_json TEXT NOT NULL,
    revision INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS department_secondary (
    department TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (department,user_id)
  );
  CREATE TABLE IF NOT EXISTS cool_secondary (
    department TEXT NOT NULL, user_id TEXT NOT NULL,
    PRIMARY KEY (department,user_id),
    FOREIGN KEY (department,user_id) REFERENCES department_secondary(department,user_id) ON DELETE CASCADE
  )`)
}

export function secondaryDepartments(db) {
  const result = new Map()
  for (const {department,user_id} of db.prepare('SELECT * FROM department_secondary ORDER BY department,user_id').all()) {
    if (!result.has(department)) result.set(department, [])
    result.get(department).push(user_id)
  }
  return result
}

function savedUnits(db) {
  const row = db.prepare('SELECT * FROM school_organization WHERE id=1').get()
  return { departments: JSON.parse(row?.departments ?? '[]'), groups: JSON.parse(row?.groups_json ?? '[]'), revision: row?.revision ?? 0 }
}

export function registerCoolDepartments(db, groups, keys, previousCount, requireThat) {
  requireThat(Array.isArray(keys) && keys.length <= groups.length, '가져올 부서를 확인해 주세요.')
  if (!keys.length) return
  const saved = savedUnits(db)
  const byKey = new Map(groups.map(g => [g.key, g.name]))
  const reserved = new Set(saved.groups.map(g => g.name))
  const names = new Set(saved.departments)
  for (const key of keys) {
    const name = byKey.get(key)
    requireThat(name && name.length <= 60, '가져올 부서 이름을 확인해 주세요.')
    requireThat(!reserved.has(name), '‘' + name + '’은 학교 그룹으로 사용 중입니다.')
    names.add(name)
  }
  const existing = new Set(db.prepare("SELECT DISTINCT department FROM users WHERE department<>''").all().map(u => u.department))
  for (const name of names) existing.add(name)
  requireThat(existing.size + saved.groups.length <= Math.max(500, previousCount), '부서와 그룹 수를 확인해 주세요.')
  if (names.size === saved.departments.length) return
  db.prepare(`INSERT INTO school_organization VALUES (1,?,'[]',1)
    ON CONFLICT(id) DO UPDATE SET departments=excluded.departments,revision=revision+1`).run(JSON.stringify([...names]))
}

// Keep the original source of truth for primary departments, including profile and Excel edits.
export function organizationRoster(db) {
  const saved = savedUnits(db)
  const users = db.prepare('SELECT id, name, username, active, department FROM users ORDER BY id').all()
    .map(user => ({ ...user, active: Boolean(user.active) }))
  const departments = new Map(saved.departments.map(name => [name, []]))
  for (const user of users) {
    if (!user.department) continue
    if (!departments.has(user.department)) departments.set(user.department, [])
    departments.get(user.department).push(user.id)
  }
  const secondary = secondaryDepartments(db)
  const units = [...departments].map(([name, userIds]) => ({
    kind: 'department', name, userIds, ...(secondary.has(name) && { secondaryIds: secondary.get(name) })
  })).concat(saved.groups)
  const linkedNames = [...new Set(publishedGroups(db).map(g => g.name))]
  const version = createHash('sha256').update(JSON.stringify([saved.revision, units, users, linkedNames])).digest('hex')
  return { version, users, units, linkedNames, supportsSecondary: true }
}

export function organizationGroups(db, users) {
  const active = new Set(), departments = new Map()
  for (const user of users) {
    if (!user.active) continue
    active.add(user.id)
    if (!user.department) continue
    if (!departments.has(user.department)) departments.set(user.department, new Set())
    departments.get(user.department).add(user.id)
  }
  const groups = [], names = new Set(departments.keys()), coolOrder = []
  // Include the full department when the primary roster has extra members.
  for (const [name,ids] of secondaryDepartments(db)) {
    const userIds = ids.filter(id => active.has(id))
    if (!userIds.length) continue
    names.add(name)
    groups.push({name,userIds:[...new Set([...(departments.get(name) ?? []),...userIds])]})
  }
  // The directory and note composer both key recipient lists by display name.
  function add(name, userIds, source) {
    let label = name, n = 2
    if (names.has(label)) label = name + ' (' + source + ')'
    while (names.has(label)) label = name + ' (' + source + ' ' + n++ + ')'
    names.add(label)
    groups.push({ name: label, userIds })
    return label
  }
  const importedLabels = new Set()
  for (const group of publishedGroups(db)) {
    const members = departments.get(group.name)
    const combined = groups.find(g=>g.name===group.name)
    // Keep the original labels and order for the directory while recipient lists
    // retain unique names when a school department has different members.
    let label = group.name
    if (importedLabels.has(label)) {
      label = add(group.name, group.userIds, '쿨메신저')
    } else if (combined && combined.userIds.length === group.userIds.length && group.userIds.every(id=>combined.userIds.includes(id))) {
      combined.userIds = group.userIds
    } else if (!combined && members && members.size === group.userIds.length && group.userIds.every(id => members.has(id))) {
      groups.push(group)
    } else label = add(group.name, group.userIds, '쿨메신저')
    importedLabels.add(label)
    coolOrder.push({ name: group.name, label })
  }
  for (const group of savedUnits(db).groups) {
    const userIds = group.userIds.filter(id => active.has(id))
    if (userIds.length) add(group.name, userIds, '학교 그룹')
  }
  return { groups, ...(coolOrder.length && { coolOrder }) }
}

export function saveOrganization(db, input, { requireThat, text }) {
  const current = organizationRoster(db)
  requireThat(input?.version === current.version, '교직원 명단이나 조직도가 변경되었습니다. 새로고침한 뒤 다시 수정해 주세요.', 409)
  requireThat(Array.isArray(input.units) && input.units.length <= Math.max(500, current.units.length), '부서와 그룹 수를 확인해 주세요.')
  const users = new Set(current.users.map(u => u.id))
  const names = new Set(), departments = [], groups = [], assignments = new Map()
  const priorSecondary = secondaryDepartments(db)
  const secondary = []
  for (const unit of input.units) {
    const primary = unit?.kind === 'department'
    requireThat(primary || unit?.kind === 'group', '부서 또는 그룹을 선택해 주세요.')
    const name = text(unit.name, '이름', 60)
    requireThat(!names.has(name), '부서 또는 그룹 이름이 중복됩니다.')
    names.add(name)
    requireThat(Array.isArray(unit.userIds) && unit.userIds.length <= users.size &&
      new Set(unit.userIds).size === unit.userIds.length && unit.userIds.every(id => users.has(id)), '구성원 명단을 확인해 주세요.')
    if (primary) {
      departments.push(name)
      // Older clients only submit the primary roster. Preserve existing secondary assignments.
      const ids = unit.secondaryIds === undefined ? priorSecondary.get(unit.previousName || name) ?? [] : unit.secondaryIds
      requireThat(Array.isArray(ids) && ids.length <= users.size && new Set(ids).size === ids.length &&
        ids.every(id => users.has(id)), '겸임 명단을 확인해 주세요.')
      const regular = new Set(unit.userIds)
      for (const id of ids) if (!regular.has(id)) secondary.push([name,id])
      for (const id of unit.userIds) {
        requireThat(!assignments.has(id), '교직원 한 명에게는 소속 부서를 하나만 지정할 수 있습니다.')
        assignments.set(id, name)
      }
    } else {
      requireThat(!current.linkedNames.includes(name) || current.units.some(u => u.kind === 'group' && u.name === name), '쿨메신저 연동 그룹과 다른 이름을 사용해 주세요.')
      groups.push({ kind: 'group', name, userIds: unit.userIds })
    }
  }
  // Keep the source of unchanged assignments when editing unrelated units.
  const retained = new Set(secondary.map(pair => JSON.stringify(pair)))
  const removeSecondary = db.prepare('DELETE FROM department_secondary WHERE department=? AND user_id=?')
  for (const [name,ids] of priorSecondary) for (const id of ids) {
    if (!retained.has(JSON.stringify([name,id]))) removeSecondary.run(name,id)
  }
  const assignSecondary = db.prepare('INSERT OR IGNORE INTO department_secondary VALUES (?,?)')
  for (const [name,id] of secondary) assignSecondary.run(name,id)
  const move = db.prepare('UPDATE users SET department=? WHERE id=?')
  const bump = db.prepare(`INSERT INTO user_profiles(user_id) VALUES (?) ON CONFLICT(user_id) DO UPDATE SET version=version+1`)
  for (const user of current.users) {
    const department = assignments.get(user.id) || ''
    if (user.department === department) continue
    db.prepare("DELETE FROM calendar_pending WHERE user_id=? AND field='department'").run(user.id)
    move.run(department, user.id)
    bump.run(user.id)
  }
  db.prepare(`INSERT INTO school_organization VALUES (1,?,?,1)
    ON CONFLICT(id) DO UPDATE SET departments=excluded.departments,groups_json=excluded.groups_json,revision=revision+1`)
    .run(JSON.stringify(departments), JSON.stringify(groups))
  return organizationRoster(db)
}
