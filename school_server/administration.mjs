import { syncCalendarDirectory } from './calendar-directory.mjs'
import { installOrganization, organizationRoster, registerCoolDepartments, saveOrganization } from './organization.mjs'
import { clientVersions } from './client-versions.mjs'
import { installCoolDirectory, coolDirectory, prepareAccounts, saveCoolDirectory } from './cool-directory.mjs'
import { setDefaultChannel } from './channel-management.mjs'
import { requireTimetableManager } from './timetable-changes.mjs'
import { timetableRoster, replaceTimetables } from './timetables.mjs'
import { backup } from 'node:sqlite'
import { mkdirSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const unlimitedSessionExpiry = Number.MAX_SAFE_INTEGER
const defaults = { noteMode: 'cool', name: '우리 학교', description: '', memberPrivateChannels: true, memberTasks: true, memberAnnouncements: true, readOnly: false, sessionDays: 7, auditRetentionDays: 0 }
const generalId = '00000000-0000-4000-8000-000000000001'
const noticeId = '00000000-0000-4000-8000-000000000002'

export function installAdministration(db) {
  installCoolDirectory(db)
  installOrganization(db)
  db.prepare('INSERT OR IGNORE INTO channel_protection SELECT id,1 FROM channels WHERE id IN (?,?)').run(generalId, noticeId)
  db.exec(`CREATE TABLE IF NOT EXISTS school_settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS admin_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS admin_audit_time ON admin_audit(created_at);
    CREATE INDEX IF NOT EXISTS admin_audit_created ON admin_audit(id DESC);`)
  db.prepare('INSERT OR IGNORE INTO school_settings VALUES (1,?,1)').run(JSON.stringify(defaults))
  if (!db.prepare('PRAGMA table_info(announcements)').all().some(c => c.name === 'admin_version')) db.exec('ALTER TABLE announcements ADD COLUMN admin_version INTEGER NOT NULL DEFAULT 1')
  if (!db.prepare('PRAGMA table_info(admin_audit)').all().some(c => c.name === 'target_label')) db.exec("ALTER TABLE admin_audit ADD COLUMN target_label TEXT NOT NULL DEFAULT ''")
}

export function administration({ db, requireThat, text, body, actor, transaction, send, now, due, onlineUserIds, accountUsername, passwordHash }) {
  const started = Date.now()
  let backupRunning = false
  function localClock() {
    const date = new Date()
    return [new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(date), new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date)]
  }
  const unconfirmed = 'c.archived=0 AND EXISTS (SELECT 1 FROM announcement_recipients r WHERE r.announcement_id=c.id AND r.acknowledged_at IS NULL)'
  const overdue = "c.archived=0 AND c.status<>'done' AND c.due_date<>'' AND (c.due_date<? OR (c.due_date=? AND c.due_time<>'' AND c.due_time<?))"
  function targetLabel(target) {
    const path = target.replace(/^[A-Z]+ /, '')
    const match = path.match(/^\/api\/(users|channels|tasks|announcements)\/([a-f0-9-]{36})(?:\/|$)/i)
    const id = match?.[2] || target
    for (const [table, column] of [['channels', 'name'], ['tasks', 'title'], ['announcements', 'title'], ['users', 'name']]) {
      const row = db.prepare(`SELECT ${column} AS label FROM ${table} WHERE id=?`).get(id)
      if (row) return row.label
    }
    return ({ '/api/admin/organization': '교무.zip 조직도', '/api/admin/cool-directory': '교직원 명단·조직도', '/api/users/bulk': '교직원 계정', '/api/admin/timetables': '교사 시간표', '/api/admin/settings': '학교 정보·이용 정책', '/api/admin/backup': '학교 서버 데이터', '/api/users': '교직원 계정', '/api/password': '본인 계정', '/api/announcements': '학교 공지', '/api/channels': '학교 채널', '/api/tasks': '학교 업무' })[path] || '이전 관리 항목'
  }
  for (const row of db.prepare("SELECT id,target FROM admin_audit WHERE target_label=''").all()) {
    db.prepare('UPDATE admin_audit SET target_label=? WHERE id=?').run(targetLabel(row.target), row.id)
  }
  function settings() {
    const row = db.prepare('SELECT value,version FROM school_settings WHERE id=1').get()
    return { ...defaults, ...JSON.parse(row.value), version: row.version }
  }
  function pruneAudit() {
    const days = settings().auditRetentionDays
    if (days) db.prepare('DELETE FROM admin_audit WHERE created_at<?').run(new Date(Date.now() - days * 86400_000).toISOString())
  }
  function recordAccess(user, action) {
    db.prepare('INSERT INTO admin_audit(actor_id,actor_name,action,target,created_at,target_label) VALUES (?,?,?,?,?,?)').run(user.id, user.name, action, user.id, now(), user.username)
  }
  function requireAdmin(user) { requireThat(user.role === 'admin', '학교 관리자만 사용할 수 있습니다.', 403) }
  function enforce(user, method, path) {
    if (user.role === 'admin' || method === 'GET' || ['/api/password', '/api/logout'].includes(path)) return
    const policy = settings()
    requireThat(!policy.readOnly, '학교 공간이 읽기 전용으로 운영 중입니다. 관리자에게 문의해 주세요.', 403)
    if (path === '/api/tasks' && method === 'POST') requireThat(policy.memberTasks, '업무 등록은 관리자만 할 수 있도록 설정되어 있습니다.', 403)
    if (path === '/api/announcements' && method === 'POST') requireThat(policy.memberAnnouncements, '공지 게시는 관리자만 할 수 있도록 설정되어 있습니다.', 403)
    if (path === '/api/channels' && method === 'POST') requireThat(policy.memberPrivateChannels, '채널 개설은 관리자만 할 수 있도록 설정되어 있습니다.', 403)
  }
  function audit(user, method, path) {
    if (method === 'POST' && path === '/api/logout') { recordAccess(user, '로그아웃'); return }
    if (path.startsWith('/api/notes') || !['admin', 'timetable_manager'].includes(user.role) || method === 'GET' || /\/(read|star|follow|acknowledge)$/.test(path) || ['/api/logout', '/api/admin/sessions'].includes(path)) return
    const labels = { '/api/admin/organization': '학교 조직도 변경', '/api/admin/cool-directory': '쿨메신저 조직도·계정 연동', '/api/users/bulk': '교직원 계정 일괄 등록', '/api/timetables/changes': '결보강·수업 교환 등록', '/api/timetables/cancel': '시간표 변경 취소', '/api/admin/timetables': '교사 시간표 일괄 등록', '/api/admin/settings': '학교 설정 변경', '/api/admin/items': '운영 항목 변경', '/api/admin/backup': '서버 백업 생성', '/api/admin/sessions': '계정 접속 종료', '/api/users': '계정 등록', '/api/password': '본인 비밀번호 변경', '/api/announcements': '공지 게시', '/api/channels': '채널 개설', '/api/tasks': '업무 등록' }
    const action = labels[path] || (path.startsWith('/api/users/') ? '계정 정보 변경' : path.startsWith('/api/channels/') ? '채널 관리' : path.startsWith('/api/tasks/') ? '업무 관리' : path.startsWith('/api/announcements/') ? '공지 관리' : '관리자 작업')
    db.prepare('INSERT INTO admin_audit(actor_id,actor_name,action,target,created_at,target_label) VALUES (?,?,?,?,?,?)').run(user.id, user.name, action, `${method} ${path}`, now(), targetLabel(path))
  }
  function recordItem(user, kind, id, operation) {
    const kinds = { channels: '채널', announcements: '공지', tasks: '업무' }
    const operations = { update: '정보 수정', archive: '보관 상태 변경', members: '참여자 변경' }
    db.prepare('INSERT INTO admin_audit(actor_id,actor_name,action,target,created_at,target_label) VALUES (?,?,?,?,?,?)').run(user.id, user.name, `${kinds[kind]} ${operations[operation]}`, id, now(), targetLabel(id))
  }
  function backupDirectory() {
    const file = db.prepare('PRAGMA database_list').all().find(item => item.name === 'main')?.file
    return file ? join(dirname(file), 'admin-backups') : null
  }
  function backups() {
    const directory = backupDirectory()
    if (!directory) return []
    try { return readdirSync(directory).filter(name => /^school-[\dTZ.-]+-[a-f0-9-]+\.sqlite$/.test(name)).map(name => { const s = statSync(join(directory, name)); return { name, bytes: s.size, createdAt: s.mtime.toISOString() } }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30) } catch { return [] }
  }
  function storage() {
    const row = db.prepare(`SELECT (SELECT COUNT(*) FROM files) AS taskCount,(SELECT COALESCE(SUM(size),0) FROM files) AS taskBytes,
      (SELECT COUNT(*) FROM channel_files) AS channelCount,(SELECT COALESCE(SUM(size),0) FROM channel_files) AS channelBytes`).get()
    return { ...row, databaseBytes: db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size }
  }
  function overview() {
    const count = sql => db.prepare(sql).get().n
    const [today, time] = localClock()
    return { settings: settings(), clientVersions: clientVersions(db), counts: {
      users: count('SELECT COUNT(*) n FROM users'), activeUsers: count('SELECT COUNT(*) n FROM users WHERE active=1'), admins: count("SELECT COUNT(*) n FROM users WHERE active=1 AND role='admin'"), online: onlineUserIds().length,
      channels: count('SELECT COUNT(*) n FROM channels WHERE id NOT IN (SELECT channel_id FROM direct_conversations)'),
      activeTasks: count('SELECT COUNT(*) n FROM tasks WHERE archived=0'), overdueTasks: db.prepare(`SELECT COUNT(*) n FROM tasks c WHERE ${overdue}`).get(today, today, time).n,
      unconfirmedAnnouncements: count(`SELECT COUNT(*) n FROM announcements c WHERE ${unconfirmed}`),
      announcements: count('SELECT COUNT(*) n FROM announcements'), sessions: db.prepare('SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.expires>? AND u.active=1').get(Date.now()).n
    }, timetables: db.prepare('SELECT COUNT(*) AS total,COUNT(user_id) AS linked FROM teacher_timetables').get(),
    recentAudit: db.prepare('SELECT id,actor_name AS actorName,action,target_label AS targetLabel,created_at AS createdAt FROM admin_audit ORDER BY id DESC LIMIT 5').all(),
    loginSessions: db.prepare('SELECT s.user_id AS userId,COUNT(*) AS count,CASE WHEN MAX(s.expires)=? THEN 0 ELSE MAX(s.expires) END AS expiresAt FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.expires>? AND u.active=1 GROUP BY s.user_id').all(unlimitedSessionExpiry, Date.now()), onlineUserIds: onlineUserIds(), storage: storage(), backups: backups(), backupAvailable: Boolean(backupDirectory()), backupRunning, uptimeSeconds: Math.floor((Date.now() - started) / 1000), serverTime: now() }
  }
  function list(url) {
    const kind = url.searchParams.get('kind'), status = url.searchParams.get('status') || 'all', q = text(url.searchParams.get('q') || '', '검색어', 100, true), offset = Number(url.searchParams.get('offset') || 0)
    requireThat(['channels', 'announcements', 'tasks', 'audit'].includes(kind), '관리 항목을 확인해 주세요.')
    requireThat(['all', 'active', 'archived'].includes(status) && Number.isSafeInteger(offset) && offset >= 0 && offset <= 100000, '조회 조건을 확인해 주세요.')
    const filter = url.searchParams.get('filter') || 'all', sort = url.searchParams.get('sort') || 'newest'
    const filters = { channels: ['all', 'school', 'private'], tasks: ['all', 'todo', 'doing', 'review', 'done', 'overdue'], announcements: ['all', 'published', 'expired', 'unconfirmed'], audit: ['all', 'access', 'management'] }
    requireThat(filters[kind].includes(filter) && (['newest', 'oldest', 'name'].includes(sort) || (sort === 'members' && kind === 'channels') || (sort === 'deadline' && ['tasks', 'announcements'].includes(kind))), '조회 조건을 확인해 주세요.')
    const pattern = `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`
    if (kind === 'audit') {
      const category = filter === 'access' ? "action IN ('로그인','로그아웃') AND " : filter === 'management' ? "action NOT IN ('로그인','로그아웃') AND " : ''
      const where = "WHERE " + category + "(actor_name LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR target_label LIKE ? ESCAPE '\\')"
      const rows = db.prepare(`SELECT id,actor_name AS actorName,action,target,target_label AS targetLabel,created_at AS createdAt FROM admin_audit ${where} ORDER BY id ${sort === 'oldest' ? 'ASC' : 'DESC'} LIMIT 51 OFFSET ?`).all(pattern, pattern, pattern, offset)
      return { items: rows.slice(0, 50).map(row => ({ ...row, targetLabel: row.targetLabel || targetLabel(row.target) })), hasMore: rows.length > 50, total: db.prepare(`SELECT COUNT(*) n FROM admin_audit ${where}`).get(pattern, pattern, pattern).n }
    }
    const configs = {
      channels: { from: 'channels c LEFT JOIN channel_protection cp ON cp.channel_id=c.id LEFT JOIN school_default_channels d ON d.channel_id=c.id LEFT JOIN channel_settings s ON s.channel_id=c.id', predicate: 'c.id NOT IN (SELECT channel_id FROM direct_conversations)', name: 'c.name', archived: 'COALESCE(s.archived,0)', fields: `COALESCE(cp.protected,0) AS protected,(d.channel_id IS NOT NULL) AS defaultChannel,COALESCE(d.lock_leave,0) AS lockLeave,c.id,c.name AS title,c.description,c.visibility,c.creator_id AS ownerId,COALESCE(s.archived,0) AS archived,COALESCE(s.version,1) AS version,c.created_at AS createdAt,CASE WHEN c.id='${generalId}' THEN (SELECT COUNT(*) FROM users WHERE active=1) ELSE (SELECT COUNT(*) FROM channel_members cm WHERE cm.channel_id=c.id) END AS memberCount` },
      announcements: { from: 'announcements c', predicate: '1=1', name: 'c.title', archived: 'c.archived', fields: `c.id,c.title,c.author_id AS ownerId,c.archived,c.admin_version AS version,c.created_at AS createdAt,c.end_date AS dueDate,c.category,c.audience_label AS audienceLabel,(SELECT COUNT(*) FROM announcement_recipients r WHERE r.announcement_id=c.id) AS targetCount,(SELECT COUNT(*) FROM announcement_recipients r WHERE r.announcement_id=c.id AND r.acknowledged_at IS NOT NULL) AS acknowledgedCount` },
      tasks: { from: 'tasks c', predicate: '1=1', name: 'c.title', archived: 'c.archived', fields: 'c.id,c.title,c.creator_id AS ownerId,c.archived,c.version,c.created_at AS createdAt,c.due_date AS dueDate,c.due_time AS dueTime,c.kind,c.status' }
    }
    const c = configs[kind]
    const args = [pattern], [today, time] = localClock()
    let extra = ''
    if (filter !== 'all') {
      if (kind === 'channels') { extra = 'c.visibility=?'; args.push(filter) }
      else if (kind === 'tasks') {
        if (filter === 'overdue') { extra = overdue; args.push(today, today, time) }
        else { extra = 'c.status=?'; args.push(filter) }
      } else if (filter === 'expired') { extra = "c.archived=0 AND c.end_date<>'' AND c.end_date<?"; args.push(today) }
      else if (filter === 'published') { extra = "c.archived=0 AND (c.end_date='' OR c.end_date>=?)"; args.push(today) }
      else extra = unconfirmed
    }
    const where = `WHERE ${c.predicate} AND ${c.name} LIKE ? ESCAPE '\\' ${status === 'all' ? '' : `AND ${c.archived}=${status === 'archived' ? 1 : 0}`} ${extra ? `AND (${extra})` : ''}`
    const dateColumn = kind === 'tasks' ? 'c.due_date' : 'c.end_date'
    const order = sort === 'members' ? 'memberCount DESC,c.name ASC,c.id ASC' : sort === 'name' ? `${c.name} COLLATE NOCASE ASC,c.id ASC` : sort === 'oldest' ? 'c.created_at ASC,c.id ASC' : sort === 'deadline' ? `(${dateColumn}='') ASC,${dateColumn} ASC,${kind === 'tasks' ? "COALESCE(NULLIF(c.due_time,''),'23:59') ASC," : ''}c.id ASC` : 'c.created_at DESC,c.id DESC'
    const items = db.prepare(`SELECT ${c.fields} FROM ${c.from} ${where} ORDER BY ${order} LIMIT 51 OFFSET ?`).all(...args, offset)
    return { items: items.slice(0, 50).map(row => ({ ...row, archived: Boolean(row.archived), ...(kind === 'channels' ? { canChangeVisibility: ![generalId, noticeId].includes(row.id), defaultChannel: Boolean(row.defaultChannel) || [generalId,noticeId].includes(row.id), lockLeave: Boolean(row.lockLeave) || [generalId,noticeId].includes(row.id), canSetProtection: true, builtIn: [generalId,noticeId].includes(row.id), protected: Boolean(row.protected), memberIds: row.id === generalId ? db.prepare('SELECT id FROM users WHERE active=1').all().map(u => u.id) : db.prepare('SELECT user_id FROM channel_members WHERE channel_id=?').all(row.id).map(r => r.user_id) } : {}), ...(kind === 'tasks' ? { memberIds: db.prepare('SELECT user_id FROM members WHERE task_id=?').all(row.id).map(r => r.user_id) } : {}) })), hasMore: items.length > 50, total: db.prepare(`SELECT COUNT(*) n FROM ${c.from} ${where}`).get(...args).n }
  }
  function mutate(input, user) {
    const { kind, id, operation } = input
    requireThat(['channels', 'announcements', 'tasks'].includes(kind) && ['update', 'archive', 'members'].includes(operation), '관리 작업을 확인해 주세요.')
    requireThat(typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id), '항목을 확인해 주세요.')
    transaction(() => {
      const table = { channels: 'channels', announcements: 'announcements', tasks: 'tasks' }[kind]
      const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id)
      requireThat(row, '항목을 찾을 수 없습니다.', 404)
      const state = kind === 'channels' ? db.prepare('SELECT * FROM channel_settings WHERE channel_id=?').get(id) || { version: 1, archived: 0 } : row
      requireThat(input.version === (kind === 'announcements' ? row.admin_version : state.version), '다른 관리자가 수정했습니다. 새로고침 후 다시 시도해 주세요.', 409)
      if (kind === 'channels') {
        requireThat(!db.prepare('SELECT 1 FROM direct_conversations WHERE channel_id=?').get(id), '개인 대화는 학교 채널 관리 대상이 아닙니다.', 403)
        const policy = db.prepare('SELECT lock_leave FROM school_default_channels WHERE channel_id=?').get(id)
        requireThat(!policy || operation !== 'archive', '기본 채널 지정을 해제한 뒤 보관해 주세요.')
        requireThat(!policy?.lock_leave || operation !== 'members', '필수 기본 채널은 전체 교직원이 참여합니다.')
        if (operation === 'archive' && input.archived) requireThat(!db.prepare('SELECT 1 FROM channel_protection WHERE channel_id=? AND protected=1').get(id), '채널 보호를 먼저 해제해 주세요.')
        if ([generalId, noticeId].includes(id)) {
          requireThat(operation !== 'members' && (input.visibility === undefined || input.visibility === 'school') && input.defaultChannel !== false && input.lockLeave !== false, '학교 기본 채널은 모든 교직원이 참여하는 공개 채널입니다.')
        }
      }
      if (operation === 'archive') {
        requireThat(typeof input.archived === 'boolean', '보관 상태를 확인해 주세요.')
        if (kind === 'channels') db.prepare('INSERT INTO channel_settings VALUES (?,?,?) ON CONFLICT(channel_id) DO UPDATE SET archived=excluded.archived,version=excluded.version').run(id, Number(input.archived), state.version + 1)
        else db.prepare(`UPDATE ${table} SET archived=?,${kind === 'tasks' ? 'version=version+1,updated_at=?' : 'admin_version=admin_version+1'} WHERE id=?`).run(Number(input.archived), ...(kind === 'tasks' ? [now()] : []), id)
      } else if (kind === 'channels') {
        requireThat(!state.archived, '보관된 채널은 먼저 복원해 주세요.', 409)
        if (operation === 'update') {
          const visibility = input.visibility ?? row.visibility
          requireThat(['school', 'private'].includes(visibility), '채널 공개 범위를 선택해 주세요.')
          if (input.protected !== undefined) {
            requireThat(typeof input.protected === 'boolean', '채널 보호 설정을 확인해 주세요.')
            db.prepare('INSERT INTO channel_protection VALUES (?,?) ON CONFLICT(channel_id) DO UPDATE SET protected=excluded.protected').run(id,Number(input.protected))
          }
          if (input.defaultChannel !== undefined && ![generalId, noticeId].includes(id)) setDefaultChannel(db, { ...row, visibility }, input.defaultChannel, input.lockLeave ?? input.defaultChannel, requireThat)
          if (visibility === 'private' && row.visibility !== visibility) {
            requireThat(!db.prepare('SELECT 1 FROM school_default_channels WHERE channel_id=?').get(id), '전체 교직원 자동 참여를 해제한 뒤 비공개로 변경해 주세요.')
            db.prepare('DELETE FROM channel_passwords WHERE channel_id=?').run(id)
          }
          db.prepare('UPDATE channels SET name=?,description=?,visibility=? WHERE id=?').run(text(input.title, '채널 이름', 60), text(input.description || '', '설명', 500, true), visibility, id)
        } else {
          requireThat(Array.isArray(input.memberIds) && input.memberIds.length <= 300, '참여자를 확인해 주세요.')
          const ids = [...new Set(input.memberIds)]
          requireThat(ids.includes(row.creator_id), '채널 개설자는 참여자로 유지해야 합니다.')
          for (const personId of ids) requireThat(typeof personId === 'string' && /^[a-f0-9-]{36}$/i.test(personId) && db.prepare('SELECT 1 FROM users WHERE id=? AND (active=1 OR id IN (SELECT user_id FROM channel_members WHERE channel_id=?))').get(personId, id), '사용할 수 없는 참여자가 포함되어 있습니다.')
          for (const old of db.prepare('SELECT user_id FROM channel_members WHERE channel_id=?').all(id)) if (!ids.includes(old.user_id)) {
            db.prepare('DELETE FROM channel_members WHERE channel_id=? AND user_id=?').run(id, old.user_id)
            db.prepare('DELETE FROM channel_preferences WHERE channel_id=? AND user_id=?').run(id, old.user_id)
            db.prepare('DELETE FROM thread_subscriptions WHERE user_id=? AND message_id IN (SELECT id FROM channel_messages WHERE channel_id=?)').run(old.user_id, id)
            db.prepare('DELETE FROM mentions WHERE user_id=? AND message_id IN (SELECT id FROM channel_messages WHERE channel_id=?)').run(old.user_id, id)
          }
          for (const personId of ids) db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)').run(id, personId)
        }
        db.prepare('INSERT INTO channel_settings VALUES (?,0,?) ON CONFLICT(channel_id) DO UPDATE SET version=excluded.version').run(id, state.version + 1)
      } else {
        requireThat(operation === 'update', '지원하지 않는 관리 작업입니다.')
        const [date, time] = due({ dueDate: input.dueDate, dueTime: kind === 'tasks' ? input.dueTime : '' })
        if (kind === 'tasks') {
          db.prepare('UPDATE tasks SET due_date=?,due_time=?,version=version+1,updated_at=? WHERE id=?').run(date, time, now(), id)
          const people = new Set([row.creator_id, ...db.prepare('SELECT user_id FROM members WHERE task_id=?').all(id).map(m => m.user_id)])
          for (const person of people) if (person !== user.id) db.prepare('INSERT INTO notifications(user_id,task_id,message,created_at) VALUES (?,?,?,?)').run(person, id, `관리자가 업무 기한을 변경했습니다: ${row.title}`, now())
        } else db.prepare('UPDATE announcements SET end_date=?,admin_version=admin_version+1 WHERE id=?').run(date, id)
      }
      if (kind === 'announcements') db.prepare('INSERT INTO message_changes(channel_id,message_id) VALUES (?,?)').run(noticeId, id)
      recordItem(user, kind, id, operation)
    })
  }
  async function route(req, res, path, user) {
    if (!path.startsWith('/api/admin/')) return false
    if (path === '/api/admin/timetables') {
      requireTimetableManager(user, requireThat)
      if (req.method === 'GET') { send(res, timetableRoster(db)); return true }
      requireThat(req.method === 'POST', '지원하지 않는 관리 요청입니다.', 405)
      const input = await body(req, 4 * 1024 * 1024); requireTimetableManager(actor(req), requireThat)
      transaction(() => replaceTimetables(db, input, requireThat))
      send(res, { ok: true }); return true
    }
    requireAdmin(user)
    if (path === '/api/admin/organization') {
      if (req.method === 'GET') { send(res, organizationRoster(db)); return true }
      requireThat(req.method === 'POST', '지원하지 않는 관리 요청입니다.', 405)
      const input = await body(req, 4 * 1024 * 1024)
      requireAdmin(actor(req))
      send(res, transaction(() => {
        const result = saveOrganization(db, input, { requireThat, text })
        syncCalendarDirectory(db,input.units)
        return result
      }))
      return true
    }
    if (path === '/api/admin/cool-directory') {
      if (req.method === 'GET') { send(res, coolDirectory(db)); return true }
      requireThat(req.method === 'POST', '지원하지 않는 관리 요청입니다.', 405)
      const input = await body(req, 4 * 1024 * 1024)
      const accounts = await prepareAccounts(input, { requireThat, accountUsername, passwordHash })
      requireAdmin(actor(req))
      send(res, transaction(() => {
        const keys = input.departmentGroups ?? []
        const previousCount = keys.length ? organizationRoster(db).units.length : 0
        const result = saveCoolDirectory(db, input, accounts, { requireThat, text, now })
        registerCoolDepartments(db, result.groups, keys, previousCount, requireThat)
        syncCalendarDirectory(db)
        return result
      }))
      return true
    }
    if (req.method === 'GET' && path === '/api/admin/overview') { send(res, overview()); return true }
    if (req.method === 'GET' && path === '/api/admin/items') { send(res, list(new URL(req.url, 'http://localhost'))); return true }
    requireThat(req.method === 'POST', '지원하지 않는 관리 요청입니다.', 405)
    const input = await body(req); user = actor(req); requireAdmin(user)
    if (path === '/api/admin/settings') {
      const current = settings()
      requireThat(input.version === current.version, '학교 설정이 변경되었습니다. 새로고침 후 다시 시도해 주세요.', 409)
      const next = { name: text(input.name, '학교 이름', 60), description: text(input.description, '학교 안내', 500, true), sessionDays: input.sessionDays }
      requireThat(Number.isInteger(next.sessionDays) && next.sessionDays >= 0 && next.sessionDays <= 30, '무제한 또는 1~30일을 선택해 주세요.')
      next.noteMode = input.noteMode ?? current.noteMode
      requireThat(['cool','school'].includes(next.noteMode),'쪽지 운영 방식을 확인해 주세요.')
      next.auditRetentionDays = input.auditRetentionDays ?? current.auditRetentionDays
      requireThat(Number.isInteger(next.auditRetentionDays) && next.auditRetentionDays >= 0 && next.auditRetentionDays <= 3650, '로그 보관 기간은 0~3650일이어야 합니다.')
      for (const key of ['memberPrivateChannels', 'memberTasks', 'memberAnnouncements', 'readOnly']) { requireThat(typeof input[key] === 'boolean', '이용 정책을 확인해 주세요.'); next[key] = input[key] }
      db.prepare('UPDATE school_settings SET value=?,version=version+1 WHERE id=1').run(JSON.stringify(next))
      pruneAudit()
      send(res, settings()); return true
    }
    if (path === '/api/admin/items') { mutate(input, user); send(res, { ok: true }); return true }
    if (path === '/api/admin/sessions') {
      requireThat(typeof input.userId === 'string' && input.userId !== user.id && db.prepare('SELECT 1 FROM users WHERE id=?').get(input.userId), '다른 교직원 계정을 선택해 주세요.')
      const result = db.prepare('DELETE FROM sessions WHERE user_id=?').run(input.userId)
      db.prepare('INSERT INTO admin_audit(actor_id,actor_name,action,target,created_at,target_label) VALUES (?,?,?,?,?,?)').run(user.id, user.name, '계정 접속 종료', input.userId, now(), targetLabel(input.userId))
      send(res, { ended: Number(result.changes) }); return true
    }
    if (path === '/api/admin/backup') {
      const directory = backupDirectory()
      requireThat(directory, '파일로 운영하는 서버에서 백업을 사용할 수 있습니다.')
      requireThat(!backupRunning, '백업을 만드는 중입니다. 잠시 후 확인해 주세요.', 409)
      const name = `school-${now().replaceAll(':', '.')}-${randomUUID()}.sqlite`
      mkdirSync(directory, { recursive: true }); backupRunning = true
      try { await backup(db, join(directory, name)); send(res, { name }) }
      finally { backupRunning = false }
      return true
    }
    requireThat(false, '지원하지 않는 관리 요청입니다.', 404)
  }
  return { settings, enforce, audit, recordAccess, pruneAudit, route }
}
