import { app, BrowserWindow, powerMonitor, screen, shell } from 'electron'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { notificationHeight, type NotificationStyle, type PopupContent } from '../../shared/notification-style'

const pending = new Set<NotificationPopup>()
const soundFiles = { system: 'Windows Notify System Generic.wav', message: 'Windows Notify Messaging.wav', mail: 'Windows Notify Email.wav' }
const sounds = new Map<string, Promise<string | undefined>>()
let initialized = false
let locked = false
let quitting = false
let scheduled = false

function popupBounds(area: Electron.Rectangle, style: NotificationStyle, occupied: Electron.Rectangle[]): Electron.Rectangle | undefined {
  const margin = Math.min(12, Math.floor(Math.min(area.width, area.height) / 8))
  const width = Math.min(style.notificationWidth, area.width - margin * 2)
  const height = Math.min(notificationHeight(width), area.height - margin * 2)
  const x = area.x + margin + Math.round((area.width - width - margin * 2) * style.notificationPositionX / 100)
  const minY = area.y + margin, maxY = area.y + area.height - height - margin
  const preferred = minY + Math.round((maxY - minY) * style.notificationPositionY / 100)
  const neighbors = occupied.filter(r => x < r.x + r.width + 8 && x + width + 8 > r.x)
  const candidates = [preferred, ...neighbors.flatMap(r => [r.y - height - 8, r.y + r.height + 8])]
  candidates.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred))
  const y = candidates.find(y => y >= minY && y <= maxY && neighbors.every(r => y + height + 8 <= r.y || y >= r.y + r.height + 8))
  return y === undefined ? undefined : { x, y, width, height }
}

function scheduleLayout(): void {
  if (scheduled || quitting || locked) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    if (quitting || locked || !pending.size) return
    const displays = screen.getAllDisplays()
    const occupied = new Map<number, Electron.Rectangle[]>()
    // A settings test gets its chosen position immediately, even during a burst.
    for (const notice of [...pending].sort((a, b) => Number(b.test) - Number(a.test))) {
      const display = displays.find(d => d.id === notice.displayId) ?? screen.getPrimaryDisplay()
      const slots = occupied.get(display.id) ?? []
      const bounds = slots.length < 4 ? popupBounds(display.workArea, notice.content.style, slots) : undefined
      if (!bounds) { notice.wait(); continue }
      slots.push(bounds)
      occupied.set(display.id, slots)
      notice.place(bounds)
    }
  })
}

function initialize(): void {
  if (initialized) return
  initialized = true
  screen.on('display-added', scheduleLayout)
  screen.on('display-removed', scheduleLayout)
  screen.on('display-metrics-changed', scheduleLayout)
  powerMonitor.on('lock-screen', () => { locked = true; for (const notice of pending) notice.close() })
  powerMonitor.on('unlock-screen', () => { locked = false })
  app.on('before-quit', () => { quitting = true; for (const notice of pending) notice.close() })
}

export class NotificationPopup extends EventEmitter {
  displayId?: number
  private window?: BrowserWindow
  private ready = false
  private placed = false
  private ended = false
  private sounded = false
  private timer?: NodeJS.Timeout
  private loadingTimer?: NodeJS.Timeout
  constructor(public content: PopupContent, readonly test = false) { super() }

  updateSample(content: PopupContent): void {
    if (!this.test || this.ended) return
    const durationChanged = this.content.style.notificationSeconds !== content.style.notificationSeconds
    this.content = content
    if (this.ready && this.window) {
      this.window.webContents.send('popup:changed', content)
      if (durationChanged && this.window.isVisible()) this.startTimer()
    }
    scheduleLayout()
  }

  show(): void {
    initialize()
    if (this.ended || pending.has(this)) return
    if (quitting || locked || powerMonitor.getSystemIdleState(1) === 'locked') { this.fail(); return }
    this.displayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id
    pending.add(this)
    scheduleLayout()
  }

  place(bounds: Electron.Rectangle): void {
    this.placed = true
    if (this.window) {
      this.window.setBounds(bounds)
      this.reveal()
      return
    }
    try {
      const win = new BrowserWindow({
        ...bounds, title: '교무.zip 알림', show: false, frame: false, focusable: false,
        alwaysOnTop: true, skipTaskbar: true, resizable: false, maximizable: false, minimizable: false,
        fullscreenable: false, transparent: true, hasShadow: false, backgroundColor: '#00000000',
        webPreferences: { preload: join(__dirname, '../preload/popup.cjs'), sandbox: true, contextIsolation: true,
          nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
      })
      win.setAlwaysOnTop(true, 'pop-up-menu')
      this.window = win
      const web = win.webContents
      web.setWindowOpenHandler(() => ({ action: 'deny' }))
      web.on('will-navigate', event => event.preventDefault())
      web.ipc.handle('popup:content', event => event.senderFrame === web.mainFrame ? this.content : null)
      web.ipc.on('popup:ready', event => {
        if (event.senderFrame !== web.mainFrame || this.ready) return
        this.ready = true
        clearTimeout(this.loadingTimer)
        if (this.test) web.send('popup:changed', this.content)
        this.reveal()
      })
      web.ipc.on('popup:action', (event, action) => {
        if (event.senderFrame !== web.mainFrame || !win.isVisible() || this.ended) return
        if (action === 'open') this.emit('click')
        if (action === 'open' || action === 'dismiss') this.close()
      })
      web.once('render-process-gone', () => this.fail())
      win.once('closed', () => { this.window = undefined; this.close() })
      this.loadingTimer = setTimeout(() => this.fail(), 10000)
      const load = process.env.ELECTRON_RENDERER_URL
        ? win.loadURL(new URL('notification.html', process.env.ELECTRON_RENDERER_URL).href)
        : win.loadFile(join(__dirname, '../renderer/notification.html'))
      void load.catch(() => this.fail())
    } catch { this.fail() }
  }

  private reveal(): void {
    const win = this.window
    if (!win || !this.ready || !this.placed || this.ended || win.isVisible()) return
    win.showInactive()
    this.startTimer()
    this.emit('show')
    if (this.content.style.notificationSound && !this.sounded) {
      this.sounded = true
      const tone = this.content.style.notificationTone
      if (process.platform !== 'win32') { shell.beep(); return }
      if (!sounds.has(tone)) {
        const path = join(process.env.SystemRoot || 'C:\\Windows', 'Media', soundFiles[tone])
        sounds.set(tone, readFile(path).then(bytes => 'data:audio/wav;base64,' + bytes.toString('base64')).catch(() => undefined))
      }
      void sounds.get(tone)!.then(source => {
        if (win.isDestroyed() || !win.isVisible()) return
        if (source) win.webContents.send('popup:sound', source)
        else shell.beep()
      })
    }
  }

  wait(): void {
    this.placed = false
    clearTimeout(this.timer)
    this.window?.hide()
  }

  private startTimer(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.close(), this.content.style.notificationSeconds * 1000)
  }

  private fail(): void {
    if (!this.ended) this.emit('failed')
    this.close()
  }

  close(): void {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.timer)
    clearTimeout(this.loadingTimer)
    pending.delete(this)
    this.window?.destroy()
    this.emit('close')
    scheduleLayout()
  }
}
