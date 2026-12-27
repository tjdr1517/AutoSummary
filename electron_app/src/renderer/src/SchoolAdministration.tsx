import { OrganizationAdmin } from './OrganizationAdmin'
import { CoolDirectoryAdmin, type DirectoryConnection } from './CoolDirectoryAdmin'
import { TimetableManager } from './TeacherTimetables'
import { TimePicker } from './TimePicker'
import { DatePicker } from './DatePicker'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { AdminItem, AdminItemKind, AdminItems, AdminOverview, ClientVersionReport, SchoolAction, SchoolSettings, SchoolUser } from '../../shared/school'
import { Modal } from './components'
import { StaffManager } from './SchoolProfiles'
import { schoolError, workStatusLabels, type SchoolState } from './school-hooks'
import { DefaultChannelOptions } from './DefaultChannelOptions'
import { WorkIcon } from './work-icons'
import './school-administration.css'

type Section = 'organization' | 'cool-directory' | 'overview' | 'settings' | 'accounts' | AdminItemKind | 'storage' | 'timetables'
const groups = [
  { title: '학교 운영', ids: ['overview', 'settings'] },
  { title: '교직원', ids: ['organization', 'accounts', 'cool-directory', 'timetables'] },
  { title: '학교 활동', ids: ['channels', 'announcements', 'tasks'] },
  { title: '시스템', ids: ['storage', 'audit'] }
] as const
const sections: Record<Section, { label: string; icon: string; description: string }> = {
  overview: { label: '운영 현황', icon: 'board', description: '' },
  settings: { label: '학교 설정·이용 정책', icon: 'settings', description: '학교 정보와 교직원 권한, 쪽지 및 로그인 정책을 설정합니다.' },
  organization: { label: '조직도 관리', icon: 'board', description: '교직원의 주 소속과 겸임, 그룹을 관리합니다. 저장하면 캘린더에 반영됩니다.' },
  accounts: { label: '계정·접속 관리', icon: 'people', description: '교직원의 계정, 로그인 상태와 교무.zip 사용 버전을 확인합니다.' },
  'cool-directory': { label: '쿨메신저 연동', icon: 'link', description: '이 PC의 쿨메신저 조직도를 학교 계정과 연결합니다.' },
  timetables: { label: '교사 시간표', icon: 'calendar', description: '주간 시간표를 등록하고 교사별 학교 계정에 연결합니다.' },
  channels: { label: '채널 관리', icon: 'hash', description: '채널의 공개 범위와 참여자, 자동 참여 여부를 관리합니다.' },
  announcements: { label: '공지 관리', icon: 'announcement', description: '공지별 확인 인원과 게시 상태를 확인하고 종료일을 변경합니다.' },
  tasks: { label: '업무 관리', icon: 'tasks', description: '업무의 진행 상황을 확인하고 기한과 보관 상태를 변경합니다.' },
  storage: { label: '백업·저장공간', icon: 'archive', description: '서버 데이터와 첨부파일 용량, 백업 내역을 확인합니다.' },
  audit: { label: '관리 기록', icon: 'clock', description: '교직원의 접속 기록과 관리자가 변경한 내용을 검색합니다.' }
}
const isItemSection = (section: Section): section is AdminItemKind => ['channels', 'announcements', 'tasks', 'audit'].includes(section)
const bytes = (value: number): string => value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`
const timestamp = (value: string | number): string => new Date(value).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })
const filterOptions: Partial<Record<Section, Array<[string, string]>>> = {
  audit: [['all','전체 기록'], ['access','로그인·로그아웃'], ['management','관리 작업']],
  channels: [['all', '모든 공개 범위'], ['school', '학교 공개'], ['private', '비공개 그룹']],
  tasks: [['all', '모든 진행 상태'], ['overdue', '기한 지남'], ['todo', '할 일'], ['doing', '진행 중'], ['review', '제출'], ['done', '완료']],
  announcements: [['all', '모든 게시 상태'], ['published', '게시 중'], ['expired', '기한 종료'], ['unconfirmed', '미확인 대상 있음']]
}
function isOverdue(item: AdminItem): boolean {
  if (item.archived || item.status === 'done' || !item.dueDate) return false
  return new Date(`${item.dueDate}T${item.dueTime || '23:59'}:59+09:00`).getTime() < Date.now()
}
const headings: Record<AdminItemKind, string[]> = {
  audit: ['작업', '사용자', '대상', '일시'],
  tasks: ['업무', '등록자', '진행 상태·기한', '관리'],
  channels: ['채널', '개설자', '운영 상태', '관리'],
  announcements: ['공지', '게시자', '게시·확인 현황', '관리']
}

const seoulDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' })
function ItemStatus({ item, kind }: { item: AdminItem; kind: AdminItemKind }): React.JSX.Element {
  let label = '사용 중', detail = '', late = false
  if (kind === 'channels') {
    label = item.defaultChannel ? '기본 채널' : '사용 중'
    detail = [item.defaultChannel && (item.lockLeave ? '나가기 제한' : '자동 참여'), item.protected && '보호 채널'].filter(Boolean).join(' · ')
  } else if (kind === 'tasks') {
    late = isOverdue(item)
    label = (item.status && workStatusLabels[item.status] || '상태 확인 필요') + (late ? ' · 기한 지남' : '')
    detail = item.dueDate ? [item.dueDate,item.dueTime].filter(Boolean).join(' ') : '기한 없음'
  } else {
    label = item.dueDate && item.dueDate < seoulDate.format(new Date()) ? '기한 종료' : '게시 중'
    detail = (item.targetCount ? `확인 ${item.acknowledgedCount}/${item.targetCount}명` : '확인 대상 없음') + (item.dueDate ? ' · ' + item.dueDate : '')
  }
  return <><span className={`school-control-status ${item.archived || label === '기한 종료' ? 'muted' : late ? 'warning' : ''}`}>{item.archived ? '보관됨' : label}</span>
    {detail && <small>{detail}</small>}</>
}

type OverviewFilter = 'online' | 'outdated' | 'active' | 'overdue' | 'unconfirmed' | 'all'

function OverviewPanel({ data, open }: {
  data: AdminOverview
  open: (id: Section, focus?: OverviewFilter) => void
}): React.JSX.Element {
  const { counts, settings, timetables, backups, recentAudit, clientVersions } = data
  const outdated = new Set(clientVersions?.reports.filter(report => report.status === 'outdated').map(report => report.userId)).size
  const metrics = [
    { label: '사용 중인 계정', value: counts.activeUsers, unit: '명', icon: 'people', to: 'accounts', focus: 'active' },
    { label: '현재 접속', value: counts.online, unit: '명', icon: 'clock', to: 'accounts', focus: 'online' },
    { label: '학교 채널', value: counts.channels, unit: '개', icon: 'hash', to: 'channels' },
    { label: '미보관 업무', value: counts.activeTasks, unit: '건', icon: 'tasks', to: 'tasks', focus: 'active' }
  ] as const
  const remaining = timetables ? timetables.total - timetables.linked : 0
  return <>
    {settings.readOnly && <div className="school-control-policy-notice">
      <b>읽기 전용 운영 중</b> 일반 교직원의 등록과 수정이 제한됩니다.
      <button className="button secondary" onClick={() => open('settings')}>운영 정책 확인</button>
    </div>}
    <div className="school-control-metrics">
      {metrics.map(item => <button key={item.label} onClick={() => open(item.to, 'focus' in item ? item.focus : undefined)}>
        <span><WorkIcon name={item.icon} size={16}/>{item.label}<WorkIcon name="chevronRight" size={14}/></span>
        <strong>{item.value.toLocaleString()}<small>{item.unit}</small></strong>
      </button>)}
    </div>
    <div className="admin-overview-grid">
      <section className="school-control-card">
        <h4>운영 점검</h4>
        <div className="admin-facts">
          {clientVersions?.supported && clientVersions.published && outdated > 0 &&
            <button onClick={() => open('accounts', 'outdated')}>
              <span>업데이트 필요<small>정식 버전 {clientVersions.published}보다 낮은 PC를 사용한 계정</small></span>
              <b data-attention="true">{outdated}명</b>
            </button>}
          {timetables && <button onClick={() => open('timetables')}>
            <span>교사 시간표<small>{timetables.total ? `등록 ${timetables.total}명 · 연결 ${timetables.linked}명` : '주간 시간표 등록'}</small></span>
            <b data-attention={remaining > 0}>{timetables.total ? '미연결 ' + remaining + '명' : '미등록'}</b>
          </button>}
          <button onClick={() => open('tasks', 'overdue')}><span>기한 지난 업무<small>완료·보관한 업무 제외</small></span><b data-attention={counts.overdueTasks > 0}>{counts.overdueTasks}건</b></button>
          <button onClick={() => open('announcements', 'unconfirmed')}>
            <span>공지 확인 현황<small>미확인자가 있는 공지</small></span>
            <b data-attention={Boolean(counts.unconfirmedAnnouncements)}>
              {counts.unconfirmedAnnouncements == null ? '목록 보기' : `${counts.unconfirmedAnnouncements}건`}
            </b>
          </button>
          <button onClick={() => open('storage')}><span>서버 백업<small>{backups[0] ? '최근 ' + timestamp(backups[0].createdAt) : '최근 백업 기록 없음'}</small></span><b>{data.backupRunning ? '백업 중' : '상세 보기'}</b></button>
        </div>
      </section>
      <section className="school-control-card">
        <div className="admin-section-title"><h4>최근 관리 기록</h4>
          <button onClick={() => open('audit')}>전체 보기<WorkIcon name="chevronRight" size={14}/></button>
        </div>
        {recentAudit?.length ? <ul className="admin-audit-feed">{recentAudit.map(entry =>
          <li key={entry.id}>
            <div><b>{entry.action}</b><small title={entry.targetLabel}>{entry.actorName}{entry.targetLabel && ' · ' + entry.targetLabel}</small></div>
            <time dateTime={entry.createdAt} title={timestamp(entry.createdAt)}>{new Date(entry.createdAt).toLocaleString('ko-KR',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})}</time>
          </li>)}</ul> : <p className="school-control-empty">아직 관리 기록이 없습니다.</p>}
      </section>
    </div>
    <div className="admin-summary-foot">
      <span>{settings.name} · 관리자 {counts.admins}명</span>
      <span>서버 가동 {Math.floor(data.uptimeSeconds / 3600)}시간 {Math.floor(data.uptimeSeconds % 3600 / 60)}분</span>
    </div>
  </>
}

const clientStatus = { current: '최신', outdated: '업데이트 필요', newer: '정식 버전 초과', development: '개발 모드', unpublished: '비교 기준 없음' }

function AccountSessions({ users, overview, currentId, locked, initialFilter, edit, endSession }: {
  users: SchoolUser[]; overview: AdminOverview; currentId: string; locked: boolean
  initialFilter: string; edit: (id: string) => void; endSession: (person: SchoolUser, count: number) => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(initialFilter)
  const [department, setDepartment] = useState('')
  const sessions = new Map(overview.loginSessions?.map(item => [item.userId, item]))
  const online = new Set(overview.onlineUserIds)
  const versions = new Map<string, ClientVersionReport[]>()
  const clientInfo = overview.clientVersions
  for (const report of clientInfo?.reports ?? []) {
    const list = versions.get(report.userId) ?? []
    list.push(report)
    versions.set(report.userId, list)
  }
  const departments = [...new Set(users.map(u => u.department).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'))
  const words = query.toLowerCase().trim().split(/\s+/)
  const rows = users.filter(person => {
    const apps = versions.get(person.id)
    if (filter === 'outdated' && !apps?.some(report => report.status === 'outdated')) return false
    if (filter === 'unknown' && apps?.length) return false
    if (filter === 'current' && !apps?.every(report => report.status === 'current')) return false
    if (department && person.department !== department) return false
    if (filter === 'online' && !online.has(person.id)) return false
    if (filter === 'session' && !sessions.has(person.id)) return false
    if (filter === 'active' && !person.active || filter === 'inactive' && person.active) return false
    if (filter === 'admin' && person.role !== 'admin') return false
    const haystack = [person.name, person.username, person.department, person.profile?.extension, ...(apps ?? []).map(v => v.version)].join(' ').toLowerCase()
    return words.every(word => haystack.includes(word))
  })
  return <>
    <div className="school-control-list-tools">
      <input type="search" aria-label="접속 계정 검색" placeholder="이름·아이디·부서·내선·버전 검색" value={query} onChange={e => setQuery(e.target.value)}/>
      <select aria-label="계정 상태" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">전체 계정</option><option value="online">현재 접속</option><option value="session">유효한 로그인</option>
        <option value="active">사용 중</option><option value="inactive">사용 중지</option><option value="admin">관리자</option>
        {clientInfo?.supported && <optgroup label="교무.zip 버전">
          {clientInfo.published && <option value="outdated">업데이트 필요</option>}
          {clientInfo.published && <option value="current">최신 버전</option>}
          <option value="unknown">버전 미확인</option>
        </optgroup>}
      </select>
      <select aria-label="계정 부서" value={department} onChange={e => setDepartment(e.target.value)}>
        <option value="">전체 부서</option>{departments.map(d => <option key={d}>{d}</option>)}
      </select>
    </div>
    <div className="school-control-results" role="status">
      <span><b>{rows.length}명</b> / 전체 {users.length}명 · 접속 중 {overview.counts.online}명{clientInfo?.published && ' · 정식 배포 ' + clientInfo.published}</span>
      {(filter !== 'all' || department || query) && <button className="button secondary" onClick={() => { setFilter('all'); setDepartment(''); setQuery('') }}>검색·필터 초기화</button>}
    </div>
    <div className="school-control-table-wrap">
      <table className="school-control-table admin-data-table admin-sessions">
        <thead><tr><th>교직원 · 권한</th><th>교무.zip 버전</th><th>접속 상태</th><th>관리</th></tr></thead>
        <tbody>{rows.map(person => {
          const login = sessions.get(person.id), self = person.id === currentId
          const connected = online.has(person.id)
          return <tr key={person.id}>
            <td><b>{person.name}{self && ' (나)'}</b><span className="admin-account-role">{person.role === 'admin' ? '관리자' : person.role === 'timetable_manager' ? '시간표 관리자' : '교직원'}</span><small>{person.department || '부서 미설정'} · {person.username}</small></td>
            <td className="admin-client-version">{versions.get(person.id)?.map((info, index) =>
              <div key={index} data-status={info.status}>
                <b>{info.version}</b> <span>{clientStatus[info.status]}</span>
                <small title="마지막 버전 확인">{timestamp(info.seenAt)}</small>
              </div>
            ) ?? <span>미확인</span>}</td>
            <td><span className={`school-control-status ${!person.active ? 'warning' : connected ? '' : 'muted'}`}>
              {!person.active ? '사용 중지' : connected ? '현재 접속' : login ? '로그인 유지 중' : '접속 없음'}</span>
              {login && <small>{login.count}개 · {login.expiresAt === 0 ? '무제한' : timestamp(login.expiresAt) + ' 만료'}</small>}
            </td>
            <td>{self ? <small>내 프로필에서 수정</small> : <div className="school-control-row-actions">
              <button className="button secondary" disabled={locked} aria-label={person.name + ' 계정 수정'} onClick={() => edit(person.id)}>계정 수정</button>
              {login && <button className="button secondary" disabled={locked} onClick={() => endSession(person, login.count)}>접속 종료</button>}
            </div>}</td>
          </tr>
        })}</tbody>
      </table>
      {!rows.length && <p className="school-control-empty">검색 조건에 맞는 교직원이 없습니다.</p>}
    </div>
    <p className="school-control-caption">{clientInfo?.supported
      ? '버전 아래 시각은 해당 앱을 마지막으로 확인한 때입니다. 구버전 등에서 정보를 보내지 않으면 미확인으로 표시됩니다.'
      : '교직원별 앱 버전을 확인하려면 학교 서버 업데이트가 필요합니다.'}</p>
  </>
}

interface Confirmation { title: string; body: string; label: string; action: () => void }

export function SchoolAdministration({ school, messenger, active, onDirty, onCreate, organizationRequest = 0 }: { organizationRequest?: number; school: SchoolState; messenger?: DirectoryConnection; active: boolean; onDirty: (dirty: boolean) => void; onCreate: (kind: 'channels' | 'announcements' | 'tasks') => void }): React.JSX.Element {
  const [section, setSection] = useState<Section>('overview')
  const [showAppMenu, setShowAppMenu] = useState(false)
  useEffect(() => { if (!active) setShowAppMenu(false) }, [active])
  const [overview, setOverview] = useState<AdminOverview | null>(null), [draft, setDraft] = useState<SchoolSettings | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [filter, setFilter] = useState('all'), [sort, setSort] = useState('newest'), [accountFilter, setAccountFilter] = useState('all')
  const rememberedLists = useRef<Partial<Record<Section, { query: string; status: string; filter: string; sort: string; offset: number }>>>({})
  const [query, setQuery] = useState(''), [status, setStatus] = useState('all'), [offset, setOffset] = useState(0), [revision, setRevision] = useState(0)
  const [listing, setListing] = useState<AdminItems>({ items: [], total: 0, hasMore: false }), [listLoading, setListLoading] = useState(false), [listError, setListError] = useState('')
  const openedRequest = useRef(0)
  const [directoryDirty, setDirectoryDirty] = useState(false)
  const [timetableDirty, setTimetableDirty] = useState(false)
  const [accountsOpen, setAccountsOpen] = useState(false), [selected, setSelected] = useState<AdminItem | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [initialUserId, setInitialUserId] = useState<string>()
  const requestNumber = useRef(0)
  const mainArea = useRef<HTMLElement>(null)
  useEffect(() => { mainArea.current?.scrollTo(0, 0) }, [section, offset])
  const working = useRef(false), alive = useRef(true), draftDirty = useRef(false)
  const changedPolicies = draft && overview ? ([
    ['name', '학교 이름'], ['description', '학교 안내'], ['noteMode', '기본 쪽지함'],
    ['memberPrivateChannels', '비공개 채널 개설'], ['memberTasks', '업무 등록'],
    ['memberAnnouncements', '공지 게시'], ['readOnly', '읽기 전용 운영'],
    ['sessionDays', '로그인 유지 기간'], ['auditRetentionDays', '로그 보관 기간']
  ] as const).filter(([key]) => draft[key] !== overview.settings[key]).map(([, label]) => label) : []
  const dirty = changedPolicies.length > 0
  draftDirty.current = dirty
  useEffect(() => { onDirty(dirty || timetableDirty || directoryDirty || busy); return () => onDirty(false) }, [dirty, timetableDirty, directoryDirty, busy, onDirty])
  const users = school.data?.users || [], currentUser = school.data!.user
  const supportsAdmin = Boolean(school.data?.capabilities?.administration)
  const personName = (id: string): string => users.find(person => person.id === id)?.name || (id ? '알 수 없는 계정' : '학교 기본 항목')
  const currentSection = sections[section]
  const reload = useCallback(async (forceDraft = false): Promise<void> => {
    const requestId = ++requestNumber.current
    setLoading(true)
    try {
      const next = await window.coolcalendar.school.request<AdminOverview>('admin-overview')
      if (!alive.current || requestId !== requestNumber.current) return
      setOverview(next)
      if (forceDraft || !draftDirty.current) setDraft(next.settings)
    } catch (reason) {
      if (requestId === requestNumber.current) throw reason
    } finally { if (alive.current && requestId === requestNumber.current) setLoading(false) }
  }, [])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    if (!active || !supportsAdmin || !school.online) { requestNumber.current++; setLoading(false); return }
    setError('')
    void reload().catch(reason => { if (alive.current) setError(schoolError(reason)) })
  }, [reload, supportsAdmin, active, school.online])
  useEffect(() => {
    if (!active || !school.online || !supportsAdmin || !isItemSection(section)) { setListLoading(false); return }
    let cancelled = false
    setListLoading(true); setListError('')
    const timer = setTimeout(() => {
      void window.coolcalendar.school.request<AdminItems>('admin-items', { kind: section, q: query, status, offset, filter, sort }).then(result => {
        if (!cancelled) {
          if (offset > 0 && offset >= result.total) { setOffset(Math.max(0, Math.ceil(result.total / 50) - 1) * 50); return }
          setListing(result)
        }
      }).catch(reason => { if (!cancelled) { setListing({ items: [], total: 0, hasMore: false }); setListError(schoolError(reason)) } })
        .finally(() => { if (!cancelled) setListLoading(false) })
    }, query ? 180 : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [section, query, status, offset, filter, sort, revision, supportsAdmin, active, school.online])
  function guard(action: () => void): void {
    if (working.current) return
    if (section === 'organization' && directoryDirty) setConfirmation({ title: '조직도를 저장하지 않았습니다', body: '계속하면 저장하지 않은 부서와 그룹 변경 사항을 버립니다.', label: '변경 버리고 계속', action })
    else if (section === 'cool-directory' && directoryDirty) setConfirmation({ title: '연동 내용을 저장하지 않았습니다', body: '계속하면 불러온 명단과 저장하지 않은 연결 변경을 버립니다.', label: '변경 버리고 계속', action })
    else if (section === 'timetables' && timetableDirty) setConfirmation({ title: '시간표 변경을 저장하지 않았습니다', body: '계속하면 저장하지 않은 수업 내용과 계정 연결 변경을 버립니다.', label: '변경 버리고 계속', action })
    else if (dirty) setConfirmation({ title: '학교 설정을 저장하지 않았습니다', body: changedPolicies.join(', ') + ' 변경 사항을 버리고 이동합니다.', label: '변경 버리고 이동', action: () => { setDraft(overview!.settings); action() } })
    else action()
  }
  function navigate(next: Section, focus?: OverviewFilter): void {
    if (next === section) return
    guard(() => {
      if (isItemSection(section)) rememberedLists.current[section] = { query, status, filter, sort, offset }
      // The counts on the overview always refer to the entire school.
      const saved = focus ? undefined : rememberedLists.current[next]
      setAccountFilter(next === 'accounts' && focus ? focus : 'all')
      setSection(next)
      setQuery(saved?.query || '')
      setStatus(focus && focus !== 'all' && isItemSection(next) ? 'active' : saved?.status || 'all')
      setFilter(focus === 'overdue' || focus === 'unconfirmed' ? focus : saved?.filter || 'all')
      setSort(saved?.sort || 'newest')
      setOffset(saved?.offset || 0)
      setError(''); setNotice(''); setListError('')
      setListing({ items: [], total: 0, hasMore: false })
      setListLoading(isItemSection(next))
    })
  }
  useEffect(() => {
    if (!active || !organizationRequest || openedRequest.current === organizationRequest || busy) return
    openedRequest.current = organizationRequest
    navigate('organization')
  }, [active, organizationRequest, busy])
  async function refresh(): Promise<void> {
    setError(''); setNotice(''); setRevision(value => value + 1)
    try { await reload(true); await school.refresh() } catch (reason) { setError(schoolError(reason)) }
  }
  async function mutate(action: SchoolAction, input: Record<string, unknown>, message: string): Promise<boolean> {
    if (working.current) return false
    working.current = true; setBusy(true); setError(''); setNotice('')
    let saved = false
    try {
      const result = await window.coolcalendar.school.request(action, input)
      if (action === 'admin-settings') {
        const settings = result as SchoolSettings
        setDraft(settings)
        setOverview(current => current && { ...current, settings })
      }
      mainArea.current?.scrollTo(0,0)
      saved = true; setNotice(message); setSelected(null); setRevision(value => value + 1)
      await reload(true); await school.refresh()
      return true
    } catch (reason) {
      setError(saved ? `변경은 저장했지만 화면을 갱신하지 못했습니다. 새로고침해 주세요. ${schoolError(reason)}` : schoolError(reason))
      return saved
    } finally { working.current = false; if (alive.current) setBusy(false) }
  }
  function confirmMutation(title: string, body: string, label: string, action: SchoolAction, input: Record<string, unknown>, message: string): void {
    setConfirmation({ title, body, label, action: () => { void mutate(action, input, message) } })
  }
  function archive(item: AdminItem): void {
    confirmMutation(item.archived ? '보관한 항목을 복원할까요?' : '이 항목을 보관할까요?', `‘${item.title}’${item.archived ? ' 항목을 다시 사용할 수 있게 합니다. 종료일이 지난 공지는 종료일도 변경해야 게시됩니다.' : ' 항목을 보관합니다. 기존 내용과 파일은 유지됩니다.'}`, item.archived ? '복원' : '보관', 'admin-update-item', { kind: section, id: item.id, version: item.version, operation: 'archive', archived: !item.archived }, item.archived ? '항목을 복원했습니다.' : '항목을 보관했습니다.')
  }
  function resetFilters(): void { setQuery(''); setStatus('all'); setFilter('all'); setSort('newest'); setOffset(0) }
  const organizationOpen = section === 'organization' && supportsAdmin && overview && school.data?.capabilities?.organizationManagement
  const refreshButton = <button type="button" className="button secondary" disabled={busy || loading || !supportsAdmin || !school.online}
    title="새로고침" aria-label="새로고침" onClick={() => guard(() => void refresh())}>
    <WorkIcon name="refresh" size={15}/><span>{loading ? '불러오는 중…' : '새로고침'}</span>
  </button>
  return <>
      <div className="school-control-center" data-app-menu={showAppMenu}>
        <aside className="school-control-nav">
          <button type="button" className="admin-menu-toggle" aria-expanded={showAppMenu}
            aria-label={showAppMenu ? '앱 메뉴 접기' : '앱 메뉴 펼치기'} onClick={() => setShowAppMenu(open => !open)}>
            <WorkIcon name="agendaPanel" size={17}/><span>앱 메뉴</span>
          </button>
          <div className="admin-nav-title">학교 관리 센터</div>
          <nav aria-label="학교 관리 메뉴">{groups.map(group =>
            <section key={group.title}>
              <h4>{group.title}</h4>
              {group.ids.map(id => <button type="button" key={id} aria-current={section === id ? 'page' : undefined}
                disabled={busy} onClick={() => navigate(id)}>
                <WorkIcon name={sections[id].icon} size={16}/>{sections[id].label}
              </button>)}
            </section>)}
          </nav>
          <select aria-label="학교 관리 메뉴 선택" disabled={busy} value={section} onChange={e => navigate(e.target.value as Section)}>
            {groups.map(group => <optgroup key={group.title} label={group.title}>
              {group.ids.map(id => <option key={id} value={id}>{sections[id].label}</option>)}
            </optgroup>)}
          </select>
        </aside>
        <section className="school-control-main" ref={mainArea} aria-label={currentSection.label}>
          {!organizationOpen && <header className="school-control-heading">
            <div>
              <h3>{section === 'overview' ? '학교 운영 현황' : currentSection.label}</h3>
              <p>{section === 'overview' ? overview && timestamp(overview.serverTime) + ' 기준' : currentSection.description}</p>
            </div>
            <div className="admin-heading-actions">
              {refreshButton}
              {overview && section === 'accounts' && <button className="button primary" disabled={busy || !school.online} onClick={() => setAccountsOpen(true)}>
                <WorkIcon name="people" size={16}/>계정·프로필 관리 열기</button>}
              {overview && isItemSection(section) && section !== 'audit' &&
                <button className="button primary" disabled={busy || !school.online} onClick={() => onCreate(section)}>
                  <WorkIcon name="plus" size={16}/>{section === 'channels' ? '채널 개설' : section === 'announcements' ? '공지 작성' : '업무 등록'}
                </button>}
            </div>
          </header>}
          {!school.online && <p className="school-control-error" role="alert">학교 서버에 연결할 수 없습니다.{overview && ' 마지막으로 불러온 정보입니다.'}</p>}
          {error && <p className="school-control-error" role="alert">{error}</p>}
          {notice && !dirty && <p className="school-control-success" role="status">{notice}</p>}
          {!supportsAdmin ? <div className="school-control-card"><h4>학교 서버 업데이트가 필요합니다</h4><p>전체 관리 기능을 사용하려면 서버도 최신 버전으로 실행해 주세요.</p><button className="button primary" onClick={() => setAccountsOpen(true)}>기존 계정 관리 열기</button></div> : !overview ? <div className="school-control-empty">{loading ? '학교 운영 현황을 불러오고 있습니다.' : <button className="button primary" onClick={() => void refresh()}>다시 불러오기</button>}</div> : <>
            {section === 'organization' && (school.data?.capabilities?.organizationManagement
              ? <OrganizationAdmin key={revision} refreshButton={refreshButton} active={active} online={school.online} onDirty={setDirectoryDirty}
                  onBusy={setBusy} onSaved={async () => { await reload(); await school.refresh() }}/>
              : <p className="school-control-policy-notice">조직도를 관리하려면 학교 서버를 업데이트한 후 다시 연결해 주세요.</p>)}
            {section === 'timetables' && (school.data?.capabilities?.teacherTimetables
              ? <TimetableManager key={revision} users={users} busy={busy} onDirty={setTimetableDirty} onSave={roster => mutate('save-timetables', { ...roster }, `교사 ${roster.rows.length}명의 시간표를 저장했습니다.`)} />
              : <p>교사 시간표를 등록하려면 학교 서버를 업데이트해 주세요.</p>)}
            {section === 'overview' && <OverviewPanel data={overview} open={(id, focus) => navigate(id, focus ?? 'all')}/>}
            {section === 'settings' && draft && <form className="work-form school-control-settings" onSubmit={event => { event.preventDefault()
              const days = draft.auditRetentionDays ?? 0, oldDays = overview.settings.auditRetentionDays ?? 0
              if (days > 0 && (!oldDays || days < oldDays)) {
                confirmMutation('로그 보관 기간을 줄일까요?', days + '일이 지난 접속·관리 기록은 서버에서 삭제됩니다.', '설정 저장', 'admin-settings', { ...draft }, '학교 설정을 저장했습니다.')
              } else void mutate('admin-settings', { ...draft }, '학교 정보와 이용 정책을 저장했습니다.') }}>
              <nav className="admin-policy-links" aria-label="정책 바로가기">
                {['학교 정보', '쪽지함', '이용 권한', '로그인·기록'].map((title, index) =>
                  (index !== 1 || school.data?.schoolNotes) && <button type="button" key={title} onClick={() => {
                    const card = mainArea.current?.querySelector<HTMLElement>('[data-policy="' + index + '"]')
                    card?.focus({ preventScroll: true })
                    card?.scrollIntoView({ block: 'start' })
                  }}>{title}</button>)}
              </nav>
              <fieldset disabled={busy || loading} className="school-profile-fields">
                <div className="admin-settings-group">
                  <section className="school-control-card" tabIndex={-1} data-policy="0">
                    <h4>학교 정보</h4>
                    <label>학교 이름<input required maxLength={60} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
                    {!draft.name.trim() && <p className="work-form-error" role="alert">학교 이름을 입력해 주세요.</p>}
                    <label>학교 안내<textarea rows={3} maxLength={500} placeholder="교직원에게 표시할 안내나 연락처" value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })}/></label>
                  </section>
                  {school.data?.schoolNotes && <section className="school-control-card" tabIndex={-1} data-policy="1">
                    <h4>쪽지 운영 방식</h4>
                    <label>기본 쪽지함<select value={draft.noteMode || 'cool'} onChange={e => setDraft({...draft,noteMode:e.target.value as 'cool'|'school'})}>
                      <option value="cool">쿨메신저 연동</option><option value="school">교무.zip 자체 쪽지 (시범)</option>
                    </select></label>
                    <p>새 쪽지는 선택한 서비스로만 보냅니다. 기존 쪽지는 각 쪽지함에 남습니다.</p>
                  </section>}
                </div>
                <div className="admin-settings-group">
                  <section className="school-control-card" tabIndex={-1} data-policy="2"><h4>교직원 이용 권한</h4>
                    {draft.readOnly && <p className="admin-readonly-note" role="status">읽기 전용으로 운영하면 일반 교직원의 작성과 수정이 제한됩니다.</p>}
                    {([
                      ['memberPrivateChannels', '비공개 채널 개설', '부서·모임별 채널을 직접 만들 수 있습니다.'],
                      ['memberTasks', '업무 등록', '공동 업무와 개별 제출을 요청할 수 있습니다.'],
                      ['memberAnnouncements', '공지 게시', '학교 공지를 작성하고 게시할 수 있습니다.'],
                      ['readOnly', '읽기 전용 운영', '관리자 외에는 메시지·공지·업무 작성과 수정을 중지합니다.']
                    ] as const).map(([key, label, help]) =>
                      <label className="school-control-toggle" key={key}>
                        <span><b>{label}</b><small>{help}</small></span>
                        <input type="checkbox" role="switch" aria-label={label} checked={draft[key]} onChange={e => setDraft({ ...draft, [key]: e.target.checked })}/>
                      </label>)}
                  </section>
                  <section className="school-control-card" tabIndex={-1} data-policy="3">
                    <h4>로그인과 관리 기록</h4>
                    <div className="admin-duration">
                      <label htmlFor="admin-session-days">로그인 유지 기간</label>
                      <label><input type="checkbox" checked={draft.sessionDays === 0} onChange={e => setDraft({ ...draft, sessionDays: e.target.checked ? 0 : overview.settings.sessionDays || 7 })}/>무제한</label>
                      <input id="admin-session-days" type="number" min={1} max={30} required disabled={draft.sessionDays === 0}
                        value={draft.sessionDays || ''} onChange={e => setDraft({ ...draft, sessionDays: e.target.value === '' ? NaN : e.target.valueAsNumber || NaN })}/>일
                    </div>
                    <p>1~30일 또는 무제한으로 설정합니다. 다음 로그인부터 적용됩니다.</p>
                    <div className="admin-duration">
                      <label htmlFor="admin-audit-days">로그 보관 기간</label>
                      <input id="admin-audit-days" type="number" min={0} max={3650} required
                        value={Number.isNaN(draft.auditRetentionDays) ? '' : draft.auditRetentionDays ?? 0}
                        onChange={e => setDraft({ ...draft, auditRetentionDays: e.target.valueAsNumber })}/>일
                    </div>
                    <p>0일은 무기한 보관입니다. 1~3,650일로 설정하면 기간이 지난 기록은 삭제됩니다.</p>
                  </section>
                </div>
              </fieldset>
              <footer className="school-control-form-footer">
                <span role="status" title={changedPolicies.join(', ')}>{dirty ? changedPolicies[0] + (changedPolicies.length > 1 ? ' 외 ' + (changedPolicies.length - 1) + '개' : '') + ' 변경' : '저장된 설정입니다.'}</span>
                <button type="button" className="button secondary" disabled={busy || !dirty} onClick={() => setConfirmation({
                  title:'변경 사항을 취소할까요?', body:changedPolicies.join(', ') + ' 항목을 마지막으로 저장한 값으로 되돌립니다.', label:'되돌리기', action:() => { setDraft(overview.settings); setError('') }
                })}>변경 취소</button>
                <button className="button primary" disabled={busy || loading || !dirty || !school.online || !draft.name.trim()}>{busy ? '저장 중…' : '학교 설정 저장'}</button>
              </footer>
            </form>}
            {section === 'cool-directory' && (school.data?.capabilities?.coolDirectory
              ? <CoolDirectoryAdmin key={revision} active={active} messenger={messenger} onDirty={setDirectoryDirty} onBusy={setBusy} onSaved={async () => { await reload(); await school.refresh() }} />
              : <p className="school-control-caption">쿨메신저 연동을 사용하려면 학교 서버를 업데이트해 주세요.</p>)}
            {section === 'accounts' && <AccountSessions users={users} overview={overview} currentId={currentUser.id}
              initialFilter={accountFilter} locked={busy || !school.online}
              edit={id => { setInitialUserId(id); setAccountsOpen(true) }}
              endSession={(person, count) => confirmMutation('접속을 종료할까요?', `${person.name}님의 로그인 ${count}개를 종료합니다. 다시 로그인하면 이용할 수 있습니다.`,
                '접속 종료', 'admin-sessions', { userId: person.id }, `${person.name}님의 접속을 종료했습니다.`)}/>}
            {isItemSection(section) && <>
              <div className="school-control-list-tools" data-kind={section}>
                <input type="search" aria-label="관리 항목 검색" placeholder={section === 'audit' ? '사용자·작업·대상 검색' : section === 'channels' ? '채널 이름 검색' : '제목 검색'} maxLength={100}
                  value={query} onChange={e => { setQuery(e.target.value); setOffset(0) }}/>
                {section !== 'audit' && <select aria-label="보관 상태 필터" value={status} onChange={e => {
                  setStatus(e.target.value); setOffset(0)
                  if (e.target.value === 'archived' && (section === 'announcements' || filter === 'overdue')) setFilter('all')
                }}>
                  <option value="all">전체 상태</option><option value="active">미보관</option><option value="archived">보관됨</option>
                </select>}
                <select aria-label="상세 상태 필터" value={filter} onChange={e => {
                  const next = e.target.value
                  if (status === 'archived' && ((section === 'announcements' && next !== 'all') || next === 'overdue')) setStatus('active')
                  setFilter(next); setOffset(0)
                }}>{filterOptions[section]!.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select>
                <select aria-label="목록 정렬" value={sort} onChange={e => { setSort(e.target.value); setOffset(0) }}>
                  <option value="newest">최신순</option><option value="oldest">오래된순</option>
                  {section === 'channels' && <option value="members">참여자 많은순</option>}
                  {section !== 'audit' && <option value="name">{section === 'channels' ? '이름순' : '제목순'}</option>}
                  {['tasks', 'announcements'].includes(section) && <option value="deadline">기한 빠른순</option>}
                </select>
              </div>
              <div className="school-control-results" role="status">
                <b>{listLoading ? '목록 갱신 중…' : listError ? '조회 실패' : `${query || status !== 'all' || filter !== 'all' ? '검색 결과' : '전체'} ${listing.total.toLocaleString()}건`}</b>
                {(query || status !== 'all' || filter !== 'all' || sort !== 'newest') && <button className="button secondary" onClick={resetFilters}>검색·필터 초기화</button>}
              </div>
              {listError ? <p className="school-control-error" role="alert">{listError}<button className="button secondary" onClick={() => setRevision(value => value + 1)}>다시 시도</button></p>
                : <div className="school-control-table-wrap" aria-busy={listLoading}>
                  <table className="school-control-table admin-data-table" data-kind={section}>
                    <thead><tr>{headings[section].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
                    <tbody>{listing.items.map(item => section === 'audit'
                      ? <tr key={item.id}>
                          <td><b>{item.action}</b></td><td>{item.actorName}</td>
                          <td className="school-control-audit-target">{item.targetLabel || '대상 정보 없음'}</td><td>{timestamp(item.createdAt)}</td>
                        </tr>
                      : <tr key={item.id}>
                          <td><b>{item.title}</b><small>{section === 'channels' ? item.visibility === 'school' ? '학교 공개' : '비공개' : section === 'announcements' ? item.audienceLabel : item.kind === 'submission' ? '개별 제출 요청' : '공동 업무'}</small></td>
                          <td>{personName(item.ownerId)}<small>{item.memberIds ? `참여 ${item.memberIds.length}명` : timestamp(item.createdAt)}</small></td>
                          <td><ItemStatus item={item} kind={section}/></td>
                          <td><div className="school-control-row-actions">
                            <button className="button secondary" disabled={busy || !school.online || listLoading || Boolean(item.protected && !item.canSetProtection)}
                              title={item.protected && !item.canSetProtection ? '학교 기본 채널은 변경할 수 없습니다.' : undefined}
                              onClick={() => { setError(''); setNotice(''); setSelected(item) }}>
                              {section === 'channels' ? '정보·참여자' : section === 'announcements' ? '종료일 변경' : '기한 변경'}
                            </button>
                            <button className="button secondary" disabled={busy || !school.online || listLoading || Boolean(!item.archived && (item.protected || (item.defaultChannel && !item.builtIn)))}
                              title={item.protected ? '채널 보호를 해제한 뒤 보관할 수 있습니다.' : item.defaultChannel && !item.builtIn ? '기본 채널 지정을 해제한 후 보관할 수 있습니다.' : undefined}
                              onClick={() => archive(item)}>{item.archived ? '복원' : '보관'}</button>
                          </div></td>
                        </tr>)}</tbody>
                  </table>
                  {!listing.items.length && <div className="school-control-empty" role="status">
                    {listLoading ? '목록을 불러오는 중…' : query || status !== 'all' || filter !== 'all' ? '검색 조건에 맞는 항목이 없습니다.' :
                      section === 'audit' ? '아직 관리 기록이 없습니다.' :
                      section === 'tasks' ? '등록된 업무가 없습니다. 위의 ‘업무 등록’에서 새 업무를 만들 수 있습니다.' :
                      section === 'announcements' ? '게시된 공지가 없습니다. 위의 ‘공지 작성’에서 새 공지를 쓸 수 있습니다.' :
                      '등록된 채널이 없습니다.'}
                  </div>}
                </div>}
              {(offset > 0 || listing.hasMore) && <footer className="school-control-pagination">
                <span>{Math.floor(offset/50)+1} / {Math.ceil(listing.total/50)}쪽</span>
                <button className="button secondary" disabled={busy || listLoading || !offset} onClick={() => setOffset(Math.max(0,offset-50))}>이전</button>
                <button className="button secondary" disabled={busy || listLoading || !listing.hasMore} onClick={() => setOffset(offset+50)}>다음</button>
              </footer>}
            </>}
            {section === 'storage' && <><div className="school-control-metrics storage">{[['서버 데이터베이스', overview.storage.databaseBytes, '메시지·업무·계정·첨부 포함'], ['업무 첨부파일', overview.storage.taskBytes, `${overview.storage.taskCount}개`], ['채널 첨부파일', overview.storage.channelBytes, `${overview.storage.channelCount}개`]].map(([label, value, help]) => <article key={label}><span>{label}</span><strong>{bytes(Number(value))}</strong><small>{help}</small></article>)}</div><section className="school-control-card"><div className="school-control-card-title"><div><h4>서버 백업</h4><p>서버 데이터베이스 폴더의 admin-backups에 저장합니다. 최근 30개 백업을 표시합니다.</p></div><button className="button primary" disabled={busy || !school.online || overview.backupRunning || !overview.backupAvailable} onClick={() => void mutate('admin-backup', {}, '학교 데이터를 서버에 백업했습니다.')}>{busy || overview.backupRunning ? '백업 처리 중…' : '지금 백업'}</button></div><p className="school-control-caption">백업에는 계정·대화·공지·업무·첨부파일이 포함됩니다. 서버 인증서와 외부 설정 파일은 별도로 보관하세요. 복원은 서버를 종료한 상태에서 서버 담당자가 진행합니다.</p><ul className="school-control-backups">{overview.backups.map(file => <li key={file.name}><div><b>{timestamp(file.createdAt)}</b><small>{file.name}</small></div><span>{bytes(file.bytes)}</span></li>)}</ul>{!overview.backups.length && <p className="school-control-empty">{overview.backupAvailable ? '아직 관리자 화면에서 만든 백업이 없습니다.' : '현재 서버에서는 백업 기능을 사용할 수 없습니다.'}</p>}</section></>}
          </>}
        </section>
      </div>
    {active && accountsOpen && <StaffManager users={users} initialUserId={initialUserId} currentUserId={currentUser.id} profilesEnabled={school.data?.capabilities?.profiles} onClose={() => { setAccountsOpen(false); setInitialUserId(undefined); if (supportsAdmin) void refresh() }} onChanged={school.refresh} />}
    {active && selected && isItemSection(section) && section !== 'audit' && <AdminItemEditor key={selected.id} item={selected} kind={section} users={users} busy={busy} error={error} onClose={() => { if (!busy) { setSelected(null); setError('') } }} onSave={(operation, input) => mutate('admin-update-item', { kind: section, id: selected.id, version: selected.version, operation, ...input }, '관리 항목을 저장했습니다.')} />}
    {active && confirmation && <Modal title={confirmation.title} subtitle={confirmation.body} size="small" onClose={() => setConfirmation(null)}><div className="school-admin-discard"><button className="button secondary" autoFocus onClick={() => setConfirmation(null)}>취소</button><button className="button primary" onClick={() => { const action = confirmation.action; setConfirmation(null); action() }}>{confirmation.label}</button></div></Modal>}
  </>
}

function AdminItemEditor({ item, kind, users, busy, error, onClose, onSave }: { item: AdminItem; kind: Exclude<AdminItemKind, 'audit'>; users: SchoolUser[]; busy: boolean; error: string; onClose: () => void; onSave: (operation: string, input: Record<string, unknown>) => Promise<boolean> }): React.JSX.Element {
  const [title, setTitle] = useState(item.title), [description, setDescription] = useState(item.description || ''), [date, setDate] = useState(item.dueDate || ''), [time, setTime] = useState(item.dueTime || '')
  const [members, setMembers] = useState(item.memberIds || []), [tab, setTab] = useState<'info' | 'members'>('info'), [query, setQuery] = useState(''), [discard, setDiscard] = useState<(() => void) | null>(null)
  const [department, setDepartment] = useState(''), [membersOnly, setMembersOnly] = useState(false)
  const departments = [...new Set(users.map(person => person.department).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'))
  const [automatic,setAutomatic] = useState(Boolean(item.defaultChannel)), [locked,setLocked] = useState(item.defaultChannel ? Boolean(item.lockLeave) : true)
  const [visibility, setVisibility] = useState(item.visibility)
  const [protectedChannel, setProtectedChannel] = useState(Boolean(item.protected))
  const infoDirty = protectedChannel !== Boolean(item.protected) || visibility !== item.visibility || automatic !== Boolean(item.defaultChannel) || (automatic && locked !== Boolean(item.lockLeave)) || title !== item.title || description !== (item.description || '') || date !== (item.dueDate || '') || time !== (item.dueTime || '')
  const visibleMembers = users.filter(person => (person.active || members.includes(person.id)) && (!department || department === person.department) && (!membersOnly || members.includes(person.id)) && `${person.name} ${person.department} ${person.username}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const readOnlyMembers = Boolean(item.archived || item.lockLeave)
  const selectable = visibleMembers.filter(person => person.id !== item.ownerId)
  const selectedVisible = selectable.filter(person => members.includes(person.id)).length
  const allVisible = selectable.length > 0 && selectedVisible === selectable.length
  function toggleVisible(): void {
    const ids = new Set(selectable.map(person => person.id))
    setMembers(current => allVisible ? current.filter(id => !ids.has(id)) : [...new Set([...current, ...ids])])
  }
  const originalMembers = item.memberIds || []
  const addedCount = members.filter(id => !originalMembers.includes(id)).length
  const removedCount = originalMembers.filter(id => !members.includes(id)).length
  const membersDirty = JSON.stringify([...members].sort()) !== JSON.stringify([...(item.memberIds || [])].sort())
  const dirty = tab === 'members' ? membersDirty : infoDirty
  function guard(action: () => void): void { if (busy) return; if (dirty) setDiscard(() => action); else action() }
  function submit(event: FormEvent): void { event.preventDefault(); if (!dirty || busy) return; void onSave(tab === 'members' ? 'members' : 'update', tab === 'members' ? { memberIds: members } : kind === 'channels' ? { title, description, ...(item.canSetProtection ? { protected: protectedChannel } : {}), ...(item.canChangeVisibility ? { visibility } : {}), ...(item.defaultChannel !== undefined && !item.builtIn ? {defaultChannel: automatic, lockLeave: automatic && locked} : {}) } : { dueDate: date, dueTime: time }) }
  return <><Modal size={kind === 'channels' ? 'large' : 'medium'} title={kind === 'channels' ? '채널 관리' : kind === 'tasks' ? '업무 기한 변경' : '공지 종료일 변경'} subtitle={item.title} onClose={() => guard(onClose)}>
    <form className={`work-form school-control-item-editor ${kind === 'channels' ? 'channel-admin-editor' : ''} ${tab === 'members' ? 'channel-admin-members' : ''}`} onSubmit={submit}>
      {kind === 'channels' && <nav aria-label="채널 관리 상세" data-current={tab}><button type="button" aria-pressed={tab === 'info'} disabled={busy} onClick={() => { if (tab !== 'info') guard(() => { setMembers(item.memberIds || []); setTab('info') }) }}>기본 정보</button><button type="button" aria-pressed={tab === 'members'} disabled={busy} onClick={() => { if (tab !== 'members') guard(() => { setProtectedChannel(Boolean(item.protected)); setVisibility(item.visibility); setAutomatic(Boolean(item.defaultChannel)); setLocked(item.defaultChannel ? Boolean(item.lockLeave) : true); setTitle(item.title); setDescription(item.description || ''); setTab('members') }) }}>참여자 <span>{members.length}</span></button></nav>}
      <div key={tab} className="admin-edit-fields">
      <fieldset className="school-profile-fields" disabled={busy || (kind === 'channels' && item.archived && tab !== 'members')}>{tab === 'members' ? <>
        <div className="channel-member-filters">
          <input type="search" aria-label="채널 참여자 검색" placeholder="이름·부서·아이디 검색" value={query} onChange={event => setQuery(event.target.value)} />
          <select aria-label="참여자 부서" value={department} onChange={event => setDepartment(event.target.value)}>
            <option value="">전체 부서</option>{departments.map(value => <option key={value}>{value}</option>)}
          </select>
          <button className="channel-member-filter" type="button" aria-pressed={membersOnly} onClick={() => setMembersOnly(!membersOnly)}>선택한 사람만</button>
        </div>
        {readOnlyMembers && <p className="work-help">{item.archived ? '보관된 채널의 참여자 목록입니다.' : '전체 교직원이 필수로 참여하는 기본 채널입니다.'}</p>}
        <div className="channel-roster">
          <div className="channel-roster-head">
            <input type="checkbox" aria-label={allVisible ? '검색 결과 선택 해제' : '검색 결과 모두 선택'} checked={allVisible}
              ref={el => { if (el) el.indeterminate = selectedVisible > 0 && !allVisible }}
              disabled={readOnlyMembers || !selectable.length} onChange={toggleVisible}/>
            <span>교직원 <b>{visibleMembers.length}</b></span><span>부서</span>
          </div>
          <div className="channel-roster-list">
            {visibleMembers.map(person => <label key={person.id} className="channel-roster-row">
              <input type="checkbox" checked={members.includes(person.id)} disabled={readOnlyMembers || person.id === item.ownerId}
                onChange={event => setMembers(event.target.checked ? [...members, person.id] : members.filter(id => id !== person.id))}/>
              <span className="channel-roster-person"><strong>{person.name}</strong>
                {person.id === item.ownerId && <em>개설자</em>}{!person.active && <em>사용 중지</em>}
                <small>{person.username}</small></span>
              <span className="channel-roster-dept">{person.department || '부서 미설정'}</span>
            </label>)}
            {!visibleMembers.length && <p className="school-control-empty">조건에 맞는 교직원이 없습니다.</p>}
          </div>
        </div>
      </> : kind === 'channels' ? <>{item.canSetProtection && <label className="channel-protection-option"><span><input type="checkbox" checked={protectedChannel} onChange={event => setProtectedChannel(event.target.checked)}/> 채널 보호</span><small>보호 중에는 학교 관리자만 채널 설정을 변경할 수 있으며, 보관하려면 먼저 보호를 해제해야 합니다.</small></label>}{item.canChangeVisibility && <><label>공개 범위<select value={visibility} disabled={automatic} onChange={event => setVisibility(event.target.value)}><option value="school">공개 그룹</option><option value="private">비공개 그룹</option></select></label><p className="work-help">{automatic ? '비공개로 변경하려면 전체 교직원 자동 참여를 먼저 꺼 주세요.' : visibility === 'private' ? '기존 참여자는 그대로 남고, 새 참여자는 초대가 필요합니다. 비공개로 전환하면 기존 참여 비밀번호는 해제됩니다.' : '학교 교직원이 그룹을 검색하고 참여할 수 있습니다.'}</p></>}{!item.builtIn && item.defaultChannel !== undefined && visibility === 'school' && <DefaultChannelOptions enabled={automatic} locked={locked} onEnable={setAutomatic} onLock={setLocked}/>}<label>채널 이름<input required maxLength={60} value={title} onChange={event => setTitle(event.target.value)} /></label><label>설명<textarea rows={4} maxLength={500} value={description} onChange={event => setDescription(event.target.value)} /></label></> : <><label>{kind === 'tasks' ? '업무 기한' : '공지 종료일'}<DatePicker label={kind === 'tasks' ? '업무 기한' : '공지 종료일'} value={date} onChange={value => { setDate(value); if (!value) setTime('') }} /></label>{kind === 'tasks' && <label>기한 시간<TimePicker label="기한 시간" disabled={!date} value={time} onChange={setTime} /></label>}<p className="work-help">날짜를 비우면 기한을 없앱니다.{kind === 'tasks' && ' 업무 등록자와 참여자에게 기한 변경 알림을 보냅니다.'}</p></>}</fieldset>
      </div>
      {item.archived && kind === 'channels' && <p className="work-help">보관한 채널은 복원한 후 수정할 수 있습니다.</p>}{error && <p className="work-form-error" role="alert">{error}</p>}<footer className="school-profile-footer">{tab === 'members' && <span className="channel-member-summary" aria-live="polite"><b>선택 {members.length}명</b>{addedCount > 0 && <span>추가 {addedCount}명</span>}{removedCount > 0 && <span>제외 {removedCount}명</span>}</span>}<button type="button" className="button secondary" disabled={busy} onClick={() => guard(onClose)}>닫기</button><button className="button primary" disabled={busy || !dirty || (kind === 'channels' && item.archived)}>{busy ? '저장 중…' : '변경 저장'}</button></footer>
    </form>
    </Modal>{discard && <Modal title="저장하지 않은 변경 사항" subtitle="변경 내용을 버리고 이동할까요?" size="small" onClose={() => setDiscard(null)}><div className="school-admin-discard"><button className="button secondary" autoFocus onClick={() => setDiscard(null)}>계속 수정</button><button className="button primary" onClick={() => { const action = discard; setDiscard(null); action() }}>변경 버리기</button></div></Modal>}</>
}
