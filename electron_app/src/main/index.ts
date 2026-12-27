import type { ReportUpload } from '../shared/upload-progress'
import { MessageDraftWindows } from './services/message-draft-windows'
import { MailWindows } from './services/mail-windows'
import { registerUpdates } from './services/app-updates'
import { chooseMessageAssets, discardMessageAssets, messageImagePreview } from './services/message-compose-assets'
import { getMessageEmoticons, getRecentMessageEmoticons, listMessageEmoticonPacks, prepareMessageEmoticon } from './services/message-emoticons'
import { NotificationBadge } from './services/notification-badge'
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell, Tray } from 'electron'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { installedProfilePath } from './services/installation-profile'
import { testNotification, updateTestNotification } from './services/desktop-notification'
import { AppController } from './controller'
import { rendererConfig } from './services/config'
import { readLocalWorkLinks } from './services/work-links'
import { placeWindowOnDesktop, revealDesktop } from './native-window'
import { runSmokeTest, writeSmokeResult } from './smoke'
import { execFile } from 'node:child_process'
import { closeSchoolNotices, uploadNoticeImage, noticeImage, attachmentImage, chooseTaskFiles, sendTaskFile, discardTaskFiles, uploadChannelFile, downloadChannelFile, downloadSchoolFile, schoolConnection, findSchoolServers, schoolLogin, schoolLogout, schoolRequest, schoolWorkLinks, uploadSchoolFile } from './services/school'
import type { AppConfig, EventInput, MessageDirection, MessagePageRequest, MessengerLoginInput, RecallMessageInput, SendMessageInput } from '../shared/types'

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let tray: Tray | null = null
const badge = new NotificationBadge(() => mainWindow, () => tray, () => appIconPath('tray.ico'))
let controller: AppController | null = null
let quitting = false
let boundsSaveTimer: NodeJS.Timeout | undefined
const mailWindows = new MailWindows()

const EDITABLE_CONFIG_KEYS: Array<keyof AppConfig> = [
  'dbPath', 'eventDir', 'refreshSeconds', 'autoSaveAttachments', 'attachmentSaveDir',
  'uiTheme', 'uiFontFamily', 'uiFontScale', 'messageDensity', 'overlayTheme', 'overlayOpacity', 'overlayFontScale',
  'overlayEnabled', 'messageAnalysisEnabled', 'mailWindowMode', 'popupReaderMode',
  'memoNotifications', 'memoReminderMinutes', 'notificationSound', 'notificationPreview', 'notificationTone', 'notificationMode',
  'notificationBackground', 'notificationTransparency', 'notificationFont', 'notificationWidth', 'notificationPositionX', 'notificationPositionY', 'notificationSeconds',
  'openaiApiKey', 'openaiModel', 'aiAutoEnabled', 'aiEventSuggestionPopup', 'launchAtLogin'
]

const smokeTest = app.commandLine.hasSwitch('smoke-test')
const schoolUiTest = !app.isPackaged && app.commandLine.hasSwitch('school-ui-test')
const defaultUserData = app.getPath('userData')
if (schoolUiTest) app.setPath('userData', resolve(app.commandLine.getSwitchValue('test-data-dir') || `${defaultUserData}-school-test`))
else if (smokeTest) app.setPath('userData', `${defaultUserData}-smoke`)
else if (!app.isPackaged) app.setPath('userData', `${defaultUserData}-dev`)
else if (process.platform === 'win32') {
  const profile = installedProfilePath(defaultUserData, process.resourcesPath)
  mkdirSync(profile, { recursive: true })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
}
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'kr.coolcalendar.desktop' : process.execPath)
const interactiveDev = !app.isPackaged && Boolean(process.env.ELECTRON_RENDERER_URL) && !smokeTest && !schoolUiTest && !app.commandLine.hasSwitch('hidden')
let singleInstance = smokeTest || schoolUiTest || app.requestSingleInstanceLock({ tryingDevProfile: interactiveDev })
app.setName('교무.zip')
let mainWindowTitle = '교무.zip'
if (!singleInstance && interactiveDev) {
  const secondProfile = `${defaultUserData}-dev-2`
  app.setPath('userData', secondProfile)
  app.setPath('sessionData', secondProfile)
  singleInstance = app.requestSingleInstanceLock()
  mainWindowTitle = '교무.zip (Dev 2)'
}
if (!singleInstance) app.quit()
app.on('second-instance', (_event, commandLine, _workingDirectory, data) => {
  if (interactiveDev && (data as { tryingDevProfile?: boolean } | undefined)?.tryingDevProfile) return
  if (commandLine.includes('--hidden') || commandLine.includes('--morning-briefing')) return
  showMainWindow()
})

function validBounds(bounds: AppConfig['mainBounds'], fallback: Electron.Rectangle): Electron.Rectangle {
  if (!bounds) return fallback
  const candidate = { x: bounds.x ?? fallback.x, y: bounds.y ?? fallback.y, width: bounds.width, height: bounds.height }
  const visible = screen.getAllDisplays().some((display) => {
    const overlapX = Math.max(0, Math.min(candidate.x + candidate.width, display.bounds.x + display.bounds.width) - Math.max(candidate.x, display.bounds.x))
    const overlapY = Math.max(0, Math.min(candidate.y + candidate.height, display.bounds.y + display.bounds.height) - Math.max(candidate.y, display.bounds.y))
    return overlapX >= 100 && overlapY >= 80
  })
  return visible ? candidate : fallback
}

type Page = 'index.html' | 'compose.html'

function devPage(page: Page): URL {
  const root = new URL(process.env.ELECTRON_RENDERER_URL!)
  return page === 'index.html' ? root : new URL(page, root)
}

function pageUrl(window: BrowserWindow, route: 'main' | 'overlay' | 'compose' | 'compose-standby'): void {
  const page = route.startsWith('compose') ? 'compose.html' : 'index.html'
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(devPage(page).href + '#/' + route)
  } else {
    void window.loadFile(join(__dirname, '../renderer', page), { hash: '/' + route })
  }
}

function editableConfigPatch(value: unknown): Partial<AppConfig> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('설정 값이 올바르지 않습니다.')
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of EDITABLE_CONFIG_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) result[key] = source[key]
  }
  return result as Partial<AppConfig>
}

function isTrustedRendererNavigation(url: string, entry: Page): boolean {
  try {
    if (process.env.ELECTRON_RENDERER_URL) {
      const page = devPage(entry)
      const target = new URL(url)
      return target.origin === page.origin && target.pathname === page.pathname
    }
    const page = pathToFileURL(join(__dirname, '../renderer', entry)).href
    return url === page || url.startsWith(`${page}#`)
  } catch {
    return false
  }
}

function secureRenderer(window: BrowserWindow, entry: Page = 'index.html'): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedRendererNavigation(url, entry)) event.preventDefault()
  })
}

function composeBounds(): Electron.Rectangle {
  const area = screen.getDisplayMatching(mainWindow?.getBounds() || screen.getPrimaryDisplay().bounds).workArea
  const width = Math.min(1200, area.width), height = Math.min(960, area.height)
  return { width, height, x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2) }
}

function composeTitleBar(): Electron.TitleBarOverlay {
  const dark = controller!.getConfig().uiTheme === 'dark'
  return { height: 46, color: dark ? '#292929' : '#f5f5f3', symbolColor: dark ? '#ededed' : '#37352f' }
}

function createComposeWindow(title: string): BrowserWindow {
  const win = new BrowserWindow({ title, ...composeBounds(), titleBarStyle: 'hidden', titleBarOverlay: composeTitleBar(),
    minWidth: 460, minHeight: 420, show: false, autoHideMenuBar: true, icon: appIconPath(),
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  secureRenderer(win, 'compose.html')
  win.on('page-title-updated', event => event.preventDefault())
  return win
}

// Only keep an unused renderer while the workspace is visible. It is never
// registered with MessageDraftWindows or given an account until claimed.
let standby: BrowserWindow | undefined
let prepareTimer: NodeJS.Timeout | undefined
let prepareEnabled = false
function dropStandby(): void {
  clearTimeout(prepareTimer)
  prepareTimer = undefined
  if (standby && !standby.isDestroyed()) standby.destroy()
  standby = undefined
}
function prepareComposeWindow(): void {
  if (!prepareEnabled || quitting || standby || prepareTimer) return
  prepareTimer = setTimeout(() => {
    prepareTimer = undefined
    if (!mainWindow?.isVisible() || mainWindow.isMinimized() || quitting) return
    try {
      const win = createComposeWindow('새 쪽지')
      standby = win
      win.once('closed', () => { if (standby === win) standby = undefined })
      const discard = (): void => { if (standby === win) dropStandby() }
      win.webContents.once('render-process-gone', discard)
      win.webContents.once('did-fail-load', discard)
      pageUrl(win, 'compose-standby')
    } catch (error) { dropStandby(); console.warn('쪽지 작성창 미리 준비 실패', error) }
  }, 450)
}

function openComposeWindow(title: string): BrowserWindow {
  const win = standby
  standby = undefined
  // Don't start two Chromium renderers at once on a cold open.
  clearTimeout(prepareTimer)
  prepareTimer = undefined
  if (!win || win.isDestroyed()) {
    const fresh = createComposeWindow(title)
    fresh.webContents.once('dom-ready', () => { if (!fresh.isDestroyed()) fresh.show() })
    pageUrl(fresh, 'compose')
    return fresh
  }
  win.setTitle(title)
  win.setBounds(composeBounds())
  if (process.platform === 'win32' || process.platform === 'linux') win.setTitleBarOverlay(composeTitleBar())
  const activate = (): void => {
    if (win.isDestroyed()) return
    win.webContents.send('composer-activate')
    if (!win.isVisible()) win.show()
  }
  if (win.webContents.isLoadingMainFrame()) {
    win.webContents.once('did-finish-load', activate)
    win.show()
  } else activate()
  return win
}

const composers = new MessageDraftWindows(
  () => controller!.getSnapshot(),
  openComposeWindow,
  () => mainWindow?.webContents.send('composer-changed'),
  (scope, result) => mainWindow?.webContents.send('composer-sent', { scope, result })
)
const composeChannels = new Set(['composer:load', 'composer:save', 'composer:close', 'composer:pin', 'message:choose-assets',
  'message:emoticon-packs', 'message:emoticons', 'message:recent-emoticons', 'message:prepare-emoticon', 'message:content', 'message:send',
  'message:recipient-favorite'])

function defaultMainBounds(area: Electron.Rectangle): Electron.Rectangle {
  const width = Math.min(area.width, 1360, Math.max(960, Math.round(area.width * 0.76)))
  const height = Math.min(area.height, 860, Math.max(580, Math.round(area.height * 0.78)))
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height }
}

function createMainWindow(config: AppConfig, showOnReady: boolean): BrowserWindow {
  const saved = validBounds(config.mainBounds, defaultMainBounds(screen.getPrimaryDisplay().workArea))
  const area = screen.getDisplayMatching(saved).workArea
  // Older settings could contain the maximized rectangle as the restore size.
  const legacyLarge = config.mainMaximized === undefined && saved.width >= area.width * 0.9 && saved.height >= area.height * 0.85
  const bounds = legacyLarge ? defaultMainBounds(area) : saved
  const startMaximized = config.mainMaximized === true || (legacyLarge && saved.width >= area.width - 2 && saved.height >= area.height - 2)
  const window = new BrowserWindow({
    ...bounds,
    icon: appIconPath(),
    minWidth: Math.min(960, area.width),
    minHeight: Math.min(580, area.height),
    frame: false,
    show: false,
    backgroundColor: '#07101d',
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  secureRenderer(window)
  mailWindows.attach(window, appIconPath(), () => controller!.getConfig(), composeTitleBar,
    (kind, bounds) => controller?.saveWindowBounds(kind, bounds), () => badge.stopBlinking())
  window.on('show', prepareComposeWindow)
  window.on('restore', prepareComposeWindow)
  window.on('hide', dropStandby)
  window.on('minimize', dropStandby)
  window.on('closed', dropStandby)
  window.on('focus', () => badge.stopBlinking())
  window.on('restore', () => badge.restoreTaskbarButton(window))
  window.once('ready-to-show', () => { badge.refresh(); if (showOnReady) window.show() })
  if (startMaximized) window.once('show', () => window.maximize())
  window.webContents.on('did-finish-load', () => window.setTitle(mainWindowTitle))
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable && params.selectionText && params.editFlags.canCopy) {
      Menu.buildFromTemplate([{ label: '복사', role: 'copy' }]).popup({ window })
    }
  })
  pageUrl(window, 'main')
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    if (process.platform === 'win32') badge.minimizeToTray(window)
    else window.hide()
  })
  const saveBounds = (): void => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer)
    boundsSaveTimer = setTimeout(() => {
      if (!window.isDestroyed() && !window.isMinimized()) controller?.saveWindowBounds('main', window.getNormalBounds(), window.isMaximized())
    }, 350)
  }
  window.on('move', saveBounds)
  window.on('resize', saveBounds)
  window.on('maximize', saveBounds)
  window.on('unmaximize', saveBounds)
  return window
}

function createOverlayWindow(config: AppConfig): BrowserWindow {
  const display = screen.getPrimaryDisplay().workArea
  const fallback = { x: display.x + 24, y: display.y + 24, width: display.width - 48, height: display.height - 48 }
  const bounds = validBounds(config.overlayBounds, fallback)
  const window = new BrowserWindow({
    ...bounds,
    minWidth: 760,
    minHeight: 480,
    frame: false,
    transparent: true,
    show: false,
    skipTaskbar: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  secureRenderer(window)
  window.webContents.on('did-finish-load', () => window.setTitle('교무.zip 바탕화면 캘린더'))
  pageUrl(window, 'overlay')
  window.setOpacity(config.overlayOpacity / 100)
  window.on('minimize', () => {
    setTimeout(() => {
      if (!window.isDestroyed() && window.isVisible() && controller?.getConfig().overlayEnabled) { window.restore(); window.showInactive(); placeWindowOnDesktop(window) }
    }, 120)
  })
  let timer: NodeJS.Timeout | undefined
  const save = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => controller?.saveWindowBounds('overlay', window.getBounds()), 350)
  }
  window.on('move', save)
  window.on('resize', save)
  window.on('show', () => setTimeout(() => placeWindowOnDesktop(window), 80))
  return window
}

function ensureMainWindow(showOnReady = false): BrowserWindow | null {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  if (!controller) return null
  mainWindow = createMainWindow(controller.getConfig(), showOnReady)
  return mainWindow
}

function showMainWindow(): void {
  const window = ensureMainWindow(true)
  if (!window) return
  const reveal = (): void => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  if (window.webContents.isLoading()) window.once('ready-to-show', reveal)
  else reveal()
  if (!tray) createTray()
}

function appIconPath(name: 'icon.ico' | 'tray.ico' = 'icon.ico'): string {
  return app.isPackaged ? join(process.resourcesPath, name) : join(__dirname, '../../build', name)
}

function createTray(): void {
  if (!tray) {
    tray = new Tray(appIconPath('tray.ico'))
    tray.setToolTip('교무.zip')
    tray.on('click', showMainWindow)
    tray.on('double-click', showMainWindow)
    badge.refresh()
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '교무.zip 열기', click: () => showMainWindow() },
    { label: '바탕화면 캘린더', type: 'checkbox', visible: controller?.getConfig().overlayEnabled === true, checked: overlayWindow?.isVisible(), click: (item) => toggleOverlay(item.checked) },
    { type: 'separator' },
    { label: '새로고침', click: () => controller?.refresh() },
    { label: '종료', click: () => { quitting = true; app.quit() } }
  ]))
}

function ensureOverlayWindow(): BrowserWindow | null {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow
  if (!controller) return null
  overlayWindow = createOverlayWindow(controller.getConfig())
  return overlayWindow
}

function toggleOverlay(visible: boolean): boolean {
  if (visible && !controller?.getConfig().overlayEnabled) return false
  if (visible) {
    const window = ensureOverlayWindow()
    if (!window) return false
    window.showInactive()
    placeWindowOnDesktop(window)
    revealDesktop()
    setTimeout(() => {
      if (overlayWindow?.isVisible() && controller?.getConfig().overlayEnabled) { overlayWindow.restore(); overlayWindow.showInactive(); placeWindowOnDesktop(overlayWindow) }
    }, 220)
  } else if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide()
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('overlay-visibility', visible)
  createTray()
  return visible
}

const overlayChannels = new Set(['app:get-overlay-snapshot', 'event:save', 'event:set-completed', 'window:show-main', 'window:action'])
const handle: typeof ipcMain.handle = (channel, listener) => {
  ipcMain.handle(channel, (event, ...args) => {
    if (quitting || event.sender.isDestroyed() || (mainWindow?.isDestroyed() && !overlayWindow)) return
    const frame = event.senderFrame
    const fromMain = mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    const fromOverlay = overlayWindow && !overlayWindow.isDestroyed() && event.sender === overlayWindow.webContents && overlayChannels.has(channel)
    const fromComposer = composers.has(event.sender) && composeChannels.has(channel)
    if ((!fromMain && !fromOverlay && !fromComposer) || !frame || frame !== event.sender.mainFrame || !isTrustedRendererNavigation(frame.url, fromComposer ? 'compose.html' : 'index.html')) {
      throw new Error('허용되지 않은 앱 화면 요청입니다.')
    }
    if (fromComposer && channel !== 'composer:save' && channel !== 'composer:close') composers.check(event.sender)
    return listener(event, ...args)
  })
}

function registerIpc(): void {
  if (!controller) return
  handle('notification:test', (_event, kind, style) => testNotification(kind, style))
  handle('notification:test-update', (_event, kind, style) => updateTestNotification(kind, style))
  handle('school:unread-badge', (_event, count: number) => badge.setUnread('school', count))
  handle('school:connection', () => schoolConnection())
  handle('school:discover', () => findSchoolServers())
  handle('school:login', (_event, input) => schoolLogin(input))
  handle('school:logout', () => schoolLogout())
  handle('school:request', (_event, action, input) => schoolRequest(action, input, controller!.getConfig(), () => badge.notifyArrival()))
  handle('school:upload-notice-image', (_event, channelId) => uploadNoticeImage(channelId))
  handle('school:notice-image', (_event, fileId) => noticeImage(fileId))
  handle('school:attachment-image', (_event, source, fileId) => attachmentImage(source, fileId))
  function uploadReporter(sender: Electron.WebContents, id?: string): ReportUpload | undefined {
    if (!id) return undefined
    let lastTime = 0, lastName = ''
    return progress => {
      const now = Date.now()
      if (progress.name === lastName && progress.sent !== progress.total && now - lastTime < 120) return
      lastTime = now
      lastName = progress.name
      if (!sender.isDestroyed()) sender.send('file:upload-progress', id, progress)
    }
  }
  handle('school:upload-channel', (event, channelId, source, id) => uploadChannelFile(channelId, source, uploadReporter(event.sender, id)))
  handle('school:download-channel', (_event, fileId, name) => downloadChannelFile(fileId, name))
  handle('school:upload', (_event, taskId, conversationId) => uploadSchoolFile(taskId, conversationId))
  handle('school:choose-task-files', (_event, limit, paths) => chooseTaskFiles(limit, paths))
  handle('school:send-task-file', (_event, id, taskId, conversationId) => sendTaskFile(id, taskId, conversationId))
  handle('school:discard-task-files', (_event, ids) => discardTaskFiles(ids))
  handle('school:download', (_event, fileId, name) => downloadSchoolFile(fileId, name))
  handle('work-links:local', () => readLocalWorkLinks())
  handle('work-links:collection', (_event,scope) => schoolWorkLinks(scope))
  handle('work-links:change', (_event,scope,change) => schoolWorkLinks(scope,change))
  handle('app:get-snapshot', () => controller!.getSnapshot())
  handle('app:get-overlay-snapshot', () => controller!.getOverlaySnapshot())
  handle('app:refresh', () => controller!.refresh())
  handle('message:page', (_event, request: MessagePageRequest) => controller!.getMessagePage(request))
  handle('message:resolve-preview', (_event, scope, key, direction, memoId) =>
    controller!.resolveMessagePreview(scope, key, direction, memoId))
  handle('message:check-delivery', () => controller!.checkDelivery())
  handle('message:sent-copies', (_event, scope, request) => controller!.sentCopies(scope, request))
  handle('message:archives', (_event, scope) => controller!.getMessageArchives(scope))
  handle('message:archived-mailboxes', () => controller!.getArchivedMailboxes())
  handle('message:archive-folder', (_event, scope, change) => controller!.updateArchiveFolder(scope, change))
  handle('message:archive-save', (_event, scope, key, direction, selection) => controller!.saveMessageArchives(scope, key, direction, selection))
  handle('config:save', async (_event, patch: Partial<AppConfig>) => {
    const previewWasEnabled = controller!.getConfig().notificationPreview
    const config = controller!.updateConfig(editableConfigPatch(patch))
    mailWindows.updateAppearance(config.uiFontScale / 100, composeTitleBar())
    if (previewWasEnabled && !config.notificationPreview) closeSchoolNotices()
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.setOpacity(config.overlayOpacity / 100)
    if (!config.overlayEnabled && overlayWindow?.isVisible()) toggleOverlay(false)
    else if (tray) createTray()
    return rendererConfig(config)
  })
  handle('dialog:choose-path', async (_event, kind: 'db' | 'eventDir' | 'attachmentDir' | 'credentials') => {
    if (!['db', 'eventDir', 'attachmentDir', 'credentials'].includes(kind)) throw new Error('지원하지 않는 경로 선택입니다.')
    const result = kind === 'eventDir' || kind === 'attachmentDir'
      ? await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'], filters: kind === 'db' ? [{ name: 'CoolMessenger UDB', extensions: ['udb'] }] : [{ name: 'JSON', extensions: ['json'] }] })
    return result.canceled ? '' : result.filePaths[0]
  })
  handle('event:save', (_event, input: EventInput) => controller!.saveCalendarEvent(input))
  handle('event:trash', (_event, path: string) => controller!.trashCalendarEvent(path))
  handle('event:list-trash', () => controller!.listTrash())
  handle('event:restore', (_event, path: string) => controller!.restoreCalendarEvent(path))
  handle('event:delete-forever', (_event, path: string) => controller!.deleteForever(path))
  handle('event:set-completed', (_event, path: string, done: boolean) => controller!.setCompleted(path, done))
  handle('messenger:school-directory', async () => {
    await schoolRequest('admin-cool-directory', {}, controller!.getConfig())
    return controller!.readSchoolDirectory()
  })
  handle('messenger:login', (_event, input: MessengerLoginInput) => controller!.loginCoolMessenger(input))
  handle('messenger:logout', () => controller!.logoutCoolMessenger())
  handle('survey:messages', () => controller!.getSurveyMessages())
  handle('survey:create', (_event,input) => controller!.createSurvey(input))
  handle('survey:get', (_event,key,direction) => controller!.getSurvey(key,direction))
  handle('survey:reply', (_event,key,answers) => controller!.replySurvey(key,answers))
  handle('survey:cancel-reply', (_event,key) => controller!.cancelSurveyReply(key))
  handle('survey:statistics', (_event,key,direction) => controller!.surveyStatistics(key,direction))
  handle('message:download-attachment', (_event, key: number, index: number) => controller!.downloadMessageAttachment(key, index))
  handle('message:download-attachments', (_event, key: number, direction: MessageDirection, indices?: number[], destination?: 'default' | 'choose' | 'save-as') => {
    if (destination === 'save-as') {
      return controller!.downloadMessageAttachments(key, direction, indices, undefined, async defaultPath => {
        const result = await dialog.showSaveDialog(mailWindows.dialogOwner(mainWindow!), { title: '다른 이름으로 저장', defaultPath })
        return result.canceled ? undefined : result.filePath
      })
    }
    return controller!.downloadMessageAttachments(key, direction, indices, destination === 'default' ? undefined : async () => {
      const selection = await dialog.showOpenDialog(mailWindows.dialogOwner(mainWindow!), {
        title: '쪽지 첨부파일을 저장할 폴더 선택', buttonLabel: '여기에 저장', properties: ['openDirectory', 'createDirectory']
      })
      return selection.canceled ? undefined : selection.filePaths[0]
    })
  })
  handle('message:attachment-status', (_event, key: number, direction: MessageDirection) => {
    if (!Number.isInteger(key) || key <= 0 || !['recv', 'send'].includes(direction)) throw new Error('쪽지를 찾을 수 없습니다.')
    return controller!.getMessageAttachmentStatus(key, direction)
  })
  handle('message:attachment-paths', (_event, key: number, direction: MessageDirection) => {
    if (!Number.isInteger(key) || key <= 0 || !['recv', 'send'].includes(direction)) throw new Error('쪽지를 찾을 수 없습니다.')
    return controller!.getMessageAttachmentPaths(key, direction)
  })
  handle('message:mark-read', (_event, key: number, scope?: string) => controller!.markMessageRead(key, scope))
  handle('message:print-preview', event => event.sender.printToPDF({ pageSize: 'A4', printBackground: true }))
  handle('message:printers', async event => (await event.sender.getPrintersAsync()).map(printer => ({
    name: printer.name, label: printer.displayName || printer.name
  })))
  handle('message:save-print-pdf', async (_event, title: string, pdf: Uint8Array) => {
    if (!(pdf instanceof Uint8Array) || Buffer.from(pdf.subarray(0, 5)).toString() !== '%PDF-') throw new Error('저장할 인쇄 문서를 찾을 수 없습니다.')
    const name = String(title || '받은 쪽지').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100)
    const result = await dialog.showSaveDialog(mainWindow!, { title: '쪽지 PDF 저장', defaultPath: `${name}.pdf`, filters: [{ name: 'PDF 문서', extensions: ['pdf'] }] })
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, pdf)
    return true
  })
  handle('message:print', (event, printer: string | null) => new Promise<boolean>((resolve, reject) => {
    if (printer !== null && (typeof printer !== 'string' || !printer.trim())) throw new Error('프린터를 선택해 주세요.')
    event.sender.print({ silent: printer !== null, deviceName: printer ?? '', pageSize: 'A4', printBackground: true }, (success, reason) => {
      if (success) resolve(true)
      else if (/cancel(?:l)?ed/i.test(reason)) resolve(false)
      else reject(new Error('인쇄하지 못했습니다. 프린터 연결과 인쇄 설정을 확인해 주세요.'))
    })
  }))
  handle('composer:prepare', (_event, enabled) => {
    prepareEnabled = enabled === true
    if (prepareEnabled) prepareComposeWindow()
    else dropStandby()
  })
  handle('composer:open', (_event, scope, request) => composers.open(scope, request))
  handle('composer:list', (_event, scope) => composers.list(scope))
  handle('composer:remove', (_event, scope, id) => composers.remove(scope, id))
  handle('composer:load', event => {
    prepareComposeWindow()
    return composers.load(event.sender, original => controller!.getForwardSource(original))
  })
  handle('composer:save', (event, draft) => composers.save(event.sender, draft))
  handle('composer:close', event => composers.close(event.sender))
  handle('composer:pin', (event, value) => {
    const win = composers.session(event.sender).window
    win.setAlwaysOnTop(value === true)
    return win.isAlwaysOnTop()
  })
  handle('message:choose-assets', async (event, kind: 'image' | 'file', paths?: (string | Uint8Array)[]) => {
    const chosen = await chooseMessageAssets(BrowserWindow.fromWebContents(event.sender)!, kind, paths)
    return composers.has(event.sender) ? composers.stage(event.sender, chosen) : chosen
  })
  const officeId = () => controller!.getSnapshot().directory.account?.officeId
  handle('message:emoticon-packs', () => listMessageEmoticonPacks(officeId()))
  handle('message:emoticons', (_event, pack: string) => getMessageEmoticons(officeId(), pack))
  handle('message:recent-emoticons', (_event, ids: string[]) => getRecentMessageEmoticons(officeId(), ids))
  handle('message:prepare-emoticon', async (event, id: string) => {
    const item = await prepareMessageEmoticon(officeId(), id)
    return composers.has(event.sender) ? (await composers.stage(event.sender, [item]))[0] : item
  })
  handle('message:discard-assets', (_event, ids: string[]) => discardMessageAssets(ids))
  handle('message:recipient-favorite', (_event, scope: string, key: number, favorite: boolean) =>
    controller!.setRecipientFavorite(scope, key, favorite))
  handle('message:send', (event, input: SendMessageInput, id?: string) => {
    const report = uploadReporter(event.sender, id)
    const send = () => controller!.sendMessage(input, report)
    return composers.has(event.sender) ? composers.send(event.sender, input, send) : send()
  })
  handle('message:recall', (_event, input: RecallMessageInput) => controller!.recallMessage(input))
  handle('message:content', async (_event, key: number, direction: MessageDirection = 'recv', scope?: string) => {
    if (!Number.isSafeInteger(key) || !key || !['recv', 'send'].includes(direction) || (key > 0 && !controller!.getLoadedMessage(key, direction) && !(composers.has(_event.sender) && composers.session(_event.sender).saved.original?.key === key && direction === 'recv'))) {
      throw new Error('쪽지를 찾을 수 없습니다.')
    }
    const { html, images } = await controller!.getMessageContent(key, direction, scope)
    const previews = images.map((source) => {
      try {
        return messageImagePreview(source)?.toDataURL() ?? ''
      } catch {
        return ''
      }
    })
    return { html, images: previews }
  })
  handle('ai:analyze', (_event, key: number) => controller!.analyze(key))
  handle('ai:dismiss-event-suggestion', (_event, key: number) => {
    if (!Number.isInteger(key) || key <= 0) throw new Error('일정 후보 메시지를 찾을 수 없습니다.')
    controller!.dismissAiEventSuggestion(key)
  })
  handle('google:status', () => controller!.googleStatus())
  handle('google:connect', (_, copyLocal) => controller!.connectGoogle(copyLocal === true))
  handle('google:disconnect', () => controller!.disconnectGoogle())
  handle('google:sources', (_, selected, scope) => controller!.googleSources(selected, scope))
  handle('google:auto', (_, enabled) => controller!.googleAuto(enabled === true))
  handle('google:sync', () => controller!.syncGoogle())
  handle('overlay:show', (_event, visible: boolean) => toggleOverlay(Boolean(visible)))
  handle('window:show-main', () => showMainWindow())
  handle('mail-window:prepare', (_event, kind) => mailWindows.prepare(kind))
  handle('mail-window:control', (_event, id, action, motion) => mailWindows.control(id, action, motion))
  handle('shell:open', async (_event, target: string) => {
    if (typeof target !== 'string' || target.length > 4096) throw new Error('열 수 없는 대상입니다.')
    if (/^https?:\/\//i.test(target) || /^mailto:/i.test(target)) await shell.openExternal(target)
    else if (isAbsolute(target) && controller!.isKnownAttachmentPath(target)) {
      await shell.openPath(target)
    }
    else throw new Error('열 수 없는 경로입니다.')
  })
  handle('shell:show-item', (_event, target: string) => {
    const known = typeof target === 'string' && isAbsolute(target) && controller!.isKnownAttachmentPath(target)
    if (!known) throw new Error('표시할 수 없는 경로입니다.')
    shell.showItemInFolder(target)
  })
  handle('window:action', (_event, action: string) => {
    const window = BrowserWindow.fromWebContents(_event.sender)
    if (!window) return
    if (action === 'minimize') window.minimize()
    else if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize()
    else if (action === 'close') {
      if (window === overlayWindow) toggleOverlay(false)
      else window.close()
    }
  })
}

// Retire the task registered by older Windows releases, including on its last scheduled launch.
if (singleInstance && app.isPackaged && process.platform === 'win32') {
  execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe'), ['/Delete', '/TN', 'CoolCalendar Morning Briefing', '/F'], { windowsHide: true }, () => {})
}
if (app.commandLine.hasSwitch('morning-briefing')) app.quit()
else if (singleInstance) app.whenReady().then(async () => {
  controller = new AppController(
    () => mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : [],
    () => [overlayWindow].filter((window): window is BrowserWindow => Boolean(window && !window.isDestroyed())),
    !smokeTest && !schoolUiTest, showMainWindow,
    app.isPackaged && !smokeTest ? defaultUserData : app.getPath('userData'), () => composers.sync(), () => badge.notifyArrival(), count => badge.setUnread('memo', count)
  )
  if (smokeTest) {
    const result = await runSmokeTest(controller)
    writeSmokeResult(app.commandLine.getSwitchValue('smoke-output'), result)
    console.log(JSON.stringify(result, null, 2))
    controller.dispose()
    quitting = true
    process.exitCode = result.ok ? 0 : 1
    app.removeAllListeners('window-all-closed')
    setImmediate(() => app.quit())
    return
  }
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  registerIpc()
  registerUpdates(() => mainWindow, handle, showMainWindow)
  ensureMainWindow(!schoolUiTest && !app.commandLine.hasSwitch('hidden'))
  if (!schoolUiTest) createTray()
  app.on('activate', () => showMainWindow())
})

app.on('before-quit', event => {
  if (!quitting && composers.closeForQuit(() => app.quit())) { event.preventDefault(); return }
  quitting = true
  dropStandby()
  badge.clear()
  controller?.dispose()
})
app.on('window-all-closed', () => { /* Keep the tray application running. */ })
