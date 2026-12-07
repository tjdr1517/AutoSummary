import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { MAX_RECENT_EMOTICONS } from '../../shared/message-rich'
import type { MessageEmoticon, MessageEmoticonPack } from '../../shared/types'
import { WorkIcon } from './work-icons'

type View = 'all' | 'recent'
type Point = { x: number; y: number }

function recentIds(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string').slice(0, MAX_RECENT_EMOTICONS) : []
  } catch { return [] }
}

export function MessageEmoticonPicker({ mailboxId, disabled, onSelect }: {
  mailboxId: string; disabled: boolean; onSelect: (id: string) => Promise<boolean>
}): React.JSX.Element {
  const id = useId()
  const key = `message-emoticons:recent:${mailboxId}`
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const draggedTo = useRef<Point | null>(null)
  const dragOffset = useRef<Point | null>(null)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<View>('all')
  const [retry, setRetry] = useState(0)
  const [packs, setPacks] = useState<MessageEmoticonPack[] | null>(null)
  const [selected, setSelected] = useState('')
  const [items, setItems] = useState<MessageEmoticon[] | null>(null)
  const [error, setError] = useState('')
  const pack = packs?.find(p => p.id === selected)
  const recent = view === 'recent'

  function position(): void {
    const panel = menu.current, button = trigger.current
    if (!panel || !button || !panel.matches(':popover-open')) return
    const bounds = button.getBoundingClientRect()
    const edge = 8, gap = 6
    const above = bounds.top - gap - edge, below = innerHeight - bounds.bottom - gap - edge
    const maxHeight = Math.min(380, innerHeight - edge * 2)
    const manual = draggedTo.current
    const up = below < maxHeight && above > below
    panel.style.maxHeight = `${manual ? maxHeight : Math.max(0, Math.min(maxHeight, up ? above : below))}px`
    panel.dataset.placement = manual ? 'free' : up ? 'above' : 'below'
    if (manual) {
      panel.style.setProperty('position-anchor', 'none')
      panel.style.left = `${Math.max(edge, Math.min(manual.x, innerWidth - edge - panel.offsetWidth))}px`
      panel.style.top = `${Math.max(edge, Math.min(manual.y, innerHeight - edge - panel.offsetHeight))}px`
    } else {
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
    }
  }
  useLayoutEffect(() => {
    if (!open || !menu.current || !trigger.current) return
    position()
    const observer = new ResizeObserver(position)
    observer.observe(menu.current)
    const toolbar = trigger.current.closest('.message-rich-toolbar')
    if (toolbar) observer.observe(toolbar)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [open])

  useEffect(() => {
    if (!open || recent || packs) return
    let active = true
    void window.coolcalendar.listMessageEmoticonPacks().then(result => {
      if (!active) return
      setPacks(result)
      setSelected(previous => result.some(p => p.id === previous) ? previous : result[0]?.id || '')
    }).catch(() => { if (active) setError('쿨메신저 이모티콘 목록을 불러오지 못했습니다.') })
    return () => { active = false }
  }, [open, recent, packs, retry])

  useEffect(() => {
    if (!open || (!recent && !pack)) return
    let active = true
    const load = recent ? window.coolcalendar.getRecentMessageEmoticons(recentIds(key)) : window.coolcalendar.getMessageEmoticons(pack!.id)
    void load.then(result => { if (active) setItems(result) })
      .catch(() => { if (active) setError('이모티콘을 불러오지 못했습니다.') })
    return () => { active = false }
  }, [open, recent, pack, key, retry])

  function switchView(next: View): void {
    if (view === next) return
    setView(next); setItems(null); setError('')
  }
  function openPicker(event: MouseEvent<HTMLButtonElement>): void {
    event.preventDefault()
    const panel = menu.current
    if (!panel) return
    switchView('all')
    if (panel.matches(':popover-open')) return
    const anchor = '--message-emoticons-' + id.replace(/[^\w-]/g, '')
    event.currentTarget.style.setProperty('anchor-name', anchor)
    panel.style.setProperty('position-anchor', anchor)
    draggedTo.current = null
    panel.showPopover()
    setOpen(true)
    position()
  }
  function startDrag(event: PointerEvent<HTMLElement>): void {
    if (event.button !== 0 || !menu.current || (event.target as Element).closest('button')) return
    const bounds = menu.current.getBoundingClientRect()
    dragOffset.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  async function insert(item: MessageEmoticon): Promise<void> {
    if (!await onSelect(item.id)) return
    const ids = [item.id, ...recentIds(key).filter(id => id !== item.id)].slice(0, MAX_RECENT_EMOTICONS)
    try { localStorage.setItem(key, JSON.stringify(ids)) } catch { /* The inserted image remains usable. */ }
  }
  const noPacks = !recent && packs?.length === 0
  const heading = recent ? '최근 사용한 이모티콘' : pack?.label
  return <>
    <button type="button" ref={trigger} className="message-emoticon-trigger" disabled={disabled} popoverTarget={id} aria-expanded={open} aria-haspopup="dialog" onMouseDown={e => e.preventDefault()} onClick={openPicker}>
      <WorkIcon name="smile" size={16} /> 이모티콘
    </button>
    <div id={id} ref={menu} tabIndex={-1} popover="manual" role="dialog" aria-label="쿨메신저 이모티콘" className="message-emoticon-menu" onToggle={e => {
      setOpen(e.newState === 'open')
      if (e.newState === 'open') menu.current?.focus({ preventScroll: true })
      else { setPacks(null); setItems(null); setError(''); dragOffset.current = null }
    }}>
      <header onPointerDown={startDrag} onLostPointerCapture={() => { dragOffset.current = null }} onPointerMove={e => {
        if (!dragOffset.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        draggedTo.current = { x: e.clientX - dragOffset.current.x, y: e.clientY - dragOffset.current.y }
        position()
      }}><strong title="끌어서 위치 이동"><WorkIcon name="grip" size={14}/>쿨메신저 이모티콘</strong><button type="button" aria-label="이모티콘 닫기" onClick={() => menu.current?.hidePopover()}><WorkIcon name="close" size={15}/></button></header>
      <div className="message-emoticon-views" role="group" aria-label="이모티콘 목록 선택">
        <button type="button" aria-pressed={!recent} onClick={() => switchView('all')}>전체</button>
        <button type="button" aria-pressed={recent} onClick={() => switchView('recent')}><WorkIcon name="clock" size={14}/>최근 사용</button>
      </div>
      {!recent && !!packs?.length && <div className="message-emoticon-packs" role="group" aria-label="이모티콘 묶음">
        {packs.map(p => <button type="button" key={p.id} title={p.label} aria-label={p.label} aria-pressed={selected === p.id} onClick={() => {
          if (p.id !== selected) { setError(''); setItems(null); setSelected(p.id) }
        }}>{p.cover ? <img src={p.cover} alt="" /> : p.id.slice(-1)}</button>)}
      </div>}
      {heading && <div className="message-emoticon-caption"><b>{heading}</b>{items && <span>{items.length}개</span>}</div>}
      {error || noPacks ? <div className="message-emoticon-status" role="status">
        <p>{error || '이 PC에 저장된 기본 이모티콘이 없습니다. 쿨메신저에서 이모티콘 목록을 연 뒤 다시 불러와 주세요.'}</p>
        <button type="button" onClick={() => { setPacks(null); setItems(null); setError(''); setRetry(n => n + 1) }}>다시 불러오기</button>
      </div> : items?.length === 0 ? <p className="message-emoticon-status" role="status">{recent ? '아직 사용한 이모티콘이 없습니다.' : '이 묶음에 표시할 그림이 없습니다.'}</p>
        : items ? <div key={recent ? view : selected} className={`message-emoticon-grid ${recent || selected.startsWith('sticker') ? 'stickers' : ''}`} role="group" aria-label={`${heading} 그림`}>
          {items.map(item => <button type="button" key={item.id} disabled={disabled} title={item.label} aria-label={`${item.label} 넣기`} onMouseDown={e => e.preventDefault()} onClick={() => void insert(item)}><img src={item.dataUrl} alt="" draggable={false} /></button>)}
        </div> : <p className="message-emoticon-status" role="status">불러오는 중…</p>}
    </div>
  </>
}
