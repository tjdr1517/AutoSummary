import { visibleDialog } from './visible-dialog'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { TaskNotification } from '../../shared/school'
import { isTaskReply } from '../../shared/task-notifications'

// Reading is tied to visible content, not merely opening a task or receiving a poll.
export function useTaskNewsRead(root: RefObject<HTMLDivElement | null>, notes: TaskNotification[], online: boolean, onRead: (ids: number[]) => Promise<void>, readChangesOnOpen = false): string {
  const [error, setError] = useState('')
  const reading = useRef(new Set<number>())
  const read = useRef(onRead)
  read.current = onRead
  const key = notes.map(n=>n.id).join(',')
  useEffect(() => {
    const area = root.current
    if (!area || !online || !notes.length) return
    const visible = new Set<Element>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const flush = async (): Promise<void> => {
      if (disposed || !document.hasFocus() || document.visibilityState !== 'visible' || visibleDialog()) return
      // Task changes are reflected in the detail view. Replies are read when their content is visible.
      const changesVisible = readChangesOnOpen && area.getClientRects().length > 0 && area.clientHeight > 0
      const ids = notes.filter(n=>!reading.current.has(n.id) && (isTaskReply(n)
        ? [...visible].some(el => n.commentId ? el.getAttribute('data-task-comment') === n.commentId : el.hasAttribute('data-task-legacy-replies'))
        : changesVisible)).map(n=>n.id)
      if (!ids.length) return
      ids.forEach(id=>reading.current.add(id))
      try { await read.current(ids); if(!disposed)setError('') }
      catch { ids.forEach(id=>reading.current.delete(id)); if(!disposed)setError('읽음 처리에 실패했습니다. 연결 후 다시 시도합니다.') }
    }
    const schedule = (): void => { clearTimeout(timer); timer=setTimeout(()=>void flush(),600) }
    const observer = new IntersectionObserver(entries=>{
      for (const entry of entries) { if(entry.isIntersecting && entry.intersectionRatio>=0.5) visible.add(entry.target); else visible.delete(entry.target) }
      schedule()
    },{root:area,threshold:[0,0.5]})
    const observed = new Set<Element>()
    const observe = (): void => {
      area.querySelectorAll('[data-task-comment], [data-task-legacy-replies]').forEach(el=>{if(!observed.has(el)){observed.add(el);observer.observe(el)}})
    }
    observe()
    if(readChangesOnOpen) schedule()
    const mutations = new MutationObserver(observe)
    mutations.observe(area,{childList:true,subtree:true})
    window.addEventListener('focus',schedule)
    document.addEventListener('visibilitychange',schedule)
    // Retries also cover closing an editor that was obscuring the task.
    const retry=setInterval(()=>void flush(),5000)
    return ()=>{disposed=true;clearTimeout(timer);clearInterval(retry);observer.disconnect();mutations.disconnect();window.removeEventListener('focus',schedule);document.removeEventListener('visibilitychange',schedule)}
  },[key,online,root,readChangesOnOpen])
  return error
}
