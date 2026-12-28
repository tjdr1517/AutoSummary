import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { personalCalendar } from '../../shared/calendar-scope'
import type { CalendarEvent } from '../../shared/types'
import type { SchoolConnection, SchoolSnapshot, SchoolTask, WorkStatus } from '../../shared/school'

export const workStatusLabels: Record<WorkStatus, string> = { todo: '할 일', doing: '진행 중', review: '제출', done: '완료' }
export const submissionLabels: Record<WorkStatus, string> = {todo:'미제출', doing:'준비 중', review:'확인 대기', done:'확인 완료'}
const seoulYear = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric' })
export function taskDeadline(task: Pick<SchoolTask, 'dueDate' | 'dueTime'>): string {
  if (!task.dueDate) return '기한 없음'
  const currentYear = seoulYear.format(new Date())
  const date = (task.dueDate.startsWith(currentYear + '-') ? task.dueDate.slice(5) : task.dueDate).replaceAll('-', '. ')
  return date + (task.dueTime ? ` · ${task.dueTime}` : '')
}
export function schoolError(reason: unknown): string {
  return (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/i, '')
}
export function taskStatus(task: SchoolTask, userId: string, asAssignee = false): WorkStatus {
  return task.kind === 'submission' && (asAssignee || task.creatorId !== userId)
    ? task.members.find((member) => member.userId === userId)?.status ?? task.status : task.status
}
export function taskOverdue(task: SchoolTask, userId: string, timestamp = Date.now()): boolean {
  return Boolean(!task.archived && task.dueDate && taskStatus(task, userId) !== 'done' && Date.parse(`${task.dueDate}T${task.dueTime || '23:59'}:59+09:00`) < timestamp)
}
export function tasksAsEvents(tasks: SchoolTask[], userId: string): CalendarEvent[] {
  return tasks.filter((task) => !task.archived && task.dueDate && (task.creatorId === userId || task.members.some(member => member.userId === userId))).map((task) => ({
    filePath: `school-task:${task.id}`, date: task.dueDate, title: `[업무] ${task.title}`,
    description: task.description, timeText: task.dueTime, allDay: !task.dueTime,
    endDate: '', endTimeText: '', completed: taskStatus(task, userId) === 'done'
  }))
}

export function useSchool() {
  const [connection, setConnection] = useState<SchoolConnection | null>(null)
  const [data, setData] = useState<SchoolSnapshot | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [online, setOnline] = useState(false)
  const epoch = useRef(0)
  const activeTask = useRef<string | null>(null), compact = useRef(true)
  const connectionKey = useRef('')
  const previousSnapshot = useRef<SchoolSnapshot | null>(null)
  const authenticated = useRef<boolean | null>(null)
  const streamLive = useRef(false)
  const inFlight = useRef<{ epoch: number; again: boolean; promise: Promise<void> } | null>(null)
  const refresh = useCallback((background = false): Promise<void> => {
    const running = inFlight.current
    if (running && running.epoch === epoch.current) {
      // Polls share the current request. A refresh after a mutation needs one
      // subsequent snapshot, so its caller waits for that snapshot as well.
      if (!background) running.again = true
      return running.promise
    }
    const job = { epoch: epoch.current, again: false, promise: Promise.resolve() }
    inFlight.current = job
    const requestEpoch = job.epoch
    setLoading(true)
    const load = async (): Promise<void> => {
      let startupCache: SchoolSnapshot | null = null
      try {
        const current = await window.coolcalendar.school.connection()
        if (requestEpoch !== epoch.current) return
        authenticated.current = current.authenticated
        streamLive.current = Boolean(current.eventsConnected)
        setConnection(current)
        if (!current.authenticated) { previousSnapshot.current = null; setData(null); setOnline(false); return }
        const previous = previousSnapshot.current
        const sameConnection = connectionKey.current === `${current.serverUrl}\n${current.username}`
        if (!sameConnection && current.username) {
          setOnline(false)
          setData(null)
          startupCache = await window.coolcalendar.school.request<SchoolSnapshot | null>('snapshot', { offline: true }).catch(() => null)
          if (requestEpoch !== epoch.current) return
          connectionKey.current = `${current.serverUrl}\n${current.username}`
          previousSnapshot.current = null
          // Shared calendars may have been deleted or access revoked while the app was closed.
          // Keep the saved calendar for offline use only if the initial sync fails.
          if (startupCache) setData({ ...startupCache, calendar: undefined, calendarAlerts: [] })
        }
        const snapshot = await window.coolcalendar.school.request<SchoolSnapshot>('snapshot', {
          compact: compact.current, taskId: activeTask.current,
          sinceCalendar: sameConnection ? previous?.calendar?.revision : undefined,
          sinceTasks: sameConnection && previous?.capabilities?.taskDeltas ? previous.taskRevision : undefined,
          sinceDirectory: sameConnection ? previous?.directoryRevision : undefined
        })
        if (requestEpoch !== epoch.current) return
        compact.current = Boolean(snapshot.capabilities?.taskSummaries)
        if (snapshot.calendarUnchanged) {
          if (!sameConnection || !previous?.calendar || snapshot.user.id !== previous.user.id) throw new Error('학교 일정을 다시 불러와 주세요.')
          snapshot.calendar = previous.calendar
        }
        if (snapshot.tasksUnchanged) {
          if (!previous || snapshot.user.id !== previous.user.id || !sameConnection) throw new Error('업무 목록을 다시 불러와 주세요.')
          snapshot.tasks = previous.tasks
        }
        if (snapshot.directoryUnchanged) {
          if (!previous || snapshot.user.id !== previous.user.id || !sameConnection) throw new Error('교직원 목록을 다시 불러와 주세요.')
          snapshot.users = previous.users
          snapshot.organization = previous.organization
        }
        previousSnapshot.current = snapshot
        connectionKey.current = `${current.serverUrl}\n${current.username}`
        setData(snapshot); setError(''); setOnline(true)
      } catch (reason) {
        if (requestEpoch !== epoch.current) return
        // A working event stream doesn't mean the calendar snapshot succeeded.
        // Retry at the disconnected cadence until a full request succeeds.
        streamLive.current = false
        setError(schoolError(reason)); setOnline(false)
        const current = await window.coolcalendar.school.connection().catch(() => null)
        if (requestEpoch !== epoch.current) return
        if (current && !current.authenticated) { authenticated.current = false; previousSnapshot.current = null; setConnection(current); setData(null) }
        else if (startupCache && current?.authenticated && connectionKey.current === `${current.serverUrl}\n${current.username}`) {
          setData(startupCache)
        }
      }
    }
    job.promise = (async () => {
      do {
        job.again = false
        await load()
      } while (job.again && requestEpoch === epoch.current)
    })().finally(() => {
      if (inFlight.current === job) inFlight.current = null
      if (requestEpoch === epoch.current) setLoading(false)
    })
    return job.promise
  }, [])
  const reset = useCallback(() => { epoch.current++; inFlight.current = null; activeTask.current = null; compact.current = true; authenticated.current = null; previousSnapshot.current = null; connectionKey.current = ''; setData(null); setOnline(false); setError(''); setConnection(null); setLoading(false) }, [])
  useEffect(() => {
    void refresh()
    let ticks = 0
    const unsubscribe = window.coolcalendar.school.onChanged?.(live => {
      streamLive.current = live
      if (live) void refresh()
    })
    const timer = window.setInterval(() => {
      if (authenticated.current === false) return
      ticks++
      if (ticks % (streamLive.current ? 12 : document.hasFocus() ? 1 : 2) !== 0) return
      void refresh(true)
    }, 5_000)
    const focus = (): void => { ticks = 0; if (authenticated.current !== false) void refresh(true) }
    // A network change can arrive before the old connection reports its failure.
    // Queue one follow-up even if a request is still in flight.
    const reconnect = (): void => { ticks = 0; if (authenticated.current !== false) void refresh() }
    window.addEventListener('focus', focus)
    window.addEventListener('online', reconnect)
    return () => {
      unsubscribe?.()
      epoch.current++
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
      window.removeEventListener('online', reconnect)
    }
  }, [refresh])
  const selectTask = useCallback((id: string | null) => {
    if (activeTask.current === id) return
    activeTask.current = id
    if (compact.current) void refresh()
  }, [refresh])
  const personal = useMemo(() => data && personalCalendar(data), [data])
  const legacyAdminCalendar = personal !== data ? data?.calendar : undefined
  return { connection, data: personal, legacyAdminCalendar, error, loading, online, refresh, reset, selectTask }
}
export type SchoolState = ReturnType<typeof useSchool>
