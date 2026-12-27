import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { newWidget, widths, type Widget, type WidgetKind } from './home-layout'
import { dropAt, edgeSpeed, gridSpan, placeWidget, resizeStops, type Drop, type HomeSlot } from './home-grid'

type Preview = { id: string; resizing: boolean; addition?: Widget }
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const translate = (x: number, y: number) => `translate3d(${x}px, ${y}px, 0)`

function readSlots(grid: HTMLElement, widgets: Widget[]): HomeSlot[] {
  const nodes = grid.querySelectorAll<HTMLElement>('.home-tile')
  return widgets.map((item, i) => ({
    item, x: Number(nodes[i].dataset.x), y: Number(nodes[i].dataset.y),
    width: Number(nodes[i].dataset.span), height: nodes[i].offsetHeight
  }))
}

function positions(grid: HTMLElement) {
  const rects = new Map<string, DOMRect>()
  for (const face of grid.querySelectorAll<HTMLElement>('.home-tile > .home-face')) {
    rects.set(face.parentElement!.dataset.id!, face.getBoundingClientRect())
  }
  return rects
}

// Measure only at release. Animate from the actual on-screen rectangles,
// including the last pointer position, to the committed grid.
function settle(grid: HTMLElement, before: Map<string, DOMRect>, id: string) {
  const after = positions(grid)
  for (const tile of grid.querySelectorAll<HTMLElement>('.home-tile')) {
    const key = tile.dataset.id!
    const a = before.get(key), b = after.get(key)
    if (!a || !b || !b.width || !b.height) continue
    const dx = a.left - b.left, dy = a.top - b.top
    const scale = key === id ? ` scale(${a.width / b.width}, ${a.height / b.height})` : ''
    if (Math.abs(dx) + Math.abs(dy) < 1 && (!scale || a.width === b.width && a.height === b.height)) continue
    tile.animate([
      { transform: translate(dx, dy) + scale, transformOrigin: '0 0' },
      { transform: 'none', transformOrigin: '0 0' }
    ], { id: 'home-settle', duration: key === id ? 155 : 195, easing: 'cubic-bezier(.2,.78,.22,1)' })
  }
}

export function useHomeDrag(widgets: Widget[], commit: (widgets: Widget[], id: string) => void) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const ignoreClick = useRef(false)
  useEffect(() => () => stop.current?.(), [])

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (stop.current || !event.isPrimary || event.button !== 0) return
    ignoreClick.current = false
    const editor = event.currentTarget
    const target = event.target as HTMLElement
    const card = target.closest<HTMLElement>('.home-tile')
    const library = target.closest<HTMLButtonElement>('button[data-add]:enabled')
    if ((!card && !library) || target.closest('.home-discard, .home-customize, input, label, .home-check-add, .home-check-list button')) return
    if (target.matches('textarea') && target === document.activeElement) return
    const grid = editor.querySelector<HTMLElement>('.home-board[data-edit=true] .home-grid')
    const marker = grid?.querySelector<HTMLElement>('.home-drop-target')
    const item = library ? newWidget(library.dataset.add as WidgetKind) : widgets.find(w => w.id === card?.dataset.id)
    if (!grid || !marker || !item) return
    const board = grid.parentElement!
    const resizing = !!target.closest('.home-grip')
    const { clientX: startX, clientY: startY, pointerId } = event
    const bounds = board.getBoundingClientRect()
    const area = grid.getBoundingClientRect()
    const slots = readSlots(grid, widgets)
    const origin = slots.find(s => s.item.id === item.id)
    const gap = parseFloat(getComputedStyle(grid).columnGap)
    const gridWidth = grid.clientWidth
    const unit = (gridWidth + gap) / 12
    const span = gridSpan(item, gridWidth)
    const rect = card?.getBoundingClientRect()
    const floatWidth = rect?.width ?? span * unit - gap
    const dx = rect ? startX - rect.left : floatWidth / 2
    const dy = rect ? startY - rect.top : (board.querySelector<HTMLElement>('.home-insert')!.offsetHeight / 2)
    const resizeOptions = resizing && origin ? resizeStops(item, widths, gridWidth, origin.x) : []
    const initialScroll = board.scrollTop
    const scrollLimit = Math.max(initialScroll, board.scrollHeight - board.clientHeight) + 180
    let x = startX, y = startY, frame = 0, lastTime = 0, scrollRemainder = 0
    let face: HTMLElement | undefined
    let floatHeight = rect?.height ?? 0
    let drop: Drop | undefined
    let width = item.width, height = item.height

    function draw() {
      if (!face || !item || !marker) return
      const scroll = board.scrollTop - initialScroll
      const outside = !resizing && (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom)
      let w = floatWidth, h = floatHeight
      if (resizing && origin) {
        w = clamp(floatWidth + x - startX, resizeOptions[0] * unit - gap, (12 - origin.x) * unit - gap)
        const nearest = resizeOptions.reduce((best, option) =>
          Math.abs(option * unit - gap - w) < Math.abs(best * unit - gap - w) ? option : best)
        width = nearest === span ? item.width : nearest
        const delta = y - startY + scroll
        h = Math.abs(delta) < 5 ? floatHeight : clamp(floatHeight + delta, 100, 800)
        height = h === floatHeight ? item.height : Math.round(h / 10) * 10
        face.style.width = w + 'px'
        face.style.height = h + 'px'
        drop = { x: origin.x, y: origin.y }
      } else {
        face.style.transform = translate(x - dx, y - dy)
        if (outside) {
          editor.dataset.outside = 'true'
          marker.hidden = true
          drop = undefined
          return
        }
        if (editor.dataset.outside) delete editor.dataset.outside
        drop = dropAt(slots, origin, {
          x: x - dx - area.left, y: y - dy - area.top + scroll, width: span, height: floatHeight
        }, gridWidth, gap, drop)
      }
      const columns = resizing ? gridSpan({ ...item, width }, gridWidth) : span
      const targetHeight = resizing ? height || floatHeight : drop.swap?.height || floatHeight
      marker.style.transform = translate(drop.x * unit, drop.y)
      marker.style.width = (columns * unit - gap) + 'px'
      marker.style.height = targetHeight + 'px'
      const label = resizing ? Math.round(columns / 12 * 100) + '% × ' + Math.round(targetHeight) + 'px' : drop.swap ? '자리 바꾸기' : '여기에 놓기'
      if (marker.dataset.label !== label) marker.dataset.label = label
      if (marker.hidden) marker.hidden = false
    }

    // Pointer events can outnumber screen refreshes. Keep just the latest
    // coordinates and do not re-render the dashboard on pointer movement.
    function paint(time: number) {
      frame = 0
      if (!face) return
      // The first frame timestamp can precede the pointer event in the same frame.
      const dt = lastTime ? clamp(time - lastTime, 1, 32) / 1000 : 1 / 60
      lastTime = time
      if (x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom) {
        const speed = edgeSpeed(bounds.bottom - y) - edgeSpeed(y - bounds.top)
        if (speed) {
          const before = board.scrollTop
          const limit = Math.min(scrollLimit, board.scrollHeight - board.clientHeight)
          const target = clamp(before + speed * dt + scrollRemainder, 0, limit)
          board.scrollTop = target
          scrollRemainder = target - board.scrollTop
          if (speed > 0 ? board.scrollTop < limit - .75 : board.scrollTop > .75) schedule()
        }
      }
      draw()
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(paint)
    }
    function move(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId || !item || !grid) return
      // The mouse may have been released outside the window before capture.
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
        cancel()
        return
      }
      x = e.clientX; y = e.clientY
      if (!face) {
        if (Math.hypot(x - startX, y - startY) < 5) return
        ignoreClick.current = true
        if (target instanceof HTMLTextAreaElement) target.blur()
        editor.setPointerCapture(pointerId)
        for (const animation of grid.getAnimations({ subtree: true })) {
          if (animation.id === 'home-settle') animation.cancel()
        }
        editor.dataset.gesture = resizing ? 'resize' : 'move'
        flushSync(() => setPreview({ id: item.id, resizing, addition: library ? item : undefined }))
        const tile = grid.querySelector<HTMLElement>('.home-tile[data-id="' + item.id + '"]')!
        face = tile.querySelector<HTMLElement>('.home-face')!
        floatHeight = rect?.height ?? tile.offsetHeight
        face.style.width = floatWidth + 'px'
        face.style.height = floatHeight + 'px'
        draw()
      }
      e.preventDefault()
      schedule()
    }
    function finish(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId || !item) return
      if (!face) { end(); return }
      x = e.clientX; y = e.clientY
      draw()
      let next: Widget[] | undefined
      if (resizing && (width !== item.width || height !== item.height)) {
        next = widgets.map(w => w === item ? { ...w, width, height } : w)
      } else if (!resizing && drop && (drop.swap || drop.x !== origin?.x || drop.y !== origin.y)) {
        next = placeWidget(widgets, item, drop.x, drop.y, drop.swap?.item)
      }
      end(next)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
    }
    function cancel() { end() }
    function end(next?: Widget[], unmount = false) {
      stop.current = null
      cancelAnimationFrame(frame)
      board.removeEventListener('scroll', schedule)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('resize', cancel)
      window.removeEventListener('keydown', key, true)
      editor.removeEventListener('lostpointercapture', lost)
      if (editor.hasPointerCapture(pointerId)) editor.releasePointerCapture(pointerId)
      if (!face || !grid || !marker || !item) return
      const animate = !unmount && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const before = animate ? positions(grid) : undefined
      delete editor.dataset.gesture
      delete editor.dataset.outside
      marker.hidden = true
      face.style.removeProperty('transform')
      face.style.removeProperty('width')
      face.style.removeProperty('height')
      face = undefined
      if (unmount) return
      if (!next) board.scrollTop = initialScroll
      flushSync(() => {
        setPreview(null)
        if (next) commit(next, item.id)
      })
      if (before) settle(grid, before, item.id)
    }
    function lost(e: globalThis.PointerEvent) { if (e.target === editor && e.pointerId === pointerId) cancel() }
    stop.current = () => end(undefined, true)
    board.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    window.addEventListener('resize', cancel)
    window.addEventListener('keydown', key, true)
    editor.addEventListener('lostpointercapture', lost)
  }
  return { preview, begin, ignoreClick }
}
