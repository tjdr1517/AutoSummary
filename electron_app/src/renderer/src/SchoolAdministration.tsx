import { TimetableManager } from './TeacherTimetables'
import { TimePicker } from './TimePicker'
import { DatePicker } from './DatePicker'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { AdminItem, AdminItemKind, AdminItems, AdminOverview, SchoolAction, SchoolSettings, SchoolUser } from '../../shared/school'
import { Modal } from './components'
import { StaffManager } from './SchoolProfiles'
import { schoolError, workStatusLabels, type SchoolState } from './school-hooks'
import { DefaultChannelOptions } from './DefaultChannelOptions'
import './school-administration.css'

type Section = 'overview' | 'settings' | 'accounts' | AdminItemKind | 'storage' | 'timetables'
const sections: Array<{ id: Section; label: string; mark: string; description: string }> = [
  { id: 'overview', label: '운영 현황', mark: '◫', description: '학교 공간의 이용 현황과 관리할 항목을 확인하세요.' },
  { id: 'settings', label: '학교 설정·이용 정책', mark: '⚙', description: '학교 정보와 교직원이 사용할 수 있는 기능을 설정하세요.' },
  { id: 'accounts', label: '계정·접속 관리', mark: '♙', description: '교직원 정보와 권한, 로그인 상태를 관리하세요.' },
  { id: 'timetables', label: '교사 시간표', mark: '▦', description: '교사별 시간표를 등록하고 학교 계정에 연결하세요.' },
  { id: 'channels', label: '채널 관리', mark: '#', description: '학교 채널과 비공개 그룹의 정보·참여자·보관 상태를 관리하세요.' },
  { id: 'announcements', label: '공지 관리', mark: '▤', description: '전체 공지의 확인 현황을 살피고 종료일과 보관 상태를 관리하세요.' },
  { id: 'tasks', label: '업무 관리', mark: '☑', description: '학교 업무의 진행 상태·기한·보관 상태를 관리하세요.' },
  { id: 'storage', label: '백업·저장공간', mark: '▣', description: '서버 데이터 사용량을 확인하고 안전하게 백업하세요.' },
  { id: 'audit', label: '관리 기록', mark: '≡', description: '교직원의 로그인·로그아웃과 관리자 작업을 검색하세요.' }
]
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
interface Confirmation { title: string; body: string; label: string; action: () => void }

export function SchoolAdministration({ school, active, onDirty, onCreate }: { school: SchoolState; active: boolean; onDirty: (dirty: boolean) => void; onCreate: (kind: 'channels' | 'announcements' | 'tasks') => void }): React.JSX.Element {
  const [section, setSection] = useState<Section>('overview')
  const [overview, setOverview] = useState<AdminOverview | null>(null), [draft, setDraft] = useState<SchoolSettings | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [filter, setFilter] = useState('all'), [sort, setSort] = useState('newest'), [sessionQuery, setSessionQuery] = useState('')
  const rememberedLists = useRef<Partial<Record<Section, { query: string; status: string; filter: string; sort: string; offset: number }>>>({})
  const [query, setQuery] = useState(''), [status, setStatus] = useState('all'), [offset, setOffset] = useState(0), [revision, setRevision] = useState(0)
  const [listing, setListing] = useState<AdminItems>({ items: [], total: 0, hasMore: false }), [listLoading, setListLoading] = useState(false), [listError, setListError] = useState('')
  const [timetableDirty, setTimetableDirty] = useState(false)
  const [accountsOpen, setAccountsOpen] = useState(false), [selected, setSelected] = useState<AdminItem | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const mainArea = useRef<HTMLElement>(null)
  useEffect(() => { mainArea.current?.scrollTo(0, 0) }, [section, offset])
  const working = useRef(false), alive = useRef(true), draftDirty = useRef(false)
  const dirty = Boolean(draft && overview && JSON.stringify(draft) !== JSON.stringify(overview.settings)); draftDirty.current = dirty
  useEffect(() => { onDirty(dirty || timetableDirty || busy); return () => onDirty(false) }, [dirty, timetableDirty, busy, onDirty])
  const users = school.data?.users || [], currentUser = school.data!.user
  const supportsAdmin = Boolean(school.data?.capabilities?.administration)
  const personName = (id: string): string => users.find(person => person.id === id)?.name || (id ? '알 수 없는 계정' : '학교 기본 항목')
  const currentSection = sections.find(item => item.id === section)!
  const reload = useCallback(async (forceDraft = false): Promise<void> => {
    setLoading(true)
    try {
      const next = await window.coolcalendar.school.request<AdminOverview>('admin-overview')
      if (!alive.current) return
      setOverview(next)
      if (forceDraft || !draftDirty.current) setDraft(next.settings)
    } finally { if (alive.current) setLoading(false) }
  }, [])
  useEffect(() => {
    alive.current = true
    if (supportsAdmin) void reload().catch(reason => { if (alive.current) setError(schoolError(reason)) })
    else setLoading(false)
    return () => { alive.current = false }
  }, [reload, supportsAdmin])
  useEffect(() => {
    if (!supportsAdmin || !isItemSection(section)) return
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
    }, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [section, query, status, offset, filter, sort, revision, supportsAdmin])
  function guard(action: () => void): void {
    if (working.current) return
    if (section === 'timetables' && timetableDirty) setConfirmation({ title: '시간표 변경을 저장하지 않았습니다', body: '계속하면 저장하지 않은 수업 내용과 계정 연결 변경을 버립니다.', label: '변경 버리고 계속', action })
    else if (dirty) setConfirmation({ title: '학교 설정을 저장하지 않았습니다', body: '이동하면 수정한 학교 정보와 이용 정책이 사라집니다.', label: '변경 버리고 이동', action: () => { setDraft(overview!.settings); action() } })
    else action()
  }
  function navigate(next: Section): void {
    if (next === section) return
    guard(() => {
      rememberedLists.current[section] = { query, status, filter, sort, offset }
      const saved = rememberedLists.current[next]
      setSection(next); setQuery(saved?.query || ''); setStatus(saved?.status || 'all'); setFilter(saved?.filter || 'all'); setSort(saved?.sort || 'newest'); setOffset(saved?.offset || 0)
      setError(''); setNotice(''); setListing({ items: [], total: 0, hasMore: false }); setListLoading(isItemSection(next))
    })
  }
  async function refresh(): Promise<void> {
    setError(''); setRevision(value => value + 1)
    try { await reload(true); await school.refresh() } catch (reason) { setError(schoolError(reason)) }
  }
  async function mutate(action: SchoolAction, input: Record<string, unknown>, message: string): Promise<boolean> {
    if (working.current) return false
    working.current = true; setBusy(true); setError(''); setNotice('')
    let saved = false
    try {
      await window.coolcalendar.school.request(action, input)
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
  const c = overview?.counts
  return <>
      <div className="school-control-center">
        <aside className="school-control-nav"><span>학교 운영</span><nav aria-label="학교 관리 메뉴">{sections.map(item => <button type="button" key={item.id} aria-current={section === item.id ? 'page' : undefined} disabled={busy} onClick={() => navigate(item.id)}><i aria-hidden="true">{item.mark}</i>{item.label}</button>)}</nav><div className="school-control-admin"><b>{currentUser.name}</b><span>학교 관리자</span><small>변경 사항은 학교 구성원에게 적용됩니다.</small></div></aside>
        <section className="school-control-main" ref={mainArea}>
          <header className="school-control-heading"><div><span>학교 관리 / {currentSection.label}</span><h3>{section === 'overview' ? '학교 운영 현황' : currentSection.label}</h3><p>{currentSection.description}</p></div><button type="button" className="button secondary" disabled={busy || loading || !supportsAdmin} onClick={() => guard(() => void refresh())}>{loading ? '불러오는 중…' : '새로고침'}</button></header>
          {error && <p className="school-control-error" role="alert">{error}</p>}
          {notice && !dirty && <p className="school-control-success" role="status">{notice}</p>}
          {!supportsAdmin ? <div className="school-control-card"><h4>학교 서버 업데이트가 필요합니다</h4><p>전체 관리 기능을 사용하려면 서버도 최신 버전으로 실행해 주세요.</p><button className="button primary" onClick={() => setAccountsOpen(true)}>기존 계정 관리 열기</button></div> : !overview ? <div className="school-control-empty">{loading ? '학교 운영 현황을 불러오고 있습니다.' : <button className="button primary" onClick={() => void refresh()}>다시 불러오기</button>}</div> : <>
            {section === 'timetables' && (school.data?.capabilities?.teacherTimetables
              ? <TimetableManager key={revision} users={users} busy={busy} onDirty={setTimetableDirty} onSave={roster => mutate('save-timetables', { ...roster }, `교사 ${roster.rows.length}명의 시간표를 저장했습니다.`)} />
              : <p>교사 시간표를 등록하려면 학교 서버를 업데이트해 주세요.</p>)}
            {section === 'overview' && <>
              <div className="school-control-metrics">{[
                ['사용 중인 계정', c!.activeUsers, `전체 ${c!.users}명 · 관리자 ${c!.admins}명`], ['현재 접속', c!.online, `유효한 로그인 ${c!.sessions}개`], ['학교 전체 업무', c!.activeTasks, '보관하지 않은 업무 기준'], ['학교 채널', c!.channels, `전체 공지 ${c!.announcements}개`]
              ].map(([label, value, hint]) => <article key={label}><span>{label}</span><strong>{value}</strong><small>{hint}</small></article>)}</div>
              {overview.settings.readOnly && <div className="school-control-policy-notice"><b>현재 읽기 전용 운영 중</b><p>일반 교직원의 등록·수정이 제한되어 있습니다. 학교 설정에서 해제할 수 있습니다.</p><button className="button secondary" onClick={() => navigate('settings')}>운영 정책 확인</button></div>}
              <div className="admin-overview-grid">
                <section className="school-control-card"><h4>운영 현황</h4>
                  <div className="admin-facts">
                    {overview.timetables && <button onClick={() => navigate('timetables')}><span>교사 시간표 <small>등록 {overview.timetables.total}명 · 연결 {overview.timetables.linked}명</small></span><b>미연결 {overview.timetables.total - overview.timetables.linked}명 ›</b></button>}
                    <button onClick={() => { navigate('tasks'); setFilter('overdue'); setStatus('active') }}><span>기한 지난 업무</span><b>{c!.overdueTasks}건 ›</b></button>
                    <button onClick={() => navigate('storage')}><span>최근 관리자 백업</span><b>{overview.backups[0] ? timestamp(overview.backups[0].createdAt) : '기록 없음'} ›</b></button>
                  </div>
                </section>
                <section className="school-control-card"><div className="admin-section-title"><h4>최근 관리 기록</h4><button className="button secondary small" onClick={() => navigate('audit')}>전체 보기</button></div>
                  {overview.recentAudit?.length ? <ul className="admin-audit-feed">{overview.recentAudit.map(entry => <li key={entry.id}><div><b>{entry.action}</b><small>{entry.actorName}</small></div><time dateTime={entry.createdAt}>{timestamp(entry.createdAt)}</time></li>)}</ul>
                    : <p>{overview.recentAudit ? '아직 관리 기록이 없습니다.' : '전체 보기에서 관리 기록을 확인하세요.'}</p>}
                </section>
              </div>
              <p className="school-control-caption">현황 기준 {timestamp(overview.serverTime)} · 서버 실행 {Math.floor(overview.uptimeSeconds / 60)}분</p>
            </>}
            {section === 'settings' && draft && <form className="work-form school-control-settings" onSubmit={event => { event.preventDefault()
              const days = draft.auditRetentionDays ?? 0, oldDays = overview.settings.auditRetentionDays ?? 0
              if (days > 0 && (!oldDays || days < oldDays)) {
                confirmMutation('로그 보관 기간을 줄일까요?', days + '일이 지난 접속·관리 기록은 서버에서 삭제됩니다.', '설정 저장', 'admin-settings', { ...draft }, '학교 설정을 저장했습니다.')
              } else void mutate('admin-settings', { ...draft }, '학교 정보와 이용 정책을 저장했습니다.') }}>
              <fieldset disabled={busy} className="school-profile-fields">
                <section className="school-control-card"><h4>학교 정보</h4><p>모든 교직원의 학교 공간에 표시됩니다.</p><label>학교 이름<input required maxLength={60} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label><label>학교 안내<textarea rows={3} maxLength={500} placeholder="학교 공간 이용 안내나 연락처를 입력하세요." value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label></section>
                <section className="school-control-card"><h4>일반 교직원 이용 정책</h4><p>관리자는 모든 관리 기능을 계속 사용할 수 있습니다.</p>{([
                  ['memberPrivateChannels', '비공개 그룹 채널 개설', '교직원이 부서·프로젝트 채널을 직접 만들 수 있습니다.'],
                  ['memberTasks', '업무 등록', '교직원이 공동 업무와 개별 제출 요청을 등록할 수 있습니다.'],
                  ['memberAnnouncements', '공지 게시', '교직원이 학교 공지를 게시할 수 있습니다.'],
                  ['readOnly', '읽기 전용 운영', '일반 교직원의 메시지·공지·업무 등록과 수정을 일시 중지합니다.']
                ] as const).map(([key, label, help]) => <label className="school-control-toggle" key={key}><span><b>{label}</b><small>{help}</small></span><input type="checkbox" checked={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.checked })} /></label>)}</section>
                <section className="school-control-card"><h4>로그인 유지 기간</h4><p>저장 이후 새로 로그인하는 계정부터 적용됩니다. 기존 접속은 계정·접속 관리에서 종료할 수 있습니다.</p><label><span><input type="checkbox" checked={draft.sessionDays === 0} onChange={event => setDraft({ ...draft, sessionDays: event.target.checked ? 0 : 7 })}/> 무제한</span></label>{draft.sessionDays !== 0 && <label>유지 기간 (일)<input type="number" min={1} max={30} required value={draft.sessionDays} onChange={event => setDraft({ ...draft, sessionDays: Number(event.target.value) || 1 })} /></label>}</section>
                <section className="school-control-card"><h4>로그 보관 기간</h4><p>0은 계속 보관합니다. 기간을 줄여 저장하면 기한이 지난 관리·접속 기록이 삭제됩니다.</p><label>보관 기간 (일)<input type="number" min={0} max={3650} required value={draft.auditRetentionDays ?? 0} onChange={event => setDraft({ ...draft, auditRetentionDays: Number(event.target.value) })}/></label></section>
              </fieldset><footer className="school-control-form-footer"><span>{dirty ? '저장하지 않은 변경 사항이 있습니다.' : '현재 설정과 같습니다.'}</span><button type="button" className="button secondary" disabled={busy || !dirty} onClick={() => guard(() => setDraft(overview.settings))}>변경 취소</button><button className="button primary" disabled={busy || !dirty}>{busy ? '저장 중…' : '학교 설정 저장'}</button></footer>
            </form>}
            {section === 'accounts' && <div className="school-control-cards"><section className="school-control-card"><h4>교직원 계정·프로필·권한</h4><p>전체 {c!.users}명 중 {c!.activeUsers}명이 사용 중입니다. 계정을 등록하고 부서·내선·프로필·권한과 사용 상태를 변경하세요.</p><button className="button primary" onClick={() => setAccountsOpen(true)}>계정·프로필 관리 열기</button></section>
              <section className="school-control-card"><h4>로그인 현황·접속 종료</h4><p>유효한 로그인 수와 마지막 만료 예정 시간을 확인하세요. 접속을 종료해도 계정은 유지되며 다시 로그인할 수 있습니다.</p>
                <div className="school-control-list-tools"><input type="search" aria-label="접속 계정 검색" placeholder="이름·아이디·부서 검색" value={sessionQuery} onChange={event => setSessionQuery(event.target.value)} /></div>
                <div className="school-control-table-wrap"><table className="school-control-table"><thead><tr><th>교직원</th><th>로그인 현황</th><th>관리</th></tr></thead><tbody>{users.filter(person => `${person.name} ${person.username} ${person.department}`.toLocaleLowerCase().includes(sessionQuery.trim().toLocaleLowerCase())).map(person => {
                  const login = overview.loginSessions?.find(item => item.userId === person.id), online = Boolean(login) && overview.onlineUserIds?.includes(person.id)
                  return <tr key={person.id}><td><b>{person.name}{person.id === currentUser.id ? ' (나)' : ''}</b><small>{person.department || '부서 미설정'} · {person.username}</small></td><td><span className={`school-control-status ${online ? '' : 'muted'}`}>{online ? '현재 접속' : login ? '로그인 유지 중' : '접속 없음'}</span><small>{login ? `로그인 ${login.count}개 · 최종 만료 ${login.expiresAt === 0 ? '무제한' : timestamp(login.expiresAt)}` : '유효한 로그인 없음'}</small></td><td><button className="button secondary" disabled={busy || !login || person.id === currentUser.id} title={person.id === currentUser.id ? '본인 계정은 계정 메뉴에서 로그아웃하세요.' : !login ? '종료할 접속이 없습니다.' : undefined} onClick={() => confirmMutation('선택한 계정의 접속을 종료할까요?', `${person.name}님의 로그인 ${login?.count || 0}개를 종료합니다. 다음 요청부터 다시 로그인해야 합니다.`, '접속 종료', 'admin-sessions', { userId: person.id }, `${person.name}님의 접속을 종료했습니다.`)}>접속 종료</button></td></tr>
                })}</tbody></table>{!users.some(person => `${person.name} ${person.username} ${person.department}`.toLocaleLowerCase().includes(sessionQuery.trim().toLocaleLowerCase())) && <p className="school-control-empty">검색한 교직원이 없습니다.</p>}</div>
              </section></div>}
            {isItemSection(section) && <>
              <div className="school-control-list-tools"><input type="search" aria-label="관리 항목 검색" placeholder={section === 'audit' ? '사용자·작업·대상 검색' : '이름·제목 검색'} maxLength={100} value={query} onChange={event => { setQuery(event.target.value); setOffset(0) }} />{section !== 'audit' && <select aria-label="보관 상태 필터" value={status} onChange={event => { setStatus(event.target.value); setOffset(0) }}><option value="all">전체 상태</option><option value="active">보관하지 않음</option><option value="archived">보관됨</option></select>}{filterOptions[section] && <select aria-label="상세 상태 필터" value={filter} onChange={event => { setFilter(event.target.value); setOffset(0) }}>{filterOptions[section]!.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>}<select aria-label="목록 정렬" value={sort} onChange={event => { setSort(event.target.value); setOffset(0) }}><option value="newest">최근 등록순</option><option value="oldest">오래된순</option>{section === 'channels' && <option value="members">참여자 많은순</option>}{section !== 'audit' && <option value="name">이름·제목순</option>}{['tasks', 'announcements'].includes(section) && <option value="deadline">기한 빠른순</option>}</select>{section !== 'audit' && <button className="button primary" disabled={busy} onClick={() => guard(() => onCreate(section))}>{section === 'channels' ? '＋ 채널 개설' : section === 'announcements' ? '＋ 공지 작성' : '＋ 업무 등록'}</button>}</div>
              {section === 'tasks' && <p className="school-control-caption">업무 제목·담당자·기한·진행 상태를 관리합니다. 개별 제출 대화와 파일은 기존 참여자에게만 표시됩니다.</p>}
              {section === 'channels' && <p className="school-control-caption">공개 채널의 ‘정보·참여자’에서 전체 교직원 자동 참여와 채널 나가기 제한을 설정할 수 있습니다. 참여 비밀번호가 있으면 먼저 해제해 주세요.</p>}
              {section === 'announcements' && <p className="school-control-caption">확인 수는 ‘확인 필요’ 대상 기준입니다. 종료일이 지난 공지는 보관 여부와 관계없이 종료된 상태입니다.</p>}
              <div className="school-control-results" role="status"><b>{listLoading ? '목록 갱신 중…' : `검색 결과 ${listing.total.toLocaleString()}개`}</b>{(query || status !== 'all' || filter !== 'all' || sort !== 'newest') && <button className="button secondary" onClick={resetFilters}>검색·필터 초기화</button>}</div>
              {listError ? <p className="school-control-error" role="alert">{listError}<button className="button secondary" onClick={() => setRevision(value => value + 1)}>다시 시도</button></p> : <div className="school-control-table-wrap" aria-busy={listLoading}><table className="school-control-table"><thead><tr>{(section === 'audit' ? ['작업', '사용자', '일시', '대상'] : ['이름·제목', '등록자·참여', '상태·현황', '관리']).map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{listing.items.map(item => section === 'audit' ? <tr key={item.id}><td><b>{item.action}</b></td><td>{item.actorName}</td><td>{timestamp(item.createdAt)}</td><td className="school-control-audit-target">{item.targetLabel || '이전 관리 항목'}</td></tr> : <tr key={item.id}><td><b>{item.title}</b><small>{section === 'channels' ? item.visibility === 'school' ? '학교 공개 채널' : '비공개 그룹' : section === 'announcements' ? item.audienceLabel : item.kind === 'submission' ? '개별 제출 요청' : '공동 업무'}</small></td><td>{personName(item.ownerId)}<small>{item.memberIds?.length !== undefined ? `참여 ${item.memberIds.length}명` : timestamp(item.createdAt)}</small></td><td><span className={`school-control-status ${item.archived ? 'muted' : section === 'tasks' && isOverdue(item) ? 'warning' : ''}`}>{item.archived ? '보관됨' : section === 'tasks' ? `${workStatusLabels[item.status!] || '상태 확인 필요'}${isOverdue(item) ? ' · 기한 지남' : ''}` : section === 'announcements' && item.dueDate && item.dueDate < new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()) ? '기한 종료' : '사용 중'}</span><small>{section === 'announcements' ? `확인 ${item.acknowledgedCount}/${item.targetCount}명 · ${item.dueDate || '종료일 없음'}` : section === 'tasks' ? item.dueDate ? `${item.dueDate} ${item.dueTime || ''}` : '기한 없음' : item.defaultChannel ? (item.lockLeave ? '기본 채널 · 나가기 제한' : '기본 채널 · 자동 참여') : ''}{item.protected && ' · 보호 채널'}</small></td><td><div className="school-control-row-actions"><button className="button secondary" disabled={busy || listLoading || Boolean(item.protected && !item.canSetProtection)} title={item.protected && !item.canSetProtection ? '학교 기본 채널은 변경할 수 없습니다.' : undefined} onClick={() => { setError(''); setNotice(''); setSelected(item) }}>{section === 'channels' ? '정보·참여자' : '기한 변경'}</button><button className="button secondary" disabled={busy || listLoading || Boolean(!item.archived && (item.protected || (item.defaultChannel && !item.builtIn)))} title={item.protected ? '채널 보호를 해제한 뒤 보관할 수 있습니다.' : item.defaultChannel && !item.builtIn ? '기본 채널 지정을 해제한 후 보관할 수 있습니다.' : undefined} onClick={() => archive(item)}>{item.archived ? '복원' : '보관'}</button></div></td></tr>)}</tbody></table>{!listing.items.length && <div className="school-control-empty" role="status">{listLoading ? '목록을 불러오는 중…' : query || status !== 'all' || filter !== 'all' ? '검색 조건에 맞는 항목이 없습니다.' : section === 'audit' ? '아직 관리 기록이 없습니다. 지금부터 수행한 관리 작업이 기록됩니다.' : '등록된 항목이 없습니다.'}</div>}</div>}
              <footer className="school-control-pagination"><span>{listLoading ? '조회 중' : `전체 ${listing.total}개${listing.items.length ? ` · ${offset + 1}–${offset + listing.items.length}` : ''}`}</span><button className="button secondary" disabled={busy || listLoading || offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>이전</button><button className="button secondary" disabled={busy || listLoading || !listing.hasMore} onClick={() => setOffset(offset + 50)}>다음</button></footer>
            </>}
            {section === 'storage' && <><div className="school-control-metrics storage">{[['서버 데이터베이스', overview.storage.databaseBytes, '메시지·업무·계정·첨부 포함'], ['업무 첨부파일', overview.storage.taskBytes, `${overview.storage.taskCount}개`], ['채널 첨부파일', overview.storage.channelBytes, `${overview.storage.channelCount}개`]].map(([label, value, help]) => <article key={label}><span>{label}</span><strong>{bytes(Number(value))}</strong><small>{help}</small></article>)}</div><section className="school-control-card"><div className="school-control-card-title"><div><h4>서버 백업</h4><p>서버 데이터베이스 폴더의 admin-backups에 저장합니다. 최근 30개 백업을 표시합니다.</p></div><button className="button primary" disabled={busy || overview.backupRunning || !overview.backupAvailable} onClick={() => void mutate('admin-backup', {}, '학교 데이터를 서버에 백업했습니다.')}>{busy || overview.backupRunning ? '백업 처리 중…' : '지금 백업'}</button></div><p className="school-control-caption">백업에는 계정·대화·공지·업무·첨부파일이 포함됩니다. 서버 인증서와 외부 설정 파일은 별도로 보관하세요. 복원은 서버를 종료한 상태에서 서버 담당자가 진행합니다.</p><ul className="school-control-backups">{overview.backups.map(file => <li key={file.name}><div><b>{timestamp(file.createdAt)}</b><small>{file.name}</small></div><span>{bytes(file.bytes)}</span></li>)}</ul>{!overview.backups.length && <p className="school-control-empty">아직 관리자 화면에서 만든 백업이 없습니다.</p>}</section></>}
          </>}
        </section>
      </div>
    {active && accountsOpen && <StaffManager users={users} currentUserId={currentUser.id} profilesEnabled={school.data?.capabilities?.profiles} onClose={() => { setAccountsOpen(false); if (supportsAdmin) void refresh() }} onChanged={school.refresh} />}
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
      {item.archived && kind === 'channels' && <p className="work-help">보관한 채널은 복원한 후 수정할 수 있습니다.</p>}{error && <p className="work-form-error" role="alert">{error}</p>}<footer className="school-profile-footer">{tab === 'members' && <span className="channel-member-summary" aria-live="polite"><b>선택 {members.length}명</b>{addedCount > 0 && <span>추가 {addedCount}명</span>}{removedCount > 0 && <span>제외 {removedCount}명</span>}</span>}<button type="button" className="button secondary" disabled={busy} onClick={() => guard(onClose)}>닫기</button><button className="button primary" disabled={busy || !dirty || (kind === 'channels' && item.archived)}>{busy ? '저장 중…' : '변경 저장'}</button></footer>
    </form>
    </Modal>{discard && <Modal title="저장하지 않은 변경 사항" subtitle="변경 내용을 버리고 이동할까요?" size="small" onClose={() => setDiscard(null)}><div className="school-admin-discard"><button className="button secondary" autoFocus onClick={() => setDiscard(null)}>계속 수정</button><button className="button primary" onClick={() => { const action = discard; setDiscard(null); action() }}>변경 버리기</button></div></Modal>}</>
}
