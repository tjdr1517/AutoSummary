import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { defaultRangeExtractor, observeElementRect, useVirtualizer, type Range } from '@tanstack/react-virtual'

type Props<T> = {
  kind: 'mail' | 'directory' | 'table' | 'board'
  items: readonly T[]
  itemKey: (item: T) => string
  estimate: number | ((item: T, index: number) => number)
  pinnedIndex?: number
  children: (item: T, index: number, measure?: (element: HTMLElement | null) => void) => ReactNode
}

// Scrolling changes the range, but the rows shared by both ranges can be reused.
const Row = memo(function Row({ index, render }: { index: number; render: (index: number) => ReactNode }) {
  return render(index)
})

// Keep the original scroll area (including the mail paging sentinel and the task
// filters). In-flow spacers let the browser lay out wrapped titles and badges.
export function WindowedRows<T>({ kind, items, itemKey, estimate, pinnedIndex = -1, children }: Props<T>) {
  const container = useRef<HTMLElement | null>(null)
  const attach = useCallback((node: HTMLElement | null) => { container.current = node }, [])
  const [margin, setMargin] = useState(0)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const enabled = items.length > 40
  const getKey = useCallback((index: number) => itemKey(items[index]), [items, itemKey])
  const getScrollElement = useCallback(() => container.current?.closest<HTMLElement>(
    kind === 'mail' ? '.message-list' : kind === 'directory' ? '.org-list' : '.hub-page'
  ) ?? null, [kind])

  useLayoutEffect(() => {
    const area = getScrollElement()
    const body = container.current
    if (!enabled || kind === 'mail' || kind === 'directory' || !area || !body) return
    const update = () => {
      if (area.clientHeight) setMargin(Math.round(body.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop))
    }
    update()
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    })
    observer.observe(area)
    const manager = body.closest('.task-manager')
    if (manager) observer.observe(manager)
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [enabled, getScrollElement, kind])

  // Selection can be changed by the reader toolbar while the list is hidden.
  // Keep keyboard targets mounted even if the user scrolls with the mouse.
  const rangeExtractor = useCallback((range: Range) => {
    const indices = new Set(defaultRangeExtractor(range))
    indices.add(0)
    if (pinnedIndex >= 0 && pinnedIndex < range.count) indices.add(pinnedIndex)
    if (focusedKey !== null) {
      const index = items.findIndex(item => itemKey(item) === focusedKey)
      if (index >= 0) {
        indices.add(index)
        if (index > 0) indices.add(index - 1)
        if (index + 1 < items.length) indices.add(index + 1)
      }
    }
    return [...indices].sort((a, b) => a - b)
  }, [items, itemKey, pinnedIndex, focusedKey])

  const estimateSize = (index: number) => typeof estimate === 'number' ? estimate : estimate(items[index], index)
  const list = useVirtualizer<HTMLElement, HTMLElement, string>({
    enabled, count: items.length, getScrollElement, getItemKey: getKey,
    estimateSize, scrollMargin: margin, rangeExtractor, overscan: 6,
    initialRect: { width: 0, height: 720 }, useAnimationFrameWithResizeObserver: true,
    // Hidden tabs report zero for both the viewport and every row. Keep the
    // last useful measurements so returning to a tab preserves its position.
    observeElementRect: (instance, report) => observeElementRect(instance, rect => {
      if (rect.height) report(rect)
    }),
    measureElement: (node, entry, instance) => {
      const height = entry?.borderBoxSize[0]?.blockSize ?? node.getBoundingClientRect().height
      if (height) return height + (kind === 'board' ? parseFloat(getComputedStyle(node).marginBottom) : 0)
      const index = instance.indexFromElement(node)
      return items[index] ? instance.itemSizeCache.get(getKey(index)) ?? estimateSize(index) : 0
    }
  })
  // Chromium loses part of a scrollbar drag whenever a newly measured,
  // wrapped contact changes the scroll range. Batch small changes during a
  // drag, but don't accumulate a large correction at the end of a long list.
  const scrollingDirectory = enabled && kind === 'directory' && list.isScrolling
  const directorySize = scrollingDirectory ? list.getTotalSize() : 0
  useLayoutEffect(() => {
    if (kind !== 'directory') return
    const body = container.current
    const area = getScrollElement()
    if (!area || !body) return
    const limit = parseFloat(body.style.maxHeight)
    if (directorySize && (!limit || directorySize - limit >= 120)) {
      // Leave room for fractional pixels at non-integer zoom. Clamping by
      // even one device pixel at the bottom can start another scroll event.
      body.style.maxHeight = Math.ceil(directorySize) + 1 + 'px'
    } else if (!directorySize && limit) {
      const followEnd = enabled && area.clientHeight && list.isAtEnd() && body.scrollHeight > body.clientHeight + 1
      body.style.removeProperty('max-height')
      if (followEnd) list.scrollToEnd()
    }
  }, [kind, enabled, directorySize, getScrollElement, list])

  const render = useCallback((index: number) => children(items[index], index, enabled ? list.measureElement : undefined),
    [items, children, enabled, list])
  const rows: ReactNode[] = []
  if (!enabled) {
    items.forEach((item, index) => rows.push(<Row key={itemKey(item)} index={index} render={render}/>))
  } else {
    const Spacer = kind === 'table' ? 'tr' : 'div'
    let offset = 0
    function gap(end: number) {
      // Spacer heights must follow the current range immediately, even when
      // the reduced-motion stylesheet sets a transition duration on every node.
      if (end > offset) rows.push(<Spacer key={'gap-' + offset} aria-hidden="true"
        style={{ display: 'block', height: end - offset, transitionProperty: 'none' }}/>)
    }
    for (const row of list.getVirtualItems()) {
      gap(row.start - margin)
      rows.push(<Row key={row.key} index={row.index} render={render}/>)
      offset = row.end - margin
    }
    gap(list.getTotalSize())
  }

  const Body = kind === 'table' ? 'tbody' : 'div'
  return <Body ref={attach}
    onFocusCapture={event => {
      const index = Number(event.target.closest<HTMLElement>('[data-index]')?.dataset.index)
      if (enabled && items[index]) setFocusedKey(getKey(index))
    }}
    onBlurCapture={() => setFocusedKey(null)}
  >{rows}</Body>
}
