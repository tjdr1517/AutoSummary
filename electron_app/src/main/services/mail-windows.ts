import { Menu, screen, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { AppConfig } from '../../shared/types'
import { MAIL_DIRECTORY_WIDTH, MAIL_READER_WIDTH, MAIL_SPLIT_WIDTH } from '../../shared/mail-window-layout'

type Kind = 'inbox' | 'reader'

// A reader is an empty, same-origin surface for a React portal. It needs
// neither its own preload privileges nor another copy of the account data.
export class MailWindows {
  private readonly grants = new Map<string, Kind>()
  private readonly windows = new Map<string, BrowserWindow>()
  private readonly directoryOpen = new Set<string>()
  private readonly readerOpen = new Set<string>()
  private readonly motions = new Map<string, symbol>()
  private readonly expanded = new Map<string, { width: number; offset: number }>()

  // Only save the list's bounds, excluding either temporary side pane.
  private collapsedBounds(id: string, win: BrowserWindow): Electron.Rectangle {
    const bounds = win.getNormalBounds()
    const extra = this.expanded.get(id)
    if (!extra) return bounds
    const width = Math.max(win.getMinimumSize()[0], bounds.width - extra.width)
    return { ...bounds, x: bounds.x + Math.min(extra.offset, bounds.width - width), width }
  }

  private async fitInbox(id: string, win: BrowserWindow, motion?: 'slide' | 'reveal'): Promise<void> {
    this.motions.delete(id)
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return
    const open = this.directoryOpen.has(id)
    const reading = this.readerOpen.has(id)
    const start = win.getNormalBounds()
    const base = this.collapsedBounds(id, win)
    const zoom = win.webContents.getZoomFactor()
    const area = screen.getDisplayMatching(base).workArea
    const extra = Math.round(MAIL_DIRECTORY_WIDTH * zoom)
    // Wide inboxes already have room for both panes. Avoid moving a window
    // that's been sized by hand, or expanding it past the work area.
    const directory = open && base.width < MAIL_SPLIT_WIDTH * zoom && area.width >= MAIL_SPLIT_WIDTH * zoom ? extra : 0
    // An already wide list can share its space with the reader. Only add
    // the missing width, up to one reader, without displacing the directory.
    const listWidth = base.width + directory - (open ? extra : 0)
    const pane = Math.round(MAIL_READER_WIDTH * zoom)
    const reader = reading ? Math.min(pane, Math.max(0, 2 * pane - listWidth)) : 0
    const width = Math.max(0, Math.min(directory + reader, area.width - base.width))
    // Grow left for contacts and right for the reader. Shift the list only
    // when the display edge would otherwise cut off one of the panes.
    const overflow = base.x + base.width + width - area.x - area.width
    const offset = Math.min(width, Math.max(0, base.x - area.x), Math.max(directory, overflow))
    const distance = Math.max(Math.abs(base.width + width - start.width), Math.abs(base.x - offset - start.x))
    if (!distance) return
    const token = Symbol()
    this.motions.set(id, token)
    const timing = motion === 'slide' ? (open ? 225 : 175) : motion === 'reveal' ? (open ? 165 : 135) : 0
    const duration = timing * Math.min(1, Math.sqrt(distance / extra))
    const begin = performance.now()
    let previousWidth = start.width, previousX = start.x
    try {
      for (;;) {
        if (this.motions.get(id) !== token || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return
        const frame = performance.now()
        const t = duration ? Math.min(1, (frame - begin) / duration) : 1
        const remaining = (1 - t) ** 2 * (1 + 2 * t)
        const w = Math.round(width + (start.width - base.width - width) * remaining)
        const left = Math.round(offset + (base.x - start.x - offset) * remaining)
        // Record only the applied delta, so reversing or closing in the
        // middle of a slide always restores the original inbox bounds.
        if (previousWidth !== base.width + w || previousX !== base.x - left) {
          previousWidth = base.width + w
          previousX = base.x - left
          if (w) this.expanded.set(id, { width: w, offset: left })
          else this.expanded.delete(id)
          win.setBounds({ ...base, x: base.x - left, width: previousWidth })
        }
        if (w === width && left === offset) return
        // Windows may spend most of the frame resizing the native surface.
        await delay(Math.max(1, 16 - (performance.now() - frame)))
      }
    } finally {
      if (this.motions.get(id) === token) this.motions.delete(id)
    }
  }

  dialogOwner(fallback: BrowserWindow): BrowserWindow {
    return Array.from(this.windows.values()).find(win => !win.isDestroyed() && win.isFocused()) ?? fallback
  }

  updateAppearance(factor: number, overlay: Electron.TitleBarOverlay): void {
    for (const win of this.windows.values()) if (!win.isDestroyed()) {
      win.webContents.setZoomFactor(factor)
      if (process.platform === 'win32' || process.platform === 'linux') win.setTitleBarOverlay(overlay)
    }
  }

  prepare(kind: Kind): string {
    if (kind !== 'inbox' && kind !== 'reader') throw new Error('지원하지 않는 쪽지 창입니다.')
    const name = 'mail-' + kind + '-' + randomUUID()
    this.grants.set(name, kind)
    setTimeout(() => this.grants.delete(name), 5000).unref()
    return name
  }

  async control(id: string, action: string, motion?: 'slide' | 'reveal'): Promise<boolean> {
    const win = this.windows.get(id)
    if (!win || win.isDestroyed()) return false
    if (action === 'focus') {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    } else if (action === 'toggle-pin') win.setAlwaysOnTop(!win.isAlwaysOnTop())
    else if (id.startsWith('mail-inbox-') && (action === 'show-directory' || action === 'hide-directory')) {
      if (action === 'show-directory') this.directoryOpen.add(id)
      else this.directoryOpen.delete(id)
      await this.fitInbox(id, win, motion)
    } else if (id.startsWith('mail-inbox-') && (action === 'show-reader' || action === 'hide-reader')) {
      if (action === 'show-reader') this.readerOpen.add(id)
      else this.readerOpen.delete(id)
      await this.fitInbox(id, win)
    }
    return !win.isDestroyed() && win.isAlwaysOnTop()
  }

  attach(owner: BrowserWindow, icon: string, config: () => AppConfig, titleBar: () => Electron.TitleBarOverlay,
    save: (kind: Kind, bounds: Electron.Rectangle) => void, onFocus: () => void): void {
    const clear = (): void => {
      this.grants.clear()
      for (const win of this.windows.values()) if (!win.isDestroyed()) win.destroy()
    }
    owner.webContents.on('render-process-gone', clear)
    owner.webContents.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) clear()
    })
    owner.once('closed', clear)
    owner.webContents.setWindowOpenHandler(({ url, frameName, features, postBody }) => {
      const kind = this.grants.get(frameName)
      if (!kind || url !== 'about:blank' || features || postBody) return { action: 'deny' }
      this.grants.delete(frameName)
      const inbox = kind === 'inbox'
      const saved = config()[inbox ? 'inboxBounds' : 'readerBounds']
      // On first use keep the reader on the inbox's display, beside the
      // list when possible. A saved position always takes precedence.
      const source = !inbox && saved?.x == null ? Array.from(this.windows).find(([id, win]) =>
        id.startsWith('mail-inbox-') && !win.isDestroyed() && win.isFocused() && !win.isMaximized())?.[1].getBounds() : undefined
      const target = saved?.x != null && saved.y != null
        ? screen.getDisplayMatching({ ...saved, x: saved.x, y: saved.y }) : screen.getDisplayMatching(source ?? owner.getBounds())
      const area = target.workArea
      const minWidth = Math.min(area.width, inbox ? 360 : 420)
      const minHeight = Math.min(area.height, 360)
      const width = Math.min(area.width, Math.max(minWidth, saved?.width ?? (inbox ? 500 : 720)))
      const oldDefault = inbox ? 690 : 660
      const newDefault = Math.min(inbox ? 860 : 800, area.height - 36)
      const height = Math.min(area.height, Math.max(minHeight, !saved || saved.height === oldDefault ? newDefault : saved.height))
      let left = saved?.x ?? area.x + Math.round((area.width - width) * (inbox ? 0.2 : 0.61))
      let top = saved?.y != null ? saved.y - Math.round((height - saved.height) / 2) : area.y + Math.round((area.height - height) / 2)
      if (source) {
        const gap = 12
        const rightSpace = area.x + area.width - source.x - source.width
        const leftSpace = source.x - area.x
        left = rightSpace >= width + gap || rightSpace >= leftSpace
          ? source.x + source.width + gap : source.x - width - gap
        top = source.y
      }
      const occupied = Array.from(this.windows.values(), win => win.getNormalBounds())
      let x = Math.max(area.x, Math.min(left, area.x + area.width - width))
      let y = Math.max(area.y, Math.min(top, area.y + area.height - height))
      for (let i = 0; i < occupied.length && occupied.some(b => b.x === x && b.y === y); i++) {
        x = x + width + 28 > area.x + area.width ? area.x : x + 28
        y = y + height + 28 > area.y + area.height ? area.y : y + 28
      }
      return { action: 'allow', overrideBrowserWindowOptions: {
        icon, x, y, width, height, minWidth, minHeight, show: false, autoHideMenuBar: true,
        titleBarStyle: 'hidden', titleBarOverlay: titleBar(),
        title: inbox ? '쪽지함' : '쪽지 읽기',
        // The inbox uses viewport frames to track the native sidebar resize.
        // A background reader can idle, but pausing that resize leaves a partial rail.
        webPreferences: { zoomFactor: config().uiFontScale / 100, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: !inbox }
      } }
    })
    owner.webContents.on('did-create-window', (win, { frameName }) => {
      this.windows.set(frameName, win)
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', event => event.preventDefault())
      win.webContents.on('context-menu', (_, params) => {
        if (params.editFlags.canCopy) Menu.buildFromTemplate([{ label: '복사', role: 'copy' }]).popup({ window: win })
      })
      win.on('focus', onFocus)
      // The directory can change while maximized. Only resize once the
      // normal bounds have been restored by the window manager.
      if (frameName.startsWith('mail-inbox-')) {
        // about:blank popups can inherit the opener's visibility policy during
        // creation. Apply it to the live inbox before its first resize.
        win.webContents.setBackgroundThrottling(false)
        const refit = (): void => { setImmediate(() => this.fitInbox(frameName, win)) }
        const stop = (): void => { this.motions.delete(frameName) }
        win.on('will-move', stop)
        win.on('will-resize', stop)
        win.on('unmaximize', refit)
        win.on('leave-full-screen', refit)
      }
      win.once('close', () => {
        if (!owner.isDestroyed()) save(frameName.startsWith('mail-inbox-') ? 'inbox' : 'reader', this.collapsedBounds(frameName, win))
      })
      win.once('closed', () => {
        this.windows.delete(frameName)
        this.directoryOpen.delete(frameName)
        this.readerOpen.delete(frameName)
        this.motions.delete(frameName)
        this.expanded.delete(frameName)
        if (!owner.isDestroyed()) owner.webContents.send('mail-window:closed', frameName)
      })
    })
  }
}
