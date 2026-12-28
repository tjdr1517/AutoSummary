import { schoolUnits } from './school-units'
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import type { MessengerDirectory } from '../../shared/types'
import type { SchoolSnapshot } from '../../shared/school'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import { DirectoryPanel } from './DirectoryPanel'
import { useStoredState } from './CollaborationTools'

type SchoolRecipients = {
  scope: string
  favorites: string[]
  recent: string[]
  error: string
  save: (id: string, favorite: boolean) => void
  record: (ids: string[]) => void
}
const RecipientContext = createContext<SchoolRecipients | null>(null)

// All school-note popups are portals of the same school session. Persist only
// stable server IDs, never the transient positions used by the checkbox list.
export function SchoolRecipientScope({ scope, children }: { scope: string; children: ReactNode }) {
  const [favorites, setFavorites, starError] = useStoredState<string[]>(scope + ':note-favorites', [])
  const [recent, setRecent, recentError] = useStoredState<string[]>(scope + ':note-recent', [])
  const value: SchoolRecipients = {
    scope,
    favorites: Array.isArray(favorites) ? favorites : [],
    recent: Array.isArray(recent) ? recent : [],
    error: starError || recentError ? '이 PC에 수신자 목록을 저장하지 못했습니다.' : '',
    save: (id, favorite) => setFavorites(old => {
      const others = Array.isArray(old) ? old.filter(item => item !== id) : []
      return favorite ? [id, ...others] : others
    }),
    record: ids => setRecent(old => [...new Set([...ids, ...(Array.isArray(old) ? old : [])])].slice(0, 100))
  }
  return <RecipientContext.Provider value={value}>{children}</RecipientContext.Provider>
}

export function useSchoolRoster(data: SchoolSnapshot, online: boolean, error = '') {
  const preferences = useContext(RecipientContext)
  const roster = useMemo(() => schoolRoster(data, online, error), [data, online, error])
  if (!preferences) throw new Error('학교 계정 정보를 확인해 주세요.')
  const directory = useMemo(() => {
    const member = new Map(roster.users.map((user, i) => [user.id, i + 1]))
    const keys = (ids: string[]) => ids.flatMap(id => member.get(id) ?? [])
    return { ...roster.directory, shortcuts: { scope: preferences.scope,
      favoriteKeys: keys(preferences.favorites), recentKeys: keys(preferences.recent) } }
  }, [roster, preferences.favorites, preferences.recent, preferences.scope])
  const local = {
    error: preferences.error,
    save: (key: number, favorite: boolean) => {
      const user = roster.users[key - 1]
      if (user && user.id !== data.user.id) preferences.save(user.id, favorite)
    }
  }
  return { ...roster, directory, local, record: preferences.record }
}

export function schoolRoster(data: SchoolSnapshot, online: boolean, error = '') {
  const users = data.users.filter(u => u.active).sort((a,b) => a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id))
  // Numeric keys are local to this render of the picker. Only school IDs leave this component.
  const index = new Map(users.map((u,i) => [u.id,i+1]))
  const groups = schoolUnits(users,data.organization)
  const directory: MessengerDirectory = {
    connected: online, syncing: false, updatedAt: '', currentUserKey: index.get(data.user.id),
    error: !online ? '학교 서버에 다시 연결해 주세요.' : error,
    groups: [...groups].map(([name, keys], i) => ({ key: i+1, name, memberKeys: [...keys].map(id=>index.get(id)!) })),
    contacts: users.map((u,i) => ({
      key: i+1, name: u.name, displayName: u.name,
      role: [u.department, u.profile?.jobTitle, '@' + u.username].filter(Boolean).join(' · '),
      extension: u.profile?.extension || '', status: online && data.onlineUserIds?.includes(u.id) ? 'online' : 'unknown'
    }))
  }
  return { directory, users, key: JSON.stringify([users.map(u => u.id), [...groups.keys()]]) }
}

export function SchoolDirectory({ data, online, connected, children, onOpen, onManage }: {
  data: SchoolSnapshot; online: boolean; connected: boolean; children: (sourceSwitch: ReactNode) => ReactNode
  onManage: () => void
  onOpen: (id: string) => Promise<void>
}): React.JSX.Element {
  const [source, setSource] = useState<'cool' | 'school'>(connected ? 'cool' : 'school')
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const { users, directory, key, local } = useSchoolRoster(data,online,error)
  const displayDirectory = useMemo(() => {
    const order = data.organization?.coolOrder
    if (!order?.length) return directory
    const byLabel = new Map(directory.groups.map(g => [g.name, g]))
    const mirrored = new Set(order.flatMap(g => [g.label, g.name]))
    const imported = order.flatMap(({name, label}) => {
      const group = byLabel.get(label)
      return group ? [{ ...group, name }] : []
    })
    return { ...directory, groups: [...imported, ...directory.groups.filter(g => !mirrored.has(g.name))] }
  }, [directory, data.organization])
  async function start(keys: number[]): Promise<void> {
    if (!online || busy) return
    if (keys.length > 129) { setError('대화할 교직원은 최대 129명까지 선택해 주세요.'); return }
    setBusy(true); setError('')
    try {
      const { id } = await window.coolcalendar.school.request<{id:string}>('direct', {userIds:keys.map(k => users[k-1].id)})
      await onOpen(id)
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy(false) }
  }
  const sourceSwitch = <div className="school-directory-switch" role="group" aria-label="조직도 선택">
      <button aria-pressed={source === 'school'} onClick={() => setSource('school')}>교무.zip</button>
      <button aria-pressed={source === 'cool'} onClick={() => setSource('cool')}>쿨메신저</button>
    </div>
  return <>
    <header className="school-directory-toolbar">
      <h1>조직도</h1>
      {data.user.role === 'admin' && <button className="button secondary" disabled={!online} onClick={onManage}>
        <WorkIcon name="settings" size={16}/>조직도 관리
      </button>}
    </header>
    {source === 'cool' ? children(sourceSwitch) : <DirectoryPanel sourceSwitch={sourceSwitch} key={key} directory={displayDirectory} local={local}
      actionLabel={busy ? '여는 중…' : '대화 시작'} disabled={!online || busy} onMessage={keys => void start(keys)} />}
  </>
}
