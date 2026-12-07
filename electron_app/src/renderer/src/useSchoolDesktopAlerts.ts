import { useEffect, useMemo, useRef } from 'react'
import type { SchoolSnapshot } from '../../shared/school'
import { useStoredState } from './CollaborationTools'
import type { SchoolState } from './school-hooks'
import { defaultSchoolAlerts, newSchoolAlerts, type SchoolAlertPreferences } from './school-notifications'

export function useSchoolDesktopAlerts({ connection, data, online }: SchoolState) {
  const scope = `school:${connection?.serverUrl || ''}:${data?.user.id || ''}`
  const [stored, setPreferences] = useStoredState<boolean | SchoolAlertPreferences>(scope + ':desktop-alerts', true)
  const preferences = useMemo(() => typeof stored === 'boolean' ? { ...defaultSchoolAlerts, enabled: stored } : stored, [stored])
  const last = useRef<{ scope: string; data: SchoolSnapshot } | null>(null)
  useEffect(() => {
    if (!connection?.authenticated || !data || data.user.mustChangePassword) { last.current = null; return }
    if (!online || (last.current?.data === data && last.current.scope === scope)) return
    const previous = last.current
    last.current = { scope, data }
    if (previous?.scope !== scope) return
    for (const alert of newSchoolAlerts(previous.data, data, preferences)) {
      void window.coolcalendar.school.request('desktop-alert', { ...alert, serverUrl: connection.serverUrl, username: connection.username }).catch(() => undefined)
    }
  }, [scope, data, online, connection, preferences])
  return { scope, preferences, setPreferences }
}
