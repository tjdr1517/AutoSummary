import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'

// Reader windows forward arrow keys to the current inbox list.
export type InboxKeyHandler = (event: KeyboardEvent, reader?: string) => void
export const InboxNavigator = createContext<RefObject<InboxKeyHandler | null> | null>(null)

type Feed<T> = {
  rows: T[]; list: RefObject<HTMLDivElement | null>; more: boolean; loading: boolean; retry: () => void
}

export function useInboxNavigation<T>(feed: Feed<T>, key: (row: T) => string, docked: boolean,
  onSelect: (row: T, replace?: string) => void, removedSlot?: (row: T) => number) {
  const navigator = useContext(InboxNavigator)
  const [selected, setSelected] = useState<T | null>(null)
  const pending = useRef<{ index: number; reader?: string; focusOnly: boolean } | null>(null)
  const reveal = useRef(false)
  const { list, rows } = feed
  const selectedKey = selected && key(selected)
  const selectedIndex = selectedKey ? rows.findIndex(row => key(row) === selectedKey) : -1
  const clear = useCallback(() => {
    pending.current = null
    setSelected(null)
  }, [])
  const select = useCallback((row: T, replace?: string) => {
    pending.current = null
    setSelected(row)
    onSelect(row, replace)
  }, [onSelect])

  useLayoutEffect(() => {
    if (!navigator) return
    const button = (index: number) => list.current?.querySelector<HTMLButtonElement>(`button[data-index="${index}"]`)
    if (reveal.current) {
      reveal.current = false
      const row = button(selectedIndex)
      row?.scrollIntoView({ block: 'nearest' })
      row?.focus({ preventScroll: true })
    }
    function move(index: number, reader: string | undefined, focusOnly: boolean) {
      pending.current = null
      if (index === rows.length && feed.more) {
        pending.current = { index, reader, focusOnly }
        if (!feed.loading) feed.retry()
      } else if (rows[index]) {
        if (focusOnly) button(index)?.focus()
        else {
          reveal.current = true
          select(rows[index], reader)
        }
      }
    }
    const nextPage = pending.current
    if (nextPage && !feed.loading) {
      pending.current = null
      if (rows[nextPage.index]) move(nextPage.index, nextPage.reader, nextPage.focusOnly)
    }
    navigator.current = (event, reader) => {
      const target = event.target as HTMLElement
      if (!list.current || !target.closest || target.isContentEditable || target.closest('input,textarea,select,[role="textbox"]')) return
      const row = target.closest<HTMLButtonElement>('.message-list button[data-index]')
      if (!reader && !row && target !== list.current.ownerDocument.body && target !== list.current && !target.closest('.mail-side-reader')) return
      const index = reader ? rows.findIndex(item => key(item) === reader) : row ? Number(row.dataset.index) : selectedIndex
      if (reader && index < 0 && reader !== selectedKey) return
      event.preventDefault()
      // Marking an unread message can remove the very row being read.
      const slot = index >= 0 ? index : selected && removedSlot ? removedSlot(selected) : 0
      const next = index >= 0 ? index + 1 : slot
      const replace = reader ?? (docked ? undefined : selectedKey || undefined)
      move(event.key === 'ArrowDown' ? next : slot - 1, replace, !docked && !replace)
    }
    return () => { navigator.current = null }
  })
  return { selected, selectedIndex, select, clear }
}
