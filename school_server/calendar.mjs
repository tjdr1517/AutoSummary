import { calendarGroups as groupsFor, installCalendarDirectory, pruneCalendarAccess } from './calendar-directory.mjs'
import { randomBytes, randomUUID } from 'node:crypto'

const revision = () => randomBytes(32).toString('hex')
export function installCalendar(db) {
  installCalendarDirectory(db)
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_groups (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, members TEXT NOT NULL, UNIQUE(kind,name)
  );
  CREATE TABLE IF NOT EXISTS calendar_owners (
    group_id TEXT PRIMARY KEY REFERENCES calendar_groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id)
  );
  CREATE TABLE IF NOT EXISTS calendar_invites (
    id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES calendar_groups(id) ON DELETE CASCADE,
    recipient TEXT NOT NULL REFERENCES users(id), inviter TEXT NOT NULL REFERENCES users(id),
    role TEXT, UNIQUE(group_id,recipient)
  );
  CREATE TABLE IF NOT EXISTS calendar_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL REFERENCES users(id),
    event_id TEXT NOT NULL, group_id TEXT, payload TEXT NOT NULL, UNIQUE(recipient,event_id)
  );
  CREATE TABLE IF NOT EXISTS school_events (
    id TEXT PRIMARY KEY, author TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL,
    version INTEGER NOT NULL, details TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS calendar_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL, policies TEXT NOT NULL
  )`)
  db.prepare('INSERT OR IGNORE INTO calendar_settings VALUES(1,?,?)')
    .run(revision(), JSON.stringify({official: [], staff: 'all'}))
}

export function calendarSnapshot(db, since, user, announcements, management = false) {
  const {revision, policies} = db.prepare('SELECT * FROM calendar_settings').get()
  const groups = groupsFor(db,user,management)
  const ids = new Set(groups.map(group => group.id))
  const visible = item => (!item.groupId || ids.has(item.groupId))
    && (!item.announcementId || announcements.canReadMessage(item.announcementId,user))
  const calendarAlerts = db.prepare('SELECT id,payload FROM calendar_alerts WHERE recipient=? ORDER BY id DESC LIMIT 100')
    .all(user.id).map(row => ({id:row.id,...JSON.parse(row.payload)})).filter(visible)
  if (since === revision) return {calendarUnchanged:true, calendarAlerts}
  // Include provenance for existing imports as well as new ones, without sending batch labels or school codes.
  const sources = new Map(db.prepare('SELECT id,source FROM calendar_batches').all().map(row => [row.id,row.source]))
  const events = db.prepare('SELECT * FROM school_events').all()
    .map(({details,...metadata}) => ({...metadata,...JSON.parse(details)})).filter(visible)
  for (const event of events) {
    if (event.importBatch) event.importSource = sources.get(event.importBatch)
  }
  const invitations = db.prepare(`SELECT i.id,g.name,u.name AS inviter FROM calendar_invites i
    JOIN calendar_groups g ON g.id=i.group_id JOIN users u ON u.id=i.inviter WHERE i.recipient=?`).all(user.id)
  const {staffCanCreate=true,...permissions}=JSON.parse(policies)
  return {calendarAlerts, calendar: {revision, policies:permissions, events, groups, memberScope:!management, groupAccess:true,staffCanCreate,invitations}}
}

function saveGroup(db,input,check) {
  const {kind,groupId,members} = input
  const name = typeof input.name === 'string' && input.name.trim()
  check(['grade','department'].includes(kind) && name && name.length <= 60,'학년 또는 부서 이름을 확인하세요.')
  const active = db.prepare('SELECT 1 FROM users WHERE id=? AND active=1')
  check(Array.isArray(members) && members.every(id => typeof id === 'string' && active.get(id)), '구성원을 확인하세요.')
  const id = groupId ?? randomUUID()
  check(typeof id === 'string' && (groupId == null || db.prepare('SELECT 1 FROM calendar_groups WHERE id=? AND kind=?').get(id,kind)), '캘린더를 찾을 수 없습니다.',404)
  check(!db.prepare('SELECT 1 FROM calendar_groups WHERE kind=? AND name=? AND id<>?').get(kind,name,id),'이미 같은 이름의 캘린더가 있습니다.',409)
  db.prepare(`INSERT INTO calendar_groups VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    name=excluded.name,members=excluded.members`).run(id,kind,name,JSON.stringify([...new Set(members)]))
  pruneCalendarAccess(db,id,members)
  return id
}

function respondToInvite(db,user,input,check) {
  const invite = typeof input.inviteId==='string' && db.prepare(`SELECT i.*,g.members FROM calendar_invites i
    JOIN calendar_groups g ON i.group_id=g.id WHERE i.id=? AND i.recipient=?`).get(input.inviteId,user.id)
  check(invite,'이미 처리되었거나 취소된 초대입니다.',404)
  check(typeof input.accept==='boolean','초대에 대한 응답을 확인하세요.')
  if (input.accept) {
    const members = new Set(JSON.parse(invite.members))
    members.add(user.id)
    db.prepare('UPDATE calendar_groups SET members=? WHERE id=?').run(JSON.stringify([...members]),invite.group_id)
    if (invite.role) {
      const access = db.prepare('SELECT roles FROM calendar_access WHERE id=?').get(invite.group_id)
      db.prepare('UPDATE calendar_access SET roles=? WHERE id=?').run(
        JSON.stringify({...JSON.parse(access.roles),[user.id]:invite.role}),invite.group_id)
    }
  }
  db.prepare('DELETE FROM calendar_invites WHERE id=?').run(invite.id)
}

function transferGroup(db,user,input,group,check) {
  check(!group.source && (user.role==='admin' || group.ownerId===user.id),'캘린더 관리자만 양도할 수 있습니다.',403)
  const target = input.ownerId
  check(group.members.includes(target) && target!==group.ownerId &&
    db.prepare("SELECT 1 FROM users WHERE id=? AND active=1 AND role<>'admin'").get(target),
    '참여 중인 다른 교직원을 선택하세요.')
  db.prepare('INSERT OR REPLACE INTO calendar_owners VALUES(?,?)').run(group.id,target)
  // The former owner goes back to the default role. The new owner's old override is obsolete.
  const access = db.prepare('SELECT roles FROM calendar_access WHERE id=?').get(group.id)
  if (access) {
    const roles=JSON.parse(access.roles)
    delete roles[target]
    delete roles[group.ownerId]
    db.prepare('UPDATE calendar_access SET roles=? WHERE id=?').run(JSON.stringify(roles),group.id)
  }
}

function configureGroup(db,user,input,settings,policies,check) {
  const admin=user.role==='admin'
  const {kind,groupId}=input
  const current=typeof groupId==='string' && groupsFor(db,user).find(g=>g.id===groupId)
  const creating=input.action==='create-shared'
  if (creating) {
    check(!admin && policies.staffCanCreate!==false && kind==='department' && groupId==null,'공유 캘린더를 만들 권한이 없습니다.',403)
  } else check(admin || current?.ownerId===user.id,'캘린더 관리자만 구성원을 변경할 수 있습니다.',403)
  check(input.revision===settings.revision,'캘린더가 변경되었습니다. 다시 열어 주세요.',409)
  if (groupId!=null) check(current && current.kind===kind && current.source!=='archive','캘린더를 찾을 수 없습니다.',404)
  const linked=!!current?.source
  const ownerId=creating ? user.id : current?.ownerId
  const requested=linked ? current.members : input.members
  check(Array.isArray(requested),'구성원을 확인하세요.')
  const selected=new Set(requested)
  if (creating) selected.add(user.id)
  const pending=new Set()
  if (ownerId) {
    const active=db.prepare("SELECT 1 FROM users WHERE id=? AND active=1 AND role<>'admin'")
    const joined=new Set(current?.members ?? [user.id])
    if (active.get(ownerId)) check(selected.has(ownerId),'먼저 다른 참여자에게 관리 권한을 양도하세요.')
    for (const uid of selected) {
      check(typeof uid==='string' && active.get(uid),'사용 중인 교직원만 초대할 수 있습니다.')
      if (!joined.has(uid)) pending.add(uid)
    }
    const name=String(input.name).trim()
    check(current?.name===name || !db.prepare("SELECT 1 FROM calendar_directory WHERE name=? AND source<>'archive'").get(name),
      '조직도에서 사용 중인 이름입니다.',409)
  }
  const members=[...selected].filter(uid=>!pending.has(uid))
  const id=linked ? current.id : saveGroup(db,{...input,members},check)
  if (creating) db.prepare('INSERT INTO calendar_owners VALUES(?,?)').run(id,user.id)
  const {defaultRole='writer',roles={}}=input
  if (ownerId || input.defaultRole!==undefined || input.roles!==undefined) {
    check(['reader','writer'].includes(defaultRole) && roles && typeof roles==='object' && !Array.isArray(roles) &&
      Object.entries(roles).every(([uid,role])=>selected.has(uid) && ['reader','writer','manager'].includes(role)), '캘린더 권한을 확인하세요.')
    const overrides=Object.fromEntries(Object.entries(roles).filter(([uid])=>uid!==ownerId && !pending.has(uid)))
    db.prepare('INSERT OR REPLACE INTO calendar_access VALUES(?,?,?)').run(id,defaultRole,JSON.stringify(overrides))
  }
  if (ownerId) {
    const cancel=db.prepare('DELETE FROM calendar_invites WHERE group_id=? AND recipient=?')
    for (const uid of current?.invitedIds ?? []) if (!pending.has(uid)) cancel.run(id,uid)
    const invite=db.prepare(`INSERT INTO calendar_invites VALUES(?,?,?,?,?)
      ON CONFLICT(group_id,recipient) DO UPDATE SET role=excluded.role`)
    for (const uid of pending) invite.run(randomUUID(),id,uid,user.id,roles[uid] ?? null)
  }
  return id
}

function notifyCalendar(db,user,action,id,kind,before,after,announcements) {
  const item = after || before
  const group = item.groupId && groupsFor(db,user).find(g => g.id === item.groupId)
  const summary = event => event && [event.date,event.allDay ? '종일' : event.timeText,
    event.endDate && event.endDate !== event.date && (!event.allDay || Date.parse(event.endDate)-Date.parse(event.date)>86400000) ? '– '+(event.allDay ? new Date(Date.parse(event.endDate)-86400000).toISOString().slice(0,10) : event.endDate) : '',
    event.endTimeText].filter(Boolean).join(' ')
  const payload = JSON.stringify({eventId:id,kind,action,title:item.title,actor:user.name,createdAt:new Date().toISOString(),
    groupId:item.groupId,announcementId:item.announcementId,previous:summary(before),current:summary(after)})
  db.prepare('DELETE FROM calendar_alerts WHERE event_id=?').run(id)
  const add = db.prepare('INSERT INTO calendar_alerts(recipient,event_id,group_id,payload) VALUES(?,?,?,?)')
  const muted = new Set(group ? db.prepare('SELECT user_id FROM calendar_mutes WHERE group_id=?').all(group.id).map(row=>row.user_id) : [])
  for (const recipient of db.prepare('SELECT id,role FROM users WHERE active=1 AND id<>?').all(user.id)) {
    if (muted.has(recipient.id)) continue
    if (group && !group.members.includes(recipient.id)) continue
    if (item.announcementId && !announcements.canReadMessage(item.announcementId,recipient)) continue
    add.run(recipient.id,id,item.groupId || null,payload)
  }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(+date) && date.toISOString().startsWith(value)
}
const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)

export function changeCalendar(db, user, input, check, announcements, linkedNotice, importBatch) {
  if (input.action === 'read') {
    check(Number.isSafeInteger(input.alertId) && input.alertId > 0,'알림을 확인하세요.')
    db.prepare('DELETE FROM calendar_alerts WHERE recipient=? AND id=?').run(user.id,input.alertId)
    return {ok:true}
  }
  const settings = db.prepare('SELECT * FROM calendar_settings').get()
  const policies = JSON.parse(settings.policies)
  const admin = user.role === 'admin'
  const {action, kind} = input
  const scoped = kind === 'grade' || kind === 'department'
  if (action==='respond-invite') {
    respondToInvite(db,user,input,check)
    db.prepare('UPDATE calendar_settings SET revision=?').run(revision())
    return {ok:true}
  }
  check(scoped || kind === 'official' || kind === 'staff', '캘린더를 확인하세요.')
  let id = input.id
  if (action === 'transfer-group' || action === 'mute-group' || action === 'leave-group' || action === 'delete-group') {
    const group = scoped && groupsFor(db,user).find(g=>g.id===input.groupId && g.kind===kind)
    check(group && group.source!=='archive','접근할 수 없는 캘린더입니다.',403)
    id = group.id
    if (action === 'transfer-group') {
      check(input.revision===settings.revision,'캘린더가 변경되었습니다. 다시 열어 주세요.',409)
      transferGroup(db,user,input,group,check)
    } else if (action === 'mute-group') {
      check(typeof input.muted==='boolean','알림 설정을 확인하세요.')
      if (input.muted) {
        db.prepare('INSERT OR IGNORE INTO calendar_mutes VALUES(?,?)').run(id,user.id)
        db.prepare('DELETE FROM calendar_alerts WHERE group_id=? AND recipient=?').run(id,user.id)
      } else db.prepare('DELETE FROM calendar_mutes WHERE group_id=? AND user_id=?').run(id,user.id)
    } else {
      check(!group.source,'자동 연동 캘린더의 구성원은 조직도에서 관리합니다.',403)
      if (action === 'leave-group') {
        check(!admin && group.members.includes(user.id),'직접 참여한 교직원만 나갈 수 있습니다.',403)
        check(group.ownerId!==user.id,'먼저 다른 참여자에게 관리 권한을 양도하세요.',403)
        const members = group.members.filter(uid=>uid!==user.id)
        db.prepare('UPDATE calendar_groups SET members=? WHERE id=?').run(JSON.stringify(members),id)
        pruneCalendarAccess(db,id,members)
      } else {
        check(group.canDelete,'현재 캘린더 관리자와 학교 관리자만 삭제할 수 있습니다.',403)
        check(input.revision===settings.revision,'캘린더가 변경되었습니다. 다시 열어 주세요.',409)
        db.prepare("DELETE FROM school_events WHERE json_extract(details,'$.groupId')=?").run(id)
        db.prepare('DELETE FROM calendar_alerts WHERE group_id=?').run(id)
        db.prepare('DELETE FROM calendar_mutes WHERE group_id=?').run(id)
        db.prepare('DELETE FROM calendar_access WHERE id=?').run(id)
        db.prepare('DELETE FROM calendar_invites WHERE group_id=?').run(id)
        db.prepare('DELETE FROM calendar_owners WHERE group_id=?').run(id)
        db.prepare('DELETE FROM calendar_groups WHERE id=?').run(id)
      }
    }
  } else if (action === 'group' || action === 'create-shared') {
    id=configureGroup(db,user,input,settings,policies,check)
  } else if (action === 'policy') {
    check(!scoped,'학년·부서는 구성원 설정을 사용하세요.')
    check(admin, '관리자만 등록 권한을 변경할 수 있습니다.', 403)
    check(input.revision === settings.revision, '일정이나 권한이 변경되었습니다. 다시 열어 주세요.', 409)
    if (input.staffCanCreate!==undefined) {
      check(typeof input.staffCanCreate==='boolean','공유 캘린더 생성 설정을 확인하세요.')
      policies.staffCanCreate=input.staffCanCreate
    }
    const writers = input.writers
    const active = db.prepare('SELECT 1 FROM users WHERE id=? AND active=1')
    check(writers === 'all' || (Array.isArray(writers) && writers.every(uid => typeof uid === 'string' && active.get(uid))), '담당자를 확인하세요.')
    policies[kind] = writers === 'all' ? writers : [...new Set(writers)]
  } else {
    check(['create','update','delete'].includes(action), '일정 작업을 확인하세요.')
    const groupId = scoped ? input.groupId : undefined
    const group = scoped && groupsFor(db,user).find(g=>g.id===groupId && g.kind===kind)
    if (scoped) check(group && group.role!=='reader' && group.source!=='archive','이 캘린더에 등록할 권한이 없습니다.',403)
    else check(admin || policies[kind] === 'all' || policies[kind].includes(user.id), '등록 권한이 없습니다.', 403)
    let before, after
    if (action !== 'create') {
      const event = typeof id === 'string' && db.prepare('SELECT * FROM school_events WHERE id=?').get(id)
      check(event && event.kind === kind, '일정을 찾을 수 없습니다.', 404)
      before = JSON.parse(event.details)
      check(before.groupId === groupId && (!before.announcementId || announcements.canReadMessage(before.announcementId,user)), '일정을 찾을 수 없습니다.',404)
      check(admin || group?.role==='manager' || event.author === user.id, '작성자 또는 관리자만 변경할 수 있습니다.', 403)
      check(input.version === event.version, '일정이 변경되었습니다. 다시 열어 주세요.', 409)
    }
    if (action === 'delete') db.prepare('DELETE FROM school_events WHERE id=?').run(id)
    else {
      const {title, description='', date, endDate='', allDay, timeText='', endTimeText=''} = input
      check(typeof title === 'string' && title.trim() && title.length <= 200 && typeof description === 'string' && description.length <= 4000, '제목은 1~200자, 메모는 4000자까지 입력하세요.')
      check(typeof allDay === 'boolean' && validDate(date) && (endDate === '' || (validDate(endDate) && (allDay ? endDate > date : endDate >= date))), '일정 날짜를 확인하세요.')
      check(allDay || (validTime(timeText) && (endTimeText === '' || (validTime(endTimeText) && (endDate > date || endTimeText > timeText)))), '시작·종료 시간을 확인하세요.')
      after = {groupId, importBatch:importBatch || before?.importBatch, announcementId:linkedNotice || before?.announcementId, selectedAudience:linkedNotice ? input.selectedAudience : before?.selectedAudience, title:title.trim(), description, date, endDate, allDay,
        timeText: allDay ? '' : timeText, endTimeText: allDay ? '' : endTimeText}
      const details = JSON.stringify(after)
      if (action === 'create') {
        id = randomUUID()
        db.prepare('INSERT INTO school_events VALUES(?,?,?,1,?)').run(id,user.id,kind,details)
      } else db.prepare('UPDATE school_events SET details=?,version=version+1 WHERE id=?').run(details,id)
    }
    if (!importBatch) notifyCalendar(db,user,action,id,kind,before,after,announcements)
  }
  db.prepare('UPDATE calendar_settings SET revision=?,policies=?').run(revision(),JSON.stringify(policies))
  return {ok:true,id}
}
