import { app, BrowserWindow, dialog } from 'electron'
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
  function change(phase: AppUpdateState['phase'], version?: string, message?: string): void {
    state = { installed: app.getVersion(), phase, version, message }
    const win = mainWindow()
    if (win && !win.isDestroyed()) win.webContents.send('updates:changed', state)
  }
  handle('updates:status', () => state)
  const defaultFeed = new URL('/updates/', bundledSchoolUrl() || build.publish.url)
  defaultFeed.protocol = 'https:'
  let feed = defaultFeed
  function reportError(error: unknown): void {
    if (error instanceof SignedUpdateError) {
      if (error.code === 'not-published') change('idle', undefined, error.message)
      else change('error', undefined, error.message)
    } else change('error', undefined, '교내망에서 업데이트 파일을 받거나 확인하지 못했습니다.')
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
  handle('updates:install', async event => {
    const win = mainWindow()
    if (!updater || !win || event.sender !== win.webContents || state.phase !== 'ready' || confirming) return
    confirming = true
    try {
      const version = state.version
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['재시작하여 설치', '나중에'],
        defaultId: 1, cancelId: 1, title: '교무.zip 업데이트', message: `${state.version} 버전을 설치할까요?`,
        detail: '작성 중인 내용을 저장한 뒤 진행해 주세요. 설치를 마치면 앱이 다시 열립니다.' })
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
  const announced = new Set<string>()
  updater.on('update-available', info => {
    change('downloading', info.version)
    if (announced.has(info.version)) return
    announced.add(info.version)
    void dialog.showMessageBox({
      type: 'info', title: '교무.zip 업데이트', message: `교무.zip ${info.version} 버전이 배포되었습니다.`,
      detail: '새 버전을 다운로드합니다. 계속 작업하시고, 다운로드가 끝나면 교무.zip 상단의 업데이트 버튼을 눌러 설치해 주세요.',
      buttons: ['교무.zip 열기', '나중에'], defaultId: 1, cancelId: 1
    }).then(({ response }) => { if (response === 0) showMainWindow() }).catch(error => console.error('업데이트 알림 표시 실패', error))
  })
  updater.on('update-downloaded', info => change('ready', info.version))
  updater.on('error', reportError)
  const start = setTimeout(() => void check(), 5000)
  schoolReleaseEvents.on('published', published)
  const repeat = setInterval(() => void check(), 60 * 60 * 1000)
  app.once('before-quit', () => { clearTimeout(start); clearInterval(repeat); schoolReleaseEvents.off('published', published) })
}
