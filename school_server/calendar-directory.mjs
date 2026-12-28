import { randomUUID, randomBytes } from 'node:crypto'
import { publishedGroups } from './cool-directory.mjs'
import { secondaryDepartments } from './organization.mjs'

export function installCalendarDirectory(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_directory (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, name TEXT NOT NULL, members TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS calendar_access (
    id TEXT PRIMARY KEY, default_role TEXT NOT NULL, roles TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS calendar_mutes (
    group_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(group_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS calendar_pending (
    user_id TEXT NOT NULL, field TEXT NOT NULL, PRIMARY KEY(user_id,field)
  )`)
}

export function pruneCalendarAccess(db,id,members) {
  const retained = new Set(members)
  const access = db.prepare('SELECT roles FROM calendar_access WHERE id=?').get(id)
  if (access) {
    const roles = Object.fromEntries(Object.entries(JSON.parse(access.roles)).filter(([uid])=>retained.has(uid)))
    db.prepare('UPDATE calendar_access SET roles=? WHERE id=?').run(JSON.stringify(roles),id)
  }
  const allowed = JSON.stringify(members)
  db.prepare('DELETE FROM calendar_alerts WHERE group_id=? AND recipient NOT IN (SELECT value FROM json_each(?))').run(id,allowed)
  db.prepare('DELETE FROM calendar_mutes WHERE group_id=? AND user_id NOT IN (SELECT value FROM json_each(?))').run(id,allowed)
}

// Preserve event IDs, versions, authors and import references. The destination
// roster and its write policy apply to the moved events.
function mergeIntoDepartment(db, from, into, members) {
  db.prepare("UPDATE school_events SET kind='department',details=json_set(details,'$.groupId',?) WHERE json_extract(details,'$.groupId')=?").run(into,from)
  db.prepare("UPDATE calendar_alerts SET group_id=?,payload=json_set(payload,'$.groupId',?,'$.kind','department') WHERE group_id=?").run(into,into,from)
  db.prepare('INSERT OR IGNORE INTO calendar_mutes SELECT ?,user_id FROM calendar_mutes WHERE group_id=?').run(into,from)
  db.prepare('DELETE FROM calendar_mutes WHERE group_id=?').run(from)
  db.prepare('DELETE FROM calendar_access WHERE id=?').run(from)
  db.prepare('DELETE FROM calendar_directory WHERE id=?').run(from)
  pruneCalendarAccess(db,into,members)
}

function retireGradeCalendars(db, grades, users) {
  db.exec("DELETE FROM calendar_pending WHERE field='grade'")
  if (!grades.length) return false
  const destinations=db.prepare(`SELECT * FROM calendar_directory
    WHERE source IN ('department','cool','group') AND json_array_length(members)>0
    ORDER BY CASE source WHEN 'department' THEN 1 WHEN 'cool' THEN 2 ELSE 3 END`).all()
  const current=new Map(users.map(u=>[u.id,u.grade+'학년']))
  let changed=false
  for (const row of grades) {
    const name=row.name+'담임'
    const matches=destinations.filter(d=>d.name.replace(/\s/g,'')===name)
    const best=matches.filter(d=>d.source===matches[0].source)
    const target=best.find(d=>d.name===name) ?? (best.length===1 ? best[0] : null)
    if (target) {
      mergeIntoDepartment(db,row.id,target.id,JSON.parse(target.members))
    } else if (db.prepare("SELECT 1 FROM school_events WHERE json_extract(details,'$.groupId')=?").get(row.id)) {
      // Retry on the next directory sync without granting any new access.
      const members=JSON.parse(row.members).filter(id=>current.get(id)===row.name)
      if (JSON.stringify(members)===row.members) continue
      pruneCalendarAccess(db,row.id,members)
      db.prepare('UPDATE calendar_directory SET members=? WHERE id=?').run(JSON.stringify(members),row.id)
    } else {
      pruneCalendarAccess(db,row.id,[])
      db.prepare('DELETE FROM calendar_access WHERE id=?').run(row.id)
      db.prepare('DELETE FROM calendar_directory WHERE id=?').run(row.id)
    }
    changed=true
  }
  return changed
}

// Run inside the same transaction as the roster change. Keep manually shared
// calendars separate, even when a department happens to have the same name.
export function syncCalendarDirectory(db, units) {
  const users = db.prepare(`SELECT u.id,u.department,p.grade FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id
    WHERE u.active=1 ORDER BY u.id`).all()
  const active = new Set(users.map(u=>u.id))
  const pending = new Set(db.prepare('SELECT * FROM calendar_pending').all().map(r=>r.user_id+r.field))
  const targets = new Map()
  function add(source,name,ids) {
    if (!name) return
    const key = source+':'+name
    const target = targets.get(key) ?? {source,name,members:new Set()}
    for (const id of ids) if (active.has(id)) target.members.add(id)
    targets.set(key,target)
  }
  const saved = db.prepare('SELECT * FROM school_organization WHERE id=1').get()
  // A primary transfer can also come from an account edit or directory import.
  // Never retain a second grant after promotion to the primary department.
  db.prepare(`DELETE FROM department_secondary WHERE EXISTS (
    SELECT 1 FROM users u WHERE u.id=department_secondary.user_id AND u.department=department_secondary.department
    AND NOT EXISTS (SELECT 1 FROM calendar_pending p WHERE p.user_id=u.id AND p.field='department')
  )`).run()
  for (const name of JSON.parse(saved?.departments ?? '[]')) add('department',name,[])
  for (const u of users) {
    if (!pending.has(u.id+'department')) add('department',u.department,[u.id])
  }
  for (const group of JSON.parse(saved?.groups_json ?? '[]')) add('group',group.name,group.userIds)
  for (const [name,ids] of secondaryDepartments(db)) add('department',name,ids)
  for (const group of publishedGroups(db)) add('cool',group.name,group.userIds)
  const previous = db.prepare("SELECT * FROM calendar_directory WHERE source<>'archive'").all()
  const renamed = new Map()
  for (const u of units ?? []) {
    if (u.previousName && u.name!==u.previousName) renamed.set(u.kind+':'+u.previousName,u.name.trim())
  }
  let changed = false
  const write = db.prepare('INSERT OR REPLACE INTO calendar_directory VALUES(?,?,?,?)')
  const departments = new Map()
  const cool = new Map()
  for (const row of previous) {
    if (row.source==='department') departments.set(renamed.get('department:'+row.name) ?? row.name,row.id)
    if (row.source==='cool') cool.set(row.name,row)
  }
  const merged = new Set()
  for (const [key,group] of targets) {
    if (group.source!=='cool') continue
    const members = targets.get('department:'+group.name)?.members
    if (!members || members.size!==group.members.size || ![...members].every(id=>group.members.has(id))) continue
    const prior = cool.get(group.name)
    const destination = departments.get(group.name)
    if (prior && destination) {
      // Explicitly different permission policies must stay independently enforceable.
      const policy = db.prepare('SELECT default_role,roles FROM calendar_access WHERE id=?')
      const standard = {default_role:'writer',roles:'{}'}
      if (JSON.stringify(policy.get(prior.id) ?? standard)!==JSON.stringify(policy.get(destination) ?? standard)) continue
      mergeIntoDepartment(db,prior.id,destination,[...members])
      merged.add(prior.id)
      changed = true
    } else if (prior) {
      // The department is new. Reuse the existing calendar and all its references.
      const ids = [...members].sort()
      pruneCalendarAccess(db,prior.id,ids)
      write.run(prior.id,'department',group.name,JSON.stringify(ids))
      merged.add(prior.id)
      targets.delete('department:'+group.name)
      changed = true
    }
    targets.delete(key)
  }
  // Match explicit renames first so a new unit can reuse the old name safely.
  previous.sort((a,b)=>Number(renamed.has(b.source+':'+b.name))-Number(renamed.has(a.source+':'+a.name)))
  for (const row of previous) {
    if (merged.has(row.id) || row.source==='grade') continue
    const name = renamed.get(row.source+':'+row.name) ?? row.name
    const key = row.source+':'+name
    const target = targets.get(key)
    targets.delete(key)
    const members = [...(target?.members ?? [])].sort()
    const source = target ? row.source : 'archive'
    if (row.name===name && source===row.source && row.members===JSON.stringify(members)) continue
    changed = true
    pruneCalendarAccess(db,row.id,members)
    if (source==='archive' && !db.prepare("SELECT 1 FROM school_events WHERE json_extract(details,'$.groupId')=?").get(row.id)) {
      db.prepare('DELETE FROM calendar_directory WHERE id=?').run(row.id)
      db.prepare('DELETE FROM calendar_access WHERE id=?').run(row.id)
      db.prepare('DELETE FROM calendar_mutes WHERE group_id=?').run(row.id)
    } else write.run(row.id,source,name,JSON.stringify(members))
  }
  for (const {source,name,members} of targets.values()) {
    if (!members.size && source!=='department') continue
    write.run(randomUUID(),source,name,JSON.stringify([...members].sort()))
    changed = true
  }
  if (retireGradeCalendars(db,previous.filter(row=>row.source==='grade'),users)) changed=true
  if (changed) db.prepare('UPDATE calendar_settings SET revision=?').run(randomBytes(32).toString('hex'))
}

export function calendarGroups(db,user,management = true) {
  const rows = db.prepare(`SELECT g.*,a.default_role AS defaultRole,a.roles,m.user_id AS muted,o.user_id AS ownerId FROM (
    SELECT id,kind,name,members,NULL AS source FROM calendar_groups UNION ALL
    SELECT id,CASE WHEN source='grade' THEN 'grade' ELSE 'department' END,name,members,source FROM calendar_directory
  ) g LEFT JOIN calendar_access a ON a.id=g.id
    LEFT JOIN calendar_owners o ON o.group_id=g.id
    LEFT JOIN calendar_mutes m ON m.group_id=g.id AND m.user_id=? ORDER BY kind,name`).all(user.id)
  const groups = []
  const pending = db.prepare('SELECT recipient,role FROM calendar_invites WHERE group_id=?')
  for (const row of rows) {
    const members = JSON.parse(row.members)
    const admin = user.role==='admin'
    if (!(admin && management) && !members.includes(user.id)) continue
    const roles = JSON.parse(row.roles ?? '{}')
    const defaultRole = row.defaultRole ?? 'writer'
    const manage = admin || row.ownerId===user.id
    const role = manage ? 'manager' : roles[user.id] ?? defaultRole
    const invitedIds = []
    if (manage && row.ownerId) for (const invite of pending.all(row.id)) {
      invitedIds.push(invite.recipient)
      if (invite.role) roles[invite.recipient] = invite.role
    }
    groups.push({id:row.id,kind:row.kind,name:row.name,members,source:row.source,role,muted:!!row.muted,
      ownerId:row.ownerId, canDelete:manage && !row.source, ...(manage ? {defaultRole,roles,invitedIds} : {})})
  }
  return groups
}
