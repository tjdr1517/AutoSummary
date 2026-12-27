import { app, BrowserWindow, dialog, Notification } from 'electron'
import type { ipcMain } from 'electron'
import electronUpdater from 'electron-updater'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from '../../../package.json'
import { readReleasePublicKey } from '../../../../school_server/release-signing.mjs'
import type { AppUpdateState } from '../../shared/types'
import { schoolConnection, schoolReleaseEvents } from './school'
import { bundledSchoolUrl, schoolClientCA } from './school-deployment'
import { verifySchoolUpdatePeer } from './school-update-tls.mjs'
import { SignedUpdateError, signedReleaseFeed, signedUpdateProvider } from './signed-update-provider'

function loadReleaseKey() {
  try {
    return readReleasePublicKey(readFileSync(join(process.resourcesPath, 'release-signing-public.pem')))
  } catch { return null }
}

export function registerUpdates(mainWindow: () => BrowserWindow | null, handle: typeof ipcMain.handle, showMainWindow: () => void): void {
  const packagedWindows = app.isPackaged && process.platform === 'win32'
  const key = packagedWindows ? loadReleaseKey() : null
  const updater = key ? new electronUpdater.NsisUpdater() : null
  let state: AppUpdateState = {
    installed: app.getVersion(),
    phase: updater ? 'idle' : packagedWindows ? 'unconfigured' : 'development'
  }
  const hour = 60 * 60 * 1000
  let reminder: ReturnType<typeof setTimeout> | undefined
  let notice: Notification | undefined
  function clearNotice(): void {
    clearTimeout(reminder)
    reminder = undefined
    notice?.close()
    notice = undefined
  }
  function change(phase: AppUpdateState['phase'], version?: string, details: Pick<AppUpdateState, 'message' | 'progress' | 'remindAt'> = {}): void {
    if (state.phase === 'ready') clearNotice()
    state = { installed: app.getVersion(), phase, version, ...details }
    const win = mainWindow()
    if (win && !win.isDestroyed()) win.webContents.send('updates:changed', state)
  }
  function announceReady(version: string): void {
    change('ready', version)
    const win = mainWindow()
    if (win && !win.isDestroyed() && win.isFocused()) return
    // The persistent in-app banner is also the fallback when Windows suppresses notifications.
    if (!Notification.isSupported()) return
    try {
      notice = new Notification({
        title: `교무.zip ${version} 설치 준비 완료`,
        body: '작업을 저장한 뒤 교무.zip에서 ‘재시작하여 설치’를 눌러 주세요.',
        silent: true
      })
      notice.once('click', showMainWindow)
      notice.show()
    } catch (error) { console.warn('업데이트 알림 표시 실패', error) }
  }
  handle('updates:status', () => state)
  const defaultFeed = new URL('/updates/', bundledSchoolUrl() || build.publish.url)
  defaultFeed.protocol = 'https:'
  let feed = defaultFeed
  function reportError(error: unknown): void {
    if (error instanceof SignedUpdateError) {
      change(error.code === 'not-published' ? 'idle' : 'error', undefined, { message: error.message })
    } else {
      const message = state.phase === 'installing' ? '설치를 시작하지 못했습니다. 다시 확인해 주세요.'
        : '교내망 연결을 확인한 뒤 다시 시도해 주세요.'
      change('error', undefined, { message })
    }
  }
  let checking = false
  let pendingRelease: string | undefined
  function published(version: string): void {
    const known = state.version || state.installed
    if (version.localeCompare(known, 'en', { numeric: true }) <= 0) return
    if (checking) { pendingRelease = version; return }
    void check(true)
  }
  async function check(newRelease = false): Promise<void> {
    if (!updater || !key || checking || state.phase === 'installing' || (state.phase === 'ready' && !newRelease)) return
    checking = true
    try {
      change('checking')
      const connection = schoolConnection()
      feed = connection.serverUrl ? new URL('/updates/', connection.serverUrl) : defaultFeed
      updater.setFeedURL({ provider: 'custom', updateProvider: signedUpdateProvider(feed, key, updater.netSession.fetch.bind(updater.netSession)) })
      const result = await updater.checkForUpdates()
      if (!result) change('idle')
      await result?.downloadPromise
    } catch (error) {
      if (state.phase === 'checking' || state.phase === 'downloading') reportError(error)
    } finally {
      checking = false
      const next = pendingRelease
      pendingRelease = undefined
      if (next) published(next)
    }
  }
  let confirming = false
  handle('updates:check', () => check())
  handle('updates:remind-later', (event, version: string) => {
    if (event.sender !== mainWindow()?.webContents || state.phase !== 'ready' || state.version !== version || confirming) return
    change('ready', version, { remindAt: Date.now() + hour })
    reminder = setTimeout(() => announceReady(version), hour)
  })
  handle('updates:install', async event => {
    const win = mainWindow()
    if (!updater || !win || event.sender !== win.webContents || state.phase !== 'ready' || confirming) return
    confirming = true
    try {
      const version = state.version
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['재시작하여 설치', '취소'],
        defaultId: 1, cancelId: 1, title: '교무.zip 업데이트', message: `교무.zip을 재시작하고 ${version} 버전을 설치할까요?`,
        detail: '열려 있는 교무.zip 창이 모두 닫힙니다. 작성 중인 내용이 있다면 취소하고 먼저 저장해 주세요.' })
      if (response === 0 && state.phase === 'ready' && state.version === version) {
        change('installing', state.version)
        updater.quitAndInstall(true, true)
      }
    } finally { confirming = false }
  })
  if (!updater) return
  updater.autoDownload = true
  updater.autoInstallOnAppQuit = false
  updater.allowDowngrade = false
  updater.allowPrerelease = false
  updater.disableWebInstaller = true
  updater.disableDifferentialDownload = true
  const ca = schoolClientCA()
  if (ca) updater.netSession.setCertificateVerifyProc((request, callback) => verifySchoolUpdatePeer(feed, ca, request, callback))
  updater.netSession.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    const file = url.pathname.startsWith(feed.pathname) ? url.pathname.slice(feed.pathname.length) : ''
    callback({ cancel: url.origin !== feed.origin || (file !== signedReleaseFeed && !/^CoolCalendar-\d+\.\d+\.\d+-Setup\.exe$/.test(file)) })
  })
  updater.on('update-not-available', () => change('current'))
  updater.on('update-available', info => {
    if (state.phase === 'ready' && state.version === info.version) return
    change('downloading', info.version)
  })
  updater.on('download-progress', info => {
    if (state.phase !== 'downloading' || !Number.isFinite(info.percent)) return
    const progress = Math.max(0, Math.min(100, Math.floor(info.percent)))
    if (progress !== state.progress) change('downloading', state.version, { progress })
  })
  updater.on('update-downloaded', info => {
    if (state.phase === 'downloading' && state.version === info.version) announceReady(info.version)
  })
  updater.on('error', reportError)
  const start = setTimeout(() => void check(), 5000)
  schoolReleaseEvents.on('published', published)
  const repeat = setInterval(() => void check(), hour)
  app.once('before-quit', () => { clearNotice(); clearTimeout(start); clearInterval(repeat); schoolReleaseEvents.off('published', published) })
}
