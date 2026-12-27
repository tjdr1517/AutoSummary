import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { createServer } from 'node:net'
import vm from 'node:vm'
import ts from 'typescript'
import * as notificationStyle from '../src/shared/notification-style.ts'
import * as messageRich from '../src/shared/message-rich.ts'
import * as filenames from '../src/shared/message-filename.ts'
import * as messageDrafts from '../src/shared/message-drafts.ts'
import * as messageSchedule from '../src/shared/message-schedule.ts'
import * as messengerIncomingJson from '../src/main/services/messenger-incoming-json.ts'
import * as messengerSync from '../src/main/services/messenger-sync.ts'
import * as messageOrder from '../src/shared/message-order.ts'

const require = createRequire(import.meta.url)
const serviceDependencies = {
  '../../shared/notification-style': notificationStyle,
  '../../shared/message-schedule': messageSchedule,
  '../../shared/message-rich': messageRich,
  '../../shared/message-filename': filenames,
  '../../shared/message-drafts': messageDrafts,
  './messenger-incoming-json': messengerIncomingJson,
  './messenger-sync': messengerSync,
  '../../shared/message-order': messageOrder
}
function load(name, mocks = {}) {
  const source = readFileSync(new URL(`../src/main/services/${name}.ts`, import.meta.url), 'utf8')
  const module = { exports: {} }
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module, exports: module.exports, require: id => mocks[id] ?? serviceDependencies[id] ?? (id === './surveys' ? load('surveys') : require(id)), Buffer, URL, process, setTimeout, clearTimeout, console })
  return module.exports
}
test('burst alerts include the first unread row, skip replays and use the actual read count', () => {
  const { InboxAlerts } = load('inbox-alerts', {
    electron: { Notification: { isSupported: () => false } }, './desktop-notification': {}
  })
  const config = { memoNotifications: true, notificationMode: 'windows' }
  for (const n of [1, 100, 101, 1000]) {
    for (const all of [false, true]) {
      const alerts = new InboxAlerts(10)
      const rows = Array.from({length:n}, (_,i) => ({
        direction:'recv', key:11+i, senderKey:92, memoId:1000+i, unread:all || i===0
      }))
      const notices = []
      const update = messages => alerts.update(messages, config, () => {}, all ? n : 1, count => notices.push(count))
      update(rows)
      update([])
      update(rows.slice().reverse())
      assert.deepEqual(notices, [all ? n : 1])
      assert.equal(alerts.lastKey, 10+n)
    }
  }
})

test('a single memo notification targets its message, a group targets the inbox, and a replaced alert is inert', () => {
  const notices = []
  const { InboxAlerts } = load('inbox-alerts', {
    electron: {}, './desktop-notification': { desktopNotification() {
      const notice = Object.assign(new EventEmitter(), { show() { notices.push(this) }, close() { this.emit('close') } })
      return notice
    } }
  })
  const alerts = new InboxAlerts(10)
  const targets = []
  const update = (...keys) => alerts.update(keys.map(key => ({ key, direction: 'recv', unread: true })),
    { memoNotifications: true, notificationMode: 'custom' }, key => targets.push(key))
  update(11)
  notices[0].emit('click')
  update(12)
  update(13, 14)
  notices[1].emit('click')
  notices[2].emit('click')
  assert.deepEqual(targets, [11, undefined])
})

test('automatic attachment saving handles late enrichments, bursts and arrivals during a download', async () => {
  const source = readFileSync(new URL('../src/main/controller.ts', import.meta.url), 'utf8')
  const module = { exports: {} }
  const configModule = { saveConfig: config => config, rendererConfig: config => config }
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
    { module, exports:module.exports, require:id=>id==='./services/config'?configModule:{}, console })
  const calls = []
  const ctl = Object.assign(Object.create(module.exports.AppController.prototype), {
    attachmentQueue:new Map(), attachmentHighKey:1,
    messenger:{ account:{ officeId:'fixture' } },
    config:{ autoSaveAttachments:true, attachmentAutoSaveLastMessageKey:1, dbPath:'fixture' },
    snapshot:{}, broadcast(){}, refresh(){},
    attachmentSaver:{
      hasPending:()=>false, hasUnfinished:()=>false,
      async saveMessages(messages){
        calls.push(Array.from(messages,m=>m.key))
        return {saved:messages.length,newFailures:0}
      }
    }
  })
  const attachment=key=>({ key, direction:'recv', attachments:[{name:'qa.txt',size:5}], fileSessionId:'test-'+key })
  ctl.queueAttachments([{key:2,direction:'recv',attachments:[]}], [], 2)
  await ctl.runAutoAttachmentSave()
  assert.equal(ctl.config.attachmentAutoSaveLastMessageKey,2)
  ctl.queueAttachments([attachment(2)], [2], 2)
  await ctl.runAutoAttachmentSave()
  const burst=Array.from({length:1000},(_,i)=>attachment(i+3))
  ctl.queueAttachments(burst,burst.map(m=>m.key),1002)
  const running=ctl.runAutoAttachmentSave()
  ctl.queueAttachments([attachment(1003)], [1003], 1003)
  await running
  await ctl.runAutoAttachmentSave()
  await ctl.runAutoAttachmentSave()
  assert.deepEqual(calls,[[2],burst.map(m=>m.key),[1003]])
  assert.equal(ctl.config.attachmentAutoSaveLastMessageKey,1003)
  assert.equal(ctl.attachmentQueue.size,0)
})

const { authorizeLoopback } = load('oauth-loopback')

test('manual installs start with separate settings and automatic updates reopen the same profile', t => {
  const resources = mkdtempSync(join(tmpdir(), 'install-generation-'))
  t.after(() => rmSync(resources, { recursive: true, force: true }))
  const { installedProfilePath } = load('installation-profile')
  const root = join(resources, 'user-data')
  const marker = join(resources, 'install-profile.txt')
  const open = id => { writeFileSync(marker, id); return installedProfilePath(root, resources) }
  const unpacked = installedProfilePath(root, resources)
  const first = open('134102502201234560')
  const config = load('config', { electron: { app: { getPath: () => first }, safeStorage: { isEncryptionAvailable: () => false } } })
  const settings = config.loadConfig()
  assert.equal(settings.notificationMode, 'custom')
  assert.deepEqual([settings.notificationTransparency, settings.notificationFont], [0, 'coolcalendar'])
  assert.equal(notificationStyle.normalizeNotificationStyle({ notificationTransparency: 110 }).notificationTransparency, 100)
  assert.equal(notificationStyle.normalizeNotificationStyle({ notificationTransparency: -1 }).notificationTransparency, 0)
  assert.equal(notificationStyle.normalizeNotificationStyle({ notificationFont: 'unknown' }).notificationFont, 'coolcalendar')
  assert.equal(config.saveConfig({ ...settings, notificationBackground: '#123456', notificationSeconds: 12, notificationTone: 'mail' }).notificationTone, 'mail')
  assert.equal(config.loadConfig().notificationBackground, '#123456')
  assert.equal(config.loadConfig().notificationSeconds, 12)
  const migrated = notificationStyle.normalizeNotificationStyle({ notificationTheme: 'chalk', notificationWidth: -100, notificationSeconds: Infinity, notificationPositionY: 150 })
  assert.deepEqual([migrated.notificationBackground, migrated.notificationWidth, migrated.notificationSeconds, migrated.notificationPositionY], ['#24463d',280,6,100])
  assert.equal(settings.dbPath, '')
  assert.equal(settings.eventDir, join(first, 'events'))
  assert.equal(settings.openaiApiKey, '')
  assert.equal(settings.googleOauthClientSecret, '')
  writeFileSync(join(first, 'messenger-account.json'), '{}')
  writeFileSync(join(first, 'school-connection.json'), '{}')
  assert.equal(open('134102502201234560'), first)
  const second = open('134102502201234561')
  assert.notEqual(second, unpacked)
  for (const file of ['config.json', 'school-connection.json', 'messenger-account.json']) {
    assert.equal(require('node:fs').existsSync(join(second, file)), false)
    assert.equal(require('node:fs').existsSync(join(first, file)), true)
  }
  assert.equal(open('legacy'), root)
  assert.throws(() => open('../other-profile'))
})

test('쪽지 알림은 새 수신만 묶고 중복·재시작·음소거와 미리보기 설정을 지킨다', () => {
  const shown = []
  class Notice extends EventEmitter {
    static isSupported() { return true }
    constructor(options) { super(); this.options = options }
    show() { shown.push(this) }
    close() { this.emit('close') }
  }
  const electron = { Notification: Notice }
  const desktop = load('desktop-notification', { electron, './notification-popup': {} })
  const { InboxAlerts } = load('inbox-alerts', { electron, './desktop-notification': desktop })
  const alerts = new InboxAlerts()
  const prefs = { memoNotifications: true, notificationMode: 'windows', notificationSound: false, notificationPreview: false }
  const memo = key => ({ key, memoId: key, senderKey: 4, direction: 'recv', peer: '보낸 사람', title: '개인 제목', unread: true })
  let opened = 0
  const update = (messages, settings = prefs) => alerts.update(messages, settings, () => { opened++ })
  update([memo(1)])
  update([{ ...memo(2), direction: 'send' }, { ...memo(3), unread: false }])
  assert.equal(shown.length, 0)
  update([{ ...memo(4), inOfficialInbox: false }])
  assert.equal(shown.length, 1)
  update([{ ...memo(4), inOfficialInbox: true }, { ...memo(5), memoId: 4 }])
  assert.equal(shown.length, 1)
  assert.ok(!JSON.stringify(shown[0].options).includes('개인 제목'))
  assert.ok(!JSON.stringify(shown[0].options).includes('보낸 사람'))
  assert.equal(shown[0].options.silent, true)
  shown[0].emit('click')
  assert.equal(opened, 1)
  update([{ ...memo(6), inOfficialInbox: true }], { ...prefs, memoNotifications: false })
  update([memo(6)])
  assert.equal(shown.length, 1)
  update([{ ...memo(7), inOfficialInbox: true }], { ...prefs, notificationPreview: true, notificationSound: true })
  assert.equal(shown[1].options.body, '개인 제목')
  assert.equal(shown[1].options.silent, false)
  const special = desktop.desktopNotification({ title: '알림 <제목>', body: 'A & B' }, { notificationMode: 'windows', notificationTone: 'message' })
  if (process.platform === 'win32') {
    assert.ok(special.options.toastXml.includes('A &amp; B'))
    assert.ok(special.options.toastXml.includes('알림 &lt;제목&gt;'))
    assert.ok(special.options.toastXml.includes('Notification.IM'))
  }
  update([memo(8), memo(9)])
  assert.equal(shown.length, 3)
  alerts.close()
  shown[2].emit('click')
  assert.equal(opened, 1)
  // A restored older message must notify once, even when its display order is
  // below the latest on-time item. Native mirroring must not notify again.
  const recent = { ...memo(9), whenText:'2026/12/14 13:22:37' }
  const restored = { ...memo(10), memoId:1, whenText:'2026/12/14 12:41:48' }
  update([recent, restored])
  update([recent, { ...restored, inOfficialInbox:true }])
  assert.equal(shown.length, 4)
  alerts.close()
})

test('OAuth rejects mismatched state/path/method, binds PKCE, and exchanges only once', async () => {
  let exchanged = 0, challenge, firstState, firstRedirect
  const result = await authorizeLoopback({
    timeoutMs: 5000,
    authorize: async (redirect, state, hash) => {
      firstState = state; firstRedirect = redirect; challenge = hash
      return `${redirect}?state=${state}&code=test-code`
    },
    exchange: async (redirect, code, verifier) => {
      exchanged++; assert.equal(redirect, firstRedirect); assert.equal(code, 'test-code')
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge)
      assert.ok(verifier.length >= 43)
      return { access_token: 'test-access' }
    },
    openUrl: async url => {
      const malformedStatus = await new Promise((resolve, reject) => {
        const request = httpRequest({ hostname: '127.0.0.1', port: new URL(url).port, path: 'http://[' }, response => { response.resume(); resolve(response.statusCode) })
        request.on('error', reject); request.end()
      })
      assert.equal(malformedStatus, 400)
      assert.equal((await fetch(url.replace(firstState, 'wrong-state'))).status, 403)
      assert.equal((await fetch(url.replace('/oauth/callback', '/other'))).status, 403)
      assert.equal((await fetch(url, { method: 'POST' })).status, 403)
      assert.equal(exchanged, 0)
      assert.equal((await fetch(url)).status, 200)
    }
  })
  assert.equal(result.access_token, 'test-access'); assert.equal(exchanged, 1)
})

test('OAuth has a wall-clock timeout without any callback and uses fresh state per attempt', async () => {
  let first, second
  const base = { timeoutMs: 40, exchange: async () => { throw new Error('must not exchange') }, openUrl: async () => {} }
  await assert.rejects(authorizeLoopback({ ...base, authorize: async (uri, state) => { first = state; return uri } }), /초과/)
  await assert.rejects(authorizeLoopback({ ...base, authorize: async (uri, state) => { second = state; return uri } }), /초과/)
  assert.notEqual(first, second)
})

test('a late OAuth exchange cannot complete an expired authorization', async () => {
  let finishExchange, opened
  const started = new Promise(resolve => { opened = resolve })
  const authorization = authorizeLoopback({
    timeoutMs: 80, authorize: async (uri, state) => `${uri}?state=${state}&code=late`,
    exchange: () => { opened(); return new Promise(resolve => { finishExchange = resolve }) },
    openUrl: async url => { await fetch(url).catch(() => {}) }
  })
  const rejected = assert.rejects(authorization, /초과/)
  await started; await rejected; finishExchange({ access_token: 'too-late' })
})

test('token migration encrypts legacy credentials and preserves unreadable originals', t => {
  const root = mkdtempSync(join(tmpdir(), 'google-token-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const key = randomBytes(32)
  let available = true
  const storage = {
    isEncryptionAvailable: () => available,
    encryptString: text => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv); const body = Buffer.concat([cipher.update(text), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), body]) },
    decryptString: bytes => { const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); cipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString() }
  }
  const { readGoogleTokens, writeGoogleTokens } = load('google-tokens', { electron: { safeStorage: storage } })
  const path = join(root, 'tokens.json'), tokens = { access_token: 'fake-access', refresh_token: 'fake-refresh', id_token: 'fake-identity' }
  writeFileSync(path, JSON.stringify(tokens))
  assert.equal(JSON.stringify(readGoogleTokens(path)), JSON.stringify(tokens))
  assert.ok(!readFileSync(path, 'utf8').includes('fake-'))
  assert.equal(readGoogleTokens(path).refresh_token, tokens.refresh_token)
  writeGoogleTokens(path, { ...readGoogleTokens(path), access_token: 'renewed' })
  assert.equal(readGoogleTokens(path).refresh_token, tokens.refresh_token)
  const encrypted = readFileSync(path, 'utf8')
  available = false
  assert.throws(() => writeGoogleTokens(path, tokens), /보안 저장소/)
  assert.equal(readFileSync(path, 'utf8'), encrypted)
  available = true
  writeFileSync(path, '{"format":"coolcalendar-google-token-v1","ciphertext":"broken"}')
  const broken = readFileSync(path, 'utf8')
  assert.throws(() => readGoogleTokens(path), /원본 파일은 유지/)
  assert.equal(readFileSync(path, 'utf8'), broken)
})

test('settings hide stored secrets, reject plaintext writes, and keep temporarily unreadable values', t => {
  const root = mkdtempSync(join(tmpdir(), 'settings-secret-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let available = true, encryptionFails = true
  const safeStorage = {
    isEncryptionAvailable: () => available,
    encryptString: value => {
      if (encryptionFails) throw new Error('temporarily locked')
      return Buffer.from(value)
    },
    decryptString: bytes => {
      if (!available) throw new Error('locked')
      return bytes.toString()
    }
  }
  const { loadConfig, rendererConfig, saveConfig } = load('config', { electron: { app: { getPath: () => root }, safeStorage } })
  const destination = join(root, 'config.json')
  writeFileSync(destination, JSON.stringify({ openaiApiKey: 'old-key', googleOauthClientSecret: 'old-secret' }))
  assert.equal(loadConfig().openaiApiKey, 'old-key')
  assert.equal(JSON.parse(readFileSync(destination, 'utf8')).googleOauthClientSecret, 'old-secret')
  encryptionFails = false
  const config = loadConfig()
  assert.equal(config.openaiApiKey, 'old-key')
  assert.equal(rendererConfig(config).openaiApiKey, '')
  assert.equal(rendererConfig(config).googleOauthClientSecret, '')
  assert.equal(rendererConfig(config).hasOpenaiApiKey, true)
  assert.equal(rendererConfig(config).hasGoogleOauthClientSecret, true)
  const original = JSON.parse(readFileSync(destination, 'utf8'))
  assert.match(original.openaiApiKey, /^enc:/)
  available = false
  const locked = loadConfig()
  assert.equal(locked.openaiApiKey, '')
  saveConfig({ ...locked, refreshSeconds: 60 })
  const edit = { openaiApiKey: 'replacement-key' }
  assert.throws(() => saveConfig({ ...locked, ...edit }, edit), /보안 저장소/)
  assert.equal(JSON.parse(readFileSync(destination, 'utf8')).openaiApiKey, original.openaiApiKey)
  available = true
  const unlocked = loadConfig()
  assert.equal(unlocked.openaiApiKey, 'old-key')
  const cleared = { openaiApiKey: '' }
  saveConfig({ ...unlocked, ...cleared }, cleared)
  assert.equal(loadConfig().openaiApiKey, '')
  assert.equal(loadConfig().googleOauthClientSecret, 'old-secret')
})

test('attachments with identical names/sizes save separately; missing completed files download again', async t => {
  const root = mkdtempSync(join(tmpdir(), 'attachment-identity-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { KISA_SEED_CBC } = require('kisa-seed')
  const server = createServer(socket => {
    // Deliver a valid protocol data frame containing a different four-byte file.
    const plain = Buffer.alloc(24); plain.writeInt32BE(0x20e); plain.writeUInt32BE(4, 16); plain.write('BBBB', 20)
    const cipher = Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(Buffer.from('      1197667669'), Buffer.from('0123456789012345'), plain, 0, plain.length))
    const size = Buffer.alloc(4); size.writeUInt32BE(cipher.length)
    socket.end(Buffer.concat([size, cipher]))
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { AttachmentAutoSaver } = load('attachments', { './config': { dataPath: name => name ? join(root, name) : root } })
  const saver = new AttachmentAutoSaver(), original = join(root, 'same.txt')
  writeFileSync(original, 'AAAA')
  const message = { key: 1, direction: 'recv', fileSessionId: `session@127.0.0.1:${server.address().port}`, attachments: [{ name: 'same.txt', size: 4, localPath: original }] }
  const save = () => saver.saveMessages([message], { attachmentSaveDir: root }, 'test-user', () => true)
  assert.equal((await save()).saved, 1)
  assert.equal(readFileSync(original, 'utf8'), 'AAAA')
  assert.equal(readFileSync(join(root, 'same (2).txt'), 'utf8'), 'BBBB')
  assert.equal((await save()).skipped, 1)
  rmSync(join(root, 'same (2).txt'))
  assert.equal((await save()).saved, 1)
  message.fileSessionId = `different@127.0.0.1:${server.address().port}`
  assert.equal((await save()).saved, 1)
  assert.equal(readFileSync(join(root, 'same (3).txt'), 'utf8'), 'BBBB')
})


test('duplicate display names remain unique across rename, staging, restore and reordering', async t => {
  const root = mkdtempSync(join(tmpdir(), 'outgoing-source-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const assets = load('message-compose-assets', { electron: {} })
  const originals = ['a.txt', 'b.txt', 'c.txt'].map((name, i) => {
    const path = join(root, name)
    writeFileSync(path, Buffer.alloc(120, i))
    return path
  })
  const items = await assets.chooseMessageAssets(null, 'file', originals)
  const ids = Array.from(items, item => item.id)
  const names = { [ids[0]]: '자료.txt', [ids[1]]: '자료.TXT', [ids[2]]: '자료 (2).txt' }
  for (const item of items) await assets.stageDraftAsset(root, item)
  assets.discardMessageAssets(ids)
  for (const id of ids) await assets.restoreDraftAsset(root, id)
  const files = await assets.messageAttachments(ids, names)
  assert.deepEqual(Array.from(files, f => f.name), ['자료.txt', '자료 (3).TXT', '자료 (2).txt'])
  assert.deepEqual(Array.from(files, f => f.originalPath), originals)
  assert.deepEqual(Array.from(files, f => readFileSync(f.path)[0]), [0, 1, 2])
  const reversed = await assets.messageAttachments([...ids].reverse(), names)
  assert.deepEqual(Array.from(reversed, f => f.name), ['자료 (2).txt', '자료.TXT', '자료 (3).txt'])
  assert.deepEqual(Array.from(reversed, f => readFileSync(f.path)[0]), [2, 1, 0])
  await assert.rejects(assets.messageAttachments(ids, { [ids[1]]: 'bad|name' }), /이름/)
  const longName = '가'.repeat(246) + '😀.txt'
  const unique = filenames.uniqueMessageFilenames([longName, longName, '가', '가'.normalize('NFD'), 'A', 'a'])
  assert.equal(new Set(unique.map(s => s.normalize().toLowerCase())).size, 6)
  assert.ok(unique.every(s => s.isWellFormed() && filenames.validMessageFilename(s)))
})

test('a forward never substitutes another same-sized attachment for a renamed upload', t => {
  const root = mkdtempSync(join(tmpdir(), 'forward-source-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'a.txt'), record = join(root, 'record.json')
  const sourcePath = join(root, 'alias.txt')
  writeFileSync(sourcePath, 'fake')
  writeFileSync(path, 'real')
  const { resolveMessageAttachmentPaths } = load('messages', { './received-attachments': load('received-attachments'), './received-recipients': load('received-recipients'), './shared-inbox': { sentSourcesPath: () => record } })
  const resolve = () => resolveMessageAttachmentPaths([{ name:'alias.txt', sourcePath, size:4 }], 'send', [], [], { session:'abc', dbPath:'test', verify:true })[0]
  writeFileSync(record, JSON.stringify([{ name:'alias.txt', path, sha256:createHash('sha256').update('real').digest('hex') }]))
  assert.equal(resolve(), path)
  writeFileSync(path, 'edit')
  assert.equal(resolve(), '')
  rmSync(path)
  assert.equal(resolve(), '')
  writeFileSync(record, '{')
  assert.equal(resolve(), '')
})

function mockOutgoingSession(upload) {
  const calls = [], frames = []
  let notifyWrite, refreshCount = 0
  const written = new Promise(resolve => { notifyWrite = resolve })
  const { CoolMessengerSession } = load('coolmessenger-protocol', {
    '../../shared/message-rich': messageRich,
    './message-compose-assets': { messageAttachments: async () => upload ? [{name:'fixture.txt',size:47}] : [] },
    './message-upload': { uploadMessageFiles: upload },
    './messenger-database': { MessengerDatabase: class {
      async run(action, ...args) {
        calls.push({ action, args })
        if (action === 'logDelivery') return
        if (action === 'saveOutgoingReceipt') return true
        if (action === 'readMember') return { K_MemberID: args[1], MemberID: 'test-id', MemberName: '테스트' }
        if (action === 'reserveOutgoingMessage') return 42
        if (action === 'setOutgoingMemoId' || action === 'deleteReservedOutgoingMessage') return true
        throw new Error(`Unexpected database operation: ${action}`)
      }
    } },
    electron: { powerMonitor: {} },
    'node:net': {},
    'node:child_process': {}
  })
  const session = new CoolMessengerSession('mock.db', () => {}, () => { refreshCount++ }, {host:'127.0.0.1'})
  session.currentUserKey = 1
  session.waitForLogin = async () => {}
  session.mainSocket = {
    destroyed: false,
    write(frame, callback) { frames.push(frame); callback(); notifyWrite() }
  }
  function ack(key, memoId) {
    const packet = Buffer.alloc(24)
    packet.writeInt32BE(56, 0)
    packet.writeInt32BE(key, 16)
    packet.writeInt32BE(memoId, 20)
    session.handleMainPacket(packet, {})
  }
  return { session, ack, frames, calls, written, refreshCount: () => refreshCount }
}

test('wake query recovers unread memos from an earlier hour, across midnight and after a restart', async () => {
  const { session } = mockOutgoingSession()
  session.loggedIn = true
  session.directory.syncing = true
  let now, confirmed, window, attempts = 0
  const received = new Set()
  const int = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
  const wide = text => Buffer.from(text + '\0', 'utf16le')
  const frame = (command, ...body) => Buffer.concat([int(command), Buffer.alloc(12), ...body])
  const status = frame(6, int(0))
  const packet = (id, date) => frame(10, int(1), int(1), int(0), int(2), wide(''), wide(''), wide(date),
    Buffer.from('body text\0'), wide('memo'), Buffer.from([0]), int(45), wide('1;'), int(0), int(id), int(0))
  const tick = () => new Promise(resolve => setImmediate(resolve))
  session.writeMain = (cmd, data) => {
    assert.equal(cmd, 5)
    window = data.toString('utf16le').split('\0').slice(0,2).map(value => value.trim())
  }
  session.database.run = async (method, path, arg) => {
    assert.equal(path, 'mock.db')
    if (method === 'inboxCheckpoint') {
      if (arg !== undefined) confirmed = arg
      return confirmed
    }
    if (method === 'logDelivery') return
    assert.equal(method, 'saveIncomingMemos')
    attempts++
    if (attempts === 1) throw Error('fixture write failure')
    for (const item of arg) received.add(item.memoId)
    return true
  }
  for (const [i,[last,date,wake]] of [
    ['2026/12/14 12:40:25','2026/12/14 12:41:48','2026/12/14 13:12:03'],
    ['2026/12/14 23:57:58','2026/12/14 23:59:59','2026/12/15 00:03:00'],
    ['2026/12/31 23:50:00','2027/01/01 00:00:00','2027/01/11 09:30:00']
  ].entries()) {
    const ms = value => Date.parse(value.replaceAll('/','-').replace(' ','T'))
    confirmed = ms(last)
    now = ms(wake)
    session.inboxSync = undefined
    await session.requestStatus(now)
    assert.ok(window[0] < date)
    assert.equal(window[1], wake)
    session.handleMainPacket(status,{})
    session.handleMainPacket(frame(10,int(1),int(1),int(0),int(2)),{})
    await tick()
    assert.equal(confirmed, ms(last), 'broken packet must not move checkpoint')
    for (let attempt=0;attempt<2;attempt++) {
      await session.requestStatus(now)
      session.handleMainPacket(status,{})
      session.handleMainPacket(packet(i+100,date),{})
      await tick()
      if (attempts===1) assert.equal(confirmed, ms(last))
      else assert.equal(confirmed,now)
    }
    assert.equal(received.size, i+1)
  }
  assert.equal(attempts,6)
})

test('minute requests continue while an older reply is delayed and a live memo arrives', async () => {
  const { session } = mockOutgoingSession()
  session.loggedIn = true
  session.directory.syncing = true
  const start = Date.parse('2026-12-14T12:58:00')
  const polls=[], checkpoints=[], writes=[]
  session.writeMain = (cmd,data) => {
    assert.equal(cmd,5)
    polls.push(data.toString('utf16le').split('\0').slice(0,2).map(t=>t.trim()))
  }
  session.database.run = async (action,path,data) => {
    if (action==='inboxCheckpoint') {
      if (data!==undefined) checkpoints.push(data)
      return checkpoints.at(-1) ?? start-6*60000
    }
    assert.equal(action,'saveIncomingMemos')
    writes.push(...data.map(m=>m.memoId))
    return true
  }
  const packet = (command,bytes) => {
    const header=Buffer.alloc(16)
    header.writeInt32BE(command)
    session.handleMainPacket(Buffer.concat([header,bytes]),{})
  }
  const reply = () => {
    packet(6,Buffer.alloc(4))
    const queue = Buffer.alloc(8)
    queue.writeInt32BE(1)
    packet(10,queue)
  }
  const flush = () => new Promise(resolve=>setImmediate(resolve))
  for (let i=0;i<=5;i++)await session.requestStatus(start+i*60000)
  assert.equal(polls.length,6)
  packet(8,Buffer.from(JSON.stringify({msgIdentity:101,senderIdentity:12,message:'new',isRead:27})))
  await flush()
  assert.deepEqual(writes,[101])
  assert.deepEqual(checkpoints,[])
  reply(); await flush()
  assert.deepEqual(checkpoints,[start])
  await session.requestStatus(start+6*60000)
  assert.deepEqual(polls.at(-1),['2026/12/14 12:56:00','2026/12/14 13:04:00'])
  for (let i=0;i<6;i++){reply();await flush()}
  await session.requestStatus(start+7*60000)
  reply();await flush()
  assert.deepEqual(checkpoints,[start,start+7*60000])
})

test('offline open or dropped read write waits for the same account and rechecks the receipt on reconnect', async () => {
  for (const cut of ['offline','member','socket','callback','switched','native','rejected']) {
    const {session,frames} = mockOutgoingSession()
    session.receiptOwner = 'fixture'
    session.loggedIn = cut!=='offline' && cut!=='rejected'
    session.loginRejected = cut==='rejected'
    session.retryLocalWrites = () => {}
    const original = session.mainSocket
    if (cut==='callback') session.mainSocket = { write: (_,cb) => cb(Error('closed')) }
    const row = {MessageKey:1,SenderKey:'|1|92|',MemoID:902,IsUnRead:301}
    let queued = 0, lookups = 0
    session.database.run = async (op,path,value,owner)=>{
      if (op==='readReceiptRow') {
        if (++lookups===2 && cut==='native') row.IsUnRead=0
        if (lookups===2 && cut==='socket') session.mainSocket=undefined
        return {...row}
      }
      if (op==='readMember') {
        if (cut==='member') session.loggedIn=false
        if (cut==='switched') session.dbGeneration++
        return {MemberID:'me',MemberName:'QA'}
      }
      if (op==='deferRead') {
        assert.equal(owner,'fixture')
        assert.deepEqual(value,row)
        queued++
        return true
      }
      if (op==='deferredReads') return row.IsUnRead ? [{...row}] : []
      assert.equal(op,'setLocallyRead')
      row.IsUnRead=0
    }
    const opening = Promise.all(Array.from({length:24},()=>session.markMessageRead(1)))
    if (cut==='switched' || cut==='rejected') await assert.rejects(opening,/변경|로그인/)
    else await opening
    assert.equal(frames.length,0,cut)
    if (['switched','rejected','native'].includes(cut)) {
      assert.equal(queued,0)
      continue
    }
    assert.equal(queued,1,cut)
    session.loggedIn = true
    session.mainSocket = original
    lookups = 100
    session.readCurrentMember = async()=>({MemberID:'me',MemberName:'QA'})
    await Promise.all([session.drainDeferredReads(),session.drainDeferredReads()])
    await session.drainDeferredReads()
    assert.equal(frames.length,1,cut)
    assert.equal(row.IsUnRead,0,cut)
  }
})

test('deferred receipt retries only the DB after a successful network write and does not block siblings', async () => {
  const {session,frames} = mockOutgoingSession()
  session.loggedIn = true
  session.receiptOwner = 'fixture'
  session.setIncomingMemoError = () => {}
  const rows=[1,2,3].map(key=>({MessageKey:key,SenderKey:'|1|92|',MemoID:key+900,IsUnRead:key+300}))
  let attempts = 0
  session.database.run = async (op,path,value)=>{
    if (op==='deferredReads')return rows.filter(r=>r.IsUnRead!==0)
    if (op==='readReceiptRow')return {...rows[value-1]}
    if (op==='readMember')return {MemberID:'me',MemberName:'QA'}
    assert.equal(op,'setLocallyRead')
    if (value.MessageKey===1 && !attempts++)throw Error('temporary storage lock')
    rows[value.MessageKey-1].IsUnRead=0
  }
  await session.drainDeferredReads()
  assert.deepEqual(rows.map(r=>r.IsUnRead),[301,0,0])
  assert.equal(frames.length,3)
  await session.drainDeferredReads()
  assert.deepEqual(rows.map(r=>r.IsUnRead),[0,0,0])
  assert.equal(frames.length,3)
  assert.equal(session.sentReadsAwaitingSave.size,0)
})

const memoInput = { clientSendId: 'test-request-id', title: '단체 안내', body: '본문 확인' }
test('receipt routing prefix, blank display name and malformed receipt are distinguished', async () => {
  const { session, calls } = mockOutgoingSession()
  session.loggedIn = true
  const int = n => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b }
  const wide = s => Buffer.from(s + '\0','utf16le')
  for (const [prefix, name, stamp] of [[int(1),'', '2026/12/12 12:30:00 (토)'], [Buffer.alloc(0),'사용자','2026/12/12 12:30:01 (Sat)'], [int(1),'사용자','bad']]) {
    session.handleMainPacket(Buffer.concat([int(11),Buffer.alloc(12),prefix,int(55),wide('test'),wide(name),int(950),wide('82'),wide(stamp)]),{})
  }
  assert.deepEqual(calls.filter(c=>c.action==='saveOutgoingReceipt').map(c=>[c.args[1].memoId,c.args[1].memberKey,c.args[1].localKey]), [[950,55,82],[950,55,82]])
  assert.equal(calls.filter(c=>c.action==='logDelivery' && c.args[1].stage==='invalidReceipt').length,1)
})
test('newer drafts cannot evict an in-flight or uncertain send', async () => {
  const { session } = mockOutgoingSession()
  let attempts = 0
  const gate = Promise.withResolvers()
  session.performSendMessage = async input => {
    attempts++
    if (input === memoInput) return gate.promise
    return { sent: true }
  }
  const first = session.sendMessage(memoInput)
  for (let i = 0; i < 105; i++) await session.sendMessage({ ...memoInput, clientSendId: 'draft-id-' + i })
  assert.equal(session.sendMessage(memoInput), first)
  gate.reject(new Error('발송 결과 확인 필요: 연결 끊김'))
  await assert.rejects(first, /발송 결과 확인 필요/)
  for (let i = 105; i < 210; i++) await session.sendMessage({ ...memoInput, clientSendId: 'draft-id-' + i })
  assert.equal(session.sendMessage(memoInput), first)
  assert.equal(attempts, 211)
})

test('live and queued memo envelopes retain valid recipients, including CC, and exclude other accounts', () => {
  const row = { senderIdentity: 3, msgIdentity: 54, message: '내용', recipient: { re: [{ k: 1 }], cc: [{ k: 2 }] } }
  const other = { ...row, msgIdentity: 55, recipient: { re: [{ k: 4 }] } }
  for (const command of [8, 9, 10, 62]) {
    for (const value of [row, { msg: row }, [other, {}, row], { msg: [other, row] }]) {
      const payload = Buffer.from(JSON.stringify(value))
      for (const bytes of [payload, require('node:zlib').deflateSync(payload)]) {
        assert.deepEqual(messengerIncomingJson.parseJsonMemos(command, bytes, 2, '').map(item => item.memoId), [54])
        assert.deepEqual(messengerIncomingJson.parseJsonMemos(command, bytes, 7, ''), [])
      }
    }
  }
})

test('single and group send preserve files and nonempty HTML for new, reply and forward memos', async () => {
  for (const recipientKeys of [[2], [2,3,4]]) {
    for (const prefix of ['', 'Re: ', 'FW: ']) {
      for (const fileOnly of [false, true]) {
        const { session, written, frames, calls, ack } = mockOutgoingSession(async () => ({sessionId:'session', filePath:'|1|47;47|dir|a.txt|119|'}))
        const body = fileOnly ? '[첨부파일]' : '서식 & 전달'
        const content = fileOnly ? [] : [{ type:'text', text:body, marks:[{type:'bold'}] }]
        const input = { ...memoInput, recipientKeys, title:prefix+'테스트', body, attachmentIds:['file'], richBody:{type:'doc',content:[{type:'paragraph',content}]} }
        const pending = session.sendMessage(input)
        await written
        ack(42, 331)
        assert.equal((await pending).recipientCount, recipientKeys.length)
        assert.equal(frames.length, 1)
        const args = calls.find(c => c.action === 'reserveOutgoingMessage').args
        assert.equal(args[2], input.title)
        assert.equal(args[3], body)
        const html = require('node:zlib').inflateSync(Buffer.from(args[4], 'base64')).toString('utf16le')
        assert.ok(html.includes(fileOnly ? body : '<b>서식 &amp; 전달</b>'))
        assert.equal(args[6].sessionId, 'session')
      }
    }
  }
})
for (const outcome of ['complete', 'server failure', 'connection replaced']) {
  test(`no memo before attachment upload finishes: ${outcome}`, async () => {
    const started = Promise.withResolvers(), gate = Promise.withResolvers()
    const {session, calls, frames, ack, written} = mockOutgoingSession(async () => {
      started.resolve()
      await gate.promise
      return {sessionId:'fixture-session', filePath:'fixture.txt'}
    })
    const input = {...memoInput, recipientKeys:[2], attachmentIds:['fixture']}
    const pending = session.sendMessage(input)
    await started.promise
    assert.equal(session.sendMessage(input), pending)
    assert.equal(frames.length, 0)
    assert.equal(calls.some(c => c.action === 'reserveOutgoingMessage'), false)
    if (outcome === 'connection replaced') session.mainSocket = {}
    if (outcome === 'server failure') gate.reject(new Error('upload rejected'))
    else gate.resolve()
    if (outcome === 'complete') {
      await written
      ack(42, 321)
      assert.equal((await pending).memoId, 321)
      assert.equal(frames.length, 1)
    } else {
      await assert.rejects(pending, /upload rejected|연결이 변경/)
      assert.equal(frames.length, 0)
      assert.equal(calls.some(c => c.action === 'reserveOutgoingMessage'), false)
    }
  })
}
test('a server reservation carries the selected time as a delay, once for each memo', async () => {
  for (const recipientKeys of [[2], [2, 3]]) {
    const { session, written, frames, calls, ack } = mockOutgoingSession()
    const scheduledFor = new Date(Date.now() + 900_000).toISOString()
    const pending = session.sendMessage({ ...memoInput, recipientKeys, scheduledFor })
    await written
    const cipher = frames[0].subarray(4)
    const { KISA_SEED_CBC } = require('kisa-seed')
    const data = Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(Buffer.from('      1197667669'), Buffer.from('0123456789012345'), cipher, 0, cipher.length))
    const delay = Number(data.readBigInt64LE(data.length - 8))
    assert.ok(delay >= 898 && delay <= 900)
    assert.ok(calls.find(call => call.action === 'reserveOutgoingMessage').args.at(-1))
    ack(42, 123)
    assert.equal((await pending).scheduledFor, scheduledFor)
  }
})

test('memo frames support split headers and large authenticated photo messages', () => {
  const { MemoFrameReader } = load('coolmessenger-protocol', {
    './message-compose-assets': {}, './message-upload': {}, './messenger-database': {},
    electron: { powerMonitor: {} }
  })
  const reader = new MemoFrameReader()
  const length = 8 * 1024 * 1024 + 16
  const header = Buffer.alloc(4)
  header.writeUInt32BE(length)
  assert.deepEqual([...reader.frames(header.subarray(0, 2), () => true)], [])
  assert.deepEqual([...reader.frames(header.subarray(2), () => true)], [])
  const trailing = Buffer.alloc(20)
  trailing.writeUInt32BE(16)
  const frames = [...reader.frames(Buffer.concat([Buffer.alloc(length), trailing]), () => true)]
  assert.deepEqual(frames.map(frame => frame.length), [length, 16])
  assert.throws(() => [...reader.frames(header, () => false)])
})

test('invalid reservations cannot become immediate sends', async () => {
  const { session, frames } = mockOutgoingSession()
  for (const scheduledFor of ['', null, 'no date', new Date(Date.now() + 299_000).toISOString(), '2999-01-01T00:00:00Z']) {
    await assert.rejects(session.sendMessage({ ...memoInput, recipientKeys: [2], scheduledFor }), /5분/)
  }
  assert.equal(frames.length, 0)
})

for (const [count, copyCount] of [[1, 0], [2, 0], [1, 1], [116, 0], [117, 0], [116, 3]]) {
  test(`native memo format and correlated confirmation for ${count} recipient(s) and ${copyCount} CCs`, async () => {
    const { session, ack, frames, calls, written } = mockOutgoingSession()
    const keys = Array.from({ length: count }, (_, i) => 1001 + i * 7)
    const copies = Array.from({ length: copyCount }, (_, i) => 2003 + i * 11)
    const group = count + copyCount > 1
    const input = { ...memoInput, recipientKeys: [...keys, keys[0]], ccKeys: copies.concat(copies) }
    const sent = session.sendMessage(input)
    assert.equal(session.sendMessage(input), sent)
    await written
    assert.equal(frames.length, 1)
    const [frame] = frames
    const cipher = frame.subarray(4)
    assert.equal(frame.readUInt32BE(), cipher.length)
    const { KISA_SEED_CBC } = require('kisa-seed')
    const data = Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(Buffer.from('      1197667669'), Buffer.from('0123456789012345'), cipher, 0, cipher.length))
    let offset = 0
    const integer = () => { const value = data.readInt32BE(offset); offset += 4; return value }
    const wide = () => {
      const start = offset
      while (data.readUInt16LE(offset) !== 0) offset += 2
      offset += 2
      return data.toString('utf16le', start, offset - 2)
    }
    assert.deepEqual([integer(), integer(), integer(), integer()], [group ? 9 : 8, 0, 1, 0])
    if (group) assert.equal(integer(), count)
    assert.deepEqual(keys.map(() => integer()), keys)
    if (group) {
      assert.equal(integer(), copyCount)
      assert.deepEqual(copies.map(() => integer()), copies)
    }
    assert.equal(integer(), 1, 'sender key')
    assert.equal(wide(), 'test-id')
    assert.equal(wide(), '테스트')
    const seconds = Number(data.readBigInt64LE(offset)); offset += 8
    assert.ok(Math.abs(seconds - Date.now() / 1000) < 5)
    const end = data.indexOf(0, offset)
    assert.ok(end > offset)
    const rich = Buffer.from(data.toString('ascii', offset, end), 'base64')
    assert.ok(require('node:zlib').inflateSync(rich).toString('utf16le').includes(input.body))
    offset = end + 1
    assert.deepEqual([wide(), wide(), wide(), wide()], [input.title, '\r\n' + input.body, '', ''])
    assert.deepEqual([integer(), integer(), integer(), integer()], [42, 0, 0, 0])
    assert.equal(offset, data.length, 'one shared body and no trailing data')
    const reservation = calls.find(c => c.action === 'reserveOutgoingMessage').args
    assert.deepEqual(Array.from(reservation[1], p => p.K_MemberID), [...keys, ...copies])
    assert.deepEqual(Array.from(reservation[8]), copies)
    ack(41, 999)
    assert.ok(!calls.some(c => c.action === 'setOutgoingMemoId'))
    ack(42, 123)
    assert.equal((await sent).recipientCount, count + copyCount)
    assert.equal((await sent).memoId, 123)
    assert.deepEqual(calls.filter(c => c.action === 'setOutgoingMemoId').map(c => c.args), [['mock.db', 42, 123, calls.find(c => c.action === 'reserveOutgoingMessage').args[6].copyToken]])
    await assert.rejects(session.performSendMessage({ ...input, recipientKeys: [] }), /한 명 이상/)
    await assert.rejects(session.performSendMessage({ ...input, recipientKeys: [1, 2] }), /본인에게/)
    assert.equal(frames.length, 1)
  })
}

test('a send ID can only reuse a result for the same To and CC sets', async () => {
  const { session, written, ack, frames, calls } = mockOutgoingSession()
  const input = { ...memoInput, recipientKeys: [10, 20, 10], ccKeys: [30, 40] }
  const first = session.sendMessage(input)
  await written
  const added = { ...input, recipientKeys: [10, 20, 50] }
  await assert.rejects(session.sendMessage(added), /수신자/)
  assert.equal(session.sendMessage({ ...input, recipientKeys: [20, 10], ccKeys: [40, 30] }), first)
  ack(42, 123)
  assert.equal((await first).recipientCount, 4)
  await assert.rejects(session.sendMessage({ ...input, ccKeys: [30, 50] }), /수신자/)
  await assert.rejects(session.sendMessage({ ...input, recipientKeys: [10, 30], ccKeys: [20, 40] }), /수신자/)
  assert.equal(session.sendMessage(input), first)
  assert.equal(frames.length, 1)
  const events = calls.filter(c => c.action === 'logDelivery').map(c => c.args[1])
  assert.equal(events.find(e => e.stage === 'prepare').count, 4)
  assert.equal(events.find(e => e.stage === 'reserved').count, 4)
  const next = session.sendMessage({ ...added, clientSendId: 'fresh-resend-id' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(frames.length, 2)
  ack(42, 124)
  assert.equal((await next).recipientCount, 5)
})

test('a failed member lookup or missing file login never submits a partial group', async () => {
  const keys = Array.from({ length: 117 }, (_, i) => 70 + i)
  for (const [badKey, file] of [[keys[0], false], [keys[58], false], [keys.at(-1), true], [300, true]]) {
    const { session, frames, calls } = mockOutgoingSession(file ? () => assert.fail('unexpected upload') : undefined)
    const run = session.database.run.bind(session.database)
    session.database.run = async (op, ...args) => {
      const value = await run(op, ...args)
      if (op !== 'readMember' || args[1] !== badKey) return value
      if (!file) throw Error('member unavailable')
      return { ...value, MemberID: '' }
    }
    await assert.rejects(session.sendMessage({ ...memoInput, recipientKeys: keys, ccKeys: [300],
      attachmentIds: file ? ['file'] : [] }), file ? /아이디가 필요/ : /member unavailable/)
    assert.equal(frames.length, 0)
    assert.equal(calls.some(c => c.action === 'reserveOutgoingMessage'), false)
  }
})

test('a late group ACK updates only the reserved outbox record without resending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { session, ack, calls, frames, written, refreshCount } = mockOutgoingSession()
  const input = { ...memoInput, recipientKeys: [10, 20] }
  const sent = session.sendMessage(input)
  await written
  t.mock.timers.tick(12_000)
  await assert.rejects(sent, /발송 결과 확인 필요/)
  assert.equal(refreshCount(), 1, 'make the unresolved reservation visible')
  assert.deepEqual(calls.filter(c => c.action === 'logDelivery').map(c => c.args[1].stage), ['prepare','reserved','submitted','unknown'])
  assert.equal(session.sendMessage(input), sent)
  assert.ok(!calls.some(c => c.action === 'deleteReservedOutgoingMessage'))
  ack(42, 123)
  ack(42, 456)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(refreshCount(), 2, 'refresh after late ACK too')
  assert.equal((await session.sendMessage(input)).memoId, 123)
  assert.deepEqual(calls.filter(c => c.action === 'setOutgoingMemoId').map(c => c.args), [['mock.db', 42, 123, calls.find(c => c.action === 'reserveOutgoingMessage').args[6].copyToken]])
  assert.equal(frames.length, 1)
})

test('a worker interruption after acceptance retries only the local ACK write', async () => {
  const { session, ack, frames, written } = mockOutgoingSession()
  const run = session.database.run.bind(session.database)
  let attempts = 0
  session.database.run = async (op,...args) => {
    if (op === 'setOutgoingMemoId' && ++attempts === 1) throw new Error('메시지 DB 작업이 중단되었습니다.')
    return run(op,...args)
  }
  const input = {...memoInput,recipientKeys:[12]}
  const pending = session.sendMessage(input)
  await written
  ack(42,234)
  assert.equal((await pending).memoId,234)
  assert.equal((await session.sendMessage(input)).memoId,234)
  assert.equal(attempts,2)
  assert.equal(frames.length,1)
})

test('a local ACK conflict reports the known server number and never repeats the packet', async () => {
  const { session, ack, frames, written, calls } = mockOutgoingSession()
  const run = session.database.run.bind(session.database)
  session.database.run = async (op,...args) => op === 'setOutgoingMemoId' ? false : run(op,...args)
  const input = {...memoInput,recipientKeys:[12]}
  const pending = session.sendMessage(input)
  await written
  ack(42,235)
  await assert.rejects(pending,/서버 접수 번호 #235/)
  assert.ok(calls.some(c=>c.action==='logDelivery' && c.args[1].stage==='ackError'))
  assert.equal(session.sendMessage(input),pending)
  assert.equal(frames.length,1)
})

test('a rejected group send removes its reservation without reporting success', async () => {
  const { session, ack, calls, frames, written } = mockOutgoingSession()
  const sent = session.sendMessage({ ...memoInput, recipientKeys: [10, 20] })
  await written
  ack(42, 0)
  await assert.rejects(sent, /거부/)
  assert.equal(calls.filter(c => c.action === 'logDelivery').at(-1).args[1].stage, 'failed')
  const token = calls.find(c => c.action === 'reserveOutgoingMessage').args[6].copyToken
  assert.match(token, /^[0-9a-f-]{36}$/)
  assert.deepEqual(calls.filter(c => c.action === 'deleteReservedOutgoingMessage').map(c => c.args), [['mock.db', 42, token]])
  assert.ok(!calls.some(c => c.action === 'setOutgoingMemoId'))
  assert.equal(frames.length, 1)
})

test('reconnecting during a group send preserves the uncertain record and drops stale ACKs', async () => {
  const { session, ack, frames, calls, written } = mockOutgoingSession()
  session.connectMain = () => {}
  session.mainSocket.destroy = () => {}
  const input = { ...memoInput, recipientKeys: [10, 20] }
  const sent = session.sendMessage(input)
  await written
  session.reconnectImmediately()
  await assert.rejects(sent, /발송 결과 확인 필요/)
  ack(42, 123)
  assert.ok(!calls.some(c => ['setOutgoingMemoId', 'deleteReservedOutgoingMessage'].includes(c.action)))
  assert.equal(session.sendMessage(input), sent)
  assert.equal(frames.length, 1)
})

test('attachment download uses verified server names, real sizes and noncontiguous file IDs; failures notify once and manual retries bypass backoff', async t => {
  const root = mkdtempSync(join(tmpdir(), 'attachment-protocol-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { KISA_SEED_CBC } = require('kisa-seed')
  const key = Buffer.from('      1197667669'), iv = Buffer.from('0123456789012345')
  const i32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
  const entries = [{ id: 7, name: 'first.txt', body: Buffer.from('updated first file') }, { id: 19, name: 'second.txt', body: Buffer.from('second file') }]
  let requests = 0, selections = [], noFileData = false, sessionStatus = 0
  const frame = (command, payload = Buffer.alloc(0), status = 0) => {
    const plain = Buffer.concat([i32(command), i32(status), Buffer.alloc(8), payload])
    const cipher = Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(key, iv, plain, 0, plain.length))
    return Buffer.concat([i32(cipher.length), cipher])
  }
  const server = createServer(socket => {
    requests++
    let incoming = Buffer.alloc(0), selected, offset = 0
    socket.write(frame(1))
    socket.on('data', chunk => {
      incoming = Buffer.concat([incoming, chunk])
      while (incoming.length >= 4 && incoming.length >= incoming.readUInt32BE(0) + 4) {
        const size = incoming.readUInt32BE(0), bytes = incoming.subarray(4, size + 4)
        const plain = Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(key, iv, bytes, 0, bytes.length)); incoming = incoming.subarray(size + 4)
        const command = plain.readUInt32BE(0), payload = plain.subarray(16)
        if (command === 0x209 && sessionStatus) socket.write(frame(command, Buffer.alloc(0), sessionStatus))
        else if (command === 0x20a) socket.write(frame(command, Buffer.concat(entries.map(f => Buffer.concat([i32(f.id), i32(f.body.length), Buffer.from(f.name + '\0', 'utf16le'), Buffer.alloc(10)])))))
        else if (command === 0x20b) socket.write(frame(0x20c))
        else if (command === 0x20d) { selections.push(payload.readUInt32BE(0)); selected = entries.find(f => f.id === payload.readUInt32BE(0)); socket.write(frame(command)) }
        else if (command === 0x20e) {
          const part = noFileData ? Buffer.alloc(0) : selected.body.subarray(offset, offset + 4); offset += part.length
          socket.write(frame(command, Buffer.concat([i32(part.length), part])))
        } else socket.write(frame(command))
      }
    })
  })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const { AttachmentAutoSaver } = load('attachments', { './config': { dataPath: name => name ? join(root, name) : root } })
  let saver = new AttachmentAutoSaver()
  const message = { key: 2, direction: 'recv', fileSessionId: `session@127.0.0.1:${server.address().port}`, attachments: entries.map(f => ({ name: f.name, size: 2 })) }
  const config = { attachmentSaveDir: root }
  const snapshot = { ...message, key: 22, attachments: [...message.attachments, { name: 'removed.txt', size: 8 }] }
  const account = { host: '127.0.0.1', officeId: 'test' }
  const inspect = () => saver.checkAvailability(snapshot, ['', '', ''], account, '', () => true)
  await Promise.all([inspect(), inspect()])
  assert.equal(requests, 1)
  assert.deepEqual(selections, [])
  assert.equal(saver.localPath(snapshot, 0), '')
  assert.deepEqual(snapshot.attachments.map((_, i) => saver.isExpired(snapshot, i)), [false, false, true])
  sessionStatus = 0xf006
  const gone = { ...message, key: 23 }
  await saver.checkAvailability(gone, ['local.txt', ''], account, '', () => true)
  assert.equal(saver.isExpired(gone, 0), false)
  assert.equal(saver.isExpired(gone, 1), true)
  await saver.checkAvailability(gone, ['local.txt', ''], account, '', () => true)
  assert.equal(requests, 3)
  sessionStatus = 0xf005
  await saver.checkAvailability(message, ['', ''], account, '', () => true)
  assert.equal(saver.isExpired(message, 0), false)
  assert.deepEqual(selections, [])
  sessionStatus = 0
  const checks = requests
  assert.equal((await saver.saveMessages([message], config, 'test', () => true)).saved, 2)
  assert.deepEqual(selections, [7, 19])
  assert.equal(readFileSync(saver.localPath(message, 0), 'utf8'), 'updated first file')
  saver = new AttachmentAutoSaver()
  assert.equal((await saver.saveMessages([message], config, 'test', () => true)).skipped, 2)
  assert.equal(requests, checks + 2)
  const wrong = { ...message, key: 3, attachments: [{ name: 'second.txt', size: 2 }] }
  const first = await saver.saveMessages([wrong], config, 'test', () => true)
  assert.equal(first.failed, 1); assert.equal(first.newFailures, 1)
  const count = requests
  assert.equal((await saver.saveMessages([wrong], config, 'test', () => true)).skipped, 1)
  assert.equal(requests, count)
  saver = new AttachmentAutoSaver()
  await assert.rejects(saver.downloadOne(wrong, 0, config, 'test'), /목록이 쪽지와 일치/)
  assert.equal(requests, count + 1)
  const repeated = await saver.saveMessages([wrong], config, 'test', () => true, 0)
  assert.equal(repeated.failed, 1); assert.equal(repeated.newFailures, 0)
  const concurrent = await Promise.all([saver.downloadOne(message, 1, config, 'test'), saver.downloadOne(message, 1, config, 'test')])
  assert.equal(concurrent[0], concurrent[1])
  noFileData = true
  const missing = { ...message, key: 4 }
  await assert.rejects(saver.downloadOne(missing, 0, config, 'test'), /파일 내용을 받지 못했습니다/)
  const oldFile = { ...message, key: 5 }
  sessionStatus = 0xf005
  await assert.rejects(saver.downloadOne(oldFile, 0, config, 'test'), /조회.*거절/)
  assert.equal(saver.isExpired(oldFile, 0), false)
  sessionStatus = 0xf006
  await assert.rejects(saver.downloadOne(oldFile, 0, config, 'test'), /보관 기한/)
  assert.equal(new AttachmentAutoSaver().isExpired(oldFile, 0), true)
  sessionStatus = 0
  entries.length = 0
  await assert.rejects(saver.downloadOne(missing, 0, config, 'test'), /보관 기한/)
  assert.equal(saver.localPath(missing, 0), '')
  const afterExpiry = requests
  saver = new AttachmentAutoSaver()
  assert.equal(saver.isExpired(missing, 0), true)
  await assert.rejects(saver.downloadOne(missing, 0, config, 'test'), /보관 기한/)
  assert.equal(requests, afterExpiry + 1)
  {
    // A real sender or file service may publish its listing after the memo is visible.
    // Check the reader's recovery on the SAME memo after the file becomes available.
    const fresh = {...missing, key: 60}
    await saver.checkAvailability(fresh, ['', ''], account, '', () => true)
    entries.push({id:7, name:'first.txt', body:Buffer.from('ready now')})
    noFileData = false
    saver = new AttachmentAutoSaver()
    await saver.checkAvailability(fresh, ['', ''], account, '', () => true)
    const saved = await saver.downloadOne(fresh, 0, config, 'test')
    assert.equal(readFileSync(saved, 'utf8'), 'ready now')
  }
})


test('survey protocol validates identity, deadlines, selection limits and private replies', () => {
 const {parseSurvey,parseSurveyReply,parseSurveyStatistics,validateSurveyAnswers,encodeSurveyReply,encodeSurveyDraft,surveyInt:i,surveyWide:w}=load('surveys')
 const header=[i(0),i(1)]
 const data=Buffer.concat([...header,i(1),i(735),w('Test survey'),w('Description'),w('2026-11-11 09:00:00'),w('2099-01-01 16:30:00'),i(2),w('Owner'),i(10),i(0),i(1),w('Recipient'),i(0),w(''),w(''),w(''),i(1),i(1),i(100),i(20),w('Recipient'),i(1),i(825),i(0),i(1),i(1),i(1),i(1),i(2),w('Question'),i(2),i(2527),i(0),i(0),w('Option'),i(2528),i(1),i(1),w('Other')])
 const survey=parseSurvey(data,735)
 assert.equal(survey.title,'Test survey');assert.equal(survey.questions[0].multiple,1);assert.equal(survey.questions[0].max,2);assert.equal(survey.type,2)
 assert.throws(()=>parseSurvey(data,736),/다릅니다/)
 assert.throws(()=>parseSurvey(data.subarray(0,-2),735),/잘렸/)
 const answer=[{questionId:825,optionId:2528,text:'My answer'}]
 assert.equal(validateSurveyAnswers(survey,answer).length,1)
 assert.throws(()=>validateSurveyAnswers(survey,[]),/선택 개수/)
 assert.throws(()=>validateSurveyAnswers(survey,[...answer,...answer]),/중복/)
 assert.throws(()=>validateSurveyAnswers(survey,[{questionId:825,optionId:999}]),/선택지/)
 assert.throws(()=>validateSurveyAnswers({...survey,deadline:'2000-01-01 00:00:00'},answer),/마감/)
 const freeText='첫 번째 의견입니다.\n두 번째 의견입니다.'
 const encoded=encodeSurveyReply(survey,[{...answer[0],text:freeText}],20,'Recipient(fixture)','2026-11-11 12:00:00')
 assert.deepEqual(encoded,Buffer.concat([...header,w('Recipient(fixture)'),i(20),w('2026-11-11 12:00:00'),i(735),i(1),i(825),i(2528),i(1),w(freeText)]))
 const reply=Buffer.concat([...header,i(735),i(1),i(500),i(20),w('Recipient'),w('2026-11-11 12:00:00'),i(825),i(2528),i(1),w('My answer')])
 assert.equal(parseSurveyReply(reply,735,20).answers[0].text,'My answer')
 assert.throws(()=>parseSurveyReply(reply,735,21),/다른 사용자/)
 assert.equal(parseSurveyReply(Buffer.concat([...header,i(735),i(0)]),735,20),null)
 const stats=Buffer.concat([...header,i(735),i(1),i(1),i(1),i(9),i(825),i(2528),i(1),i(1)])
 assert.equal(parseSurveyStatistics(stats,735).items[0].count,1)
 const draft={title:'Survey',description:'',deadline:'2099-01-01T16:30',anonymous:true,authorOnly:true,questions:[{text:'Question',multiple:false,min:0,max:0,options:[{text:'Yes',freeText:false}]}]}
 assert.ok(encodeSurveyDraft(draft,{key:10,name:'Owner'},[{key:20,name:'Recipient'}],'2026-11-11 12:00:00','request-id').length>50)
 assert.throws(()=>encodeSurveyDraft({...draft,deadline:'2000-01-01T12:00'},{key:10,name:'Owner'},[{key:20,name:'Recipient'}],'now','id'),/마감일/)
})

test('public survey results recover an invalid aggregate count only from complete matching answers', async () => {
 const {surveyInt:i,surveyWide:w}=load('surveys')
 const {CoolMessengerSession}=load('coolmessenger-protocol',{
  '../../shared/message-rich':{},'./message-compose-assets':{},'./message-upload':{},
  './messenger-database':{MessengerDatabase:class{}},electron:{powerMonitor:{}}
 })
 const session=new CoolMessengerSession('mock.db',()=>{},()=>{})
 const survey={id:7,authorId:10,type:0,recipientCount:2,replyCount:1,recipients:[{memberId:20,name:'A'},{memberId:21,name:'B'}],
  questions:[{id:11,multiple:1,options:[{id:12,kind:0},{id:13,kind:1}]}]}
 session.getSurvey=async()=>({survey,userId:21,reply:null})
 const calls=[],header=[i(0),i(1),i(7)]
 const row=(option,kind)=>[i(1),i(20),w(''),w(''),i(11),i(option),i(kind),...(kind?[w('Other')]:[])]
 let rows=[...row(12,0),...row(13,1)]
 session.surveyRequest=async command=>{
  calls.push(command)
  return Buffer.concat(command===90?[...header,i(2),i(1),i(-1)]:[...header,i(2),...rows])
 }
 const result=await session.surveyStatistics(7)
 assert.deepEqual(calls,[90,92]);assert.equal(result.total,2);assert.equal(result.replied,1)
 assert.deepEqual(Array.from(result.items,item=>item.count),[1,1]);assert.equal(result.participation.pending[0].memberId,21)
 survey.type=1
 assert.ok((await session.surveyStatistics(7)).responses.answers.every(answer=>!answer.respondent))
 survey.replyCount=2
 await assert.rejects(session.surveyStatistics(7),/전체 응답/)
 survey.replyCount=1;rows=[...row(12,0),...row(12,0)]
 await assert.rejects(session.surveyStatistics(7),/전체 응답/)
})

test('survey changes prevent concurrent writes, enforce privacy and verify saved responses', async () => {
 const {CoolMessengerSession}=load('coolmessenger-protocol',{
  '../../shared/message-rich':{},'./message-compose-assets':{},'./message-upload':{},
  './messenger-database':{MessengerDatabase:class{async run(){return {MemberName:'Recipient',MemberID:'fixture'}}}},electron:{powerMonitor:{}}
 })
 const session=new CoolMessengerSession('mock.db',()=>{},()=>{});session.currentUserKey=20
 const survey={id:1,authorId:10,type:2,deadline:'2099-01-01 16:30:00',recipients:[{memberId:20}],questions:[{id:11,order:0,multiple:0,options:[{id:21,kind:0}]}]}
 let reply=null;const writes=[];const answers=[{questionId:11,optionId:21}]
 session.getSurvey=async()=>({survey,reply,userId:20})
 session.surveyRequest=async (command,payload)=>{writes.push(command);if(command===86){
  const name=Buffer.from('Recipient(fixture)\0','utf16le')
  assert.deepEqual(payload.subarray(8,8+name.length),name)
  const start=8+name.length+4
  assert.match(payload.toString('utf16le',start,start+40),/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\0$/)
  reply={answers,name:'Recipient',date:'2026-11-11 12:00:00'}
 };if(command===88)reply=null;return Buffer.alloc(0)}
 const first=session.replySurvey(1,answers)
 await assert.rejects(session.replySurvey(1,answers),/처리 중/)
 assert.ok((await first).reply);assert.deepEqual(writes,[86])
 await assert.rejects(session.replySurvey(1,answers),/이미 응답/)
 await assert.rejects(session.surveyStatistics(1),/작성자만/)
 assert.equal((await session.cancelSurveyReply(1)).reply,null);assert.deepEqual(writes,[86,88])
 await assert.rejects(session.cancelSurveyReply(1),/취소할 응답/)
 survey.deadline='2000-01-01 00:00:00'
 await assert.rejects(session.replySurvey(1,answers),/마감/)
 assert.deepEqual(writes,[86,88],'invalid writes and private result requests never reach server')
 survey.deadline='2099-01-01 16:30:00'
 session.surveyRequest=async()=>Buffer.alloc(0)
 await assert.rejects(session.replySurvey(1,answers),/반영되지/)
 let release;session.waitForLogin=()=>new Promise(r=>{release=r})
 let sent=false;session.writeMain=()=>{sent=true}
 const queued=CoolMessengerSession.prototype.surveyRequest.call(session,86,Buffer.alloc(0))
 await Promise.resolve();session.dbGeneration++;release()
 await assert.rejects(queued,/연결이 변경/);assert.equal(sent,false)
})

test('survey creation deduplicates registration and reports notification failure without registering again', async () => {
 const {surveyInt:i}=load('surveys')
 const {CoolMessengerSession}=load('coolmessenger-protocol',{
  '../../shared/message-rich':{},'./message-compose-assets':{},'./message-upload':{},
  './messenger-database':{MessengerDatabase:class{async run(action,path,key){return {K_MemberID:key,MemberName:'Person '+key}}}},electron:{powerMonitor:{}}
 })
 const session=new CoolMessengerSession('mock.db',()=>{},()=>{});session.currentUserKey=10;session.waitForLogin=async()=>{}
 const commands=[],notifications=[]
 session.surveyRequest=async(command,payload)=>{commands.push(command);assert.ok(payload.length>50);return Buffer.concat([i(1),i(736)])}
 session.performSendMessage=async(input,id)=>{notifications.push({input,id});return {memoId:123}}
 const draft={requestId:'survey-test-request-0001',recipientKeys:[20,20],title:'Test survey',description:'',deadline:'2099-01-01T16:30',questions:[{text:'Question',multiple:false,min:0,max:0,options:[{text:'Yes',freeText:false}]}]}
 const first=session.createSurvey(draft),duplicate=session.createSurvey(draft)
 assert.equal(first,duplicate);assert.equal((await first).messageSent,true)
 assert.deepEqual(commands,[78]);assert.equal(notifications.length,1);assert.equal(notifications[0].id,736)
 assert.deepEqual(Array.from(notifications[0].input.recipientKeys),[20])
 session.performSendMessage=async()=>{throw Error('test transport unavailable')}
 const warning=await session.createSurvey({...draft,requestId:'survey-test-request-0002'})
 assert.equal(warning.id,736);assert.equal(warning.messageSent,false);assert.match(warning.warning,/설문은 등록/)
 await session.createSurvey({...draft,requestId:'survey-test-request-0002'})
 assert.deepEqual(commands,[78,78])
})

test('survey links recognize native markers and reject invalid IDs', () => {
 const {messageSurveyId}=load('messages', { './received-attachments': load('received-attachments'), './received-recipients': load('received-recipients'), './shared-inbox': {} })
 assert.equal(messageSurveyId('<div id="CoolMessengerSurveyID" style="display:none" class="736"></div>'),736)
 assert.equal(messageSurveyId("<DIV CLASS='736' ID='CoolMessengerSurveyID'></DIV>"),736)
 for(const value of ['0','-1','2147483648','736x',''])assert.equal(messageSurveyId(`<div id="CoolMessengerSurveyID" class="${value}"></div>`),undefined)
 assert.equal(messageSurveyId('<div class="736">ordinary content</div>'),undefined)
})

test('survey participation deduplicates answers, separates pending recipients and strips answer content', () => {
 const {parseSurveyParticipation,surveyInt:i,surveyWide:w}=load('surveys')
 const survey={id:7,recipients:[{memberId:20,name:'Respondent'},{memberId:21,name:'Pending'}]}
 const stats={id:7,total:2,replied:1}
 const row=(member,kind=0)=>[i(1),i(member),w('Untrusted server name'),w('2026-11-11'),i(11),i(12),i(kind),...(kind===1?[w('Private free text')]:[])]
 const buffer=Buffer.concat([i(0),i(1),i(7),i(2),...row(20),...row(20,1)])
 const result=parseSurveyParticipation(buffer,survey,stats)
 assert.equal(result.available,true)
 assert.deepEqual(Array.from(result.responded,p=>p.memberId),[20]);assert.deepEqual(Array.from(result.pending,p=>p.memberId),[21])
 assert.equal(result.responded[0].name,'Respondent')
 assert.equal(JSON.stringify(result).includes('Private free text'),false)
 assert.equal(JSON.stringify(result).includes('Untrusted server name'),false)
 assert.equal(parseSurveyParticipation(buffer,survey,{...stats,replied:2}).available,false,'concurrent changes cannot mislabel pending people')
 assert.equal(parseSurveyParticipation(buffer,survey,{...stats,total:3}).available,false,'incomplete recipient roster cannot label pending people')
 const anonymous=Buffer.concat([i(0),i(1),i(7),i(1),...row(0)])
 assert.equal(parseSurveyParticipation(anonymous,survey,stats).available,false,'unidentified answers do not identify pending recipients')
 const empty=Buffer.concat([i(0),i(1),i(7),i(0)])
 assert.equal(parseSurveyParticipation(empty,survey,{...stats,replied:0}).pending.length,2)
 assert.throws(()=>parseSurveyParticipation(buffer.subarray(0,-1),survey,stats),/잘렸/)
 assert.throws(()=>parseSurveyParticipation(buffer,{...survey,id:8},stats),/다릅니다/)
})

test('survey participant requests share result permissions and retain aggregates if roster loading fails', async () => {
 const {CoolMessengerSession}=load('coolmessenger-protocol',{
  '../../shared/message-rich':{},'./message-compose-assets':{},'./message-upload':{},
  './messenger-database':{MessengerDatabase:class{}},electron:{powerMonitor:{}}
 })
 const {surveyInt:i}=load('surveys')
 const session=new CoolMessengerSession('mock.db',()=>{},()=>{}),commands=[]
 const survey={id:7,authorId:10,type:2,recipients:[{memberId:20,name:'Pending'}]}
 let userId=20
 session.getSurvey=async()=>({survey,reply:null,userId})
 session.surveyRequest=async(command)=>{commands.push(command);return Buffer.concat(command===90?[i(0),i(1),i(7),i(1),i(0),i(0)]:[i(0),i(1),i(7),i(0)])}
 await assert.rejects(session.surveyStatistics(7),/작성자만/);assert.equal(commands.length,0)
 userId=10
 const result=await session.surveyStatistics(7)
 assert.deepEqual(commands,[90,92]);assert.equal(result.participation.pending[0].memberId,20)
 commands.length=0;survey.type=0;userId=20
 assert.equal((await session.surveyStatistics(7)).participation.available,true,'public results allow recipients')
 session.surveyRequest=async(command)=>{if(command===92)throw Error('temporary failure');return Buffer.concat([i(0),i(1),i(7),i(1),i(0),i(0)])}
 const failed=await session.surveyStatistics(7)
 assert.equal(failed.total,1);assert.equal(failed.participation.available,false)
})

test('survey answer details preserve selections and text, but remove identity and ordering links for anonymous surveys', () => {
 const {parseSurveyResponses,surveyInt:i,surveyWide:w}=load('surveys')
 const survey={id:7,type:0,recipients:[{memberId:20,name:'Kim'},{memberId:21,name:'Lee'}],questions:[{id:11,options:[{id:12,kind:0},{id:13,kind:1}]}]}
 const statistics={id:7,total:2,replied:2,items:[{questionId:11,optionId:12,kind:0,count:1},{questionId:11,optionId:13,kind:1,count:2}]}
 const row=(member,option,text)=>[i(900+member),i(member),w('SERVER IDENTITY'),w('PRIVATE TIMESTAMP'),i(11),i(option),i(option===13?1:0),...(option===13?[w(text)]:[])]
 const rows=[row(20,12),row(20,13,'First line\nSecond line'),row(21,13,'<img src=x onerror=alert(1)>')]
 const packet=items=>Buffer.concat([i(0),i(1),i(7),i(items.length),...items.flat()])
 const named=parseSurveyResponses(packet(rows),survey,statistics)
 assert.equal(named.available,true);assert.equal(named.anonymous,false);assert.equal(named.answers.length,3)
 assert.equal(named.answers.filter(answer=>answer.respondent.memberId===20).length,2,'multiple selections remain grouped by person')
 assert.equal(named.answers.find(answer=>answer.respondent.memberId===21).text,'<img src=x onerror=alert(1)>')
 assert.equal(named.answers.find(answer=>answer.optionId===13&&answer.respondent.memberId===20).text,'First line\nSecond line')
 assert.equal(JSON.stringify(named).includes('SERVER IDENTITY'),false);assert.equal(JSON.stringify(named).includes('PRIVATE TIMESTAMP'),false)
 for(const type of [1,3]){
  const result=parseSurveyResponses(packet(rows),{...survey,type},statistics)
  assert.equal(result.anonymous,true);assert.ok(result.answers.every(answer=>!('respondent' in answer)&&!('memberId' in answer)))
  assert.equal(JSON.stringify(result).includes('Kim'),false)
  const reordered=parseSurveyResponses(packet([row(0,13,'<img src=x onerror=alert(1)>'),row(0,12),row(0,13,'First line\nSecond line')]),{...survey,type},statistics)
  assert.equal(JSON.stringify(result),JSON.stringify(reordered),'anonymous answers do not preserve identity or server ordering')
 }
 assert.equal(parseSurveyResponses(packet(rows),{...survey,type:2},statistics).anonymous,false)
 assert.equal(parseSurveyResponses(packet(rows.slice(0,2)),survey,statistics).available,false,'partial/racing answer lists are not displayed')
 assert.throws(()=>parseSurveyResponses(packet(rows),{...survey,recipients:[]},statistics),/작성자를 확인/)
 assert.throws(()=>parseSurveyResponses(packet(rows),{...survey,questions:[]},statistics),/문항과 답변/)
 assert.throws(()=>parseSurveyResponses(packet(rows),{...survey,type:4},statistics),/공개 설정/)
 assert.throws(()=>parseSurveyResponses(packet(rows).subarray(0,-1),survey,statistics),/잘렸/)
 assert.throws(()=>parseSurveyResponses(packet(rows),survey,{...statistics,id:8}),/번호가 다릅니다/)
 assert.equal(parseSurveyResponses(packet([]),survey,{...statistics,replied:0,items:[]}).answers.length,0)
})

test('draft windows isolate accounts and consume a draft only after confirmed delivery', async t => {
  const root = mkdtempSync(join(tmpdir(), 'draft-delivery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scope = 'a'.repeat(16)
  const snap = { config: { messageStateDbId: scope }, directory: {} }
  const { MessageDraftWindows } = load('message-draft-windows', {
    electron: {}, './config': { dataPath: (...parts) => join(root, ...parts) },
    './message-compose-assets': { discardMessageAssets() {} }
  })
  let win
  const manager = new MessageDraftWindows(() => snap, () => {
    win = new EventEmitter()
    win.webContents = { send() {} }
    win.isAlwaysOnTop = () => false
    win.destroy = () => win.emit('closed')
    return win
  }, () => {}, () => {})
  const draft = { title: '초안', body: '내용', recipientKeys: [2], richBody: {type:'doc', content:[]}, attachmentIds:[], includeOriginal:false, scheduled:false, reservation:'' }
  manager.open(scope, { fresh:true })
  const { id } = await manager.load(win.webContents)
  manager.save(win.webContents, draft)
  const input = { ...draft, clientSendId: id }
  snap.config.messageStateDbId = 'b'.repeat(16)
  assert.throws(() => manager.list(scope), /계정/)
  await assert.rejects(manager.send(win.webContents, input, () => assert.fail('wrong account')), /계정/)
  snap.config.messageStateDbId = scope
  await assert.rejects(manager.send(win.webContents, input, async () => { throw new Error('offline') }), /offline/)
  assert.equal(manager.list(scope)[0].uncertain, false)
  const result = await manager.send(win.webContents, input, async () => ({ sent:true, memoId:10 }))
  assert.equal(result.memoId, 10)
  assert.equal(manager.list(scope).length, 0)
  manager.close(win.webContents)
  for (const resend of [true, false]) {
    manager.open(scope, { resend, forward: !resend, original: { key:5, direction:'send', receipts:[{memberKey:2}], incompleteRecipients:true, attachments:[{name:'missing.txt'}] } })
    const context = await manager.load(win.webContents, async () => ({ html:'', images:[], paths:[''] }))
    manager.save(win.webContents, draft)
    const forward = { ...draft, clientSendId:context.id }
    await assert.rejects(manager.send(win.webContents, forward, () => assert.fail('missing attachment sent')), /원본 첨부파일/)
    assert.equal(manager.list(scope)[0].uncertain, undefined) // blocked before changing the draft
    const reviewed = { ...forward, acknowledgeMissingFiles:true }
    if (resend) {
      await assert.rejects(manager.send(win.webContents, reviewed, () => assert.fail('partial resend')), /수신자 명단/)
      assert.equal(manager.list(scope)[0].uncertain, undefined)
      reviewed.acknowledgeIncompleteRecipients = true
    }
    await manager.send(win.webContents, reviewed, async () => ({ sent:true, memoId:11 }))
    manager.close(win.webContents)
  }
  manager.open(scope, { fresh:true })
  const { id: second } = await manager.load(win.webContents)
  manager.save(win.webContents, draft)
  await assert.rejects(manager.send(win.webContents, { ...input, clientSendId:second }, async () => { throw new Error('발송 결과 확인 필요: 연결 종료') }))
  manager.close(win.webContents)
  manager.open(scope, { id:second })
  assert.equal((await manager.load(win.webContents)).uncertain, true)
  await assert.rejects(manager.send(win.webContents, { ...input, clientSendId:second }, () => assert.fail('duplicate transmission')), /전송 상태/)
  manager.close(win.webContents)
})
