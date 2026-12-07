import { useEffect, useRef, useState } from 'react'

export function useEditorDraft<T extends object>(key: string, enabled: boolean, validate: (value: unknown) => value is T) {
  const [restored] = useState<T | null>(() => {
    if (!enabled) return null
    try { const value: unknown = JSON.parse(localStorage.getItem(key) || 'null'); return validate(value) ? value : null } catch { return null }
  })
  const [error, setError] = useState('')
  const pending = useRef<T | null>(restored), cleared = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  function flush(): void {
    if (!enabled || cleared.current || !pending.current) return
    try { localStorage.setItem(key, JSON.stringify(pending.current)); setError('') }
    catch { setError('초안을 이 PC에 저장하지 못했습니다. 닫기 전에 내용을 복사해 주세요.') }
  }
  function save(value: T): void {
    if (!enabled || cleared.current) return
    pending.current = value
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, 250)
  }
  function clear(): void {
    if (!enabled) return
    cleared.current = true; pending.current = null; clearTimeout(timer.current)
    try { localStorage.removeItem(key) } catch { /* Saving the task has already succeeded. */ }
  }
  useEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => { clearTimeout(timer.current); flush(); window.removeEventListener('pagehide', flush) }
  }, [key])
  return { restored, error, save, clear }
}
