import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

interface Page<T, C> { rows: T[]; next?: C }

// Each query owns its own cursor. A late response from a previous search,
// mailbox or filter must never append to the current results.
export function useScrollPages<T, C>(
  request: (cursor?: C) => Promise<Page<T, C>>, enabled: boolean,
  merge: (current: T[], incoming: T[]) => T[],
  initialRows?: () => T[]
) {
  const list = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const [rows, setRows] = useState<T[]>(() => enabled && initialRows ? initialRows() : [])
  const initialRequest = useRef(request)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [more, setMore] = useState(false)
  const [reload, setReload] = useState(0)
  const reset = useCallback(() => setReload(n => n + 1), [])
  const nextPage = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    let active = true, pending = false
    let cursor: C | undefined
    if (initialRequest.current !== request || !enabled || reload) setRows([])
    initialRequest.current = request
    setError('')
    setMore(false)
    setLoading(enabled)
    if (list.current) list.current.scrollTop = 0
    if (!enabled) return
    async function load(): Promise<void> {
      if (!active || pending) return
      pending = true
      setLoading(true)
      setError('')
      try {
        const page = await request(cursor)
        if (!active) return
        const first = cursor === undefined
        cursor = page.next
        setRows(current => first ? page.rows : merge(current, page.rows))
        setMore(cursor !== undefined)
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        pending = false
        if (active) setLoading(false)
      }
    }
    nextPage.current = () => void load()
    const timer = window.setTimeout(nextPage.current, 0)
    return () => { active = false; window.clearTimeout(timer) }
  }, [request, enabled, merge, reload])

  useEffect(() => {
    const root = list.current
    if (!enabled || loading || error || !more || !root || !end.current) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) nextPage.current()
    }, { root, rootMargin: '0px 0px 360px' })
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [loading, error, more, enabled, rows.length])

  return { rows, setRows, list, end, more, loading, error, reset, retry: () => nextPage.current() }
}

export function useSearchTerm(input: string, wait = 180): string {
  const [term, setTerm] = useState('')
  useEffect(() => {
    const delay = window.setTimeout(() => setTerm(input.trim()), input.trim() ? wait : 0)
    return () => window.clearTimeout(delay)
  }, [input, wait])
  return term
}
