import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MAIL_DIRECTORY_WIDTH, MAIL_SPLIT_WIDTH } from '../../shared/mail-window-layout'
import { InboxNavigator, type InboxKeyHandler } from './use-inbox-navigation'
import { WorkIcon } from './work-icons'
import './mail-windows.css'

type Surface<T> = { id: string; key: string; scope: string; win: Window; data: T; release: () => void }

// Watch the opener once. A lazy style import or a dev hot update should
// leave all unaffected stylesheets in each already-open reader in place.
const surfaces = new Map<Document,Map<HTMLElement,HTMLElement>>()
const sheetSelector = 'style,link[rel=stylesheet]'
function mirrorTheme(doc: Document): void {
  const { theme, font, density } = document.documentElement.dataset
  doc.documentElement.lang = document.documentElement.lang
  Object.assign(doc.documentElement.dataset, { theme, font, density })
}
function copySheet(doc: Document, source: HTMLElement): HTMLElement {
  const node = doc.importNode(source,true)
  if (source instanceof HTMLLinkElement) node.setAttribute('href',source.href)
  return node
}
const themes = new MutationObserver(() => surfaces.forEach((_,doc) => mirrorTheme(doc)))
const styles = new MutationObserver(records => {
  const sources = [...document.head.querySelectorAll<HTMLElement>(sheetSelector)]
  const changed = new Set(records.map(record => record.target.nodeType === Node.TEXT_NODE
    ? record.target.parentElement : record.target))
  const present = new Set(sources)
  for (const [doc, copies] of surfaces) {
    for (const [source, copy] of copies) if (!present.has(source) || changed.has(source)) {
      copy.remove()
      copies.delete(source)
    }
    let next: HTMLElement | null = null
    for (let i = sources.length - 1; i >= 0; i--) {
      const source = sources[i]
      const copy = copies.get(source) ?? copySheet(doc,source)
      if (!copies.has(source) || copy.nextElementSibling !== next) doc.head.insertBefore(copy,next)
      copies.set(source,copy)
      next = copy
    }
  }
})
function copyAppearance(doc: Document): () => void {
  mirrorTheme(doc)
  const copies = new Map<HTMLElement,HTMLElement>()
  const fragment = doc.createDocumentFragment()
  for (const source of document.head.querySelectorAll<HTMLElement>(sheetSelector)) {
    const copy = copySheet(doc,source)
    copies.set(source,copy)
    fragment.append(copy)
  }
  doc.head.append(fragment)
  if (!surfaces.size) {
    themes.observe(document.documentElement, { attributeFilter:['data-theme','data-font','data-density','lang'] })
    styles.observe(document.head, { childList:true, subtree:true, characterData:true, attributeFilter:['href','media','rel'] })
  }
  surfaces.set(doc,copies)
  return () => {
    surfaces.delete(doc)
    if (!surfaces.size) { themes.disconnect(); styles.disconnect() }
  }
}

// Keep the live components and their event handlers in the workspace. The
// native windows hold no mail store, account credentials or polling loops.
export function useMailWindows<T>(scope: string, onError: (error: string) => void) {
  const [items, setItems] = useState<Surface<T>[]>([])
  const sessions = useRef(new Map<string, Surface<T>>())
  const navigator = useRef<InboxKeyHandler | null>(null)
  const pending = useRef(new Set<string>())
  useLayoutEffect(() => {
    const current = sessions.current
    const off = window.coolcalendar.mailWindows.onClosed(id => {
      for (const [key, item] of current) {
        if (item.id === id) {
          item.release()
          current.delete(key)
          setItems([...current.values()])
          break
        }
      }
    })
    return () => {
      off()
      pending.current = new Set()
      sessions.current = new Map()
      for (const { win, release } of current.values()) {
        release()
        if (!win.closed) win.close()
      }
      setItems([])
    }
  }, [scope])

  const open = useCallback(async (key: string, title: string, data: T, replace?: string): Promise<boolean> => {
    const current = sessions.current
    const tasks = pending.current
    if (tasks.has(key)) return false
    tasks.add(key)
    let child: Window | null = null
    try {
      const existing = current.get(key)
      if (existing && !existing.win.closed) {
        if (existing.data !== data) {
          current.set(key, { ...existing, data })
          setItems([...current.values()])
        }
        await window.coolcalendar.mailWindows.control(existing.id, 'focus')
        return false
      }
      const caption = title.slice(0, 120) + ' · 교무.zip'
      // Arrow navigation reuses this reader. A normal click still opens
      // independent windows, and an already open target keeps its own window.
      const previous = replace && current.get(replace)
      if (replace && previous && !previous.win.closed) {
        current.delete(replace)
        previous.win.document.title = caption
        current.set(key, { ...previous, key, data })
        setItems([...current.values()])
        await window.coolcalendar.mailWindows.control(previous.id, 'focus')
        return true
      }
      const id = await window.coolcalendar.mailWindows.prepare(key === 'inbox' ? 'inbox' : 'reader')
      if (current !== sessions.current) return false
      child = window.open('about:blank', id)
      if (!child) throw new Error('쪽지 창을 열지 못했습니다.')
      child.document.title = caption
      const release = copyAppearance(child.document)
      child.addEventListener('keydown', event => {
        if (event.isComposing || event.defaultPrevented || child?.document.querySelector(':popover-open, [role="dialog"], dialog[open], select:open')) return
        if (event.key === 'Escape') child?.close()
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowDown','ArrowUp'].includes(event.key)) return
        const source = [...current].find(([,item]) => item.id === id)?.[0]
        if (source) navigator.current?.(event, source === 'inbox' ? undefined : source)
      })
      existing?.release()
      current.set(key, { id, key, scope, win: child, data, release })
      setItems([...current.values()])
      return true
    } catch (error) {
      child?.close()
      void window.coolcalendar.showMain()
      onError(error instanceof Error ? error.message : String(error))
      return false
    } finally { tasks.delete(key) }
  }, [onError, scope])

  const render = (content: (item: Surface<T>) => ReactNode): ReactNode =>
    items.map(item => item.scope !== scope || item.win.closed ? null : createPortal(
      <InboxNavigator.Provider value={item.key === 'inbox' ? navigator : null}>
        <MailSurface id={item.id} title={item.win.document.title.replace(/ · 교무\.zip$/, '')}>{content(item)}</MailSurface>
      </InboxNavigator.Provider>,
      item.win.document.body, item.id))
  return { open, render, active: items.length > 0 }
}

// Each popup owns its title bar. Keep the full-inbox action bound to the
// current search and folder in the inbox that supplies it.
const CaptionActions = createContext<HTMLDivElement | null>(null)

function MailSurface({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => { void window.coolcalendar.mailWindows.control(id, 'focus') }, [id])
  return <div className="school-hub mail-surface">
    <header className="mail-caption">
      <span className="mail-caption-mark"><WorkIcon name="mail" size={16}/></span><h1 title={title}>{title}</h1>
      <div className="mail-caption-actions" ref={setActions}/>
      <Pin id={id}/>
    </header>
    <CaptionActions.Provider value={actions}>{children}</CaptionActions.Provider>
  </div>
}

function Pin({ id }: { id: string }) {
  const [pinned, setPinned] = useState(false)
  return <button type="button" className="mail-pin" title={pinned ? '항상 위에 표시 해제' : '항상 위에 표시'}
    aria-label="항상 위에 표시" aria-pressed={pinned}
    onClick={() => void window.coolcalendar.mailWindows.control(id, 'toggle-pin').then(setPinned)}>
    <WorkIcon name="pin" size={16}/>
  </button>
}

export function OpenReaderButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="button open-mail-reader" title="새 창으로 열기" aria-label="새 창으로 열기" onClick={onClick}>
    <WorkIcon name="externalLink" size={16}/>
  </button>
}

export function SideReaderActions({ onOpen, onClose }: { onOpen?: () => void; onClose: () => void }) {
  return <div className="mail-side-actions">
    {onOpen && <OpenReaderButton onClick={onOpen}/>}
    <button type="button" className="button close-mail-reader" title="본문 닫기 (Esc)" aria-label="본문 닫기" onClick={onClose}>
      <WorkIcon name="close" size={17}/>
    </button>
  </div>
}

const popupListWidth = 'coolcalendar:popup-list-width'
const minList = 268
const minReader = 300

// Apply sizing to the split itself so pointer movement never rerenders the
// virtualized message list or re-fetches the message being read.
function PopupDivider() {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const maximum = (area: HTMLElement) => Math.max(minList, Math.min(620, area.clientWidth - minReader))
  const resize = (width?: number, save = true) => {
    const area = ref.current!.parentElement!
    const value = width === undefined ? '' : String(Math.round(Math.max(minList, Math.min(maximum(area), width))))
    area.style.setProperty('--popup-list-width', value ? value + 'px' : '')
    if (save) {
      try {
        if (value) localStorage.setItem(popupListWidth, value)
        else localStorage.removeItem(popupListWidth)
      } catch { /* Resizing still works if storage is unavailable. */ }
    }
  }
  useLayoutEffect(() => {
    const divider = ref.current!
    const area = divider.parentElement!
    const list = divider.previousElementSibling!
    try {
      const width = Number(localStorage.getItem(popupListWidth))
      if (width >= minList && width <= 620) area.style.setProperty('--popup-list-width', width + 'px')
    } catch { /* Use the automatic split. */ }
    const observer = new ResizeObserver(() => {
      divider.setAttribute('aria-valuemax', String(maximum(area)))
      divider.setAttribute('aria-valuenow', String(list.clientWidth))
    })
    observer.observe(area)
    observer.observe(list)
    return () => { observer.disconnect(); area.style.removeProperty('--popup-list-width') }
  }, [])
  return <div ref={ref} role="separator" tabIndex={0} className="popup-divider" aria-orientation="vertical"
    aria-label="쪽지 목록 너비" aria-valuemin={minList} title="드래그 또는 ← → 키로 너비 조절 · 두 번 클릭해 초기화"
    onPointerDown={event => {
      if (event.button !== 0) return
      event.preventDefault()
      const divider = event.currentTarget
      divider.focus({ preventScroll: true })
      divider.setPointerCapture(event.pointerId)
      drag.current = { x: event.clientX, width: divider.previousElementSibling!.clientWidth }
    }}
    onPointerMove={event => {
      if (drag.current) resize(drag.current.width + event.clientX - drag.current.x, false)
    }}
    onPointerUp={event => {
      const start = drag.current
      if (start && start.x !== event.clientX) resize(start.width + event.clientX - start.x)
      drag.current = null
    }}
    onLostPointerCapture={() => { drag.current = null }}
    onDoubleClick={() => resize()}
    onKeyDown={event => {
      if (!['ArrowLeft','ArrowRight','Home','End','Enter'].includes(event.key)) return
      event.preventDefault()
      const width = event.currentTarget.previousElementSibling!.clientWidth
      resize(event.key === 'Enter' ? undefined : event.key === 'Home' ? minList : event.key === 'End' ? 620 :
        width + (event.key === 'ArrowRight' ? 20 : -20))
    }}/>
}

export function InboxLayout({ windowId, directory, startExpanded = true, onFull, search, compose, reader, onCloseReader, children }: {
  windowId: string; directory: ReactNode; startExpanded?: boolean; onFull: () => void
  reader?: ReactNode; onCloseReader?: () => void
  search: ReactNode; compose: ReactNode; children: ReactNode
}) {
  const actions = useContext(CaptionActions)
  const initiallyOpen = useRef(startExpanded)
  const [open, setOpen] = useState(startExpanded)
  const [visited, setVisited] = useState(startExpanded)
  const directoryId = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const layout = useRef<HTMLDivElement>(null)
  const slide = useRef(0)
  const reading = !!reader
  const wasReading = useRef(false)
  useLayoutEffect(() => {
    // Size the hidden native window before MailSurface shows it. Refocusing
    // an existing inbox must preserve the user's current choice.
    const root = layout.current!
    root.style.setProperty('--mail-directory-full', MAIL_DIRECTORY_WIDTH + 'px')
    if (initiallyOpen.current) void window.coolcalendar.mailWindows.control(windowId, 'show-directory')
  }, [windowId])
  useLayoutEffect(() => {
    if (wasReading.current === reading) return
    wasReading.current = reading
    const root = layout.current!
    // A message can be opened during the native directory animation.
    ++slide.current
    root.removeAttribute('data-resizing')
    root.setAttribute('data-instant','')
    void window.coolcalendar.mailWindows.control(windowId, reading ? 'show-reader' : 'hide-reader')
  }, [reading, windowId])
  useLayoutEffect(() => {
    if (!reading) return
    const doc = layout.current!.ownerDocument
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
        doc.querySelector(':popover-open, [role="dialog"], dialog[open], select:open')) return
      event.preventDefault()
      onCloseReader?.()
    }
    doc.addEventListener('keydown', escape)
    return () => doc.removeEventListener('keydown', escape)
  }, [reading, onCloseReader])
  useLayoutEffect(() => {
    if (!slide.current) return
    const target = open ? panel.current?.querySelector<HTMLInputElement>('.org-search input') ?? panel.current?.querySelector('button') : toggle.current
    target?.focus({ preventScroll: true })
  }, [open])
  const show = (visible: boolean, keyboard = false): void => {
    const root = layout.current!
    const view = root.ownerDocument.defaultView!
    const motion = keyboard ? undefined : view.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reveal' : 'slide'
    const sequence = ++slide.current
    root.toggleAttribute('data-instant', !motion)
    // Let the real viewport reveal the panel. Running a second, independent
    // CSS animation during a native resize would make the list wobble.
    if (!reading && !root.hasAttribute('data-resizing')) {
      const width = root.querySelector('.mail-inbox-main')!.getBoundingClientRect().width
      if (width < MAIL_SPLIT_WIDTH) {
        root.style.setProperty('--mail-rest-width', width + 'px')
        root.setAttribute('data-resizing', '')
      }
    }
    setVisited(true)
    setOpen(visible)
    void window.coolcalendar.mailWindows.control(windowId, visible ? 'show-directory' : 'hide-directory', motion).then(() => {
      if (slide.current !== sequence || !root.isConnected || !root.hasAttribute('data-resizing')) return
      // Native resize can resolve before Chromium has the last viewport.
      // Keep the list anchored until the resize arrives. A hidden or covered
      // popup might not dispatch any frames, so also finish on the opener.
      const rest = parseFloat(root.style.getPropertyValue('--mail-rest-width'))
      const target = visible ? rest + MAIL_DIRECTORY_WIDTH : rest
      let timer: number | undefined
      const finish = () => {
        view.removeEventListener('resize', onResize)
        window.clearTimeout(timer)
        if (slide.current !== sequence || !root.isConnected) return
        if (!visible || root.clientWidth > rest + 1) root.setAttribute('data-instant', '')
        root.removeAttribute('data-resizing')
        root.style.removeProperty('--mail-rest-width')
      }
      const onResize = () => {
        if (slide.current !== sequence || Math.abs(root.clientWidth - target) <= 1) finish()
      }
      if (motion && root.clientWidth > rest + 1 && Math.abs(root.clientWidth - target) > 1) {
        view.addEventListener('resize', onResize)
        timer = window.setTimeout(finish, 150)
      } else finish()
    })
  }
  return <div ref={layout} className="mail-inbox-layout" data-expanded={open} data-reading={reading} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return
    const target = event.target as HTMLElement
    if (event.key === 'Escape' && open && (!reading || target.closest('.mail-directory'))) {
      if (target.matches('.org-search input') && (target as HTMLInputElement).value) {
        event.stopPropagation() // Let the native search field clear first.
        return
      }
      event.preventDefault(); show(false, true)
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const row = target.closest<HTMLButtonElement>('.message-list button[data-index]')
    if (!row || event.key !== 'Home') return
    event.preventDefault()
    row.closest('.message-list')?.querySelector<HTMLButtonElement>('button[data-index="0"]')?.focus()
  }}>
    {actions && createPortal(<button type="button" className="full-inbox" aria-label="전체 쪽지함 열기" title="전체 쪽지함 열기"
      onClick={() => { void window.coolcalendar.showMain(); onFull() }}>
      <WorkIcon name="inbox" size={16}/><span>전체 쪽지함</span>
    </button>, actions)}
    <div className="mail-directory-track" inert={!open}>
      <aside ref={panel} className="mail-directory" id={directoryId} aria-label="조직도">
        <button type="button" className="mail-directory-close" aria-label="조직도 닫기" title="조직도 접기 (Esc)" onClick={event=>show(false,event.detail === 0)}><WorkIcon name="chevronLeft" size={19}/></button>
        {visited && directory}
      </aside>
    </div>
    <div className="mail-inbox-content">
      <div className="mail-inbox-main">
        <header className="mail-popup-bar">
          <button type="button" ref={toggle} className="directory-trigger" aria-controls={directoryId}
            aria-expanded={open} aria-label="조직도" title="조직도 열기" onClick={event => show(true,event.detail === 0)}>
            <WorkIcon name="people" size={17}/><span>조직도</span>
          </button>
          {search}
          {compose}
        </header>
        {children}
      </div>
      {reading && <PopupDivider/>}
      {reader && <aside className="mail-side-reader unified-message-detail" aria-label="쪽지 내용" aria-keyshortcuts="ArrowUp ArrowDown">{reader}</aside>}
    </div>
  </div>
}

export function InboxSearch({ value, onChange, pending, school=false }: {
  value: string; onChange: (value: string) => void; pending: boolean; school?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  const [focusResults, setFocusResults] = useState(false)
  useLayoutEffect(() => {
    const field = ref.current
    if (!field || !focusResults || pending) return
    // The debounced query starts a fetch in the parent layout effect. Wait
    // for that commit before moving focus away from the user's search.
    const view = field.ownerDocument.defaultView!
    const frame = view.requestAnimationFrame(() => {
      if (field.ownerDocument.activeElement === field) {
        field.ownerDocument.querySelector<HTMLButtonElement>('.message-list button[data-index]:enabled')?.focus()
      }
      setFocusResults(false)
    })
    return () => view.cancelAnimationFrame(frame)
  }, [pending, focusResults])
  useLayoutEffect(() => {
    const field = ref.current
    const doc = field?.ownerDocument
    if (!field || !doc) return
    const find = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        if (doc.querySelector('[role="dialog"]')) return
        event.preventDefault()
        field.focus()
        field.select()
      }
    }
    doc.addEventListener('keydown', find)
    return () => doc.removeEventListener('keydown', find)
  }, [])
  const clear = (): void => { onChange(''); ref.current?.focus() }
  return <div role="search" className="search-box">
    <WorkIcon name="search" size={16}/>
    <input ref={ref} aria-label={school ? '학교 쪽지 검색' : '쪽지 검색'} aria-keyshortcuts="Control+f"
      placeholder="쪽지 검색" title={school ? '제목, 본문, 사람 검색' : '사람, 제목, 내용, 첨부파일 검색'}
      value={value} maxLength={school ? 100 : 200} onChange={e=>{ setFocusResults(false); onChange(e.target.value) }}
      onBlur={()=>setFocusResults(false)}
      onKeyDown={event=>{
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape' && value) { event.preventDefault(); setFocusResults(false); clear() }
        if (event.key === 'ArrowDown' || event.key === 'Enter') {
          event.preventDefault()
          setFocusResults(true)
        }
      }}/>
    {value ? <button type="button" aria-label="검색어 지우기" title="검색어 지우기 (Esc)" onClick={clear}><WorkIcon name="close" size={15}/></button> : <kbd>Ctrl+F</kbd>}
  </div>
}
