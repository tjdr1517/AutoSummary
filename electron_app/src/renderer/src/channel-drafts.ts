import { useEffect, useMemo, useState } from 'react'

// One cache per account. Only the active composers subscribe, so typing never
// invalidates the conversation history or the rest of the school workspace.
function createDrafts(storageKey: string, setError: (error: string) => void) {
  const drafts = new Map<string, string>()
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
    for (const [key, value] of Object.entries(saved)) {
      if (typeof value === 'string' && value) drafts.set(key, value)
    }
  } catch { /* Keep the composer usable if local storage is unavailable. */ }

  const listeners = new Set<() => void>()
  let timer: number | undefined
  function flush(): void {
    if (timer === undefined) return
    window.clearTimeout(timer)
    timer = undefined
    try {
      localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(drafts)))
      setError('')
    } catch {
      setError('이 PC에 초안을 저장하지 못했습니다. 창을 닫기 전에 내용을 복사해 주세요.')
    }
  }
  function write(key: string, value: string): void {
    if (value) drafts.set(key, value)
    else drafts.delete(key)
    window.clearTimeout(timer)
    timer = window.setTimeout(flush, 300)
    for (const listener of listeners) listener()
  }
  return {
    read: (key: string) => drafts.get(key) ?? '',
    write, flush,
    sent(key: string, text: string) {
      // A late response must not erase a new draft after switching channels.
      if (drafts.get(key) !== text) return
      write(key, '')
      flush()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }
}

export type ChannelDrafts = ReturnType<typeof createDrafts>

export function useChannelDrafts(storageKey: string) {
  const [error, setError] = useState('')
  const drafts = useMemo(() => createDrafts(storageKey, setError), [storageKey])
  useEffect(() => {
    setError('')
    window.addEventListener('pagehide', drafts.flush)
    return () => {
      window.removeEventListener('pagehide', drafts.flush)
      drafts.flush()
    }
  }, [drafts])
  return [drafts, error] as const
}
