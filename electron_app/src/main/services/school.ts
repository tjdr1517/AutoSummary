import type { ReportUpload } from '../../shared/upload-progress'
import { cachedConversation, cachedSchoolSnapshot, openSchoolCache, readSchoolCacheValue, saveSchoolCacheValue, saveConversation, saveSchoolSnapshot } from './school-offline'
import type { ChannelMessage, SchoolChannel, SchoolSnapshot, ThreadHistory, TimetableWeek } from '../../shared/school'
import { readAccountWorkbook, writeAccountTemplate } from './account-workbook'
import { readTeacherWorkbook } from './timetable-import'
import { teacherWorkbook } from './timetable-export'
import { collectionWorkbook } from './collection-export'
import type { TaskCollection, TimetableRoster } from '../../shared/school'
import { dialog, nativeImage, safeStorage, Notification, BrowserWindow } from 'electron'
import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { dataPath } from './config'
import { bundledSchoolUrl, schoolClientCA, schoolHostname } from './school-deployment'
import { normalizeSchoolUrl } from '../../../../school_server/school-address.mjs'
import { discoverSchoolServers } from '../../../../school_server/school-discovery.mjs'
import type { ChannelFile, PendingTaskFile, SchoolAction, SchoolConnection } from '../../shared/school'
import type { NotificationStyle } from '../../shared/notification-style'
import { desktopNotification, type DesktopNotice } from './desktop-notification'
import { subscribeSchoolEvents } from './school-events'
import type { WorkLinkChange, WorkLinksCollection } from '../../shared/types'

interface SavedConnection { encryptedPassword?: string; serverUrl: string; username: string; encryptedToken: string }
interface Session { encryptedPassword?: string; serverUrl: string; username: string; token: string }
const MAX_FILE = 20 * 1024 * 1024
let current: Session | undefined
let generation = 0
let eventSession: Session | undefined
let closeEvents: (() => void) | undefined
let eventsConnected = false
export const schoolReleaseEvents = new EventEmitter()
const desktopNotices = new Map<string, DesktopNotice>()

export function closeSchoolNotices(): void {
  for (const notice of desktopNotices.values()) notice.close()
  desktopNotices.clear()
}
const pendingTaskFiles = new Map<string, { path: string; size: number; modified: number; session: Session; target?: string }>()

function endpoint(value: string): string { return normalizeSchoolUrl(value, schoolHostname()) }

function load(): Session {
  if (current) return current
  const defaultServer = 'https://10.45.67.2:17454'
  current = { serverUrl: defaultServer, username: '', token: '' }
  try {
    const raw = JSON.parse(readFileSync(dataPath('school-connection.json'), 'utf8')) as SavedConnection
    const url = raw.serverUrl ? new URL(raw.serverUrl) : null
    const migrate = url?.protocol === 'http:'
    if (migrate && url) {
      const port = url.port || '80'
      url.protocol = 'https:'
      url.port = port
    }
    const serverUrl = url ? endpoint(url.href) : defaultServer
    current = { serverUrl, username: String(raw.username || ''), token: '' }
    if (!migrate && url && typeof raw.encryptedPassword === 'string') current.encryptedPassword = raw.encryptedPassword
    if (!migrate && raw.encryptedToken) current.token = safeStorage.decryptString(Buffer.from(raw.encryptedToken, 'base64'))
  } catch { /* New or expired local credentials return the login form. */ }
  return current
}
function save(session: Session): void {
  const path = dataPath('school-connection.json')
  mkdirSync(dirname(path), { recursive: true })
  const raw: SavedConnection = {
    serverUrl: session.serverUrl, username: session.username, encryptedPassword: session.encryptedPassword,
    encryptedToken: session.token && safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(session.token).toString('base64') : ''
  }
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, JSON.stringify(raw, null, 2), 'utf8')
  renameSync(temporary, path)
  closeEvents?.()
  closeEvents = undefined
  eventSession = undefined
  eventsConnected = false
  closeSchoolNotices()
  current = session
}
export function schoolConnection(): SchoolConnection {
  const session = load()
  const { token, encryptedPassword, ...connection } = session
  if (token && eventSession !== session) {
    eventSession = session
    closeEvents = subscribeSchoolEvents(new URL('/api/events', endpoint(session.serverUrl)), token, schoolClientCA(), live => {
      if (eventSession !== session) return
      eventsConnected = live
      const main = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().endsWith('#/main'))
      main?.webContents.send('school:changed', live)
    }, () => {
      if (eventSession !== session) return
      const main = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().endsWith('#/main'))
      main?.webContents.send('mail-archives-changed')
    }, version => {
      if (eventSession === session) schoolReleaseEvents.emit('published', version)
    })
  }
  return { ...connection, hasSavedPassword: Boolean(encryptedPassword), eventsConnected, bundledServerUrl: bundledSchoolUrl() || undefined, authenticated: Boolean(token) }
}

let discovery: ReturnType<typeof discoverSchoolServers> | undefined
export function findSchoolServers(): ReturnType<typeof discoverSchoolServers> {
  discovery ??= discoverSchoolServers([load().serverUrl, bundledSchoolUrl()], { ca: schoolClientCA(), schoolHostname: schoolHostname() }).finally(() => { discovery = undefined })
  return discovery
}

async function send(session: Session, method: string, path: string, input?: unknown, headers: Record<string, string> = {}, binary = false, onWrite?: (sent: number) => void): Promise<unknown> {
  if (!session.serverUrl) throw new Error('먼저 학교 서버에 연결해 주세요.')
  const url = new URL(path, endpoint(session.serverUrl))
  const content = Buffer.isBuffer(input) ? input : input === undefined ? undefined : Buffer.from(JSON.stringify(input))
  const requestHeaders = {
    ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}),
    ...(content ? { 'Content-Type': Buffer.isBuffer(input) ? 'application/octet-stream' : 'application/json' } : {}),
    ...headers
  }
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      method, ca: schoolClientCA(), rejectUnauthorized: true,
      headers: { ...(content ? { 'Content-Length': String(content.length) } : {}), ...requestHeaders }
    })
    const cancel = (message: string): void => {
      reject(new Error(message))
      req.destroy()
    }
    const deadline = setTimeout(() => cancel('학교 서버 응답이 없습니다. 교내망 연결을 확인해 주세요.'), path === '/api/users/bulk' ? 180_000 : 60_000)
    const onResponse = (res: IncomingMessage): void => {
      let size = 0
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > (binary ? MAX_FILE : 32 * 1024 * 1024)) { cancel('서버 응답이 너무 큽니다.'); return }
        chunks.push(chunk)
      })
      res.on('error', reject)
      res.on('end', () => {
        const data = Buffer.concat(chunks)
        if (res.statusCode === 401 && load() === session) { save({ ...session, token: '' }); generation++ }
        if ((res.statusCode || 500) >= 300) {
          let message = `학교 서버 오류 (${res.statusCode})`
          try { message = JSON.parse(data.toString('utf8')).error || message } catch { /* No HTML/error internals in UI. */ }
          reject(new Error(message)); return
        }
        if (binary) { resolve(data); return }
        try { resolve(JSON.parse(data.toString('utf8'))) } catch { reject(new Error('학교 서버 응답을 확인할 수 없습니다.')) }
      })
    }
    req.on('close', () => clearTimeout(deadline))
    req.on('response', onResponse)
    req.setTimeout(path === '/api/users/bulk' ? 180_000 : 20_000, () => cancel('학교 서버 연결 시간이 초과되었습니다.'))
    req.on('error', (error) => reject(new Error(`학교 서버 연결 실패: ${error.message}`)))
    if (!content || !onWrite) { req.end(content); return }
    let sent = 0
    function writeNext(): void {
      if (req.destroyed || !content) return
      const end = Math.min(sent + 128 * 1024, content.length)
      req.write(content.subarray(sent, end), error => {
        if (error) { req.destroy(error); return }
        sent = end
        onWrite?.(sent)
        if (sent === content.length) req.end()
        else writeNext()
      })
    }
    writeNext()
  })
}

export async function schoolLogin(input: { serverUrl: string; username: string; password: string; rememberPassword?: boolean; useSavedPassword?: boolean }): Promise<SchoolConnection> {
  const nextGeneration = ++generation
  const address = input.serverUrl.trim()
  const candidate: Session = { serverUrl: endpoint(address.includes('://') ? address : `https://${address}`), username: String(input.username || '').trim(), token: '' }
  const previous = load()
  let password = input.password
  if (input.useSavedPassword && !password) {
    if (!previous.encryptedPassword || previous.serverUrl !== candidate.serverUrl || previous.username !== candidate.username) throw new Error('비밀번호를 입력해 주세요.')
    try { password = safeStorage.decryptString(Buffer.from(previous.encryptedPassword, 'base64')) }
    catch { throw new Error('저장된 비밀번호를 읽을 수 없습니다. 다시 입력해 주세요.') }
  }
  const result = await send(candidate, 'POST', '/api/login', { username: candidate.username, password }) as { token: string }
  if (!/^[a-f0-9]{64}$/.test(result.token)) throw new Error('학교 서버의 로그인 응답이 올바르지 않습니다.')
  if (generation !== nextGeneration) throw new Error('연결이 변경되었습니다. 다시 로그인해 주세요.')
  if (input.rememberPassword && safeStorage.isEncryptionAvailable()) candidate.encryptedPassword = safeStorage.encryptString(password).toString('base64')
  save({ ...candidate, token: result.token })
  if (previous.token) void send(previous, 'POST', '/api/logout').catch(() => undefined)
  return schoolConnection()
}
export async function schoolLogout(): Promise<void> {
  const previous = load()
  generation++
  pendingTaskFiles.clear()
  save({ ...previous, token: '' })
  // Local sign-out succeeds even when the school server is offline.
  if (previous.token) void send(previous, 'POST', '/api/logout').catch(() => undefined)
}

export function schoolArchiveSession() {
  const session = load()
  if (!session.token) return null
  return {
    connection: { authenticated: true, serverUrl: session.serverUrl, username: session.username },
    async request<T>(mailbox: string, path: string, input?: unknown): Promise<T> {
      if (load() !== session) throw new Error('학교 계정이 변경되었습니다.')
      const url = '/api/mail-archives' + (mailbox ? '/' + mailbox : '') + path
      const response = await send(session, input === undefined ? 'GET' : 'POST', url, input).catch(error => {
        if (error instanceof Error && error.message === '지원하지 않는 요청입니다.') {
          throw new Error('쪽지 보관함을 동기화하려면 학교 서버를 업데이트해 주세요.')
        }
        throw error
      })
      if (load() !== session) throw new Error('학교 계정이 변경되었습니다.')
      return response as T
    }
  }
}

export async function schoolWorkLinks(scope: string, change?: WorkLinkChange): Promise<WorkLinksCollection> {
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  const prefix = 'school:' + session.serverUrl + ':'
  if (typeof scope !== 'string' || !scope.startsWith(prefix)) throw new Error('학교 연결이 변경되었습니다.')
  const userId = identifier(scope.slice(prefix.length))
  try {
    const result = await send(session, change ? 'POST' : 'GET', '/api/work-links', change, {'X-School-User':userId})
    if (load() !== session) throw new Error('학교 계정이 변경되었습니다.')
    return result as WorkLinksCollection
  } catch (error) {
    if (error instanceof Error && error.message === '지원하지 않는 요청입니다.') throw new Error('공유 링크 모음을 사용하려면 학교 서버를 업데이트해 주세요.')
    throw error
  }
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) throw new Error('항목 번호가 올바르지 않습니다.')
  return value
}
async function syncConversation(session: Session, channel: SchoolChannel): Promise<void> {
  const channelId = channel.id
  const stamp = JSON.stringify(channel.historyRevision ?? channel.lastMessage)
  const path = '/api/channels/' + identifier(channelId)
  const key = 'history:' + channelId
  const previous = readSchoolCacheValue<{stamp:string; latest:number; edits?:number}>(key)
  if (previous?.stamp === stamp) return
  const getHistory = async (url:string): Promise<ThreadHistory> => {
    const result = await send(session, 'GET', url) as ThreadHistory
    if (current !== session) throw new Error('학교 계정이 변경되었습니다.')
    saveConversation(channelId, result)
    return result
  }
  async function syncReplies(rootId: string, after: number): Promise<void> {
    while (true) {
      const page = await getHistory(path + '/threads/' + identifier(rootId) + '?after=' + after)
      const last = page.messages.at(-1)?.seq ?? after
      if (!page.hasMore || last <= after) return
      after = last
    }
  }
  if (previous && channel.historyRevision && previous.edits !== undefined) {
    let after = previous.latest
    while (after < channel.historyRevision.messages) {
      const batch = await getHistory(path + '/messages?after=' + after)
      for (const root of batch.threadUpdates ?? []) {
        if (root.lastReplySeq > after) await syncReplies(root.id, after)
      }
      if (!batch.nextAfter || batch.nextAfter <= after) break
      after = batch.nextAfter
    }
    let edits = previous.edits
    while (edits < channel.historyRevision.edits) {
      const changes = await getHistory(path + '/updates?after=' + edits)
      if (!changes.nextAfter || changes.nextAfter <= edits) break
      edits = changes.nextAfter
    }
    saveSchoolCacheValue(key, {stamp, latest:after, edits})
    return
  }
  let page = await getHistory(path + '/messages')
  const latest = page.messages.at(-1)?.seq ?? 0
  while (page.messages.length) {
    for (const root of page.messages) {
      if (root.replyCount) await syncReplies(root.id, 0)
    }
    const before = page.messages[0].seq
    if (!page.hasMore || before <= (previous?.latest ?? 0)) break
    page = await getHistory(path + '/messages?before=' + before)
  }
  saveSchoolCacheValue(key, {stamp, latest: channel.historyRevision?.messages ?? latest, edits: channel.historyRevision?.edits})
}
function timetableMonday(value: unknown): string {
  const day = new Date(String(value) + 'T00:00:00Z')
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7)
  return day.toISOString().slice(0,10)
}
let syncing: Session | undefined
async function syncRecentConversations(session: Session, data: SchoolSnapshot): Promise<void> {
  if (syncing === session || data.user.mustChangePassword) return
  syncing = session
  try {
    for (const channel of data.channels || []) {
      if (current !== session) return
      if (!channel.lastMessage || channel.joined === false || channel.announcements) continue
      try { await syncConversation(session, channel) }
      catch { if (!eventsConnected || current !== session) return }
    }
  } finally { if (syncing === session) syncing = undefined }
}
export async function schoolRequest(action: SchoolAction, input: Record<string, unknown> = {}, preferences: NotificationStyle, onNewAlert?: () => void): Promise<unknown> {
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  if (input.offline === true) {
    openSchoolCache(session.token)
    if (action === 'snapshot') return cachedSchoolSnapshot()
    if (cachedSchoolSnapshot()?.user.mustChangePassword) throw new Error('학교 비밀번호를 먼저 변경해 주세요.')
    if (action === 'timetable-week') return readSchoolCacheValue<TimetableWeek>('week:' + timetableMonday(input.date))
    if (action === 'channel-messages' || action === 'thread-messages') {
      return cachedConversation(identifier(input.channelId), action === 'thread-messages' ? identifier(input.rootId) : '', input.before === undefined ? undefined : Number(input.before))
    }
    throw new Error('오프라인에서는 저장된 내용만 볼 수 있습니다.')
  }
  if (action === 'desktop-alert') {
    if (input.serverUrl === session.serverUrl && input.username === session.username) {
      const target = { channelId: input.channelId ? identifier(input.channelId) : undefined, rootId: input.rootId ? identifier(input.rootId) : undefined, taskId: input.taskId ? identifier(input.taskId) : undefined }
      const announcementId = input.announcementId ? identifier(input.announcementId) : undefined
      const label = announcementId ? '새 학교 공지' : target.taskId ? (input.kind === 'assignment' ? '새 업무 배정' : '업무 새 소식') : '새 대화'
      const key = announcementId || target.taskId || target.channelId
      if (!key) throw new Error('알림을 열 항목이 없습니다.')
      if (input.reminder !== true) onNewAlert?.()
      if (preferences.notificationMode === 'windows' && !Notification.isSupported()) return { ok: true }
      const kind = announcementId ? 'announcement' : target.taskId ? 'task' : 'chat'
      const targetKey = kind + '/' + key + '/' + (target.rootId || '')
      desktopNotices.get(targetKey)?.close()
      const notice = desktopNotification({
        kind,
        title: preferences.notificationPreview ? String(input.title || label).slice(0,80) : input.reminder === true ? '확인하지 않은 학교 알림' : label,
        body: preferences.notificationPreview ? String(input.body || '새 소식이 도착했습니다.').slice(0,240) : '클릭하여 확인하세요.'
      }, preferences)
      desktopNotices.set(targetKey, notice)
      const forget = (): void => { if (desktopNotices.get(targetKey) === notice) desktopNotices.delete(targetKey) }
      notice.once('close', forget)
      notice.once('failed', forget)
      notice.once('click', () => {
        if (load() !== session || desktopNotices.get(targetKey) !== notice) return
        forget()
        const main = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#/main'))
        if (main) {
          if (main.isMinimized()) main.restore()
          main.show(); main.focus()
          if (announcementId) main.webContents.send('school:announcement', announcementId)
          else main.webContents.send('school:notification', target)
        }
      })
      notice.show()
    }
    return { ok: true }
  }
  if (action === 'account-template') {
    const file = await dialog.showSaveDialog({ defaultPath: '교직원 계정 등록 양식.xlsx', filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
    if (file.canceled || !file.filePath) return null
    await writeAccountTemplate(file.filePath)
    return { saved: true }
  }
  if (action === 'import-accounts') {
    const file = await dialog.showOpenDialog({ title: '교직원 계정 일괄 등록', properties: ['openFile'], filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
    if (file.canceled || !file.filePaths[0]) return null
    const rows = await readAccountWorkbook(file.filePaths[0])
    const preview = rows.slice(0, 8).map(row => row.name + ' · ' + row.username).join('\n')
    const decision = await dialog.showMessageBox({ type: 'question', message: rows.length + '명을 교직원 계정으로 등록할까요?', detail: preview + (rows.length > 8 ? '\n외 ' + (rows.length - 8) + '명' : ''), buttons: ['등록', '취소'], defaultId: 1, cancelId: 1 })
    if (decision.response !== 0) return null
    if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
    return send(session, 'POST', '/api/users/bulk', { rows })
  }
  if (action === 'export-timetable') {
    if (input.kind !== 'registered' && input.kind !== 'template') throw new Error('다운로드할 시간표를 선택해 주세요.')
    const roster = await send(session, 'GET', '/api/admin/timetables') as TimetableRoster
    const template = input.kind === 'template'
    if (!template && !roster.rows.length) throw new Error('아직 등록된 시간표가 없습니다.')
    if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
    const result = await dialog.showSaveDialog({
      title: template ? '시간표 양식 다운로드' : '등록 시간표 다운로드',
      defaultPath: template ? '교사 시간표 양식.xlsx' : '등록 교사 시간표.xlsx',
      filters: [{ name: 'Excel 통합 문서', extensions: ['xlsx'] }]
    })
    if (result.canceled || !result.filePath) return { saved: false }
    const content = await teacherWorkbook(template ? [] : roster.rows)
    if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
    await writeFile(result.filePath, content)
    return { saved: true }
  }
  if (action === 'choose-timetable') {
    // Check timetable permissions before opening the local file picker.
    await send(session, 'GET', '/api/admin/timetables')
    const result = await dialog.showOpenDialog({ title: '교사 시간표 엑셀 선택', properties: ['openFile'], filters: [{ name: '시간표 엑셀', extensions: ['xlsm','xlsx'] }] })
    if (result.canceled || !result.filePaths[0]) return null
    const path = result.filePaths[0], rows = await readTeacherWorkbook(path)
    if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
    return { source: basename(path), rows }
  }
  const routes: Partial<Record<SchoolAction, [string, string]>> = {
    'timetable-choices': ['GET', '/api/timetables/choices'], 'select-timetable': ['POST', '/api/timetables/select'],
    'admin-timetables': ['GET', '/api/admin/timetables'], 'save-timetables': ['POST', '/api/admin/timetables'],
    'admin-overview': ['GET', '/api/admin/overview'], 'admin-settings': ['POST', '/api/admin/settings'],
    'admin-update-item': ['POST', '/api/admin/items'], 'admin-backup': ['POST', '/api/admin/backup'], 'admin-sessions': ['POST', '/api/admin/sessions'],
    'update-profile': ['PATCH', '/api/profile'],
    snapshot: ['GET', '/api/snapshot'], 'browse-channels': ['GET', '/api/channels'], 'create-task': ['POST', '/api/tasks'],
    'create-user': ['POST', '/api/users'], password: ['POST', '/api/password'],
    'read-notifications': ['POST', '/api/notifications/read'],
    'create-channel': ['POST', '/api/channels']
  }
  let route = routes[action]
  if (action === 'task-document' || action === 'save-task-document') {
    const target = input.memberId ? identifier(input.memberId) : 'template'
    route = [action === 'task-document' ? 'GET' : 'PUT', `/api/tasks/${identifier(input.taskId)}/document/${target}`]
  }
  if (action === 'timetable-day' || action === 'timetable-week') route = ['GET', '/api/timetables/' + (action === 'timetable-day' ? 'day' : 'week') + '?' + new URLSearchParams({ date: String(input.date) })]
  if (action === 'change-timetable') route = ['POST', '/api/timetables/changes']
  if (action === 'cancel-timetable-change') route = ['POST', '/api/timetables/cancel']
  if (action === 'admin-items') { const params = new URLSearchParams(); for (const key of ['kind', 'q', 'status', 'offset', 'filter', 'sort']) if (input[key] !== undefined) params.set(key, String(input[key])); route = ['GET', '/api/admin/items?' + params] }
  if (action === 'profile-avatar') route = ['GET', `/api/users/${identifier(input.userId)}/avatar`]
  if (action === 'snapshot') {
    const params = new URLSearchParams()
    if (input.compact) {
      params.set('compact', '1')
      if (input.taskId) params.set('taskId', identifier(input.taskId))
    }
    for (const key of ['sinceTasks', 'sinceDirectory']) {
      const revision = input[key]
      if (typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision)) params.set(key, revision)
    }
    if (params.size) route = ['GET', '/api/snapshot?' + params]
  }
  if(action==='announcements') { const params=new URLSearchParams();for(const key of ['filter','q','offset','category','pendingOnly','mineOnly','unreadOnly'])if(input[key]!==undefined)params.set(key,String(input[key]));route=['GET','/api/announcements?'+params] }
  if(action==='read-announcement')route=['POST',`/api/announcements/${identifier(input.id)}/read`]
  if(action==='create-announcement')route=['POST','/api/announcements']
  if(action==='announcement')route=['GET',`/api/announcements/${identifier(input.id)}`]
  if(action==='acknowledge-announcement'||action==='archive-announcement')route=['POST',`/api/announcements/${identifier(input.id)}/${action==='acknowledge-announcement'?'acknowledge':'archive'}`]
  if (action === 'task-collection' || action === 'save-task-collection') route = [action === 'task-collection' ? 'GET' : 'POST', `/api/tasks/${identifier(input.taskId)}/collection`]
  if (action === 'export-task-collection') {
    const data = await send(session, 'GET', `/api/tasks/${identifier(input.taskId)}/collection/export`) as TaskCollection
    const result = await dialog.showSaveDialog({ title: '취합 자료 엑셀 저장', defaultPath: `${data.title.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)}-취합.xlsx`, filters: [{ name: 'Excel 통합 문서', extensions: ['xlsx'] }] })
    if (result.canceled || !result.filePath) return { saved: false }
    if (load() !== session) throw new Error('로그인 계정이 변경되었습니다.')
    await writeFile(result.filePath, await collectionWorkbook(data))
    return { saved: true }
  }
  if (action === 'update-task') route = ['PATCH', `/api/tasks/${identifier(input.taskId)}`]
  if (action === 'update-user') route = ['PATCH', `/api/users/${identifier(input.userId)}`]
  if (action === 'channel-messages') {
    if (input.before !== undefined && (!Number.isSafeInteger(input.before) || Number(input.before) <= 0)) throw new Error('대화 조회 위치를 확인해 주세요.')
    if (input.after !== undefined && (!Number.isSafeInteger(input.after) || Number(input.after) < 0 || input.before !== undefined)) throw new Error('대화 조회 위치를 확인해 주세요.')
    route = ['GET', `/api/channels/${identifier(input.channelId)}/messages${input.before !== undefined ? `?before=${input.before}` : input.after !== undefined ? `?after=${input.after}` : input.catchup ? '?catchup=1' : ''}`]
  }
  if(action==='search') { const params=new URLSearchParams(); for(const key of ['q','kind','channel','author','from','to','offset']) if(input[key]!==undefined)params.set(key,String(input[key])); route=['GET','/api/search?'+params.toString()] }
  if(action==='direct') route=['POST','/api/direct']
  if(action==='read-mention') route=['POST','/api/mentions/read']
  if(action==='archive-task') route=['POST',`/api/tasks/${identifier(input.taskId)}/archive`]
  if (action === 'request-assignment-correction' || action === 'resolve-assignment-correction') {
    route = ['POST', `/api/tasks/${identifier(input.taskId)}/corrections${action === 'resolve-assignment-correction' ? '/resolve' : ''}`]
  }
  if(action==='message-updates') { if(!Number.isSafeInteger(input.after)||Number(input.after)<0)throw new Error('조회 위치를 확인하세요.');route=['GET',`/api/channels/${identifier(input.channelId)}/updates?after=${input.after}`] }
  const messageActions={'vote-poll':'vote','close-poll':'close-poll','edit-message':'edit','delete-message':'delete','react-message':'react','pin-message':'pin'} as const
  if(action in messageActions)route=['POST',`/api/messages/${identifier(input.messageId)}/${messageActions[action as keyof typeof messageActions]}`]
  if (action === 'send-channel-message' || action === 'read-channel') route = ['POST', `/api/channels/${identifier(input.channelId)}/${action === 'read-channel' ? 'read' : 'messages'}`]
  const channelActions = { 'join-channel': 'join', 'leave-channel': 'leave', 'star-channel': 'star', 'set-direct-hidden': 'hidden', 'invite-channel': 'invite', 'update-channel': 'settings', 'archive-channel': 'archive', 'remove-channel-member': 'remove-member', 'set-channel-manager': 'manager' } as const
  if (action in channelActions) route = ['POST', `/api/channels/${identifier(input.channelId)}/${channelActions[action as keyof typeof channelActions]}`]
  if (action === 'thread-messages' || action === 'read-thread' || action === 'follow-thread') {
    const base = `/api/channels/${identifier(input.channelId)}/threads/${identifier(input.rootId)}`
    if (action === 'thread-messages') {
      if (input.after !== undefined && (!Number.isSafeInteger(input.after) || Number(input.after) < 0)) throw new Error('답글 조회 위치를 확인해 주세요.')
      route = ['GET', `${base}?after=${input.after ?? 0}`]
    } else route = ['POST', `${base}/${action === 'read-thread' ? 'read' : 'follow'}`]
  }
  if (action === 'discard-channel-file') route = ['DELETE', `/api/channel-files/${identifier(input.fileId)}`]
  if (action === 'status' || action === 'comment') route = ['POST', `/api/tasks/${identifier(input.taskId)}/${action === 'status' ? 'status' : 'comments'}`]
  if (!route) throw new Error('지원하지 않는 학교 서버 요청입니다.')
  const response = await send(session, route[0], route[1], route[0] === 'GET' ? undefined : input)
  if (current !== session) throw new Error('학교 계정이 변경되었습니다.')
  try {
    if (action === 'snapshot') {
      openSchoolCache(session.token)
      saveSchoolSnapshot(response as SchoolSnapshot)
      void syncRecentConversations(session, response as SchoolSnapshot)
    } else if (action === 'timetable-week') {
      openSchoolCache(session.token)
      saveSchoolCacheValue('week:' + timetableMonday(input.date), response)
    } else if (['channel-messages','thread-messages','message-updates','send-channel-message'].includes(action)) {
      openSchoolCache(session.token)
      const history = action === 'send-channel-message' ? {messages:[(response as {message:ChannelMessage & {created_at?:string;author_id?:string;parent_id?:string}}).message].filter(Boolean).map(message => ({
        ...message, parentId: message.parentId ?? message.parent_id ?? (typeof input.parentId === 'string' ? input.parentId : null),
        authorId: message.authorId ?? message.author_id ?? cachedSchoolSnapshot()?.user.id ?? '',
        createdAt: message.createdAt ?? message.created_at ?? ''
      }))} : response as ThreadHistory
      saveConversation(String(input.channelId), history)
    }
  } catch (error) { console.warn('학교 오프라인 사본 저장 실패', error instanceof Error ? error.name : '') }
  if (action === 'password' && current === session && session.encryptedPassword && typeof input.password === 'string') {
    save({ ...session, encryptedPassword: safeStorage.encryptString(input.password).toString('base64') })
  }
  return response
}
export async function chooseTaskFiles(limit: number, paths?: string[]): Promise<PendingTaskFile[]> {
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  const remaining = Math.max(0, Math.min(5, Math.floor(Number(limit) || 0)))
  if (!remaining) return []
  const result = paths ? { filePaths: paths, canceled: false } : await dialog.showOpenDialog({ title: `보낼 파일 선택 · 파일당 20 MB, 최대 ${remaining}개`, buttonLabel: '선택', properties: ['openFile', 'multiSelections'] })
  if (result.canceled) return []
  if (result.filePaths.length > remaining) throw new Error(`파일은 ${remaining}개까지 추가할 수 있습니다.`)
  const selected = await Promise.all(result.filePaths.map(async path => {
    const file = await stat(path)
    if (!file.isFile() || file.size === 0 || file.size > MAX_FILE) throw new Error(`${basename(path)}: 첨부파일은 0바이트보다 크고 20 MB 이하여야 합니다.`)
    return { id: randomUUID(), path, size: file.size, modified: file.mtimeMs }
  }))
  if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  for (const [id, file] of pendingTaskFiles) if (file.session !== session) pendingTaskFiles.delete(id)
  if (pendingTaskFiles.size + selected.length > 100) throw new Error('대기 중인 첨부파일이 많습니다. 다른 작성 창의 첨부를 정리해 주세요.')
  for (const {id, ...file} of selected) pendingTaskFiles.set(id, { ...file, session })
  return selected.map(({id,path,size}) => ({id,name:basename(path),size}))
}
export function discardTaskFiles(ids: string[]): void {
  if (!Array.isArray(ids)) return
  for (const id of ids) pendingTaskFiles.delete(String(id))
}
export async function sendTaskFile(id: string, taskId: string, conversationId?: string): Promise<void> {
  identifier(taskId)
  if (conversationId !== undefined && !['all','group'].includes(conversationId)) identifier(conversationId)
  const file = pendingTaskFiles.get(identifier(id)), session = load()
  if (!file || file.session !== session || !session.token) throw new Error('선택한 파일을 다시 첨부해 주세요.')
  const target = `${taskId}:${conversationId || ''}`
  if (file.target && file.target !== target) throw new Error('파일을 보낼 대화가 변경되었습니다. 다시 첨부해 주세요.')
  file.target = target
  const currentFile = await stat(file.path)
  if (!currentFile.isFile() || currentFile.size !== file.size || currentFile.mtimeMs !== file.modified) throw new Error('선택한 파일이 변경되었습니다. 다시 첨부해 주세요.')
  const content = await readFile(file.path)
  if (content.length !== file.size || load() !== session) throw new Error('파일 또는 학교 연결이 변경되었습니다. 다시 첨부해 주세요.')
  // The same ID is retained after a timeout so a retry cannot duplicate the upload.
  await send(session, 'POST', `/api/tasks/${taskId}/files`, content, { 'X-File-Id': id, 'X-File-Name': encodeURIComponent(basename(file.path)), ...(conversationId ? { 'X-Conversation-Id': conversationId } : {}) })
}
export async function uploadSchoolFile(taskId: string, conversationId?: string): Promise<boolean> {
  identifier(taskId)
  if (conversationId !== undefined && !['all','group'].includes(conversationId)) identifier(conversationId)
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  const result = await dialog.showOpenDialog({ title: '업무에 첨부할 파일 선택 (최대 20 MB)', properties: ['openFile'] })
  if (result.canceled) return false
  const path = result.filePaths[0]
  const file = await stat(path)
  if (!file.isFile() || file.size === 0 || file.size > MAX_FILE) throw new Error('첨부파일은 0바이트보다 크고 20 MB 이하여야 합니다.')
  const content = await readFile(path)
  if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  await send(session, 'POST', `/api/tasks/${taskId}/files`, content, { 'X-File-Id': randomUUID(), 'X-File-Name': encodeURIComponent(basename(path)), ...(conversationId ? { 'X-Conversation-Id': conversationId } : {}) })
  return true
}
export async function uploadChannelFile(channelId: string, droppedPath?: string, onProgress?: ReportUpload): Promise<ChannelFile | null> {
  identifier(channelId)
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  const result = droppedPath ? {filePaths: [droppedPath], canceled: false} : await dialog.showOpenDialog({ title: '대화에 첨부할 파일 선택 (최대 20 MB)', buttonLabel: '첨부하기', properties: ['openFile'] })
  if (result.canceled || !result.filePaths[0]) return null
  const path = result.filePaths[0]
  const file = await stat(path)
  if (!file.isFile() || file.size === 0 || file.size > MAX_FILE) throw new Error('첨부파일은 0바이트보다 크고 20 MB 이하여야 합니다.')
  const content = await readFile(path)
  if (content.length === 0 || content.length > MAX_FILE) throw new Error('첨부파일 크기가 변경되었습니다. 20 MB 이하의 파일을 다시 선택해 주세요.')
  if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  const report = (sent: number): void => onProgress?.({ name: basename(path), sent, total: content.length })
  report(0)
  const uploaded = await send(session, 'POST', `/api/channels/${channelId}/files`, content, { 'X-File-Id': randomUUID(), 'X-File-Name': encodeURIComponent(basename(path)) }, false, onProgress ? report : undefined) as ChannelFile
  if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  return uploaded
}
export async function downloadChannelFile(fileId: string, name: string): Promise<boolean> {
  return downloadAttachment(fileId, name, true)
}
export async function downloadSchoolFile(fileId: string, name: string): Promise<boolean> {
  return downloadAttachment(fileId, name, false)
}
async function downloadAttachment(fileId: string, name: string, channel: boolean): Promise<boolean> {
  identifier(fileId)
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  const result = await dialog.showSaveDialog({ title: channel ? '대화 첨부파일 저장' : '업무 첨부파일 저장', defaultPath: basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') })
  if (result.canceled || !result.filePath) return false
  if (load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  const content = await send(session, 'GET', `/api/${channel ? 'channel-files' : 'files'}/${fileId}`, undefined, {}, true) as Buffer
  await writeFile(result.filePath, content)
  return true
}

function noticeRaster(content: Buffer): Buffer {
  const png = content.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
  const jpeg = content[0] === 255 && content[1] === 216 && content[2] === 255
  const webp = content.toString('ascii',0,4) === 'RIFF' && content.toString('ascii',8,12) === 'WEBP'
  if (!png && !jpeg && !webp) throw new Error('PNG, JPG, WebP 사진을 선택해 주세요.')
  let image = nativeImage.createFromBuffer(content)
  if (image.isEmpty()) throw new Error('사진을 읽을 수 없습니다.')
  const {width,height} = image.getSize()
  if (width * height > 40_000_000) throw new Error('사진 해상도가 너무 큽니다. 4천만 화소 이하로 줄여 주세요.')
  if (Math.max(width,height) > 2000) image = image.resize(width >= height ? {width:2000} : {height:2000})
  const result = image.toPNG()
  if (result.length > MAX_FILE) throw new Error('사진 크기가 너무 큽니다.')
  return result
}
export async function uploadNoticeImage(channelId: string): Promise<{file: ChannelFile; dataUrl: string} | null> {
  identifier(channelId)
  const session = load()
  if (!session.token) throw new Error('학교 계정으로 로그인해 주세요.')
  const selected = await dialog.showOpenDialog({title:'본문에 넣을 사진',buttonLabel:'사진 넣기',properties:['openFile'],filters:[{name:'사진',extensions:['png','jpg','jpeg','webp']}]})
  if(selected.canceled || !selected.filePaths[0]) return null
  const path = selected.filePaths[0], metadata = await stat(path)
  if (!metadata.isFile() || metadata.size > MAX_FILE) throw new Error('사진은 20 MB 이하여야 합니다.')
  const raw = await readFile(path)
  if (raw.length > MAX_FILE) throw new Error('사진은 20 MB 이하여야 합니다.')
  const content = noticeRaster(raw)
  if(load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  const file = await send(session,'POST',`/api/channels/${channelId}/files`,content,{'X-File-Id':randomUUID(),'X-File-Name':encodeURIComponent(basename(path).replace(/\.[^.]+$/, '')+'.png')}) as ChannelFile
  if(load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  return {file,dataUrl:'data:image/png;base64,'+content.toString('base64')}
}
export async function noticeImage(fileId: string): Promise<string> {
  identifier(fileId)
  const session = load()
  const content = await send(session,'GET',`/api/channel-files/${fileId}`,undefined,{},true) as Buffer
  if(load() !== session) throw new Error('학교 연결이 변경되었습니다.')
  return 'data:image/png;base64,'+noticeRaster(content).toString('base64')
}
