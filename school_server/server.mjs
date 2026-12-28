import { syncCalendarDirectory } from './calendar-directory.mjs'
import { installTaskDocuments, taskDocuments, maxDocumentBody } from './task-documents.mjs'
import { installAssignmentCorrections, assignmentCorrections, updateSubmissionStatus } from './assignment-corrections.mjs'
import { installTimetableChanges, timetableDay, personalWeek, createTimetableChange, cancelTimetableChange, requireTimetableManager } from './timetable-changes.mjs'
import { releaseRoutes } from './releases.mjs'
import { clientReporter, installClientVersions } from './client-versions.mjs'
import { validateRichTask, richTaskText, MAX_RICH_TASK_BYTES } from './rich-task.mjs'
import { installTaskCollection, collectionService } from './task-collection.mjs'
import { installTimetables, personalTimetable, timetableChoices, selectTimetable } from './timetables.mjs'
import { installSchoolNotes, noteCounts, schoolNoteRoutes } from './school-notes.mjs'
import { organizationGroups } from './organization.mjs'
import { installAdministration, administration, unlimitedSessionExpiry } from './administration.mjs'
import { installProfiles, profileService, profileSummary } from './profiles.mjs'
import { installMessageArchives, messageArchiveRoutes } from './message-archives.mjs'
import { calendarImports } from './calendar-import.mjs'
import { installCalendar, calendarSnapshot, changeCalendar } from './calendar.mjs'
import { installWorkLinks, schoolWorkLinks } from './work-links.mjs'
import { installAnnouncements, announcementService, announcementChannelId } from './announcements.mjs'
import { installPolls, createPoll, pollView } from './polls.mjs'
import { installCollaboration, collaborationRoutes } from './collaboration.mjs'
import { setDefaultChannel, installChannelManagement, channelManagement } from './channel-management.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createServer as httpServer } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { schoolOrigin, schoolTls } from './school-tls.mjs'
import { BlockList, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { once } from 'node:events'
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSchoolLanIPv4, isSchoolLoopback } from './school-address.mjs'
import { startSchoolDiscovery } from './school-discovery.mjs'
import { normalizeSchoolUsername, schoolUsernameError, schoolUsernameMaxLength, schoolPasswordMinLength, schoolPasswordMaxLength } from './account-policy.mjs'

const derive = promisify(scrypt)
const now = () => new Date().toISOString()
const hash = (text) => createHash('sha256').update(text).digest('hex')
const MAX_FILE = 20 * 1024 * 1024
const STATES = ['todo', 'doing', 'review', 'done']

export function listenAddressIssue(host) {
  if (!isIPv4(host) || host === '0.0.0.0' || host.startsWith('127.')) return ''
  if (Object.values(networkInterfaces()).some(addresses => addresses?.some(address => address.address === host))) return ''
  return `이 PC에 ${host} IP가 없습니다. 학교망 랜 어댑터와 연결 상태를 확인해 주세요.`
}

async function listenOn(server, port, host) {
  try {
    await once(server.listen(port, host), 'listening')
  } catch (error) {
    if (error.code === 'EADDRNOTAVAIL') throw new Error(listenAddressIssue(host) || `${host} 주소에서 서버를 시작할 수 없습니다. 네트워크 연결을 확인해 주세요.`)
    if (error.code === 'EADDRINUSE') throw new Error(`${host}의 ${port} 포트가 이미 사용 중입니다. 기존 서버를 확인해 주세요.`)
    throw error
  }
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
function requireThat(condition, message, status = 400) {
  if (!condition) throw new HttpError(status, message)
}
function text(value, name, max, optional = false) {
  requireThat(typeof value === 'string', `${name}을 확인해 주세요.`)
  const result = value.trim()
  requireThat((optional || result.length > 0) && result.length <= max, `${name}은 ${max}자 이내로 입력해 주세요.`)
  return result
}
function uuid(value) {
  requireThat(typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value), '요청 번호가 올바르지 않습니다.')
  return value
}
function accountUsername(value) {
  const username = normalizeSchoolUsername(text(value, '아이디', schoolUsernameMaxLength))
  const error = schoolUsernameError(username)
  requireThat(!error, error)
  return username
}
async function passwordHash(value, minLength = schoolPasswordMinLength) {
  requireThat(typeof value === 'string' && value.length >= minLength && value.length <= schoolPasswordMaxLength,
    `비밀번호는 ${minLength}~${schoolPasswordMaxLength}자로 입력해 주세요.`)
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await derive(value, salt, 64)).toString('hex')}`
}
async function passwordMatches(value, encoded) {
  if (typeof value !== 'string' || value.length > schoolPasswordMaxLength) return false
  const [salt, digest] = encoded.split(':')
  const actual = await derive(value, salt, 64)
  return timingSafeEqual(actual, Buffer.from(digest, 'hex'))
}
function publicUser(row) {
  return { id: row.id, username: row.username, name: row.name, department: row.department, role: row.role, active: Boolean(row.active), mustChangePassword: Boolean(row.must_change), profile: profileSummary(row) }
}
async function body(req, limit = 100_000, binary = false) {
  requireThat(binary || req.headers['content-type']?.startsWith('application/json'), 'JSON 요청이 필요합니다.', 415)
  requireThat(Number(req.headers['content-length'] || 0) <= limit, '파일 또는 요청이 너무 큽니다.', 413)
  let length = 0
  const chunks = []
  for await (const chunk of req) {
    length += chunk.length
    requireThat(length <= limit, '파일 또는 요청이 너무 큽니다.', 413)
    chunks.push(chunk)
  }
  const buffer = Buffer.concat(chunks)
  if (binary) return buffer
  try {
    const value = JSON.parse(buffer.toString('utf8'))
    requireThat(value && typeof value === 'object' && !Array.isArray(value), '잘못된 요청입니다.')
    return value
  } catch { throw new HttpError(400, 'JSON 요청을 확인해 주세요.') }
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true })
  const db = new DatabaseSync(path)
  const previousVersion = db.prepare('PRAGMA user_version').get().user_version
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL, department TEXT NOT NULL,
      role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, creator_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, description TEXT NOT NULL,
      kind TEXT NOT NULL, due_date TEXT NOT NULL, due_time TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'todo',
      version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS members (
      task_id TEXT NOT NULL REFERENCES tasks(id), user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'todo', PRIMARY KEY(task_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), author_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), author_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id), task_id TEXT NOT NULL REFERENCES tasks(id),
      message TEXT NOT NULL, created_at TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS members_user ON members(user_id, task_id);
    CREATE INDEX IF NOT EXISTS comments_task ON comments(task_id);
    CREATE INDEX IF NOT EXISTS files_task ON files(task_id);
    CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, read);
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY, creator_id TEXT REFERENCES users(id), name TEXT NOT NULL, description TEXT NOT NULL,
      visibility TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS channel_members (
      channel_id TEXT NOT NULL REFERENCES channels(id), user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(channel_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS channel_messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, channel_id TEXT NOT NULL REFERENCES channels(id),
      author_id TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS channel_reads (
      channel_id TEXT NOT NULL REFERENCES channels(id), user_id TEXT NOT NULL REFERENCES users(id),
      last_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(channel_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS channel_messages_order ON channel_messages(channel_id,seq);
    CREATE INDEX IF NOT EXISTS channel_members_user ON channel_members(user_id,channel_id);
    CREATE TABLE IF NOT EXISTS channel_files (
      id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), author_id TEXT NOT NULL REFERENCES users(id),
      message_id TEXT REFERENCES channel_messages(id), name TEXT NOT NULL, size INTEGER NOT NULL,
      content BLOB NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS channel_files_message ON channel_files(message_id);
    CREATE INDEX IF NOT EXISTS channel_files_pending ON channel_files(author_id, message_id, created_at);
    CREATE TABLE IF NOT EXISTS channel_preferences (
      channel_id TEXT NOT NULL REFERENCES channels(id), user_id TEXT NOT NULL REFERENCES users(id),
      starred INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(channel_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS thread_subscriptions (
      message_id TEXT NOT NULL REFERENCES channel_messages(id), user_id TEXT NOT NULL REFERENCES users(id),
      last_seq INTEGER NOT NULL DEFAULT 0, followed INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(message_id,user_id)
    );`)
  if (!db.prepare('PRAGMA table_info(notifications)').all().some(column => column.name === 'comment_id')) db.exec('ALTER TABLE notifications ADD COLUMN comment_id TEXT REFERENCES comments(id)')
  for (const table of ['comments', 'files', 'notifications']) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'conversation_id')) db.exec(`ALTER TABLE ${table} ADD COLUMN conversation_id TEXT`)
  }
  // An old requester reply has no reliable recipient. Preserve it privately rather than guessing.
  db.exec(`BEGIN;
    UPDATE comments SET conversation_id=CASE WHEN author_id=(SELECT creator_id FROM tasks WHERE id=task_id) THEN 'legacy' ELSE author_id END WHERE conversation_id IS NULL AND task_id IN (SELECT id FROM tasks WHERE kind='submission');
    UPDATE files SET conversation_id=CASE WHEN author_id=(SELECT creator_id FROM tasks WHERE id=task_id) THEN 'legacy' ELSE author_id END WHERE conversation_id IS NULL AND task_id IN (SELECT id FROM tasks WHERE kind='submission');
    UPDATE notifications SET conversation_id=(SELECT conversation_id FROM comments WHERE id=comment_id) WHERE conversation_id IS NULL AND comment_id IS NOT NULL;
    UPDATE notifications SET read=1 WHERE conversation_id IS NOT NULL AND conversation_id<>'all' AND user_id<>conversation_id AND user_id<>(SELECT creator_id FROM tasks WHERE id=task_id);
    COMMIT;`)
  if (!db.prepare('PRAGMA table_info(channel_messages)').all().some((column) => column.name === 'parent_id')) db.exec('ALTER TABLE channel_messages ADD COLUMN parent_id TEXT REFERENCES channel_messages(id)')
  db.exec('CREATE INDEX IF NOT EXISTS channel_messages_parent ON channel_messages(parent_id,seq)')
  db.prepare('INSERT OR IGNORE INTO channels VALUES (?,?,?,?,?,?)').run('00000000-0000-4000-8000-000000000001', null, '교무실', '학교 소식과 함께 나눌 이야기를 남겨 주세요.', 'school', now())
  if (previousVersion < 4) {
    db.exec(`INSERT OR IGNORE INTO channel_members SELECT c.id,u.id FROM channels c CROSS JOIN users u WHERE c.visibility='school' AND u.active=1;
      INSERT OR IGNORE INTO thread_subscriptions(message_id,user_id,last_seq) SELECT id,author_id,seq FROM channel_messages WHERE parent_id IS NULL;`)
  }
  if (!db.prepare('PRAGMA table_info(comments)').all().some(column => column.name === 'rich_body')) db.exec('ALTER TABLE comments ADD COLUMN rich_body TEXT')
  const taskColumns = db.prepare('PRAGMA table_info(tasks)').all().map(column => column.name)
  for (const [name, definition] of [['document_name', 'TEXT'], ['rich_description', 'TEXT'], ['submission_check', 'INTEGER NOT NULL DEFAULT 0'], ['shared_channel_id', 'TEXT REFERENCES channels(id)'], ['source_message_id', 'TEXT REFERENCES channel_messages(id)'], ['reminders_enabled', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!taskColumns.includes(name)) db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${definition}`)
  }
  db.exec(`CREATE INDEX IF NOT EXISTS tasks_channel ON tasks(shared_channel_id);
    CREATE TABLE IF NOT EXISTS task_reminders (
      task_id TEXT NOT NULL REFERENCES tasks(id), user_id TEXT NOT NULL REFERENCES users(id),
      due_key TEXT NOT NULL, phase TEXT NOT NULL, PRIMARY KEY(task_id,user_id,due_key,phase)
    ); PRAGMA user_version=5`)
  db.prepare('DELETE FROM channel_files WHERE message_id IS NULL AND created_at<?').run(new Date(Date.now() - 86400000).toISOString())
  installCollaboration(db)
  installPolls(db)
  installAnnouncements(db, now)
  installChannelManagement(db)
  installTaskDocuments(db)
  installTaskCollection(db)
  installAssignmentCorrections(db)
  installProfiles(db)
  installMessageArchives(db)
  installCalendar(db)
  installWorkLinks(db)
  installAdministration(db)
  installClientVersions(db)
  installSchoolNotes(db)
  installTimetables(db)
  installTimetableChanges(db)
  return db
}

export async function initializeAdmin(db, username, secret, name = '학교 관리자') {
  requireThat(db.prepare('SELECT COUNT(*) AS count FROM users').get().count === 0, '이미 초기화된 서버입니다.')
  username = accountUsername(username)
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, 1, 0, ?)').run(randomUUID(), username, text(name, '이름', 60), '관리', 'admin', await passwordHash(secret))
  db.prepare('INSERT OR IGNORE INTO channel_members SELECT ?,id FROM users WHERE active=1').run(announcementChannelId)
}

export async function configureConsoleAdmin(db, { username, secret, reset = false }) {
  username = accountUsername(username)
  const encoded = await passwordHash(secret)
  db.exec('BEGIN IMMEDIATE')
  try {
    const account = db.prepare('SELECT id, role, active FROM users WHERE username=?').get(username)
    if (reset) {
      requireThat(account?.role === 'admin' && account.active, '활성 관리자 계정을 확인해 주세요.')
      db.prepare('UPDATE users SET password=?, must_change=0 WHERE id=?').run(encoded, account.id)
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(account.id)
    } else {
      requireThat(!account, '이미 사용 중인 아이디입니다.')
      db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, 1, 0, ?)').run(randomUUID(), username, '학교 관리자', '관리', 'admin', encoded)
      db.prepare('INSERT OR IGNORE INTO channel_members SELECT ?,id FROM users WHERE active=1').run(announcementChannelId)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return username
}

export function networkAllowlist(networks) {
  if (networks === undefined) return null
  requireThat(Array.isArray(networks) && networks.length > 0 && networks.length <= 32, '허용할 IPv4 대역을 확인하세요.')
  const allowlist = new BlockList()
  for (const network of networks) {
    const match = typeof network === 'string' && /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(network)
    requireThat(match && isIPv4(match[1]) && Number(match[2]) >= 1 && Number(match[2]) <= 32, '허용 대역은 IPv4 CIDR로 입력하세요.')
    allowlist.addSubnet(match[1], Number(match[2]))
  }
  return allowlist
}

export function schoolNetworkAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([interfaceName, addresses]) =>
    (addresses || []).filter(row => row.family === 'IPv4' && !row.internal && isSchoolLanIPv4(row.address))
      .map(({ address, cidr }) => {
        const prefix = Number(cidr?.split('/')[1])
        const value = address.split('.').reduce((ip, octet) => (ip << 8) | Number(octet), 0)
        const subnet = value & (-1 << (32 - prefix))
        return { interfaceName, address, subnet: prefix > 0 && prefix <= 32 ? `${[24, 16, 8, 0].map(bits => subnet >>> bits & 255).join('.')}/${prefix}` : '' }
      }))
}

export function resolveSchoolHost(config, addresses = schoolNetworkAddresses()) {
  const host = config.host || '127.0.0.1'
  if (isSchoolLoopback(host)) return host
  requireThat(host === 'auto' || isSchoolLanIPv4(host), `${host} 주소를 사용할 수 없습니다. 이 PC의 교내망 IPv4를 선택해 주세요.`)
  const allowed = networkAllowlist(config.allowedNetworks)
  requireThat(allowed, '교내망 HTTPS 접속을 허용할 IPv4 대역을 지정해 주세요.')
  if (host !== 'auto') {
    requireThat(allowed.check(host), `선택한 서버 IP ${host}가 학교 허용 대역에 들어 있어야 합니다.`)
    return host
  }
  const matches = [...new Set(addresses.map(row => row.address).filter(address => allowed.check(address)))]
  requireThat(matches.length > 0, '현재 연결된 IP 중 학교 허용 대역에 맞는 주소가 없습니다. 네트워크 설정에서 서버 IP와 대역을 확인해 주세요.')
  requireThat(matches.length === 1, '허용 대역에 맞는 IP가 여러 개입니다. 네트워크 설정에서 서버 IP를 직접 선택해 주세요.')
  return matches[0]
}

export function createSchoolServer({ db, calendarKeyPath, calendarRequest, tls, releaseDirectory, releasePublisher = 'admin', releasePublicKey, allowedNetworks, loginLimit = 10, loginIpLimit = Math.max(50, loginLimit * 5), loginClock = Date.now, reminderClock = Date.now, presenceClock = Date.now }) {
  const allowlist = networkAllowlist(allowedNetworks)
  const documents = taskDocuments({ db, requireThat, now, touch, announce, transaction })
  const collection = collectionService({ db, requireThat })
  const profiles = profileService({ db, requireThat, text })
  const dataVersion = db.prepare('PRAGMA data_version')
  const totalChanges = db.prepare('SELECT total_changes() AS count')
  let cachedDirectory
  function schoolDirectory() {
    const version = dataVersion.get().data_version
    const changes = totalChanges.get().count
    if (cachedDirectory?.version === version && cachedDirectory.changes === changes) return cachedDirectory
    const users = profiles.list().map(publicUser)
    const organization = { ...admin.settings(), ...organizationGroups(db, users) }
    const pending = new Set(db.prepare('SELECT user_id FROM calendar_pending').all().map(r=>r.user_id))
    cachedDirectory = {
      version, changes, users, organization,
      adminUsers: users.map(u=>pending.has(u.id)?{...u,calendarPending:true}:u),
      byId: new Map(users.map(user => [user.id, user])),
      revision: hash(JSON.stringify([users, organization,[...pending]]))
    }
    return cachedDirectory
  }
  const failures = new Map()
  function reserveLogin(ip, username) {
    const timestamp = loginClock()
    for (const [key, rate] of failures) if (rate.until <= timestamp && !rate.pending) failures.delete(key)
    const limits = [[`ip:${ip}`, loginIpLimit], [`account:${username}`, loginLimit]]
    for (const [key, limit] of limits) {
      const rate = failures.get(key)
      requireThat(!rate || rate.count + rate.pending < limit, '로그인 시도가 많습니다. 10분 후 다시 시도해 주세요.', 429)
    }
    // Reject new keys at capacity; clearing the map would reset attack budgets.
    requireThat(failures.size + limits.filter(([key]) => !failures.has(key)).length <= 10_000, '로그인이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.', 429)
    const rates = limits.map(([key]) => {
      const rate = failures.get(key) || { count: 0, pending: 0, until: timestamp + 600_000 }
      rate.pending++
      failures.set(key, rate)
      return rate
    })
    return success => {
      for (const rate of rates) {
        rate.pending--
        if (!success) rate.count++
      }
      // Success releases only its reservation, never previous failures.
    }
  }
  // Presence expires unless an authenticated client keeps checking in.
  const connectedSessions = new Map()
  const reportVersion = clientReporter(db)
  const validSessions = db.prepare('SELECT s.token,s.user_id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.expires>? AND u.active=1 AND u.must_change=0')
  const sessionUser = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>? AND u.active=1')
  const streams = new Set()
  let flushTimer
  function writeSignal(stream, data) {
    const user = sessionUser.get(stream.token, Date.now())
    if (!user || user.must_change || !stream.res.write(data)) { stream.res.destroy(); streams.delete(stream); return }
    connectedSessions.set(stream.token, presenceClock())
    stream.reportVersion?.()
  }
  function changed(matches = () => true, archive = false) {
    for (const stream of streams) if (matches(stream.userId, stream.token)) {
      if (archive) stream.archiveDirty = true
      else stream.dirty = true
    }
    if (!streams.size || flushTimer) return
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      for (const stream of streams) {
        if (stream.dirty) { stream.dirty = false; writeSignal(stream, 'data: changed\n\n') }
        if (stream.archiveDirty) { stream.archiveDirty = false; writeSignal(stream, 'data: mail-archives\n\n') }
      }
    }, 90)
  }
  function onlineUserIds() {
    const valid = new Map(validSessions.all(Date.now()).map(s=>[s.token,s.user_id]))
    const users = new Set(), cutoff = presenceClock() - 45_000
    for (const [token, seen] of connectedSessions) {
      if (seen <= cutoff || !valid.has(token)) connectedSessions.delete(token)
      else users.add(valid.get(token))
    }
    return [...users]
  }
  let activeUploads = 0
  let activeLogins = 0
  // Equal-cost unknown-account checks prevent username discovery by timing.
  const dummyHash = `00000000000000000000000000000000:${'00'.repeat(64)}`
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  function actor(req) {
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '')
    const tokenHash = hash(token)
    const user = sessionUser.get(tokenHash, Date.now())
    requireThat(user, '학교 계정으로 다시 로그인해 주세요.', 401)
    connectedSessions.set(tokenHash, presenceClock())
    const path = new URL(req.url, 'http://localhost').pathname
    if (!['/api/snapshot', '/api/password', '/api/logout'].includes(path)) requireThat(!user.must_change, '임시 비밀번호를 먼저 변경해 주세요.', 403)
    admin.enforce(user, req.method, path)
    return user
  }
  const announcements = announcementService({ db, now, requireThat, body, actor, text, uuid, transaction, send,
    addCalendarEvent(user, id, title, selectedAudience, event) {
      requireThat(event && ['official','staff'].includes(event.kind), '공지 일정의 캘린더를 선택하세요.')
      changeCalendar(db, user, {action:'create', kind:event.kind, date:event.date, timeText:event.timeText,
        allDay:!event.timeText, title, selectedAudience}, requireThat, announcements, id)
    }
  })
  const archiveRoute = messageArchiveRoutes({db,requireThat,actor,body,transaction,send})
  const workLinks = schoolWorkLinks({db,requireThat,actor,body,transaction,send,text,uuid})
  const corrections = assignmentCorrections({ db, requireThat, uuid, text, now, touch })
  function getTask(id, user) {
    const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(id)
    requireThat(task, '업무를 찾을 수 없습니다.', 404)
    const members = db.prepare('SELECT user_id AS userId, role, status FROM members WHERE task_id=?').all(id)
    requireThat(task.creator_id === user.id || members.some((member) => member.userId === user.id) || (task.kind === 'shared' && task.shared_channel_id && joined(task.shared_channel_id, user)), '이 업무에 접근할 수 없습니다.', 403)
    return { ...task, members }
  }
  function channelPassword(id) { return db.prepare('SELECT password_hash FROM channel_passwords WHERE channel_id=?').get(id)?.password_hash }
  function getChannel(id, user) {
    const channel = db.prepare('SELECT * FROM channels WHERE id=?').get(id)
    requireThat(channel && ((channel.visibility === 'school' && !channelPassword(id)) || db.prepare('SELECT 1 FROM channel_members WHERE channel_id=? AND user_id=?').get(id, user.id)), '대화 채널을 찾을 수 없습니다.', 404)
    return channel
  }
  const generalId = '00000000-0000-4000-8000-000000000001'
  const visibleTasksSql = `SELECT t.* FROM tasks t WHERE t.creator_id=? OR EXISTS(SELECT 1 FROM members m WHERE m.task_id=t.id AND m.user_id=?)
    OR (t.kind='shared' AND (t.shared_channel_id=? OR EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=t.shared_channel_id AND cm.user_id=?)))`
  const taskRows = db.prepare(`${visibleTasksSql} ORDER BY t.updated_at DESC,t.id`)
  const taskMembers = db.prepare(`WITH visible AS (${visibleTasksSql}) SELECT m.task_id,m.user_id AS userId,m.role,m.status FROM members m JOIN visible t ON t.id=m.task_id`)
  const taskSummaries = db.prepare(`WITH visible AS (${visibleTasksSql}), ranked AS (
    SELECT c.task_id,c.id,c.author_id AS authorId,c.body,c.created_at AS createdAt,c.conversation_id AS conversationId,
      COUNT(*) OVER(PARTITION BY c.task_id) AS commentCount,
      MAX(CASE WHEN c.author_id=? THEN 1 ELSE 0 END) OVER(PARTITION BY c.task_id) AS participated,
      ROW_NUMBER() OVER(PARTITION BY c.task_id ORDER BY c.created_at DESC,c.id DESC) AS position
    FROM comments c JOIN visible t ON t.id=c.task_id
    WHERE t.kind<>'submission' OR t.creator_id=? OR c.conversation_id IN ('all','group') OR c.conversation_id=?
  ) SELECT * FROM ranked WHERE position=1`)
  const revisionNonce = randomBytes(32).toString('hex')
  const localRevision = db.prepare('SELECT total_changes() AS revision')
  const externalRevision = db.prepare('PRAGMA data_version')
  function tasksRevision(user, compact, detailId) {
    // Covers every write, including membership/visibility changes and writes
    // by another SQLite connection. No task data is cached across users.
    return hash(JSON.stringify([revisionNonce, localRevision.get().revision, externalRevision.get().data_version, user.id, compact, detailId]))
  }
  function tasksView(user, compact, detailId) {
    const params = [user.id, user.id, generalId, user.id]
    const members = new Map(), summaries = new Map()
    for (const { task_id, ...member } of taskMembers.all(...params)) {
      if (!members.has(task_id)) members.set(task_id, [])
      members.get(task_id).push(member)
    }
    if (compact) for (const { task_id, commentCount, participated, position, ...lastComment } of taskSummaries.all(...params, user.id, user.id, user.id)) {
      summaries.set(task_id, { commentCount, participated: Boolean(participated), lastComment })
    }
    const pendingCorrections = corrections.forUser(user.id)
    const retainedReasons = corrections.retainedReasons(user.id)
    return taskRows.all(...params).map(task => taskView({ ...task, pendingCorrections: pendingCorrections.get(task.id) || [], assignmentReply: retainedReasons.get(task.id), members: members.get(task.id) || [] }, user,
      compact && task.id !== detailId, summaries.get(task.id) || { commentCount: 0, participated: false }))
  }
  function joined(channelId, user) { return channelId === generalId || Boolean(db.prepare('SELECT 1 FROM channel_members WHERE channel_id=? AND user_id=?').get(channelId,user.id)) }
  function requireJoined(channelId, user) { getChannel(channelId,user); requireThat(joined(channelId,user), '채널에 참여한 뒤 메시지를 보내 주세요.', 403) }
  const channelManager = channelManagement({
    db, requireThat, body, actor, text, uuid, getChannel, requireJoined, transaction, send, channelView,
    passwordHash: value => passwordHash(value, 10)
  })
  function channelView(channel, user, announcementStatus) {
    const isJoined = channel.joined === undefined ? joined(channel.id,user) : Boolean(channel.joined)
    const passwordProtected = Boolean(channelPassword(channel.id))
    const direct = Boolean(db.prepare('SELECT 1 FROM direct_conversations WHERE channel_id=?').get(channel.id))
    const state = channelManager.state(channel.id)
    const lastReadSeq = db.prepare('SELECT last_seq FROM channel_reads WHERE channel_id=? AND user_id=?').get(channel.id,user.id)?.last_seq || 0
    const isAnnouncement = channel.id === announcementChannelId
    // SQLite takes the bare columns from the row with MAX(seq), a unique message sequence.
    const unread = isJoined && !isAnnouncement ? db.prepare(`SELECT COUNT(*) AS count, MAX(seq) AS seq, id, author_id AS authorId,
      substr(body,1,120) AS body, created_at AS createdAt FROM channel_messages m
      WHERE channel_id=? AND seq>? AND parent_id IS NULL AND deleted=0 AND author_id<>? AND ${announcements.visibleSql('m.id',user)}`).get(channel.id,lastReadSeq,user.id) : null
    const defaultPolicy = db.prepare('SELECT lock_leave FROM school_default_channels WHERE channel_id=?').get(channel.id)
    const builtIn = channel.id === generalId || channel.id === announcementChannelId
    const isDefault = builtIn || Boolean(defaultPolicy), lockLeave = builtIn || Boolean(defaultPolicy?.lock_leave)
    return {
      announcements: channel.id === announcementChannelId,
      defaultChannel: isDefault, lockLeave: lockLeave, protected: Boolean(db.prepare('SELECT protected FROM channel_protection WHERE channel_id=?').get(channel.id)?.protected),
      archived: Boolean(state.archived), version: state.version,
      passwordProtected, managerIds: isJoined ? db.prepare('SELECT user_id FROM channel_managers WHERE channel_id=?').all(channel.id).map(row=>row.user_id) : [],
      canManage: isJoined && channelManager.canManage(channel,user),
      pendingAnnouncements: channel.id === announcementChannelId ? announcementStatus?.pending.length ?? announcements.count(user) : 0,
      hidden: direct && Boolean(db.prepare('SELECT 1 FROM hidden_direct_conversations WHERE channel_id=? AND user_id=?').get(channel.id,user.id)),
      direct,
      id: channel.id, name: direct ? db.prepare('SELECT u.name FROM users u JOIN channel_members cm ON cm.user_id=u.id WHERE cm.channel_id=? AND u.id<>? ORDER BY u.name').all(channel.id,user.id).map(u=>u.name).join(', ') : channel.name, description: channel.description, visibility: channel.visibility, creatorId: channel.creator_id,
      lastReadSeq,
      historyRevision: isJoined && !isAnnouncement ? {
        messages: db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM channel_messages WHERE channel_id=?').get(channel.id).seq,
        edits: db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM message_changes WHERE channel_id=?').get(channel.id).seq
      } : undefined,
      joined: isJoined, starred: Boolean(db.prepare('SELECT starred FROM channel_preferences WHERE channel_id=? AND user_id=?').get(channel.id,user.id)?.starred),
      memberIds: channel.id === generalId ? db.prepare('SELECT id AS user_id FROM users WHERE active=1').all().map(m=>m.user_id) : db.prepare('SELECT user_id FROM channel_members WHERE channel_id=?').all(channel.id).map(m=>m.user_id),
      unread: isAnnouncement ? announcementStatus?.unread.length ?? announcements.unread(user).length : unread?.count || 0,
      latestUnreadMessage: !direct && !isAnnouncement && unread?.count ? { id: unread.id, seq: unread.seq, body: unread.body, authorId: unread.authorId, createdAt: unread.createdAt } : null,
      lastMessage: !isJoined && passwordProtected ? null : db.prepare(`SELECT CASE WHEN body='' THEN '첨부파일' ELSE substr(body,1,120) END AS body,author_id AS authorId,created_at AS createdAt FROM channel_messages m WHERE channel_id=? AND parent_id IS NULL AND ${announcements.visibleSql('m.id',user)} ORDER BY seq DESC LIMIT 1`).get(channel.id) ?? null
    }
  }
  const visibleChannels = db.prepare(`SELECT c.*, (c.id=? OR m.user_id IS NOT NULL) AS joined
    FROM channels c LEFT JOIN channel_members m ON m.channel_id=c.id AND m.user_id=?
    WHERE c.id=? OR m.user_id IS NOT NULL OR (? AND c.visibility='school')
    ORDER BY c.created_at,c.id`)
  function channelsView(user, directory = false, announcementStatus) {
    return visibleChannels.all(generalId, user.id, generalId, Number(directory)).map(channel => channelView(channel, user, announcementStatus))
  }
  function threadSummary(id) {
    const row = db.prepare('SELECT COUNT(*) AS replyCount,COALESCE(MAX(seq),0) AS lastReplySeq,MAX(created_at) AS lastReplyAt FROM channel_messages WHERE parent_id=?').get(id)
    return { id, ...row }
  }
  function messageView(message, user) {
    const state=db.prepare('SELECT body,edited_at AS editedAt,deleted,pinned,version FROM channel_messages WHERE id=?').get(message.id)
    const reactions=db.prepare('SELECT emoji,user_id AS userId FROM reactions WHERE message_id=?').all(message.id)
    return { ...message, ...state, poll: state.deleted ? undefined : pollView(db,message.id,user), announcement: announcements.forMessage(message.id,user), announcementId: db.prepare('SELECT id FROM announcements WHERE id=?').get(message.id)?.id, reactions, ...(!message.parentId ? threadSummary(message.id) : {}), files: db.prepare('SELECT id,name,size,created_at AS createdAt FROM channel_files WHERE message_id=? ORDER BY created_at,id').all(message.id) }
  }
  const sentMessage = db.prepare('SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages WHERE id=?')
  function threadRoot(id, channelId, user) {
    const root = db.prepare('SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages WHERE id=? AND channel_id=? AND parent_id IS NULL').get(id,channelId)
    requireThat(root, '원래 대화를 찾을 수 없습니다.', 404); announcements.requireMessage(id,user); return root
  }
  function threadActivity(user) {
    return db.prepare(`SELECT m.id AS rootId,m.channel_id AS channelId,substr(m.body,1,160) AS body,m.author_id AS authorId,
      (SELECT COUNT(*) FROM channel_messages r WHERE r.parent_id=m.id AND r.seq>s.last_seq AND r.author_id<>? AND r.deleted=0) AS unread,
      (SELECT MAX(created_at) FROM channel_messages r WHERE r.parent_id=m.id) AS lastReplyAt
      FROM thread_subscriptions s JOIN channel_messages m ON m.id=s.message_id JOIN channels c ON c.id=m.channel_id
      WHERE s.user_id=? AND s.followed=1 AND (m.channel_id=? OR EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=m.channel_id AND cm.user_id=?))
      AND ${announcements.visibleSql('m.id',user)} AND EXISTS(SELECT 1 FROM channel_messages r WHERE r.parent_id=m.id)
      ORDER BY lastReplyAt DESC LIMIT 100`).all(user.id,user.id,generalId,user.id)
  }
  function notificationMessages(user) {
    // One row per message, even when a followed reply also mentions its reader.
    return db.prepare(`WITH viewer AS (SELECT ? AS userId, ? AS generalId)
      SELECT m.id AS messageId,m.channel_id AS channelId,COALESCE(m.parent_id,m.id) AS rootId,
        m.seq,m.author_id AS authorId,substr(m.body,1,240) AS body,
        CASE WHEN n.read=0 THEN 'mention' WHEN m.parent_id IS NOT NULL THEN 'reply' ELSE 'direct' END AS kind
      FROM channel_messages m CROSS JOIN viewer v
      LEFT JOIN mentions n ON n.message_id=m.id AND n.user_id=v.userId
      LEFT JOIN thread_subscriptions s ON s.message_id=m.parent_id AND s.user_id=v.userId
      WHERE m.deleted=0 AND m.author_id<>v.userId AND ${announcements.visibleSql('COALESCE(m.parent_id,m.id)',user)}
        AND (m.channel_id=v.generalId OR EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=m.channel_id AND cm.user_id=v.userId))
        AND (n.read=0 OR (s.followed=1 AND m.seq>s.last_seq)
          OR (m.parent_id IS NULL AND EXISTS(SELECT 1 FROM direct_conversations d WHERE d.channel_id=m.channel_id)
            AND m.seq>COALESCE((SELECT last_seq FROM channel_reads cr WHERE cr.channel_id=m.channel_id AND cr.user_id=v.userId),0)))
      ORDER BY m.seq DESC`).all(user.id,generalId)
  }
  function canReadConversation(task, user, conversationId) {
    return task.kind !== 'submission' || task.creator_id === user.id || ['all','group'].includes(conversationId) || conversationId === user.id
  }
  function writeConversation(task, user, requested) {
    requireThat(!task.archived, '보관된 업무는 복원한 뒤 변경하세요.', 409)
    if (task.kind !== 'submission') {
      requireThat(requested == null || requested === '', '공동 업무에는 개별 대화를 지정할 수 없습니다.')
      return null
    }
    const creator = task.creator_id === user.id
    const target = requested || (!creator ? user.id : null)
    requireThat(target, '대화할 제출자 또는 전체 안내를 선택해 주세요.')
    if (target === 'group') {
      requireThat(creator || task.members.some(m=>m.userId===user.id), '업무 참여자만 전체 대화에 작성할 수 있습니다.', 403)
      return target
    }
    if (target === 'all') {
      requireThat(creator, '전체 안내는 요청자만 작성할 수 있습니다.', 403)
      return target
    }
    requireThat(task.members.some(m => m.role === 'assignee' && m.userId === target) && (creator || target === user.id), '이 개별 대화에 작성할 수 없습니다.', 403)
    return target
  }
  function taskView(task, user, summary = false, batchSummary) {
    const visibility = task.kind === 'submission' && task.creator_id !== user.id
      ? " AND (conversation_id IN ('all','group') OR conversation_id=?)" : ''
    const params = visibility ? [task.id, user.id] : [task.id]
    const commentCount = summary ? batchSummary?.commentCount ?? db.prepare('SELECT COUNT(*) AS n FROM comments WHERE task_id=?' + visibility).get(...params).n : undefined
    const lastComment = summary ? batchSummary ? batchSummary.lastComment : db.prepare('SELECT id, author_id AS authorId, body, created_at AS createdAt, conversation_id AS conversationId FROM comments WHERE task_id=?' + visibility + ' ORDER BY created_at DESC,id DESC LIMIT 1').get(...params) : undefined
    const participated = summary ? batchSummary?.participated ?? Boolean(db.prepare('SELECT 1 FROM comments WHERE task_id=? AND author_id=?' + visibility + ' LIMIT 1').get(task.id, user.id, ...(visibility ? [user.id] : []))) : undefined
    const origin = task.source_message_id && db.prepare('SELECT m.id AS messageId,m.channel_id AS channelId,COALESCE(m.parent_id,m.id) AS rootId,c.name AS channelName,c.visibility FROM channel_messages m JOIN channels c ON c.id=m.channel_id WHERE m.id=?').get(task.source_message_id)
    const source = origin && announcements.canReadMessage(origin.messageId,user) && ((origin.visibility === 'school' && !channelPassword(origin.channelId)) || joined(origin.channelId,user)) ? { messageId: origin.messageId, channelId: origin.channelId, rootId: origin.rootId, channelName: origin.channelName } : null
    return {
      id: task.id, creatorId: task.creator_id, title: task.title, description: task.description, kind: task.kind,
      dueDate: task.due_date, dueTime: task.due_time, status: task.status, version: task.version,
      createdAt: task.created_at, updatedAt: task.updated_at,
      ...(!summary && task.rich_description ? {richDescription:JSON.parse(task.rich_description)} : {}),
      ...(task.document_name ? { documentName: task.document_name } : {}),
      submissionCheck: Boolean(task.submission_check), archived: Boolean(task.archived), approvalRequired: Boolean(task.approval_required),
      sharedChannelId: task.shared_channel_id, remindersEnabled: Boolean(task.reminders_enabled), source,
      collectionColumns: collection.schema(task.id),
      members: task.members, pendingCorrections: task.pendingCorrections, assignmentReply: task.assignmentReply,
      ...(summary ? { detailsOmitted: true, commentCount, lastComment, participated } : {}),
      comments: summary ? [] : db.prepare('SELECT id, author_id AS authorId, body, rich_body AS richBody, created_at AS createdAt, conversation_id AS conversationId FROM comments WHERE task_id=? ORDER BY created_at,id').all(task.id)
        .filter(item => canReadConversation(task, user, item.conversationId)).map(({richBody,...item})=>({...item,...(richBody?{richBody:JSON.parse(richBody)}:{})})),
      files: summary ? [] : db.prepare('SELECT id, author_id AS authorId, name, size, created_at AS createdAt, conversation_id AS conversationId, EXISTS(SELECT 1 FROM task_documents d WHERE d.file_id=files.id) AS isDocument FROM files WHERE task_id=? ORDER BY created_at,id').all(task.id)
        .filter(item => canReadConversation(task, user, item.conversationId))
    }
  }
  function announce(taskId, actorId, message, { commentId = null, memberId = null, conversationId = null } = {}) {
    const task = db.prepare('SELECT creator_id,kind FROM tasks WHERE id=?').get(taskId)
    const users = new Set([task.creator_id, ...db.prepare('SELECT user_id FROM members WHERE task_id=?').all(taskId).map((m) => m.user_id)])
    for (const userId of users) {
      // Individual submissions are private to their submitter and requester.
      const target = conversationId || memberId
      if (task.kind === 'submission' && userId !== task.creator_id && (target ? !['all','group'].includes(target) && userId !== target : actorId !== task.creator_id && userId !== actorId)) continue
      if (userId !== actorId) db.prepare('INSERT INTO notifications(user_id,task_id,message,created_at,comment_id,conversation_id) VALUES (?,?,?,?,?,?)').run(userId, taskId, message, now(), commentId, task.kind === 'submission' ? target : null)
    }
  }
  function version(task, input) {
    requireThat(input.version === task.version, '다른 사람이 업무를 변경했습니다. 새로고침한 뒤 다시 시도해 주세요.', 409)
  }
  function touch(id) {
    db.prepare('UPDATE tasks SET version=version+1,updated_at=? WHERE id=?').run(now(), id)
  }
  function runReminders() {
    const timestamp = reminderClock()
    transaction(() => {
      const candidates = db.prepare(`SELECT t.*,m.user_id,m.status AS member_status FROM tasks t JOIN members m ON m.task_id=t.id JOIN users u ON u.id=m.user_id
        WHERE t.archived=0 AND t.reminders_enabled=1 AND t.due_date<>'' AND t.status<>'done' AND m.role='assignee' AND u.active=1
        AND NOT EXISTS (SELECT 1 FROM assignment_corrections c WHERE c.task_id=t.id AND c.requester=m.user_id AND c.decision='pending')`).all()
      for (const task of candidates) {
        if (task.kind === 'submission' && task.member_status === 'done') continue
        const deadline = Date.parse(`${task.due_date}T${task.due_time || '23:59'}:59+09:00`)
        if (deadline - timestamp > 86400000) continue
        const phase = timestamp > deadline ? 'overdue' : 'upcoming'
        const dueKey = `${task.due_date} ${task.due_time}`
        const inserted = db.prepare('INSERT OR IGNORE INTO task_reminders VALUES (?,?,?,?)').run(task.id,task.user_id,dueKey,phase)
        if (inserted.changes) {
          db.prepare('INSERT INTO notifications(user_id,task_id,message,created_at) VALUES (?,?,?,?)').run(task.user_id,task.id,phase === 'upcoming' ? '마감까지 24시간 이내입니다. 진행 상황을 확인해 주세요.' : '업무 기한이 지났습니다. 진행 상황을 확인해 주세요.',new Date(timestamp).toISOString())
          changed(id => id === task.user_id)
        }
      }
    })
  }
  function due(input) {
    const date = text(input.dueDate ?? '', '기한', 10, true)
    const time = text(input.dueTime ?? '', '시간', 5, true)
    requireThat(!date || (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date), '기한 날짜를 확인해 주세요.')
    requireThat(!time || (date && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)), '기한 시간을 확인해 주세요.')
    return [date, time]
  }
  function send(res, data, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(data))
  }
  transaction(()=>syncCalendarDirectory(db))
  const admin = administration({ db, requireThat, text, body, actor, transaction, send, now, due, onlineUserIds, accountUsername, passwordHash })
  const notes = schoolNoteRoutes({ db, requireThat, body, actor, text, uuid, now, send, transaction, settings:admin.settings })
  function requirePublisher(user) {
    requireThat(user.role === 'admin' && user.username === releasePublisher && !user.must_change, '지정된 배포 담당자 계정으로 로그인해 주세요.', 403)
  }
  const releases = releaseDirectory && releaseRoutes({ db, directory: releaseDirectory, publicKey: releasePublicKey, requireThat, body, send,
    transaction, authorize: req => requirePublisher(actor(req)), published(version) {
      for (const stream of streams) writeSignal(stream, `data: release ${version}\n\n`)
    } })
  const {handle:importCalendar,staffImportEnabled} = calendarImports({db,transaction,announcements,check:requireThat,keyPath:calendarKeyPath,request:calendarRequest})
  async function handle(req, res) {
    const path = new URL(req.url, 'http://localhost').pathname
    const releaseApi = path === '/api/releases' || path.startsWith('/api/releases/')
    const releaseLogin = releases && path === '/api/releases/login'
    const origin = req.headers.origin
    const ownOrigin = `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`
    requireThat(!origin || (releases && (releaseApi || path === '/api/logout') && origin === ownOrigin), '브라우저에서 직접 요청할 수 없습니다.', 403)
    if (releases && !releaseLogin && (releaseApi || path.startsWith('/updates/') || path.startsWith('/admin/releases'))) {
      return releases(req, res, path)
    }
    if (req.method === 'GET' && (path === '/' || path === '/health')) return send(res, { service: 'coolcalendar-school', version: 1, name: admin.settings().name })
    if (req.method === 'POST' && (path === '/api/login' || releaseLogin)) {
      const input = await body(req)
      const username = normalizeSchoolUsername(text(input.username, '아이디', schoolUsernameMaxLength))
      requireThat(activeLogins < 4, '로그인이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.', 429)
      const finishLogin = reserveLogin(req.socket.remoteAddress, username)
      const user = db.prepare('SELECT * FROM users WHERE username=?').get(username)
      activeLogins++
      let matches, current, success = false
      try {
        matches = await passwordMatches(input.password, user?.password || dummyHash)
        current = user && db.prepare('SELECT * FROM users WHERE id=?').get(user.id)
        success = Boolean(matches && current?.active && current.password === user.password)
      } finally { activeLogins--; finishLogin(success) }
      // Re-read after the asynchronous hash: disabled/reset accounts cannot create a session.
      if (!success) {
        throw new HttpError(401, '아이디 또는 비밀번호를 확인해 주세요.')
      }
      if (releaseLogin) requirePublisher(current)
      const token = randomBytes(32).toString('hex')
      db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now())
      const days = admin.settings().sessionDays
      db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(hash(token), user.id, days === 0 ? unlimitedSessionExpiry : Date.now() + days * 86400_000)
      admin.recordAccess(current, '로그인')
      if (!releaseLogin) reportVersion(current.id, req.headers)
      connectedSessions.set(hash(token), presenceClock())
      return send(res, { token, user: publicUser(current) })
    }
    let user = actor(req)
    if (req.method === 'GET' && path === '/api/events') {
      requireThat(streams.size < 2048 && [...streams].filter(s => s.userId === user.id).length < 8, '열린 알림 연결이 너무 많습니다.', 429)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
      const stream = { res, userId: user.id, token: hash(req.headers.authorization.slice(7)), dirty: false,
        reportVersion: reportVersion(user.id, req.headers) }
      streams.add(stream)
      res.once('close', () => streams.delete(stream))
      writeSignal(stream, 'data: ready\n\n')
      if (releases && streams.has(stream)) {
        const latest = db.prepare('SELECT version, signature FROM app_releases WHERE published IS NOT NULL ORDER BY rowid DESC LIMIT 1').get()
        if (latest?.signature) writeSignal(stream, `data: release ${latest.version}\n\n`)
      }
      return
    }
    if (req.method === 'GET' && path === '/api/snapshot') reportVersion(user.id, req.headers)
    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        try { if (path !== '/api/admin/items') admin.audit(user, req.method, path) } catch (error) { console.error('관리 기록 저장 실패:', error.message) }
        if (['POST','PATCH','PUT','DELETE'].includes(req.method) && !path.endsWith('/read') && !path.startsWith('/api/releases')) {
          const channel = /^\/api\/channels\/([a-f0-9-]{36})\/(?:messages|threads)/i.exec(path)
          if (path.startsWith('/api/mail-archives/')) {
            const origin = hash(req.headers.authorization.slice(7))
            changed((id, token) => id === user.id && token !== origin, true)
          } else changed(channel ? id => joined(channel[1], { id }) : undefined)
        }
      }
    })
    if (path === '/api/logout' && req.method === 'POST') {
      db.prepare('DELETE FROM sessions WHERE token=?').run(hash(String(req.headers.authorization).replace(/^Bearer /, '')))
      connectedSessions.delete(hash(String(req.headers.authorization).replace(/^Bearer /, '')))
      return send(res, { ok: true })
    }
    if (path === '/api/password' && req.method === 'POST') {
      const input = await body(req)
      const oldHash = user.password
      requireThat(await passwordMatches(input.currentPassword, oldHash), '현재 비밀번호가 맞지 않습니다.', 403)
      const nextHash = await passwordHash(input.password)
      user = actor(req)
      requireThat(user.password === oldHash, '비밀번호가 변경되었습니다. 다시 로그인해 주세요.', 409)
      transaction(() => {
        db.prepare('UPDATE users SET password=?,must_change=0 WHERE id=?').run(nextHash, user.id)
        db.prepare('DELETE FROM sessions WHERE user_id=? AND token<>?').run(user.id, hash(String(req.headers.authorization).replace(/^Bearer /, '')))
      })
      return send(res, { ok: true })
    }
    if (req.method === 'GET' && path === '/api/snapshot') {
      if (user.must_change) return send(res, { user: publicUser(user), users: [], tasks: [], channels: [], notifications: [], serverTime: now() })
      runReminders()
      const options = new URL(req.url, 'http://localhost').searchParams
      const compact = options.get('compact') === '1', detailId = options.get('taskId')
      const taskRevision = tasksRevision(user, compact, detailId)
      const tasksUnchanged = compact && options.get('sinceTasks') === taskRevision
      const directory = schoolDirectory()
      const directoryUnchanged = options.get('sinceDirectory') === directory.revision
      const announcementStatus = { pending: announcements.pending(user), unread: announcements.unread(user) }
      return send(res, {
        user: directory.byId.get(user.id), users: directoryUnchanged ? [] : user.role==='admin' ? directory.adminUsers : directory.users,
        directoryRevision: directory.revision, directoryUnchanged, schoolNotes: noteCounts(db,user.id),
        myTimetable: personalTimetable(db, user.id), onlineUserIds: onlineUserIds(), organization: directoryUnchanged ? undefined : directory.organization,
        tasks: tasksUnchanged ? [] : tasksView(user, compact, detailId), taskRevision, tasksUnchanged,
        channels: channelsView(user, false, announcementStatus), threadActivity: threadActivity(user), notificationMessages: notificationMessages(user), pendingAnnouncements: announcementStatus.pending, announcementNotifications: announcementStatus.unread, capabilities: { taskDocuments: true, timetableChanges: true, timetableSelection: true, teacherTimetables: true, taskRecipientAdditions: true, taskGroupChat: true, taskRichComments: true, taskRichText: true, submissionCheck: true, taskCollection: true, administration: true, organizationManagement: true, coolDirectory: true, noteCc: true, mailBackupImport: true, mailBackupFiles: true, profiles: true, taskDeltas: true, taskSummaries: true, announcements: true, announcementOptions: true, announcementRichText: true, announcementAuthorFilter: true, announcementReadFilter: true, collaboration: true, channelFiles: true, channelOrganization: true, channelManagement: true, defaultChannels: true, channelAccessSettings: true, directHiding: true, channelPolls: true, taskAnswers: true, shortAnswerForms: true, mixedAnswerForms: true, threads: true, taskLists: true, taskReminders: true, taskNotificationRead: true, submissionConversations: true, channelWideMentions: true },
        notifications: db.prepare(`SELECT n.id,n.task_id AS taskId,n.message,n.comment_id AS commentId,n.conversation_id AS conversationId,n.created_at AS createdAt FROM notifications n WHERE n.user_id=? AND n.read=0
          AND (EXISTS(SELECT 1 FROM members m WHERE m.task_id=n.task_id AND m.user_id=n.user_id) OR EXISTS(SELECT 1 FROM tasks t WHERE t.id=n.task_id AND t.creator_id=n.user_id)
          OR EXISTS(SELECT 1 FROM assignment_corrections c WHERE c.result_notice=n.id AND c.requester=n.user_id)) ORDER BY n.id DESC`).all(user.id),
        mentions: db.prepare(`SELECT m.id AS messageId,m.channel_id AS channelId,COALESCE(m.parent_id,m.id) AS rootId,m.body,m.author_id AS authorId FROM mentions n JOIN channel_messages m ON m.id=n.message_id JOIN channels c ON c.id=m.channel_id WHERE n.user_id=? AND n.read=0 AND m.deleted=0 AND ${announcements.visibleSql('COALESCE(m.parent_id,m.id)',user)} AND (c.id='00000000-0000-4000-8000-000000000001' OR EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=?)) ORDER BY m.seq DESC LIMIT 100`).all(user.id,user.id),
        calendarImports: true, calendarDocumentImportEnabled: user.role==='admin' || staffImportEnabled(),
        ...calendarSnapshot(db, options.has('sinceDirectory') && !directoryUnchanged ? null : options.get('sinceCalendar'), user, announcements), workLinksRevision: workLinks.revision(), serverTime: now()
      })
    }
    requireThat(!user.must_change, '임시 비밀번호를 먼저 변경해 주세요.', 403)
    if (path.startsWith('/api/notes') && await notes(req,res,path,user)) return
    if ((path === '/api/mail-archives' || path.startsWith('/api/mail-archives/')) && await archiveRoute(req,res,path,user)) return
    if (path === '/api/calendar/management' && req.method === 'GET') {
      requireThat(user.role === 'admin', '관리자 권한을 확인해 주세요.', 403)
      return send(res, calendarSnapshot(db, null, user, announcements, true).calendar)
    }
    if (path === '/api/calendar-import' && req.method === 'POST') {
      const input = await body(req, 4_000_000)
      user = actor(req)
      const result = await importCalendar(user,input)
      const current = actor(req)
      requireThat(current.id===user.id && current.role===user.role,'학교 계정 권한이 변경되었습니다.',403)
      return send(res,result)
    }
    if (path === '/api/calendar' && req.method === 'POST') {
      const input = await body(req, 100_000)
      user = actor(req)
      return send(res, transaction(() => changeCalendar(db, user, input, requireThat, announcements)))
    }
    if (path === '/api/work-links') return workLinks.handle(req,res)
    if (path === '/api/timetables/week' && req.method === 'GET') return send(res, personalWeek(db, user.id, new URL(req.url, 'http://localhost').searchParams.get('date'), requireThat))
    if (path === '/api/timetables/day' && req.method === 'GET') {
      requireTimetableManager(user, requireThat)
      return send(res, timetableDay(db, new URL(req.url, 'http://localhost').searchParams.get('date'), requireThat))
    }
    if (['/api/timetables/changes', '/api/timetables/cancel'].includes(path) && req.method === 'POST') {
      requireTimetableManager(user, requireThat)
      const input = await body(req)
      user = actor(req)
      const result = transaction(() => path.endsWith('/cancel')
        ? cancelTimetableChange(db, input, user, requireThat)
        : createTimetableChange(db, input, user, requireThat))
      return send(res, result)
    }
    if (path === '/api/timetables/choices' && req.method === 'GET') return send(res, timetableChoices(db, user.id))
    if (path === '/api/timetables/select' && req.method === 'POST') {
      const input = await body(req)
      user = actor(req)
      transaction(() => selectTimetable(db, user.id, input, requireThat))
      return send(res, { ok: true })
    }
    if (await admin.route(req,res,path,user)) return
    if (await announcements.route(req,res,path,user)) return
    if (await channelManager.route(req,res,path)) return
    if (await collaborationRoutes({db,requireThat,uuid,text,body,actor,getChannel,requireJoined,requireWritable:channelManager.requireWritable,getTask,taskView,messageView:message=>messageView(message,user),channelView,announcements,transaction,now,randomUUID,send})(req,res,path,user)) return
    if (path === '/api/channels' && req.method === 'GET') return send(res, { channels: channelsView(user,true) })
    const manageChannel = path.match(/^\/api\/channels\/([a-f0-9-]{36})\/(join|leave|star|invite|hidden)$/i)
    if (manageChannel && req.method === 'POST') {
      const input=await body(req), id=manageChannel[1], operation=manageChannel[2]
      user=actor(req)
      const channel=operation==='join' ? db.prepare('SELECT * FROM channels WHERE id=?').get(id) : getChannel(id,user)
      requireThat(channel && (channel.visibility==='school' || joined(id,user)), '대화 채널을 찾을 수 없습니다.',404)
      const direct=Boolean(db.prepare('SELECT 1 FROM direct_conversations WHERE channel_id=?').get(id))
      if(operation==='hidden') {
        requireThat(direct,'개인 대화만 목록에서 숨길 수 있습니다.')
        requireJoined(id,user)
        requireThat(typeof input.hidden==='boolean','목록 표시 상태를 확인해 주세요.')
        if(input.hidden) db.prepare('INSERT OR IGNORE INTO hidden_direct_conversations(channel_id,user_id) VALUES (?,?)').run(id,user.id)
        else db.prepare('DELETE FROM hidden_direct_conversations WHERE channel_id=? AND user_id=?').run(id,user.id)
        return send(res,{ok:true})
      }
      requireThat(operation==='star' || !direct,'개인 대화의 참여자는 바꿀 수 없습니다. 다른 구성으로 새 대화를 시작하세요.')
      if(operation==='join') {
        requireThat(channel.visibility==='school' || joined(id,user), '초대받은 채널에만 참여할 수 있습니다.',403)
        requireThat(!channelManager.state(id).archived,'보관된 채널입니다.',409)
        const encoded=channelPassword(id)
        if(encoded && !joined(id,user)) {
          const release=reserveLogin('channel:'+req.socket.remoteAddress,'channel:'+user.id)
          let matched=false
          try { matched=await passwordMatches(input.password,encoded) } finally { release(matched) }
          requireThat(matched,'채널 비밀번호가 맞지 않습니다.',403)
          user=actor(req)
          requireThat(channelPassword(id)===encoded && !channelManager.state(id).archived && db.prepare('SELECT visibility FROM channels WHERE id=?').get(id)?.visibility==='school','채널 설정이 변경되었습니다. 다시 확인해 주세요.',409)
        }
        db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)').run(id,user.id)
      } else if(operation==='leave') {
        requireThat(!db.prepare('SELECT 1 FROM school_default_channels WHERE channel_id=? AND lock_leave=1').get(id) && id!==generalId && id!==announcementChannelId,'모든 교직원이 참여하는 기본 채널에서는 나갈 수 없습니다.')
        requireJoined(id,user)
        requireThat(channel.visibility!=='private' || db.prepare('SELECT COUNT(*) AS n FROM channel_members cm JOIN users u ON u.id=cm.user_id WHERE cm.channel_id=? AND u.active=1').get(id).n>1,'비공개 채널의 마지막 참여자는 나갈 수 없습니다. 먼저 다른 교직원을 초대하세요.')
        transaction(()=>{
          db.prepare('DELETE FROM channel_members WHERE channel_id=? AND user_id=?').run(id,user.id)
          db.prepare('DELETE FROM channel_preferences WHERE channel_id=? AND user_id=?').run(id,user.id)
        })
      } else if(operation==='star') {
        requireJoined(id,user); requireThat(typeof input.starred==='boolean','즐겨찾기 상태를 확인해 주세요.')
        db.prepare('INSERT INTO channel_preferences VALUES (?,?,?) ON CONFLICT(channel_id,user_id) DO UPDATE SET starred=excluded.starred').run(id,user.id,Number(input.starred))
      } else {
        channelManager.requireWritable(id,user)
        if(channelPassword(id)) requireThat(channelManager.canManage(channel,user),'채널을 관리하는 교직원만 초대할 수 있습니다.',403)
        requireThat(Array.isArray(input.userIds) && input.userIds.length>0 && input.userIds.length<=300,'초대할 교직원을 선택하세요.')
        const ids=[...new Set(input.userIds.map(uuid))]
        for(const target of ids) requireThat(db.prepare('SELECT id FROM users WHERE id=? AND active=1').get(target),'사용할 수 없는 교직원 계정입니다.')
        transaction(()=>{ for(const target of ids) db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)').run(id,target) })
      }
      return send(res,{ok:true})
    }
    const threadMatch=path.match(/^\/api\/channels\/([a-f0-9-]{36})\/threads\/([a-f0-9-]{36})(?:\/(read|follow))?$/i)
    if(threadMatch) {
      const [,channelId,rootId,operation]=threadMatch
      getChannel(channelId,user); const root=threadRoot(rootId,channelId,user)
      if(req.method==='GET' && !operation) {
        const value=new URL(req.url,'http://localhost').searchParams.get('after'), after=value===null?0:Number(value)
        requireThat(Number.isSafeInteger(after)&&after>=0,'답글 조회 위치를 확인해 주세요.')
        const rows=db.prepare('SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages WHERE parent_id=? AND seq>? ORDER BY seq LIMIT 101').all(rootId,after)
        const followed=Boolean(db.prepare('SELECT followed FROM thread_subscriptions WHERE message_id=? AND user_id=?').get(rootId,user.id)?.followed)
        return send(res,{root:messageView(root,user),messages:rows.slice(0,100).map(message=>messageView(message,user)),hasMore:rows.length>100,followed})
      }
      if(req.method==='POST' && operation) {
        const input=await body(req); user=actor(req); requireJoined(channelId,user)
        if(operation==='read') {
          requireThat(Number.isSafeInteger(input.throughSeq) && (input.throughSeq===root.seq || db.prepare('SELECT 1 FROM channel_messages WHERE parent_id=? AND seq=?').get(rootId,input.throughSeq)),'답글 읽음 위치를 확인해 주세요.')
          db.prepare('UPDATE thread_subscriptions SET last_seq=MAX(last_seq,?) WHERE message_id=? AND user_id=?').run(input.throughSeq,rootId,user.id)
          db.prepare('UPDATE mentions SET read=1 WHERE user_id=? AND message_id IN (SELECT id FROM channel_messages WHERE (parent_id=? OR id=?) AND seq<=?)').run(user.id,rootId,rootId,input.throughSeq)
        } else {
          requireThat(typeof input.followed==='boolean','답글 알림 상태를 확인해 주세요.')
          db.prepare('INSERT INTO thread_subscriptions VALUES (?,?,0,?) ON CONFLICT(message_id,user_id) DO UPDATE SET followed=excluded.followed').run(rootId,user.id,Number(input.followed))
        }
        return send(res,{ok:true})
      }
      throw new HttpError(405,'지원하지 않는 요청입니다.')
    }
    if (path === '/api/channels' && req.method === 'POST') {
      const input = await body(req)
      user = actor(req)
      const id = uuid(input.id)
      const existing = db.prepare('SELECT creator_id FROM channels WHERE id=?').get(id)
      if (existing) {
        requireThat(existing.creator_id === user.id, '요청 번호가 이미 사용 중입니다.', 409)
        return send(res, { id })
      }
      const name = text(input.name, '채널 이름', 60), description = text(input.description ?? '', '채널 설명', 500, true)
      requireThat(['school', 'private'].includes(input.visibility), '채널 공개 범위를 선택해 주세요.')
      requireThat(Array.isArray(input.memberIds) && input.memberIds.length <= 300, '채널 참여자를 확인해 주세요.')
      const members = [...new Set([user.id, ...input.memberIds.map(uuid)])]
      for (const member of members) requireThat(db.prepare('SELECT id FROM users WHERE id=? AND active=1').get(member), '사용할 수 없는 교직원 계정입니다.')
      transaction(() => {
        db.prepare('INSERT INTO channels VALUES (?,?,?,?,?,?)').run(id, user.id, name, description, input.visibility, now())
        if (input.defaultChannel || input.lockLeave) {
          requireThat(user.role === 'admin', '학교 관리자만 기본 채널을 지정할 수 있습니다.', 403)
          setDefaultChannel(db, { id, visibility: input.visibility }, input.defaultChannel, input.lockLeave ?? true, requireThat)
        }
        for (const member of (input.visibility === 'private' ? members : [user.id])) db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)').run(id, member)
      })
      return send(res, { id }, 201)
    }
    const channelUpload = path.match(/^\/api\/channels\/([a-f0-9-]{36})\/files$/i)
    if (channelUpload && req.method === 'POST') {
      const channelId = channelUpload[1]
      channelManager.requireWritable(channelId, user)
      requireThat(activeUploads < 4, '첨부 업로드가 몰리고 있습니다. 잠시 후 다시 시도해 주세요.', 429)
      activeUploads++
      try {
        const content = await body(req, MAX_FILE, true)
        user = actor(req); channelManager.requireWritable(channelId, user)
        requireThat(content.length > 0, '빈 파일은 첨부할 수 없습니다.')
        const fileId = uuid(req.headers['x-file-id'])
        let name
        try { name = text(decodeURIComponent(String(req.headers['x-file-name'] || '')), '파일 이름', 200) }
        catch { throw new HttpError(400, '파일 이름을 확인해 주세요.') }
        requireThat(!/[\\/\x00-\x1f]/.test(name) && name !== '.' && name !== '..', '파일 이름을 확인해 주세요.')
        const existing = db.prepare('SELECT channel_id,author_id,name,size,created_at AS createdAt FROM channel_files WHERE id=?').get(fileId)
        if (existing) {
          requireThat(existing.channel_id === channelId && existing.author_id === user.id, '요청 번호가 이미 사용 중입니다.', 409)
          return send(res, { id: fileId, name: existing.name, size: existing.size, createdAt: existing.createdAt })
        }
        // Abandoned drafts expire after one day; sent attachments never expire here.
        db.prepare('DELETE FROM channel_files WHERE message_id IS NULL AND created_at<?').run(new Date(Date.now() - 86400000).toISOString())
        requireThat(db.prepare('SELECT COUNT(*) AS n FROM channel_files WHERE author_id=? AND message_id IS NULL').get(user.id).n < 25, '보내지 않은 첨부가 많습니다. 다른 채널의 첨부를 보내거나 빼 주세요.', 429)
        const createdAt = now()
        db.prepare('INSERT INTO channel_files VALUES (?,?,?,NULL,?,?,?,?)').run(fileId, channelId, user.id, name, content.length, content, createdAt)
        return send(res, { id: fileId, name, size: content.length, createdAt }, 201)
      } finally { activeUploads-- }
    }
    const channelFile = path.match(/^\/api\/channel-files\/([a-f0-9-]{36})$/i)
    if (channelFile) {
      const id = channelFile[1]
      const metadata = db.prepare('SELECT channel_id,author_id,message_id FROM channel_files WHERE id=?').get(id)
      requireThat(metadata, '파일을 찾을 수 없습니다.', 404)
      getChannel(metadata.channel_id, user)
      if (req.method === 'DELETE') {
        requireThat(metadata.author_id === user.id && !metadata.message_id, '보내기 전 본인의 첨부만 뺄 수 있습니다.', 403)
        db.prepare('DELETE FROM channel_files WHERE id=?').run(id)
        return send(res, { ok: true })
      }
      requireThat(req.method === 'GET', '지원하지 않는 요청입니다.', 405)
      requireThat(metadata.message_id, '아직 전송되지 않은 파일입니다.', 404)
      announcements.requireMessage(metadata.message_id,user)
      const file = db.prepare('SELECT name,size,content FROM channel_files WHERE id=?').get(id)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` })
      return res.end(Buffer.from(file.content))
    }
    const channelMatch = path.match(/^\/api\/channels\/([a-f0-9-]{36})\/(messages|read)$/i)
    if (channelMatch) {
      const id = channelMatch[1], operation = channelMatch[2]
      getChannel(id, user)
      if (operation === 'messages' && req.method === 'GET') {
        const catchup = new URL(req.url,'http://localhost').searchParams.get('catchup')==='1'
        if(catchup) {
          const read=db.prepare('SELECT last_seq FROM channel_reads WHERE channel_id=? AND user_id=?').get(id,user.id)?.last_seq || 0
          const first=db.prepare(`SELECT seq FROM channel_messages m WHERE channel_id=? AND parent_id IS NULL AND author_id<>? AND seq>? AND ${announcements.visibleSql('m.id',user)} ORDER BY seq LIMIT 1`).get(id,user.id,read)
          if(first) {
            const rows=db.prepare(`SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages m WHERE channel_id=? AND parent_id IS NULL AND seq>=? AND ${announcements.visibleSql('m.id',user)} ORDER BY seq LIMIT 101`).all(id,first.seq)
            const batch=rows.slice(0,100)
            return send(res,{messages:batch.map(message=>messageView(message,user)),nextAfter:batch.at(-1).seq,hasMore:db.prepare(`SELECT 1 FROM channel_messages m WHERE channel_id=? AND parent_id IS NULL AND seq<? AND ${announcements.visibleSql('m.id',user)}`).get(id,first.seq)!==undefined,moreNewer:rows.length>100,unreadFrom:first.seq})
          }
        }
        const beforeValue = new URL(req.url, 'http://localhost').searchParams.get('before')
        const afterValue = new URL(req.url, 'http://localhost').searchParams.get('after')
        if (afterValue !== null) {
          const after = Number(afterValue)
          requireThat(beforeValue === null && Number.isSafeInteger(after) && after >= 0, '대화 조회 위치를 확인해 주세요.')
          const rows = db.prepare(`SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages m WHERE channel_id=? AND seq>? AND ${announcements.visibleSql('COALESCE(m.parent_id,m.id)',user)} ORDER BY seq LIMIT 101`).all(id, after)
          const batch=rows.slice(0,100)
          return send(res, { messages: batch.filter(m=>!m.parentId).map(message=>messageView(message,user)), threadUpdates:[...new Set(batch.filter(m=>m.parentId).map(m=>m.parentId))].map(threadSummary), nextAfter:batch.at(-1)?.seq ?? after, hasMore: rows.length > 100 })
        }
        const before = beforeValue === null ? Number.MAX_SAFE_INTEGER : Number(beforeValue)
        requireThat(Number.isSafeInteger(before) && before > 0, '대화 조회 위치를 확인해 주세요.')
        const rows = db.prepare(`SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages m WHERE channel_id=? AND parent_id IS NULL AND seq<? AND ${announcements.visibleSql('m.id',user)} ORDER BY seq DESC LIMIT 101`).all(id, before)
        return send(res, { messages: rows.slice(0, 100).reverse().map(message=>messageView(message,user)), nextAfter: db.prepare(`SELECT COALESCE(MAX(seq),0) AS seq FROM channel_messages m WHERE channel_id=? AND ${announcements.visibleSql('COALESCE(m.parent_id,m.id)',user)}`).get(id).seq, hasMore: rows.length > 100 })
      }
      if (req.method === 'POST') {
        const input = await body(req)
        user = actor(req); requireJoined(id, user)
        if (operation === 'read') {
          requireThat(Number.isSafeInteger(input.throughSeq) && db.prepare('SELECT 1 FROM channel_messages WHERE channel_id=? AND seq=?').get(id, input.throughSeq), '대화 읽음 위치를 확인해 주세요.')
          db.prepare('INSERT INTO channel_reads VALUES (?,?,?) ON CONFLICT(channel_id,user_id) DO UPDATE SET last_seq=MAX(last_seq,excluded.last_seq)').run(id, user.id, input.throughSeq)
          db.prepare('UPDATE mentions SET read=1 WHERE user_id=? AND message_id IN (SELECT id FROM channel_messages WHERE channel_id=? AND parent_id IS NULL AND seq<=?)').run(user.id,id,input.throughSeq)
          return send(res, { ok: true })
        }
        channelManager.requireWritable(id,user)
        const messageId = uuid(input.id), message = text(input.body ?? '', '메시지', 5000, true)
        const parentId=input.parentId == null ? null : uuid(input.parentId)
        if(parentId) threadRoot(parentId,id,user)
        requireThat(id!==announcementChannelId || parentId, '학교공지는 공지 등록 버튼으로 작성해 주세요.')
        const fileIds = input.fileIds ?? []
        requireThat(Array.isArray(fileIds) && fileIds.length <= 5 && new Set(fileIds).size === fileIds.length, '첨부파일은 메시지당 최대 5개입니다.')
        fileIds.forEach(uuid)
        requireThat(message || fileIds.length, '메시지 또는 첨부파일을 추가해 주세요.')
        const existing = db.prepare('SELECT channel_id,author_id,seq,parent_id FROM channel_messages WHERE id=?').get(messageId)
        if (existing) {
          requireThat(existing.channel_id === id && existing.author_id === user.id && existing.parent_id === parentId, '요청 번호가 이미 사용 중입니다.', 409)
          return send(res, { id: messageId, seq: existing.seq, message: messageView(sentMessage.get(messageId), user) })
        }
        requireThat(input.mentionIds===undefined || Array.isArray(input.mentionIds),'멘션 대상을 확인하세요.')
        requireThat(input.notifyAll === undefined || typeof input.notifyAll === 'boolean', '알림 대상을 확인하세요.')
        const hasEveryone = input.poll === undefined && /(^|\s)@모두(?=$|\s|[.,!?，。！？])/u.test(message)
        requireThat(Boolean(input.notifyAll) === hasEveryone, '모두에게 알림 선택과 메시지 내용을 확인해 주세요.')
        requireThat(!input.notifyAll || !parentId, '모두에게 알림은 대화방의 새 메시지에서 사용할 수 있어요.')
        requireThat(!input.notifyAll || message.replace(/(^|\s)@모두(?=$|\s|[.,!?，。！？])/gu,'$1').trim() || fileIds.length, '함께 보낼 메시지나 파일을 추가해 주세요.')
        const individualMentionIds=[...new Set((input.mentionIds ?? []).map(uuid))]
        const mentionIds=[...individualMentionIds]
        requireThat(mentionIds.length<=130,'멘션 대상이 너무 많습니다.')
        for(const target of mentionIds) {
          const recipient=db.prepare('SELECT id,role FROM users WHERE id=? AND active=1').get(target)
          requireThat(recipient && joined(id,recipient) && (!parentId || announcements.canReadMessage(parentId,recipient)),'멘션 대상은 이 대화를 볼 수 있는 참여자여야 합니다.')
        }
        if (input.notifyAll) {
          // Resolve the audience on the server at send time, excluding inactive users and the sender.
          const recipients = id === generalId
            ? db.prepare('SELECT id FROM users WHERE active=1 AND id<>?').all(user.id)
            : db.prepare('SELECT u.id FROM users u JOIN channel_members cm ON cm.user_id=u.id WHERE cm.channel_id=? AND u.active=1 AND u.id<>?').all(id,user.id)
          for (const recipient of recipients) if (!mentionIds.includes(recipient.id)) mentionIds.push(recipient.id)
        }
        const inserted = transaction(() => {
          for (const fileId of fileIds) {
            const file = db.prepare('SELECT channel_id,author_id,message_id FROM channel_files WHERE id=?').get(fileId)
            requireThat(file && file.channel_id === id && file.author_id === user.id && !file.message_id, '첨부파일이 만료되었거나 사용할 수 없습니다. 빼고 다시 첨부해 주세요.', 409)
          }
          const result = db.prepare('INSERT INTO channel_messages(id,channel_id,author_id,body,created_at,parent_id) VALUES (?,?,?,?,?,?)').run(messageId, id, user.id, message, now(), parentId)
          if (input.poll !== undefined) {
            requireThat(id !== announcementChannelId && !parentId && message && message.length <= 160, '대화방에 160자 이내의 투표 질문을 입력해 주세요.')
            createPoll(db,messageId,input.poll,requireThat)
          }
          db.prepare('INSERT INTO thread_subscriptions VALUES (?,?,?,1) ON CONFLICT(message_id,user_id) DO UPDATE SET followed=1,last_seq=MAX(last_seq,excluded.last_seq)').run(parentId || messageId,user.id,Number(result.lastInsertRowid))
          if (!parentId && db.prepare('SELECT 1 FROM direct_conversations WHERE channel_id=?').get(id)) {
            for (const member of db.prepare('SELECT user_id FROM channel_members WHERE channel_id=?').all(id)) {
              db.prepare('INSERT OR IGNORE INTO thread_subscriptions VALUES (?,?,?,1)').run(messageId,member.user_id,Number(result.lastInsertRowid))
            }
          }
          for (const fileId of fileIds) db.prepare('UPDATE channel_files SET message_id=? WHERE id=?').run(messageId, fileId)
          for (const target of mentionIds) if (target !== user.id) {
            db.prepare('INSERT OR IGNORE INTO mentions(message_id,user_id) VALUES (?,?)').run(messageId,target)
            // A mention starts following the conversation; preserve an explicit opt-out.
            if (individualMentionIds.includes(target)) db.prepare('INSERT OR IGNORE INTO thread_subscriptions VALUES (?,?,?,1)').run(parentId || messageId,target,Number(result.lastInsertRowid)-1)
          }
          return result
        })
        return send(res, { id: messageId, seq: Number(inserted.lastInsertRowid), message: messageView(sentMessage.get(messageId), user) }, 201)
      }
    }
    if (req.method === 'POST' && path === '/api/notifications/read') {
      const input = await body(req)
      user = actor(req)
      if (input.ids !== undefined) {
        requireThat(Array.isArray(input.ids) && input.ids.length > 0 && input.ids.length <= 500 && input.ids.every(id => Number.isSafeInteger(id) && id > 0), '알림 번호를 확인하세요.')
        transaction(() => { for (const id of new Set(input.ids)) db.prepare('UPDATE notifications SET read=1 WHERE user_id=? AND id=?').run(user.id,id) })
      }
      else if(input.id!==undefined) { requireThat(Number.isSafeInteger(input.id)&&input.id>0,'알림 번호를 확인하세요.'); db.prepare('UPDATE notifications SET read=1 WHERE user_id=? AND id=?').run(user.id,input.id) }
      else { requireThat(Number.isSafeInteger(input.throughId) && input.throughId > 0, '알림 번호가 올바르지 않습니다.'); db.prepare('UPDATE notifications SET read=1 WHERE user_id=? AND id<=?').run(user.id, input.throughId) }
      return send(res, { ok: true })
    }
    if (path === '/api/profile' && req.method === 'PATCH') {
      const input = await body(req, 300_000)
      user = actor(req)
      requireThat(Object.keys(input).every(key => ['name', 'department', 'profile'].includes(key)), '본인 프로필에서 권한과 계정 상태를 변경할 수 없습니다.', 403)
      const name = text(input.name ?? user.name, '이름', 60), department = text(input.department ?? user.department, '부서', 60, true)
      const profile = profiles.prepare(input.profile, user.id)
      transaction(() => {
        db.prepare('UPDATE users SET name=?,department=? WHERE id=?').run(name, department, user.id)
        // Self-reported assignments cannot grant access to another team's events.
        const pending = db.prepare('INSERT OR IGNORE INTO calendar_pending VALUES(?,?)')
        if (user.role!=='admin') {
          if (department!==user.department) pending.run(user.id,'department')
          if (profile.grade!==(profiles.get(user.id).grade ?? null)) pending.run(user.id,'grade')
        }
        profiles.save(user.id, profile)
        syncCalendarDirectory(db)
      })
      return send(res, { user: publicUser(profiles.get(user.id)) })
    }
    const avatarMatch = path.match(/^\/api\/users\/([a-f0-9-]{36})\/avatar$/i)
    if (avatarMatch && req.method === 'GET') return send(res, profiles.avatar(avatarMatch[1], user))
    if (path === '/api/users/bulk' && req.method === 'POST') {
      requireThat(user.role === 'admin', '관리자 권한이 필요합니다.', 403)
      const { rows } = await body(req, 512_000)
      requireThat(Array.isArray(rows) && rows.length > 0 && rows.length <= 200, '한 번에 1~200명을 등록할 수 있습니다.')
      const prepared = [], names = new Set()
      const exists = db.prepare('SELECT 1 FROM users WHERE username=?')
      for (const row of rows) {
        requireThat(row && Number.isSafeInteger(row.line) && row.line >= 2, '엑셀 행 정보를 확인해 주세요.')
        try {
          const username = accountUsername(row.username)
          requireThat(!names.has(username) && !exists.get(username), '이미 사용 중이거나 중복된 아이디입니다.', 409)
          names.add(username)
          const name = text(row.name, '이름', 60), department = text(row.department ?? '', '부서', 60, true)
          prepared.push({ line: row.line, username, name, department, encoded: await passwordHash(row.password) })
        } catch (error) {
          if (error instanceof HttpError) throw new HttpError(error.status, String(row.line) + '행 · ' + error.message)
          throw error
        }
      }
      user = actor(req)
      requireThat(user.role === 'admin' && !user.must_change, '관리자 권한을 확인해 주세요.', 403)
      transaction(() => {
        const insert = db.prepare("INSERT INTO users VALUES (?,?,?,?,'member',1,1,?)")
        const joinChannel = db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)')
        for (const row of prepared) {
          requireThat(!exists.get(row.username), String(row.line) + '행 · 이미 사용 중인 아이디입니다.', 409)
          const id = randomUUID()
          insert.run(id, row.username, row.name, row.department, row.encoded)
          joinChannel.run(announcementChannelId, id)
        }
        syncCalendarDirectory(db)
      })
      return send(res, { count: prepared.length }, 201)
    }
    if (path === '/api/users' && req.method === 'POST') {
      requireThat(user.role === 'admin', '관리자만 교직원을 등록할 수 있습니다.', 403)
      const input = await body(req, 300_000)
      const username = accountUsername(input.username)
      const name = text(input.name, '이름', 60), department = text(input.department ?? '', '부서', 60, true)
      const role = input.role ?? 'member'
      requireThat(['admin', 'member', 'timetable_manager'].includes(role), '계정 권한을 확인해 주세요.')
      const profile = input.profile ? profiles.prepare(input.profile, '', false) : null
      const encoded = await passwordHash(input.password)
      user = actor(req)
      requireThat(user.role === 'admin', '관리자 권한이 필요합니다.', 403)
      requireThat(!db.prepare('SELECT id FROM users WHERE username=?').get(username), '이미 사용 중인 아이디입니다.', 409)
      const id = randomUUID()
      transaction(() => {
        db.prepare('INSERT INTO users VALUES (?,?,?,?,?,1,1,?)').run(id, username, name, department, role, encoded)
        db.prepare('INSERT OR IGNORE INTO channel_members VALUES (?,?)').run(announcementChannelId,id)
        if (profile) profiles.save(id, profile)
        syncCalendarDirectory(db)
      })
      return send(res, { id }, 201)
    }
    const userMatch = path.match(/^\/api\/users\/([a-f0-9-]{36})$/i)
    if (userMatch && req.method === 'PATCH') {
      const input = await body(req, 300_000)
      requireThat(user.role === 'admin', '관리자 권한이 필요합니다.', 403)
      requireThat(userMatch[1] !== user.id, '본인 계정은 이 화면에서 변경할 수 없습니다.')
      const target = db.prepare('SELECT * FROM users WHERE id=?').get(userMatch[1])
      requireThat(target, '계정을 찾을 수 없습니다.', 404)
      const encoded = input.password ? await passwordHash(input.password) : null
      user = actor(req)
      requireThat(user.role === 'admin', '관리자 권한이 필요합니다.', 403)
      const role = input.role ?? target.role
      requireThat(['admin', 'member', 'timetable_manager'].includes(role) && (input.active === undefined || typeof input.active === 'boolean'), '계정 상태를 확인해 주세요.')
      const name = text(input.name ?? target.name, '이름', 60), department = text(input.department ?? target.department, '부서', 60, true)
      const profile = input.profile ? profiles.prepare(input.profile, target.id) : null
      transaction(() => {
        if (profile) profiles.save(target.id, profile)
        db.prepare('UPDATE users SET name=?,department=?,role=?,active=? WHERE id=?').run(name, department, role, input.active === undefined ? target.active : Number(input.active), target.id)
        if (encoded) db.prepare('UPDATE users SET password=?,must_change=1 WHERE id=?').run(encoded, target.id)
        const approve = db.prepare('DELETE FROM calendar_pending WHERE user_id=? AND field=?')
        if (input.department!==undefined) approve.run(target.id,'department')
        if (input.profile?.grade!==undefined) approve.run(target.id,'grade')
        syncCalendarDirectory(db)
        if (encoded || input.active === false || role !== target.role) db.prepare('DELETE FROM sessions WHERE user_id=?').run(target.id)
      })
      return send(res, { ok: true })
    }
    if (path === '/api/tasks' && req.method === 'POST') {
      const input = await body(req, MAX_RICH_TASK_BYTES + maxDocumentBody)
      user = actor(req)
      const id = uuid(input.id)
      const existing = db.prepare('SELECT creator_id FROM tasks WHERE id=?').get(id)
      if (existing) {
        requireThat(existing.creator_id === user.id, '요청 번호가 이미 사용 중입니다.', 409)
        return send(res, { id })
      }
      let richDescription
      try { richDescription = validateRichTask(input.richDescription) } catch(error) { throw new HttpError(400,error.message) }
      const title = text(input.title, '제목', 160), description = text(richDescription ? richTaskText(richDescription) : input.description ?? '', '내용', 20_000, true)
      requireThat(['shared', 'submission'].includes(input.kind), '업무 종류를 선택해 주세요.')
      requireThat(Array.isArray(input.assigneeIds) && input.assigneeIds.length > 0 && input.assigneeIds.length <= 300, '담당자를 선택해 주세요.')
      const assignees = [...new Set(input.assigneeIds.map(uuid))]
      requireThat(input.kind !== 'shared' || assignees.length === 1, '공동 업무에는 책임 담당자를 한 명 지정해 주세요.')
      requireThat(input.participantIds === undefined || (Array.isArray(input.participantIds) && input.participantIds.length <= 300), '참여자를 확인해 주세요.')
      const participants = [...new Set((input.participantIds ?? []).map(uuid))].filter((id) => !assignees.includes(id))
      requireThat(input.kind !== 'submission' || participants.length === 0, '개별 제출 요청에는 제출 대상자만 지정해 주세요.')
      for (const member of [...assignees, ...participants]) requireThat(db.prepare('SELECT id FROM users WHERE id=? AND active=1').get(member), '사용할 수 없는 교직원 계정입니다.')
      requireThat(input.collectionColumns == null || input.kind === 'submission', '바로 입력형은 개별 제출에서 사용해 주세요.')
      const collectionColumns = input.collectionColumns == null ? null : collection.columns(input.collectionColumns)
      requireThat(input.submissionCheck === undefined || typeof input.submissionCheck === 'boolean', '제출 확인 설정을 확인해 주세요.')
      const template = input.documentTemplate
      requireThat(template == null || input.kind === 'submission' && !collectionColumns && !input.submissionCheck, '문서 양식은 개별 문서 제출 업무에서 사용해 주세요.')
      const templateBytes = template == null ? null : documents.decode(template)
      const submissionCheck = input.submissionCheck === true
      requireThat(!submissionCheck || (input.kind === 'submission' && !collectionColumns), '제출 확인은 표 취합이나 공동 업무와 함께 사용할 수 없습니다.')
      const [date, time] = due(input)
      const sharedChannelId = input.sharedChannelId ? uuid(input.sharedChannelId) : null
      if (sharedChannelId) { requireThat(input.kind === 'shared','개별 제출 요청은 채널 전체에 공유할 수 없습니다.'); channelManager.requireWritable(sharedChannelId,user) }
      const sourceMessageId = input.sourceMessageId ? uuid(input.sourceMessageId) : null
      if (sourceMessageId) {
        const source = db.prepare('SELECT channel_id FROM channel_messages WHERE id=?').get(sourceMessageId)
        requireThat(source,'원본 대화를 찾을 수 없습니다.',404); getChannel(source.channel_id,user); announcements.requireMessage(sourceMessageId,user)
      }
      requireThat(input.remindersEnabled === undefined || typeof input.remindersEnabled === 'boolean','마감 알림 설정을 확인해 주세요.')
      transaction(() => {
        const timestamp = now()
        db.prepare('INSERT INTO tasks(id,creator_id,title,description,kind,due_date,due_time,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, user.id, title, description, input.kind, date, time, timestamp, timestamp)
        requireThat(input.approvalRequired===undefined || typeof input.approvalRequired==='boolean','완료 승인 설정을 확인하세요.')
        db.prepare('UPDATE tasks SET rich_description=? WHERE id=?').run(richDescription ? JSON.stringify(richDescription) : null,id)
        db.prepare('UPDATE tasks SET submission_check=?,approval_required=? WHERE id=?').run(Number(submissionCheck), submissionCheck ? 0 : input.kind==='submission' ? 1 : Number(input.approvalRequired ?? true),id)
        db.prepare('UPDATE tasks SET shared_channel_id=?,source_message_id=?,reminders_enabled=? WHERE id=?').run(sharedChannelId,sourceMessageId,Number(input.remindersEnabled ?? false),id)
        for (const member of assignees) db.prepare('INSERT INTO members(task_id,user_id,role) VALUES (?,?,?)').run(id, member, 'assignee')
        for (const member of participants) db.prepare('INSERT INTO members(task_id,user_id,role) VALUES (?,?,?)').run(id, member, 'participant')
        if (templateBytes) documents.create(id, user.id, template, templateBytes)
        if (collectionColumns) db.prepare('INSERT INTO task_forms(task_id,columns_json) VALUES (?,?)').run(id, JSON.stringify(collectionColumns))
        announce(id, user.id, '새 업무가 등록되었습니다.')
      })
      return send(res, { id }, 201)
    }
    const documentMatch = /^\/api\/tasks\/([a-f0-9-]{36})\/document\/(template|[a-f0-9-]{36})$/i.exec(path)
    if (documentMatch) {
      const [, id, target] = documentMatch
      const owner = target === 'template' ? '' : target
      let task = getTask(id, user)
      requireThat(task.document_name, '문서 양식 업무가 아닙니다.', 404)
      if (req.method === 'GET') return send(res, documents.read(task, user, owner))
      requireThat(req.method === 'PUT', '지원하지 않는 문서 요청입니다.', 405)
      requireThat(owner ? owner === user.id : task.creator_id === user.id, '문서를 변경할 권한이 없습니다.', 403)
      const input = await body(req, maxDocumentBody)
      user = actor(req)
      task = getTask(id, user)
      return send(res, documents.save(task, user, owner, input, uuid(input.operation)))
    }
    const collectionMatch = path.match(/^\/api\/tasks\/([a-f0-9-]{36})\/collection(\/export)?$/i)
    if (collectionMatch) {
      const id = collectionMatch[1]
      let task = getTask(id, user)
      if (collectionMatch[2]) requireThat(req.method === 'GET', '지원하지 않는 요청입니다.', 405)
      if (collectionMatch[2]) requireThat(task.creator_id === user.id, '요청자만 전체 자료를 내려받을 수 있습니다.', 403)
      if (req.method === 'GET') return send(res, collection.view(task, user))
      requireThat(req.method === 'POST', '지원하지 않는 요청입니다.', 405)
      const input = await body(req)
      user = actor(req); task = getTask(id, user)
      requireThat(!task.archived, '보관된 업무는 복원한 뒤 변경하세요.', 409)
      const member = task.members.find(m => m.role === 'assignee' && m.userId === user.id)
      requireThat(member, '제출 대상자만 본인의 자료를 입력할 수 있습니다.', 403)
      requireThat(member.status !== 'done', '확인 완료된 자료는 요청자가 재개한 뒤 수정할 수 있습니다.', 409)
      const fields = collection.schema(id)
      requireThat(fields, '바로 입력형 업무가 아닙니다.', 400)
      const rows = collection.validateRows(input.rows, fields)
      const previous = db.prepare('SELECT version FROM task_responses WHERE task_id=? AND user_id=?').get(id,user.id)
      requireThat(Number.isSafeInteger(input.responseVersion) && input.responseVersion === (previous?.version || 0), '다른 창에서 자료가 변경되었습니다. 입력 내용을 복사한 뒤 최신 자료를 다시 불러와 주세요.', 409)
      transaction(() => {
        db.prepare(`INSERT INTO task_responses(task_id,user_id,rows_json,version,updated_at) VALUES (?,?,?,?,?)
          ON CONFLICT(task_id,user_id) DO UPDATE SET rows_json=excluded.rows_json,version=excluded.version,updated_at=excluded.updated_at`).run(id,user.id,JSON.stringify(rows),input.responseVersion+1,now())
        db.prepare("UPDATE members SET status='review' WHERE task_id=? AND user_id=?").run(id,user.id)
        db.prepare("UPDATE tasks SET status='review' WHERE id=?").run(id)
        touch(id); announce(id,user.id,`${user.name}님이 입력 자료를 제출했습니다.`,{memberId:user.id})
      })
      return send(res, collection.view(getTask(id,user),user))
    }
    const correctionMatch = path.match(/^\/api\/tasks\/([a-f0-9-]{36})\/corrections(?:\/(resolve))?$/i)
    if (correctionMatch && req.method === 'POST') {
      const input = await body(req)
      transaction(() => {
        user = actor(req)
        const task = getTask(correctionMatch[1], user)
        if (correctionMatch[2]) corrections.resolve(task, user, input)
        else corrections.request(task, user, input)
      })
      return send(res, { ok: true })
    }
    const taskMatch = path.match(/^\/api\/tasks\/([a-f0-9-]{36})(?:\/(status|comments|files))?$/i)
    if (taskMatch) {
      const id = taskMatch[1], operation = taskMatch[2]
      let task = getTask(id, user)
      if (operation === 'files' && req.method === 'POST') {
        requireThat(activeUploads < 4, '첨부 업로드가 몰리고 있습니다. 잠시 후 다시 시도해 주세요.', 429)
        activeUploads++
        try {
          const content = await body(req, MAX_FILE, true)
          requireThat(content.length > 0, '빈 파일은 첨부할 수 없습니다.')
          user = actor(req); task = getTask(id, user)
          const conversationId = writeConversation(task, user, req.headers['x-conversation-id'])
          const fileId = uuid(req.headers['x-file-id'])
          const name = text(decodeURIComponent(String(req.headers['x-file-name'] || '')), '파일 이름', 200)
          requireThat(!/[\\/\x00-\x1f]/.test(name) && name !== '.' && name !== '..', '파일 이름을 확인해 주세요.')
          const existing = db.prepare('SELECT task_id,author_id,conversation_id FROM files WHERE id=?').get(fileId)
          if (existing) {
            requireThat(existing.task_id === id && existing.author_id === user.id && existing.conversation_id === conversationId, '요청 번호가 이미 사용 중입니다.', 409)
            return send(res, { id: fileId })
          }
          transaction(() => {
            db.prepare('INSERT INTO files(id,task_id,author_id,name,size,content,created_at,conversation_id) VALUES (?,?,?,?,?,?,?,?)').run(fileId, id, user.id, name, content.length, content, now(), conversationId)
            touch(id); announce(id, user.id, '업무에 파일이 첨부되었습니다.', { conversationId })
          })
          return send(res, { id: fileId }, 201)
        } finally { activeUploads-- }
      }
      requireThat(['PATCH', 'POST'].includes(req.method), '지원하지 않는 요청입니다.', 405)
      const input = await body(req, (!operation && req.method === 'PATCH' || operation === 'comments') ? MAX_RICH_TASK_BYTES : 100_000)
      user = actor(req); task = getTask(id, user)
      if (!operation && req.method === 'PATCH') {
        requireThat(task.creator_id === user.id, '등록자만 업무 내용을 변경할 수 있습니다.', 403)
        requireThat(!task.archived, '보관된 업무는 복원한 뒤 변경하세요.', 409)
        version(task, input)
        requireThat(input.collectionColumns === undefined && (input.kind === undefined || input.kind === task.kind), '등록 후에는 제출 방식과 입력 항목을 변경할 수 없습니다.')
        requireThat(input.submissionCheck === undefined || input.submissionCheck === Boolean(task.submission_check), '등록 후에는 제출 방식을 변경할 수 없습니다.')
        let nextCollectionColumns
        if (input.collectionExamples !== undefined) {
          const fields = collection.schema(id)
          requireThat(fields && Array.isArray(input.collectionExamples) && input.collectionExamples.length === fields.length && input.collectionExamples.every(v => typeof v === 'string'), '기존 표의 열 개수에 맞게 예시 값을 입력해 주세요.')
          nextCollectionColumns = collection.columns(fields.map((field, index) => ({ ...field, example: input.collectionExamples[index] })))
        }
        const [date, time] = due(input)
        let richDescription
        try { richDescription = validateRichTask(input.richDescription) } catch(error) { throw new HttpError(400,error.message) }
        const title = text(input.title, '제목', 160), description = text(richDescription ? richTaskText(richDescription) : input.description ?? '', '내용', 20_000, true)
        requireThat(input.remindersEnabled === undefined || typeof input.remindersEnabled === 'boolean','마감 알림 설정을 확인해 주세요.')
        const nextAssignee = input.assigneeId === undefined ? null : uuid(input.assigneeId)
        let additions = []
        if (input.additionalAssigneeIds !== undefined) {
          requireThat(task.kind === 'submission' && Array.isArray(input.additionalAssigneeIds) && input.additionalAssigneeIds.length <= 300, '추가할 제출 대상자를 확인해 주세요.')
          const existing = new Set(task.members.filter(m => m.role === 'assignee').map(m => m.userId))
          additions = [...new Set(input.additionalAssigneeIds.map(uuid))].filter(member => !existing.has(member))
          requireThat(existing.size + additions.length <= 300, '제출 대상자는 300명까지 선택할 수 있습니다.')
          for (const member of additions) requireThat(db.prepare('SELECT id FROM users WHERE id=? AND active=1').get(member), '사용할 수 없는 교직원 계정입니다.')
        }
        if (nextAssignee) {
          requireThat(task.kind === 'shared','개별 제출 대상자는 등록 후 변경할 수 없습니다.')
          const currentAssignee=task.members.find(member=>member.role==='assignee')?.userId
          if (nextAssignee !== currentAssignee) {
            requireThat(task.status !== 'done','완료한 업무는 재개한 뒤 담당자를 변경하세요.')
            requireThat(db.prepare('SELECT id FROM users WHERE id=? AND active=1').get(nextAssignee),'사용할 수 없는 교직원 계정입니다.')
          }
        }
        transaction(() => {
          db.prepare('UPDATE tasks SET title=?,description=?,due_date=?,due_time=? WHERE id=?').run(title, description, date, time, id)
          if(input.richDescription !== undefined || description !== task.description) db.prepare('UPDATE tasks SET rich_description=? WHERE id=?').run(richDescription ? JSON.stringify(richDescription) : null,id)
          if (nextCollectionColumns) db.prepare('UPDATE task_forms SET columns_json=? WHERE task_id=?').run(JSON.stringify(nextCollectionColumns), id)
          if(input.approvalRequired!==undefined) { requireThat(typeof input.approvalRequired==='boolean','완료 승인 설정을 확인하세요.'); db.prepare('UPDATE tasks SET approval_required=? WHERE id=?').run(task.submission_check?0:task.kind==='submission'?1:Number(input.approvalRequired),id) }
          if (input.remindersEnabled !== undefined) db.prepare('UPDATE tasks SET reminders_enabled=? WHERE id=?').run(Number(input.remindersEnabled),id)
          if (additions.length) {
            const add = db.prepare("INSERT INTO members(task_id,user_id,role) VALUES (?,?,'assignee')")
            for (const member of additions) add.run(id, member)
            if (task.status === 'done') db.prepare("UPDATE tasks SET status='doing' WHERE id=?").run(id)
          }
          if (nextAssignee && !task.members.some(m => m.userId === nextAssignee && m.role === 'assignee')) {
            db.prepare("UPDATE members SET role='participant' WHERE task_id=? AND role='assignee'").run(id)
            db.prepare("INSERT INTO members(task_id,user_id,role) VALUES (?,?,'assignee') ON CONFLICT(task_id,user_id) DO UPDATE SET role='assignee'").run(id,nextAssignee)
          }
          touch(id); announce(id, user.id, nextAssignee && !task.members.some(member=>member.role==='assignee'&&member.userId===nextAssignee) ? '책임 담당자가 변경되었습니다. 이전 담당자는 참여자로 유지됩니다.' : '업무 내용 또는 기한이 변경되었습니다.')
        })
        return send(res, { ok: true })
      }
      if (operation === 'status' && req.method === 'POST') {
        requireThat(!task.archived,'보관된 업무는 복원한 뒤 변경하세요.',409)
        version(task, input)
        requireThat(STATES.includes(input.status), '업무 상태를 확인해 주세요.')
        const creator = task.creator_id === user.id
        if (task.kind === 'shared') {
          const responsible = task.members.some((m) => m.userId === user.id && m.role === 'assignee')
          requireThat(creator || responsible, '등록자 또는 책임 담당자만 상태를 변경할 수 있습니다.', 403)
          requireThat(creator || !task.approval_required || (input.status !== 'done' && task.status !== 'done'), '최종 완료와 재개는 등록자가 처리합니다.', 403)
          transaction(() => {
            db.prepare('UPDATE tasks SET status=? WHERE id=?').run(input.status, id)
            touch(id); announce(id, user.id, '업무 진행 상태가 변경되었습니다.')
          })
        } else {
          const memberId = uuid(input.memberId)
          const member = task.members.find((m) => m.userId === memberId && m.role === 'assignee')
          requireThat(member && (creator || memberId === user.id), '본인의 제출 상태만 변경할 수 있습니다.', 403)
          if (task.document_name && ['review','done'].includes(input.status)) requireThat(documents.hasSubmission(id,memberId), '양식 문서를 작성해 제출해 주세요.')
          if (collection.schema(id) && ['review','done'].includes(input.status)) requireThat(db.prepare('SELECT 1 FROM task_responses WHERE task_id=? AND user_id=?').get(id,memberId), '표에 자료를 입력하고 제출한 뒤 상태를 변경해 주세요.')
          if (task.submission_check) requireThat(['todo','done'].includes(input.status), '제출 확인은 미제출 또는 제출 완료로 표시해 주세요.')
          else requireThat(creator || (input.status !== 'done' && member.status !== 'done'), '제출 확인과 재개는 등록자가 처리합니다.', 403)
          transaction(() => {
            db.prepare('UPDATE members SET status=? WHERE task_id=? AND user_id=?').run(input.status, id, memberId)
            updateSubmissionStatus(db,id)
            touch(id); announce(id, user.id, task.submission_check ? (input.status === 'done' ? '제출 완료로 표시했습니다.' : '제출 표시를 취소했습니다.') : '개별 제출 상태가 변경되었습니다.', { memberId })
          })
        }
        return send(res, { ok: true })
      }
      if (operation === 'comments' && req.method === 'POST') {
        const conversationId = writeConversation(task, user, input.conversationId)
        requireThat(input.richBody == null || conversationId === 'all', '서식 안내는 전체 안내에서 작성해 주세요.')
        let richBody
        try { richBody = validateRichTask(input.richBody) } catch(error) { throw new HttpError(400,error.message) }
        const commentId = uuid(input.id), comment = text(richBody ? richTaskText(richBody) : input.body, '안내', 5000)
        const existing = db.prepare('SELECT task_id,author_id,conversation_id FROM comments WHERE id=?').get(commentId)
        if (existing) {
          requireThat(existing.task_id === id && existing.author_id === user.id && existing.conversation_id === conversationId, '요청 번호가 이미 사용 중입니다.', 409)
          return send(res, { id: commentId })
        }
        transaction(() => {
          db.prepare('INSERT INTO comments(id,task_id,author_id,body,created_at,conversation_id,rich_body) VALUES (?,?,?,?,?,?,?)').run(commentId, id, user.id, comment, now(), conversationId,richBody?JSON.stringify(richBody):null)
          touch(id); announce(id, user.id, `${user.name}님이 답글을 남겼습니다.`, { commentId, conversationId })
        })
        return send(res, { id: commentId }, 201)
      }
    }
    const fileMatch = path.match(/^\/api\/files\/([a-f0-9-]{36})$/i)
    if (fileMatch && req.method === 'GET') {
      const metadata = db.prepare('SELECT task_id,author_id,conversation_id FROM files WHERE id=?').get(fileMatch[1])
      requireThat(metadata, '파일을 찾을 수 없습니다.', 404)
      const task = getTask(metadata.task_id, user)
      requireThat(canReadConversation(task, user, metadata.conversation_id), '이 대화의 파일은 열 수 없습니다.', 403)
      const file = db.prepare('SELECT * FROM files WHERE id=?').get(fileMatch[1])
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': file.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}` })
      return res.end(Buffer.from(file.content))
    }
    throw new HttpError(404, '지원하지 않는 요청입니다.')
  }
  const listener = (req, res) => {
    if (allowlist) {
      const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '')
      if (!ip || !isIPv4(ip) || !allowlist.check(ip)) {
        send(res, { error: '이 네트워크에서 접속할 수 없습니다.' }, 403)
        return
      }
    }
    handle(req, res).catch((error) => {
      if (res.headersSent || res.destroyed) return
      if (!(error instanceof HttpError)) console.error('School API failure:', error.code || error.name)
      send(res, { error: error instanceof HttpError ? error.message : '서버에서 요청을 처리하지 못했습니다.' }, error instanceof HttpError ? error.status : 500)
    })
  }
  const server = tls ? httpsServer(tls, listener) : httpServer(listener)
  let reminderTimer, heartbeat, auditTimer
  server.closeSchoolEvents = () => {
    clearTimeout(flushTimer)
    flushTimer = undefined
    for (const stream of streams) stream.res.destroy()
    streams.clear()
  }
  server.on('listening', () => {
    const tick = () => { try { runReminders() } catch (error) { console.error('School reminder failure:',error.code || error.name) } }
    admin.pruneAudit()
    auditTimer = setInterval(admin.pruneAudit, 3600_000)
    auditTimer.unref()
    tick(); reminderTimer = setInterval(tick,60_000); reminderTimer.unref()
    heartbeat = setInterval(() => { for (const stream of streams) writeSignal(stream, ': heartbeat\n\n') }, 20_000)
    heartbeat.unref()
  })
  server.on('close', () => { clearInterval(auditTimer); clearInterval(reminderTimer); clearInterval(heartbeat); server.closeSchoolEvents() })
  server.requestTimeout = 60_000
  server.headersTimeout = 15_000
  return server
}

export function backupDatabase(databasePath, destination) {
  requireThat(existsSync(databasePath), '백업할 데이터베이스를 찾을 수 없습니다.')
  requireThat(!existsSync(destination), '백업 파일이 이미 존재합니다.')
  mkdirSync(dirname(resolve(destination)), { recursive: true })
  const db = new DatabaseSync(databasePath)
  try { db.exec('PRAGMA busy_timeout=15000'); db.prepare('VACUUM INTO ?').run(resolve(destination)) } finally { db.close() }
}

async function main() {
  const configPath = resolve(process.argv[process.argv.indexOf('--config') + 1] || 'server.json')
  requireThat(process.argv.includes('--config'), '--config server.json 경로를 지정해 주세요.')
  const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
  const relativePath = (path) => resolve(dirname(configPath), path)
  const databasePath = relativePath(config.database || 'data/school.sqlite')
  if (process.argv.includes('--backup')) {
    const destination = process.argv[process.argv.indexOf('--backup') + 1]
    requireThat(destination, '백업 경로를 지정해 주세요.')
    backupDatabase(databasePath, resolve(destination))
    console.log('백업을 저장했습니다.'); return
  }
  const initializing = process.argv.includes('--init')
  const host = initializing ? config.host || '127.0.0.1' : resolveSchoolHost(config)
  const addressIssue = initializing ? '' : listenAddressIssue(host)
  requireThat(!addressIssue, addressIssue)
  const db = openStore(databasePath)
  if (initializing) {
    try { await initializeAdmin(db, process.env.SCHOOL_ADMIN_USER || 'admin', process.env.SCHOOL_ADMIN_PASSWORD, process.env.SCHOOL_ADMIN_NAME || '학교 관리자'); console.log('관리자 계정을 생성했습니다.') } finally { db.close() }
    return
  }
  requireThat(db.prepare('SELECT id FROM users LIMIT 1').get(), '먼저 관리자 계정을 초기화해 주세요.')
  const port = config.port ?? 7443
  requireThat(Number.isInteger(port) && port > 0 && port <= 65535, '서버 포트를 확인해 주세요.')
  const origin = schoolOrigin(config, host)
  const tls = schoolTls(configPath, config, host)
  const server = createSchoolServer({ db, tls, calendarKeyPath: relativePath('calendar-secrets.key'), releaseDirectory: resolve(dirname(databasePath), 'releases'), releasePublisher: config.releasePublisher, allowedNetworks: config.allowedNetworks })
  let loopback
  if (config.loopbackHttp === true && isSchoolLanIPv4(host)) {
    requireThat(networkAllowlist(config.allowedNetworks)?.check('127.0.0.1'), '로컬 접속을 병행하려면 허용 대역에 127.0.0.1/32를 포함해 주세요.')
    loopback = httpsServer(tls, server.listeners('request')[0])
    loopback.requestTimeout = server.requestTimeout
    loopback.headersTimeout = server.headersTimeout
  }
  const listeners = loopback ? [server, loopback] : [server]
  try {
    await listenOn(server, port, host)
    if (loopback) await listenOn(loopback, port, '127.0.0.1')
  } catch (error) {
    await Promise.all(listeners.filter(listener => listener.listening).map(listener => new Promise(resolve => listener.close(resolve))))
    db.close()
    throw error
  }
  console.log(`학교 서버 실행: ${origin}`)
  const renew = setInterval(() => {
    try {
      const next = schoolTls(configPath, config, host)
      for (const listener of listeners) listener.setSecureContext(next)
    } catch (error) { console.error('학교 서버 인증서 갱신 실패:', error.message) }
  }, 3600_000)
  renew.unref()
  const discovery = await startSchoolDiscovery({ host, port, origin, allowlist: networkAllowlist(config.allowedNetworks) }).catch(error => {
    console.warn(`자동 검색을 시작할 수 없습니다. 주소를 직접 입력해 접속하세요. (${error.message})`)
  })
  let stopping = false
  function stop() {
    if (stopping) return
    stopping = true
    clearInterval(renew)
    server.closeSchoolEvents()
    discovery?.close()
    let remaining = listeners.length
    for (const listener of listeners) listener.close(() => {
      if (--remaining === 0) { db.close(); process.exit(0) }
    })
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop)
  if (process.argv.includes('--console-worker')) {
    process.stdin.once('end', stop)
    process.stdin.resume()
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1 })
