import { nativeImage, type BrowserWindow, type NativeImage, type Tray } from 'electron'
import artwork from './notification-badges.png?asset'

export class NotificationBadge {
  private unread = { memo: 0, school: 0 }
  private blinking = false
  private hiddenFromTaskbar = false
  private get count(): number { return this.unread.memo + this.unread.school }
  private icons?: { overlay: NativeImage; tray: NativeImage }[]

  constructor(private window: () => BrowserWindow | null, private tray: () => Tray | null, private baseIcon: () => string) {}

  setUnread(source: 'memo' | 'school', count: number): void {
    if (!Number.isSafeInteger(count) || count < 0 || this.unread[source] === count) return
    this.unread[source] = count
    if (this.count) this.refresh()
    else this.clear()
  }

  minimizeToTray(win: BrowserWindow): void {
    this.stopBlinking()
    this.hiddenFromTaskbar = true
    win.setSkipTaskbar(true)
    win.minimize()
  }

  restoreTaskbarButton(win: BrowserWindow): void {
    if (!this.hiddenFromTaskbar) return
    this.hiddenFromTaskbar = false
    win.setSkipTaskbar(false)
    this.refresh()
  }

  notifyArrival(): void {
    const win = this.window()
    if (process.platform !== 'win32' || !win || win.isDestroyed() || win.isFocused() || this.blinking) return
    this.restoreTaskbarButton(win)
    this.blinking = true
    win.flashFrame(true)
  }

  stopBlinking(): void {
    if (!this.blinking) return
    this.blinking = false
    const win = this.window()
    if (win && !win.isDestroyed()) win.flashFrame(false)
  }

  refresh(): void {
    if (!this.count) return
    if (!this.icons) {
      const sheet = nativeImage.createFromPath(artwork)
      this.icons = Array.from({ length: 10 }, (_, i) => ({
        overlay: sheet.crop({ x: i * 32, y: 0, width: 32, height: 32 }),
        tray: sheet.crop({ x: i * 32, y: 32, width: 32, height: 32 })
      }))
    }
    const icon = this.icons[Math.min(this.count, 10) - 1]
    const label = `미확인 알림 ${this.count}개`
    const win = this.window()
    if (process.platform === 'win32' && win && !win.isDestroyed()) win.setOverlayIcon(icon.overlay, label)
    const tray = this.tray()
    if (!tray || tray.isDestroyed()) return
    tray.setToolTip('교무.zip · ' + label)
    tray.setImage(icon.tray)
  }

  clear(): void {
    this.unread = { memo: 0, school: 0 }
    this.stopBlinking()
    const tray = this.tray()
    if (tray && !tray.isDestroyed()) { tray.setImage(this.baseIcon()); tray.setToolTip('교무.zip') }
    const win = this.window()
    if (process.platform === 'win32' && win && !win.isDestroyed()) win.setOverlayIcon(null, '')
  }
}
