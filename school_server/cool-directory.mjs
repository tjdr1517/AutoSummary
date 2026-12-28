import { createHash, randomUUID } from 'node:crypto'
import { announcementChannelId } from './announcements.mjs'

export function installCoolDirectory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS cool_directory (
    id INTEGER PRIMARY KEY CHECK(id=1), source TEXT NOT NULL, groups_json TEXT NOT NULL,
    revision INTEGER NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cool_members (
    member_key INTEGER PRIMARY KEY, name TEXT NOT NULL, display_name TEXT NOT NULL,
    user_id TEXT UNIQUE REFERENCES users(id), excluded INTEGER NOT NULL, missing INTEGER NOT NULL
  );`)
}

// The normal school snapshot only receives published names and active school IDs.
export function publishedGroups(db) {
  const row = db.prepare('SELECT groups_json FROM cool_directory WHERE id=1').get()
  if (!row) return []
  const links = new Map(db.prepare(`SELECT c.member_key, c.user_id FROM cool_members c
    JOIN users u ON u.id=c.user_id WHERE c.missing=0 AND c.excluded=0 AND u.active=1`).all().map(r => [r.member_key, r.user_id]))
  return JSON.parse(row.groups_json).filter(g => g.published)
    .map(g => ({ name: g.name, userIds: g.memberKeys.map(k => links.get(k)).filter(Boolean) }))
    .filter(g => g.userIds.length)
}

export function coolDirectory(db) {
  const meta = db.prepare('SELECT * FROM cool_directory WHERE id=1').get()
  const secondary = new Map()
  for (const row of db.prepare(`SELECT d.user_id,d.department,c.user_id IS NOT NULL AS imported
    FROM department_secondary d LEFT JOIN cool_secondary c USING(department,user_id) ORDER BY d.department`).all()) {
    if (!secondary.has(row.user_id)) secondary.set(row.user_id, { secondary:[], importedSecondary:[] })
    const entry = secondary.get(row.user_id)
    entry.secondary.push(row.department)
    if (row.imported) entry.importedSecondary.push(row.department)
  }
  const users = db.prepare('SELECT id,username,name,department,active FROM users ORDER BY id').all()
    .map(u => ({ ...u, ...secondary.get(u.id), active: Boolean(u.active) }))
  return {
    revision: meta?.revision ?? 0, source: meta?.source ?? '', updatedAt: meta?.updated_at ?? '',
    supportsDepartmentImport: true,
    supportsSecondaryImport: true,
    schoolGroupNames: JSON.parse(db.prepare('SELECT groups_json FROM school_organization WHERE id=1').get()?.groups_json ?? '[]').map(g => g.name),
    users, usersVersion: createHash('sha256').update(JSON.stringify(users)).digest('hex'),
    groups: JSON.parse(meta?.groups_json ?? '[]'),
    contacts: db.prepare('SELECT member_key AS key,name,display_name AS displayName,user_id AS userId,excluded,missing FROM cool_members ORDER BY member_key').all()
      .map(c => ({ ...c, excluded: Boolean(c.excluded), missing: Boolean(c.missing) }))
  }
}

// Hash temporary passwords before taking the write lock. Never store the request as JSON.
export async function prepareAccounts(input, { requireThat, accountUsername, passwordHash }) {
  const accounts = new Map(), names = new Set()
  requireThat(Array.isArray(input?.accounts) && input.accounts.length <= 200, '신규 계정은 한 번에 최대 200명까지 등록할 수 있습니다.')
  for (const row of input.accounts) {
    requireThat(Number.isSafeInteger(row?.key) && !accounts.has(row.key), '신규 등록 대상을 확인해 주세요.')
    const username = accountUsername(row.username)
    requireThat(!names.has(username), '신규 계정 아이디가 중복되었습니다.')
    names.add(username)
    accounts.set(row.key, { id: randomUUID(), username, encoded: await passwordHash(row.password) })
  }
  return accounts
}

export function saveCoolDirectory(db, input, accounts, { requireThat, text, now }) {
  const old = coolDirectory(db)
  requireThat(input.revision === old.revision && input.usersVersion === old.usersVersion, '교직원 명단이나 연결 정보가 변경되었습니다. 새로고침 후 다시 시도해 주세요.', 409)
  const source = text(input.source, '쿨메신저 서버', 255).toLowerCase()
  requireThat(!old.source || source === old.source, '기존 조직도와 다른 쿨메신저 서버입니다. 연결 주소를 확인해 주세요.', 409)
  const validKey = k => Number.isInteger(k) && k >= 0 && k <= 0xffffffff
  requireThat(Array.isArray(input.contacts) && input.contacts.length <= 10000 &&
    Array.isArray(input.groups) && input.groups.length <= 5000, '조직도 형식을 확인해 주세요.')
  const prior = new Map(old.contacts.map(c => [c.key, c]))
  const users = new Map(old.users.map(u => [u.id, u]))
  const used = new Set(), contacts = new Map(), groups = new Map()
  for (const c of input.contacts) {
    requireThat(validKey(c?.key) && !contacts.has(c.key), '중복되거나 잘못된 쿨메신저 구성원 번호입니다.')
    const prev = prior.get(c.key)
    const name = text(c.name, '구성원 이름', 150)
    const displayName = text(c.displayName, '표시 이름', 255, true)
    requireThat(typeof c.missing === 'boolean' && typeof c.excluded === 'boolean', '연동 상태를 확인해 주세요.')
    if (c.missing) requireThat(prev && prev.name === name && prev.displayName === displayName && (!c.userId || c.userId === prev.userId), '이전 명단의 연결을 확인해 주세요.')
    const account = accounts.get(c.key)
    if (account) {
      requireThat(!c.missing && !c.userId && !c.excluded && name.length <= 60, '신규 계정 대상이 올바르지 않습니다.')
      requireThat(!db.prepare('SELECT 1 FROM users WHERE username=?').get(account.username), account.username + ' 아이디는 이미 사용 중입니다.', 409)
    }
    const userId = account ? account.id : c.userId
    if (userId !== null) {
      requireThat(!c.excluded && (account || users.get(userId)?.active || (users.has(userId) && prev?.userId === userId)), '연결할 수 없는 교직원입니다.')
      requireThat(!used.has(userId), '한 교직원을 두 번 연결할 수 없습니다.')
      used.add(userId)
    }
    contacts.set(c.key, { key: c.key, name, displayName, userId, excluded: c.excluded, missing: c.missing })
  }
  requireThat([...contacts.values()].some(c => !c.missing), '빈 명단은 저장할 수 없습니다.')
  requireThat([...prior.keys(), ...accounts.keys()].every(k => contacts.has(k)), '누락된 구성원이 있습니다. 이전 명단도 함께 확인해 주세요.')
  for (const g of input.groups) {
    requireThat(validKey(g?.key) && !groups.has(g.key) && Array.isArray(g.memberKeys) &&
      new Set(g.memberKeys).size === g.memberKeys.length && g.memberKeys.every(k => contacts.has(k) && !contacts.get(k).missing), '그룹 번호 또는 구성원 목록을 확인해 주세요.')
    groups.set(g.key, { key: g.key, name: text(g.name, '그룹명', 150), memberKeys: g.memberKeys, ...(g.published === true ? { published: true } : {}) })
  }
  const departments = new Map()
  requireThat(Array.isArray(input.departments), '부서 변경 목록을 확인해 주세요.')
  for (const item of input.departments) {
    const group = groups.get(item?.groupKey)
    const c = contacts.get(item?.key)
    requireThat(group?.memberKeys.includes(item.key) && c?.userId && !departments.has(c.key) &&
      (accounts.has(c.key) || users.get(c.userId)?.active), '소속 그룹과 연결 계정을 확인해 주세요.')
    departments.set(c.key, text(group.name, '부서명', 60))
  }
  for (const [key, a] of accounts) {
    db.prepare("INSERT INTO users VALUES (?,?,?,?,'member',1,1,?)").run(a.id, a.username, contacts.get(key).name, departments.get(key) || '', a.encoded)
    db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)').run(announcementChannelId, a.id)
  }
  for (const [key, department] of departments) {
    db.prepare("DELETE FROM calendar_pending WHERE user_id=? AND field='department'").run(contacts.get(key).userId)
    if (!accounts.has(key)) db.prepare('UPDATE users SET department=? WHERE id=?').run(department, contacts.get(key).userId)
    db.prepare('DELETE FROM department_secondary WHERE department=? AND user_id=?').run(department,contacts.get(key).userId)
  }
  if (input.syncSecondary === true) {
    requireThat(Array.isArray(input.departmentGroups) && Array.isArray(input.keepDepartments) &&
      input.keepDepartments.every(key => contacts.has(key)), '겸임 부서 선택을 확인해 주세요.')
    const keep = new Set(input.keepDepartments)
    const selected = new Set(input.departmentGroups)
    const selectedNames = new Set([...selected].map(key => groups.get(key)?.name))
    const untouched = [...groups.values()].map(g => g.name).filter(name => !selectedNames.has(name))
    // Reconcile only imported links, preserving manual roles and unchecked groups.
    db.prepare(`DELETE FROM department_secondary WHERE (department,user_id) IN
      (SELECT department,user_id FROM cool_secondary WHERE user_id NOT IN (SELECT value FROM json_each(?))
        AND department NOT IN (SELECT value FROM json_each(?)))`)
      .run(JSON.stringify([...keep].map(key => contacts.get(key).userId).filter(Boolean)),JSON.stringify(untouched))
    const add = db.prepare('INSERT OR IGNORE INTO department_secondary VALUES (?,?)')
    const mark = db.prepare('INSERT INTO cool_secondary VALUES (?,?)')
    for (const group of groups.values()) {
      if (!selected.has(group.key)) continue
      for (const key of group.memberKeys) {
        const {userId} = contacts.get(key)
        if (keep.has(key) || !userId || !(accounts.has(key) || users.get(userId)?.active)) continue
        const primary = departments.get(key) ?? users.get(userId)?.department
        if (primary && primary !== group.name && add.run(group.name,userId).changes) mark.run(group.name,userId)
      }
    }
  }
  db.prepare('INSERT OR REPLACE INTO cool_directory VALUES (1,?,?,?,?)').run(source, JSON.stringify([...groups.values()]), old.revision + 1, now())
  db.exec('DELETE FROM cool_members')
  const insert = db.prepare('INSERT INTO cool_members VALUES (?,?,?,?,?,?)')
  for (const c of contacts.values()) insert.run(c.key, c.name, c.displayName, c.userId, Number(c.excluded), Number(c.missing))
  return coolDirectory(db)
}
