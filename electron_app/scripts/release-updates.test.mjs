import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from '../node_modules/esbuild/lib/main.js'
import { readReleasePublicKey, signRelease, verifyRelease } from '../../school_server/release-signing.mjs'
import { packInstaller } from './release-package.mjs'

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../src/main/services/signed-update-provider.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron-updater']
})
const module = { exports: {} }
new Function('module', 'exports', 'require', bundled.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url))
const { signedUpdateProvider } = module.exports
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const bytes = Buffer.from('MZ test bytes, not an executable')
const file = { version: '1.8.0', size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') }
const signed = signRelease(file, privateKey)
async function updateSession(t) {
  const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.3.12' })
  const events = new EventEmitter(), dialogs = [], notices = [], handlers = new Map()
  const win = { webContents: { send() {} }, isDestroyed: () => false, isFocused: () => false }
  const event = { sender: win.webContents }
  const calls = { checks: 0, opened: 0, installed: 0, response: 1 }
  class Notification extends EventEmitter {
    static isSupported() { return true }
    constructor(options) { super(); this.options = options }
    show() { notices.push(this) }
    close() { this.closed = true }
  }
  const updater = Object.assign(new EventEmitter(), {
    netSession: { fetch() {}, webRequest: { onBeforeRequest() {} } }, setFeedURL() {},
    quitAndInstall() { calls.installed++ },
    async checkForUpdates() {
      calls.checks++
      this.emit('update-available', { version: '1.3.13' })
      return {}
    }
  })
  const deps = {
    electron: { app, Notification, dialog: { async showMessageBox(parent, options) {
      assert.equal(parent, win)
      dialogs.push(options)
      return { response: calls.response }
    } } },
    'electron-updater': { Provider: class {}, NsisUpdater: class { constructor() { return updater } } },
    './school': { schoolConnection: () => ({}), schoolReleaseEvents: events },
    './school-deployment': { bundledSchoolUrl: () => 'https://127.0.0.1', schoolClientCA: () => undefined },
    'node:fs': { readFileSync: () => publicKey.export({ type: 'spki', format: 'pem' }) }
  }
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../src/main/services/app-updates.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs', external: Object.keys(deps)
  })
  const target = { exports: {} }, require = createRequire(import.meta.url)
  new Function('module', 'exports', 'require', 'process', compiled.outputFiles[0].text)(
    target, target.exports, id => deps[id] ?? require(id), { platform: 'win32', resourcesPath: '/fixture' })
  target.exports.registerUpdates(() => win, (id, fn) => handlers.set(id, fn), () => calls.opened++)
  t.after(() => app.emit('before-quit'))
  const invoke = (action, ...args) => handlers.get('updates:' + action)(event, ...args)
  return { win, updater, events, calls, notices, dialogs, invoke, state: () => invoke('status') }
}

test('publishing shows progress without a dialog and only notifies once the download is ready', async t => {
  const { updater, events, calls, state, notices, dialogs } = await updateSession(t)
  events.emit('published', '1.3.12')
  assert.equal(calls.checks, 0)
  events.emit('published', '1.3.13')
  await new Promise(resolve => setImmediate(resolve))
  events.emit('published', '1.3.13')
  assert.equal(calls.checks, 1)
  assert.equal(state().phase, 'downloading')
  updater.emit('download-progress', { percent: 52.7 })
  updater.emit('download-progress', { percent: NaN })
  assert.equal(state().progress, 52)
  updater.emit('download-progress', { percent: 100 })
  assert.equal(state().phase, 'downloading')
  assert.equal(notices.length, 0)
  updater.emit('update-downloaded', { version: '1.3.13' })
  updater.emit('update-downloaded', { version: '1.3.13' })
  updater.emit('download-progress', { percent: 99 })
  assert.equal(state().phase, 'ready')
  assert.equal(state().progress, undefined)
  assert.equal(notices.length, 1)
  assert.match(notices[0].options.title, /1\.3\.13/)
  notices[0].emit('click')
  assert.equal(calls.opened, 1)
  assert.equal(dialogs.length, 0)
  assert.equal(calls.installed, 0)
})

test('ready banner can be deferred for one hour, and installation requires confirmation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { win, updater, state, notices, dialogs, calls, invoke } = await updateSession(t)
  win.isFocused = () => true
  await invoke('check')
  updater.emit('update-downloaded', { version: '1.3.13' })
  assert.equal(notices.length, 0)
  await invoke('remind-later', '1.3.12')
  assert.equal(state().remindAt, undefined)
  await invoke('remind-later', '1.3.13')
  assert.equal(state().remindAt, Date.now() + 3600000)
  win.isFocused = () => false
  t.mock.timers.tick(3599999)
  assert.equal(notices.length, 0)
  t.mock.timers.tick(1)
  assert.equal(state().remindAt, undefined)
  assert.equal(notices.length, 1)
  assert.equal(updater.autoInstallOnAppQuit, false)
  await invoke('install')
  assert.equal(dialogs[0].defaultId, dialogs[0].cancelId)
  assert.equal(calls.installed, 0)
  assert.equal(state().phase, 'ready')
  await invoke('remind-later', '1.3.13')
  calls.response = 0
  await Promise.all([invoke('install'), invoke('install')])
  t.mock.timers.tick(3600000)
  assert.equal(calls.installed, 1)
  assert.equal(notices.length, 1)
  assert.equal(state().phase, 'installing')
})

test('retry and a superseding release cannot show a stale reminder', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { updater, state, notices, events, invoke } = await updateSession(t)
  await invoke('check')
  updater.emit('error', new Error('offline'))
  assert.equal(state().phase, 'error')
  await invoke('check')
  updater.emit('update-downloaded', { version: '1.3.13' })
  await invoke('remind-later', '1.3.13')
  updater.checkForUpdates = async () => {
    updater.emit('update-available', { version: '1.3.14' })
    updater.emit('update-downloaded', { version: '1.3.14' })
    return {}
  }
  events.emit('published', '1.3.14')
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(3600000)
  assert.equal(state().version, '1.3.14')
  assert.equal(state().remindAt, undefined)
  assert.equal(notices.length, 2)
})
const feed = new URL('http://192.168.10.20:17454/updates/')

test('the distributable public key file cannot contain private key material', () => {
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' })
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' })
  assert.equal(readReleasePublicKey(publicPem).equals(publicKey), true)
  assert.throws(() => readReleasePublicKey(privatePem), /공개키 PEM/)
  assert.throws(() => readReleasePublicKey(publicPem + privatePem), /공개키 PEM/)
})

test('signed provider uses only the verified version, name, size and hash', async () => {
  const fetch = async (url, options) => {
    assert.equal(url, new URL('latest-signed.json', feed).href)
    assert.equal(options.redirect, 'error')
    return Response.json({ ...signed, path: 'https://other.example/wrong.exe', files: [{ url: 'wrong.exe' }] })
  }
  const Provider = signedUpdateProvider(feed, publicKey, fetch)
  const provider = new Provider({}, {}, { platform: 'win32' })
  const update = await provider.getLatestVersion()
  assert.equal(update.version, file.version)
  assert.deepEqual(provider.resolveFiles(update), [{
    url: new URL('CoolCalendar-1.8.0-Setup.exe', feed),
    info: { url: 'CoolCalendar-1.8.0-Setup.exe', sha512: file.sha512, size: file.size }
  }])
})

test('unsigned, changed, oversized and wrong-key updates are rejected', async () => {
  const otherKey = generateKeyPairSync('ed25519').privateKey
  const invalidReleases = [
    file,
    { ...signed, version: '1.8.1' },
    { ...signed, size: signed.size + 1 },
    { ...signed, sha512: createHash('sha512').update('other').digest('base64') },
    signRelease(file, otherKey)
  ]
  for (const release of invalidReleases) {
    const Provider = signedUpdateProvider(feed, publicKey, async () => Response.json(release))
    await assert.rejects(new Provider({}, {}, { platform: 'win32' }).getLatestVersion(), { code: 'invalid' })
  }
  const Oversized = signedUpdateProvider(feed, publicKey, async () => new Response('x'.repeat(4097)))
  await assert.rejects(new Oversized({}, {}, { platform: 'win32' }).getLatestVersion(), { code: 'invalid' })
  const Unpublished = signedUpdateProvider(feed, publicKey, async () => new Response(null, { status: 404 }))
  await assert.rejects(new Unpublished({}, {}, { platform: 'win32' }).getLatestVersion(), { code: 'not-published' })
})

test('one deployment file retains the signed metadata and exact installer bytes', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'coolcalendar-release-package-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const source = join(folder, 'example.bin'), destination = join(folder, 'example.ccrelease')
  await writeFile(source, bytes)
  await packInstaller(source, destination, file.version, privateKey)
  const content = await readFile(destination), newline = content.indexOf(10)
  assert.deepEqual(verifyRelease(JSON.parse(content.subarray(0, newline)), publicKey), signed)
  assert.deepEqual(content.subarray(newline + 1), bytes)
})
