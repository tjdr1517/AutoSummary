import type { Widget, WidgetKind } from './home-layout'

// Horizontal coordinates are twelfths of the canvas. Vertical coordinates are CSS pixels.
export type HomeBox = { x: number; y: number; width: number; height: number }
export type GridSize = { width: number; gap: number; timetable: number; notices: number }
const heights: Record<WidgetKind, number> = {
  pending: 108, today: 108, reviews: 108, compose: 108, timer: 188, countdown: 188, clock: 188,
  calendar: 300, memo: 208, checklist: 208, deadlines: 208, banner: 158, shortcuts: 188,
  notices: 70, timetable: 70
}
export function gridSpan(item: Widget, width: number) {
  if (width < 350) return 12
  if (width < 535) return item.width > 6 || item.kind === 'timetable' ? 12 : 6
  if (width < 605 && item.width % 2) return item.width === 3 ? 6 : 12
  return item.width
}
export function gridColumn(x: number, span: number, width: number) {
  const step = width < 535 ? 6 : 1
  return Math.max(0, Math.min(12 - span, Math.round(x / step) * step))
}

// At narrower breakpoints several saved widths can share the same visible
// span. Use the actual spans as resize stops, in ascending order.
export function resizeStops(item: Widget, options: number[], gridWidth: number, column: number) {
  return options.filter(width => width <= 12 - column && gridSpan({ ...item, width }, gridWidth) === width)
}

export type HomeSlot = HomeBox & { item: Widget }
export type Drop = { x: number; y: number; swap?: HomeSlot }

// Work from the position of the card, not the pointer. A grip at the edge and
// a grab in the middle should give the same destination for the same movement.
export function dropAt(slots: HomeSlot[], origin: HomeSlot | undefined, moving: HomeBox,
  gridWidth: number, gap: number, last?: Drop): Drop {
  const unit = (gridWidth + gap) / 12
  const raw = moving.x / unit
  const halfStep = gridWidth < 535 ? 3 : .5
  const x = last && Math.abs(last.x - raw) < halfStep + .1 ? last.x : gridColumn(raw, moving.width, gridWidth)
  const y = Math.max(0, Math.round(moving.y))
  if (origin) {
    const swap = slots.find(s => {
      if (s === origin || s.width !== moving.width) return false
      // Enter well inside the destination, and allow a little hand movement
      // before leaving it again.
      const threshold = last?.swap === s ? .51 : .36
      return Math.abs(raw - s.x) <= (s.width - gap / unit) * threshold &&
        Math.abs(y + moving.height / 2 - s.y - s.height / 2) <= s.height * threshold
    })
    if (swap) return { x: swap.x, y: swap.y, swap }
  }
  const guides = [0, ...slots.flatMap(s => s === origin ? [s.y] : [s.y, s.y + s.height + gap])]
  const closest = guides.reduce((a, b) => Math.abs(b - y) < Math.abs(a - y) ? b : a)
  return { x, y: Math.abs(closest - y) <= (last?.y === closest ? 13 : 8) ? closest : y }
}

// Pixels per second, with a gentle ramp near the edges.
export function edgeSpeed(distance: number) {
  return 660 * Math.max(0, Math.min(1, 1 - distance / 54)) ** 2
}

function intersects(a: HomeBox, b: HomeBox, gap: number) {
  return a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height + gap && b.y < a.y + a.height + gap
}

// Keep deliberate placements, then fill the available space with the remaining cards.
// A narrow window only changes the rendered boxes, never the user's saved coordinates.
export function arrangeHome(widgets: Widget[], size: GridSize) {
  const { width, gap } = size
  const boxes = new Map<string, HomeBox>()
  const fixed = widgets.filter(w => w.position).sort((a, b) => b.position!.priority - a.position!.priority)
  const placed: HomeBox[] = []
  let cursor = 0, row = 0, rowBottom = 0
  for (const item of [...fixed, ...widgets.filter(w => !w.position)]) {
    const span = gridSpan(item, width)
    const automatic = item.kind === 'timetable' ? size.timetable : item.kind === 'notices' ? size.notices :
      item.kind === 'calendar' && item.design?.weekOnly ? item.design.hideAgenda ? 144 : 208 :
      item.kind === 'checklist' ? Math.max(heights.checklist, Math.min(320, 128 + (item.items?.length || 0) * 32)) :
      item.kind === 'shortcuts' && (item.links?.length || 0) > 4 ? 320 : heights[item.kind]
    const box = { x: 0, y: 0, width: span, height: item.height || automatic }
    if (item.position) {
      box.x = gridColumn(item.position.x, span, width)
      box.y = item.position.y
    } else {
      const wrap = item.newRow || cursor + span > 12
      box.x = wrap ? 0 : cursor
      box.y = wrap ? rowBottom : row
    }
    for (;;) {
      const conflict = placed.find(other => intersects(box, other, gap))
      if (box.x + span <= 12 && !conflict) break
      if (item.position) {
        box.y = conflict!.y + conflict!.height + gap
      } else if (conflict && !item.newRow && conflict.x + conflict.width + span <= 12) {
        box.x = conflict.x + conflict.width
      } else {
        box.x = 0
        box.y = Math.min(...placed.map(p => p.y + p.height + gap).filter(bottom => bottom > box.y))
      }
    }
    if (!item.position) {
      cursor = box.x + span
      row = box.y
      rowBottom = Math.max(rowBottom, box.y + box.height + gap)
    }
    placed.push(box)
    boxes.set(item.id, box)
  }
  // Match the height of neighbours where that won't cover a card on the next row.
  for (const item of widgets) {
    if (item.height) continue
    const box = boxes.get(item.id)!
    const height = Math.max(...placed.filter(p => p.y === box.y).map(p => p.height))
    if (!placed.some(p => p !== box && intersects({ ...box, height }, p, gap))) box.height = height
  }
  return boxes
}

export function placeWidget(widgets: Widget[], item: Widget, x: number, y: number, swap?: Widget) {
  const from = widgets.findIndex(w => w.id === item.id)
  const to = swap ? widgets.indexOf(swap) : -1
  if (swap && from >= 0 && to >= 0 && from !== to) {
    const result = [...widgets]
    result[from] = { ...swap, position: item.position, newRow: item.newRow }
    result[to] = { ...item, position: swap.position, newRow: swap.newRow }
    return result
  }
  const priority = Math.max(0, ...widgets.map(w => w.position?.priority ?? 0)) + 1
  const moved = { ...item, newRow: false, position: { x, y, priority } }
  return from < 0 ? [...widgets, moved] : widgets.map(w => w.id === item.id ? moved : w)
}
