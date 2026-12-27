import { fileDrop } from './file-drop'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { SchoolProfile, SchoolUser } from '../../shared/school'
import { schoolUsernameError, schoolUsernameLabel, schoolUsernameMaxLength, schoolUsernamePattern, schoolPasswordMinLength, schoolPasswordMaxLength } from '../../../../school_server/account-policy.mjs'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import './school-profiles.css'
import { ProfilePhotoCropper, loadProfilePhoto, type CropPhoto } from './ProfilePhotoCropper'

const assignmentLabels = { unset: '미설정', homeroom: '담임', assistant: '부담임', none: '비담임' }
export function assignmentLabel(profile?: SchoolProfile): string {
  if (!profile || profile.assignment === 'unset') return '담당 학급 미설정'
  if (profile.assignment === 'none') return '비담임'
  return `${profile.grade}학년 ${profile.classroom}반 ${assignmentLabels[profile.assignment]}`
}
const AvatarContext = createContext<(user: SchoolUser) => Promise<string>>(async () => '')
export function ProfileAvatarScope({ scope, children }: { scope: string; children: ReactNode }): React.JSX.Element {
  const cache = useMemo(() => new Map<string, Promise<string>>(), [scope])
  const read = useCallback((user: SchoolUser): Promise<string> => {
    if (!user.profile?.avatarVersion) return Promise.resolve('')
    const key = `${user.id}:${user.profile.avatarVersion}`
    let pending = cache.get(key)
    if (!pending) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value!)
      pending = window.coolcalendar.school.request<{ dataUrl: string }>('profile-avatar', { userId: user.id })
        .then(result => result.dataUrl.startsWith('data:image/png;base64,') ? result.dataUrl : '')
        .catch(() => { cache.delete(key); return '' })
      cache.set(key, pending)
    }
    return pending
  }, [cache])
  return <AvatarContext.Provider value={read}>{children}</AvatarContext.Provider>
}
export function UserAvatar({ user, large = false }: { user?: SchoolUser; large?: boolean }): React.JSX.Element {
  const read = useContext(AvatarContext), [photo, setPhoto] = useState('')
  useEffect(() => {
    let cancelled = false; setPhoto('')
    if (user?.profile?.avatarVersion) void read(user).then(value => { if (!cancelled) setPhoto(value) })
    return () => { cancelled = true }
  }, [user?.id, user?.profile?.avatarVersion, read])
  return <span className={`work-avatar school-user-avatar${large ? ' large' : ''}`} aria-hidden="true">{photo ? <img src={photo} alt="" onError={() => setPhoto('')} /> : user?.name.slice(0, 1) || 'C'}</span>
}

export function ParticipantProfile({ user, isSelf = false }: { user: SchoolUser; isSelf?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return <><button type="button" className="school-participant-profile" aria-label={`${user.name} 프로필 보기`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
    <UserAvatar user={user} /><span className="school-participant-copy"><b>{user.name}{isSelf && <small>나</small>}</b><span>{user.department || '부서 미설정'}{!user.active && ' · 비활성 계정'}</span></span><span className="school-participant-open" aria-hidden="true">프로필 <span>›</span></span>
  </button>{open && <Modal title={`${user.name}님의 프로필`} size="small" onClose={() => setOpen(false)}>
    <div className="school-profile-detail">
      <div className="school-profile-detail-heading"><UserAvatar user={user} large /><div><h3>{user.name}{isSelf && <small>나</small>}</h3><p>{user.role === 'admin' ? '관리자' : user.role === 'timetable_manager' ? '시간표 관리자' : '교직원'}{!user.active && ' · 비활성 계정'}</p></div></div>
      <dl>{[
        ['부서', user.department || '미설정'], ['내선번호', user.profile?.extension || '미설정'],
        ['담당 학급', assignmentLabel(user.profile)], ['담당 업무·직책', user.profile?.jobTitle || '미설정']
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="school-profile-footer"><button type="button" className="button secondary" onClick={() => setOpen(false)}>닫기</button></div>
    </div>
  </Modal>}</>
}

interface ProfileDraft {
  name: string; department: string; extension: string; assignment: SchoolProfile['assignment']; grade: string; classroom: string; jobTitle: string; version: number; avatar?: string | null
}
function draftFor(user?: SchoolUser): ProfileDraft {
  return { name: user?.name || '', department: user?.department || '', extension: user?.profile?.extension || '', assignment: user?.profile?.assignment || 'unset',
    grade: String(user?.profile?.grade || ''), classroom: String(user?.profile?.classroom || ''), jobTitle: user?.profile?.jobTitle || '', version: user?.profile?.version || 0 }
}
function payload(draft: ProfileDraft): Record<string, unknown> {
  return { name: draft.name, department: draft.department, profile: { extension: draft.extension, assignment: draft.assignment,
    grade: draft.grade ? Number(draft.grade) : null, classroom: draft.classroom ? Number(draft.classroom) : null,
    jobTitle: draft.jobTitle, version: draft.version, ...(draft.avatar !== undefined ? { avatar: draft.avatar } : {}) } }
}
function ProfileFields({ draft, onChange, user, onError, onPhotoBusy }: { draft: ProfileDraft; onChange: (value: ProfileDraft) => void; user?: SchoolUser; onError: (value: string) => void; onPhotoBusy: (value: boolean) => void }): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [cropPhoto, setCropPhoto] = useState<CropPhoto | null>(null), [sourcePhoto, setSourcePhoto] = useState<CropPhoto | null>(null)
  const draftRef = useRef(draft); draftRef.current = draft
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const assigned = draft.assignment === 'homeroom' || draft.assignment === 'assistant'
  async function choose(file?: File): Promise<void> {
    if (!file) return
    onPhotoBusy(true); onError('')
    try { const photo = await loadProfilePhoto(file); if (alive.current) setCropPhoto(photo) }
    catch (error) { if (alive.current) { onError(schoolError(error)); onPhotoBusy(false) } }
    finally { if (input.current) input.current.value = '' }
  }
  return <>
    {cropPhoto && <ProfilePhotoCropper photo={cropPhoto} onCancel={() => { setCropPhoto(null); onPhotoBusy(false) }} onApply={(avatar, photo) => { onChange({ ...draftRef.current, avatar }); setSourcePhoto(photo); setCropPhoto(null); onPhotoBusy(false) }} />}
    <div {...fileDrop(files => {
      if (files.length === 1) return choose(files[0])
      else onError('프로필 사진은 한 장씩 선택해 주세요.')
    }, Boolean(cropPhoto))} className="school-photo-editor">
      {draft.avatar !== undefined ? <span className="work-avatar school-user-avatar large">{draft.avatar ? <img src={draft.avatar} alt="선택한 프로필 사진" /> : draft.name.slice(0, 1) || 'C'}</span> : <UserAvatar user={user} large />}
      <div><b>프로필 사진</b><p>학교 안에서 함께 쓰는 사진입니다.</p><div className="school-photo-actions"><button type="button" className="button secondary" onClick={() => input.current?.click()}>사진 선택</button>{sourcePhoto && draft.avatar && <button type="button" className="button secondary" onClick={() => { setCropPhoto(sourcePhoto); onPhotoBusy(true) }}>범위 다시 조정</button>}<button type="button" className="button ghost" disabled={draft.avatar === null || (!draft.avatar && !user?.profile?.avatarVersion)} onClick={() => { onChange({ ...draft, avatar: null }); setSourcePhoto(null) }}>사진 삭제</button></div><small>JPG·PNG·WebP, 최대 5MB · 선택 후 크기와 위치를 조정합니다.</small></div>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="프로필 사진 파일" onChange={event => void choose(event.target.files?.[0])} />
    </div>
    <div className="school-profile-grid"><label>이름<input required maxLength={60} value={draft.name} onChange={event => onChange({ ...draft, name: event.target.value })} /></label><label>부서<input maxLength={60} placeholder="예: 교무기획부" value={draft.department} onChange={event => onChange({ ...draft, department: event.target.value })} /></label>
      <label>내선번호<input type="tel" maxLength={20} placeholder="예: 203" value={draft.extension} onChange={event => onChange({ ...draft, extension: event.target.value })} /></label><label>담당 업무·직책<input maxLength={80} placeholder="예: 교육정보부 / 평가 업무" value={draft.jobTitle} onChange={event => onChange({ ...draft, jobTitle: event.target.value })} /></label></div>
    <fieldset className="school-assignment"><legend>담당 학급</legend><label>담임 구분<select value={draft.assignment} onChange={event => onChange({ ...draft, assignment: event.target.value as SchoolProfile['assignment'], grade: '', classroom: '' })}>{Object.entries(assignmentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{assigned && <div className="school-profile-grid"><label>학년<input required type="number" min={1} max={6} value={draft.grade} onChange={event => onChange({ ...draft, grade: event.target.value })} /></label><label>반<input required type="number" min={1} max={99} value={draft.classroom} onChange={event => onChange({ ...draft, classroom: event.target.value })} /></label></div>}</fieldset>
  </>
}

export function ProfileEditor({ user, onClose, onChanged }: { user: SchoolUser; onClose: () => void; onChanged: () => Promise<void> }): React.JSX.Element {
  const [draft, setDraft] = useState(() => draftFor(user)), [error, setError] = useState(''), [busy, setBusy] = useState(false), [photoBusy, setPhotoBusy] = useState(false)
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault(); if (busy || photoBusy) return
    setBusy(true); setError('')
    try { await window.coolcalendar.school.request('update-profile', payload(draft)); await onChanged(); onClose() }
    catch (reason) { setError(schoolError(reason)) } finally { setBusy(false) }
  }
  return <Modal title="내 프로필" subtitle="동료에게 표시되는 사진과 연락처, 담당 학급을 설정하세요." onClose={() => { if (!busy && !photoBusy) onClose() }}>
    <form className="work-form school-profile-form modal-form" onSubmit={event => void submit(event)}>
      <div className="modal-form-body">
        <fieldset disabled={busy || photoBusy} className="school-profile-fields">
          <ProfileFields draft={draft} onChange={setDraft} user={user} onError={setError} onPhotoBusy={setPhotoBusy} />
        </fieldset>
        {user.role!=='admin' && (draft.department.trim()!==user.department || (Number(draft.grade)||null)!==(user.profile?.grade ?? null)) &&
          <p className="work-help">소속을 바꾸면 해당 캘린더가 목록에서 사라지고 관리자가 부서와 학년을 확인한 뒤 새 캘린더가 표시됩니다.</p>}
        <p className="work-help">아이디: {user.username} · 계정 권한은 관리자가 변경합니다.</p>
      </div>
      {error && <p className="work-form-error" role="alert">{error}</p>}
      <footer className="school-profile-footer">
        <button type="button" className="button secondary" disabled={busy || photoBusy} onClick={onClose}>취소</button>
        <button className="button primary" disabled={busy || photoBusy}>{photoBusy ? '사진 준비 중…' : busy ? '저장 중…' : '프로필 저장'}</button>
      </footer>
    </form>
  </Modal>
}

type StaffFilter = 'all' | 'active' | 'inactive' | 'admin'

export function StaffManager({ users, currentUserId, initialUserId, profilesEnabled, onClose, onChanged }: { users: SchoolUser[]; initialUserId?: string; currentUserId: string; profilesEnabled?: boolean; onClose: () => void; onChanged: () => Promise<void> }): React.JSX.Element {
  const [editing, setEditing] = useState<SchoolUser | null>(null), [opened, setOpened] = useState(false)
  const [draft, setDraft] = useState(() => draftFor())
  const [username, setUsername] = useState(''), [password, setPassword] = useState(''), [showPassword, setShowPassword] = useState(false)
  const [role, setRole] = useState<'admin' | 'member' | 'timetable_manager'>('member'), [active, setActive] = useState(true)
  const [busy, setBusy] = useState(false), [photoBusy, setPhotoBusy] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [query, setQuery] = useState(''), [filter, setFilter] = useState<StaffFilter>('all'), [department, setDepartment] = useState('')
  const [baseline, setBaseline] = useState(''), [discardAction, setDiscardAction] = useState<(() => void) | null>(null)
  const [awaitingRefresh, setAwaitingRefresh] = useState(false)
  const saving = useRef(false), savedAccount = useRef<{ id: string; previous: SchoolUser[] } | null>(null)
  const editorScroll = useRef<HTMLDivElement>(null), profileSection = useRef<HTMLElement>(null), accountSection = useRef<HTMLElement>(null)
  const values = JSON.stringify({ draft, username, password, role, active })
  const dirty = opened && values !== baseline
  const pending = !!editing?.calendarPending
  const locked = busy || photoBusy || awaitingRefresh

  function load(user: SchoolUser | null): void {
    const next = draftFor(user || undefined)
    setEditing(user); setOpened(true); setDraft(next); setUsername(user?.username || '')
    setPassword(''); setShowPassword(false); setRole(user?.role || 'member'); setActive(user?.active ?? true)
    setBaseline(JSON.stringify({ draft: next, username: user?.username || '', password: '', role: user?.role || 'member', active: user?.active ?? true }))
    setError(''); editorScroll.current?.scrollTo(0, 0)
  }
  function guard(action: () => void): void {
    if (busy || photoBusy) return
    if (dirty) setDiscardAction(() => action)
    else action()
  }
  function select(user: SchoolUser | null): void {
    if (opened && editing?.id === user?.id) return
    guard(() => { setNotice(''); load(user) })
  }
  useEffect(() => {
    const person = users.find(user => user.id === initialUserId && user.id !== currentUserId)
    if (person) load(person)
  }, [initialUserId])
  // Use the refreshed server profile/version after saving, never a guessed version.
  useEffect(() => {
    const saved = savedAccount.current
    if (busy || !saved || users === saved.previous) return
    const refreshed = users.find(person => person.id === saved.id)
    if (!refreshed) return
    savedAccount.current = null; setAwaitingRefresh(false); load(refreshed)
  }, [users, busy])

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving.current || locked || (!dirty && !pending)) return
    const usernameError = editing ? '' : schoolUsernameError(username)
    if (usernameError) { setError(usernameError); return }
    saving.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const result = await window.coolcalendar.school.request<{ id?: string }>(editing ? 'update-user' : 'create-user', {
        userId: editing?.id, username, password: password || undefined,
        ...(profilesEnabled ? payload(draft) : { name: draft.name, department: draft.department }), role, ...(editing ? { active } : {})
      })
      const id = editing?.id || result.id
      setPassword(''); setShowPassword(false)
      setBaseline(JSON.stringify({ draft, username, password: '', role, active }))
      if (id) { savedAccount.current = { id, previous: users }; setAwaitingRefresh(true) }
      setNotice(editing ? `${draft.name}님의 변경 사항을 저장했습니다.` : `${draft.name}님의 계정을 등록했습니다. 임시 비밀번호를 전달해 주세요.`)
      try { await onChanged() }
      catch { setError('저장은 완료했지만 목록을 갱신하지 못했습니다. 목록 새로고침을 눌러 주세요.') }
    } catch (reason) { setError(schoolError(reason)) }
    finally { saving.current = false; setBusy(false) }
  }
  async function workbook(action: 'import-accounts' | 'account-template'): Promise<void> {
    if (saving.current || locked) return
    saving.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const result = await window.coolcalendar.school.request<{count?: number} | null>(action)
      if (result?.count) { setNotice(result.count + '명의 교직원 계정을 등록했습니다.'); await onChanged() }
      else if (result) setNotice('계정 등록 양식을 저장했습니다.')
    } catch (reason) { setError(schoolError(reason)) }
    finally { saving.current = false; setBusy(false) }
  }
  async function refreshSaved(): Promise<void> {
    if (saving.current) return
    saving.current = true; setBusy(true); setError('')
    try { await onChanged() } catch (reason) { setError(schoolError(reason)) }
    finally { saving.current = false; setBusy(false) }
  }
  const filters: Array<{ id: StaffFilter; label: string; count: number }> = [
    { id: 'all', label: '전체 계정', count: users.length },
    { id: 'active', label: '사용 중', count: users.filter(person => person.active).length },
    { id: 'inactive', label: '사용 중지', count: users.filter(person => !person.active).length },
    { id: 'admin', label: '관리자', count: users.filter(person => person.role === 'admin').length }
  ]
  const departments = [...new Set(users.map(person => person.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'))
  const visible = users.filter(person => {
    const matchesStatus = filter === 'all' || (filter === 'active' && person.active) || (filter === 'inactive' && !person.active) || (filter === 'admin' && person.role === 'admin')
    return matchesStatus && (!department || person.department === department) &&
      `${person.name} ${person.username} ${person.department} ${person.profile?.extension || ''} ${person.profile?.jobTitle || ''} ${assignmentLabel(person.profile)}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  }).sort((a, b) => a.name.localeCompare(b.name, 'ko'))

  return <>
    <Modal title="교직원 계정 관리" subtitle="교직원 계정과 프로필, 로그인 권한을 한곳에서 관리하세요." size="large" onClose={() => guard(onClose)}>
      <div className="school-admin-workspace">
        <div className="school-admin-overview" aria-label="계정 상태 필터">
          {filters.map(item => <button type="button" key={item.id} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}><span>{item.label}</span><b>{item.count}<small>명</small></b></button>)}
        </div>
        <div className="school-admin-layout">
          <aside className="school-admin-directory" aria-label="교직원 계정 목록">
            <div className="school-admin-search">
              <div className="school-admin-list-title"><h3>교직원 계정</h3><button type="button" className="button primary" disabled={locked} onClick={() => select(null)}>＋ 계정 등록</button></div>
              <div className="school-control-row-actions"><button type="button" className="button secondary small" disabled={locked} onClick={() => void workbook('account-template')}>엑셀 양식 받기</button><button type="button" className="button secondary small" disabled={locked} onClick={() => void workbook('import-accounts')}>엑셀 일괄 등록</button></div>
              {!opened && (error || notice) && <p role={error ? 'alert' : 'status'} className={error ? 'work-form-error' : 'school-admin-success'}>{error || notice}</p>}
              <input type="search" aria-label="등록된 교직원 검색" placeholder="이름·아이디·부서·내선 검색" value={query} onChange={event => setQuery(event.target.value)} />
              <select aria-label="부서 필터" value={department} onChange={event => setDepartment(event.target.value)}><option value="">전체 부서</option>{departments.map(value => <option key={value} value={value}>{value}</option>)}</select>
              <div className="school-admin-result-count"><span aria-live="polite">{visible.length}명 표시</span>{(query || department || filter !== 'all') && <button type="button" onClick={() => { setQuery(''); setDepartment(''); setFilter('all') }}>필터 초기화</button>}</div>
            </div>
            <div className="school-admin-people">
              {visible.map(person => <button type="button" key={person.id} disabled={locked || person.id === currentUserId} aria-pressed={opened && editing?.id === person.id} title={person.id === currentUserId ? '본인 정보는 내 프로필에서 수정할 수 있습니다.' : undefined} onClick={() => select(person)}>
                <UserAvatar user={person} /><span className="school-admin-person-copy"><b>{person.name}{person.id === currentUserId && <small>나</small>}</b><span>{person.department || '부서 미설정'} · {person.username}</span><span className="school-admin-badges">{person.calendarPending && <em>소속 확인 필요</em>}{person.role !== 'member' && <em>{person.role === 'admin' ? '관리자' : '시간표 관리자'}</em>}<em className={person.active ? 'is-active' : 'is-inactive'}>{person.active ? '사용 중' : '사용 중지'}</em></span></span><span className="school-admin-chevron" aria-hidden="true">›</span>
              </button>)}
              {!visible.length && <div className="school-admin-no-results"><b>일치하는 계정이 없습니다.</b><p>검색어나 부서·상태 필터를 바꿔 보세요.</p></div>}
            </div>
            <p className="school-admin-self-help">본인 정보는 계정 메뉴의 ‘내 프로필’에서 수정하세요.</p>
          </aside>
          {opened ? <form className="work-form school-admin-editor" onSubmit={event => void submit(event)}>
            <div className="school-admin-editor-heading"><div><span>{editing ? '계정 상세' : '교직원 초대 준비'}</span><h3>{editing ? editing.name : '새 계정 등록'}</h3></div><div className="school-admin-editor-tools"><span className="school-admin-edit-state">{awaitingRefresh ? '목록 갱신 대기' : dirty ? '저장하지 않은 변경' : '변경 사항 없음'}</span><nav aria-label="계정 설정 바로가기"><button type="button" onClick={() => profileSection.current?.scrollIntoView({ block: 'start', behavior: 'instant' })}>프로필</button><button type="button" onClick={() => accountSection.current?.scrollIntoView({ block: 'start', behavior: 'instant' })}>로그인·권한 ↓</button></nav></div></div>
            <div className="school-admin-editor-scroll" ref={editorScroll}>
              <fieldset disabled={locked} className="school-profile-fields">
                <section className="school-admin-section" ref={profileSection}><header><h4>프로필 정보</h4><p>{pending?'저장하면 아래 부서와 학년의 캘린더 접근 권한이 반영됩니다. 소속을 확인해 주세요.':'동료에게 표시되는 이름과 연락처를 설정합니다.'}</p></header>
                  {profilesEnabled ? <ProfileFields key={editing?.id || 'new'} draft={draft} onChange={setDraft} user={editing || undefined} onError={setError} onPhotoBusy={setPhotoBusy} /> : <div className="school-profile-grid"><label>이름<input required maxLength={60} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label><label>부서<input maxLength={60} value={draft.department} onChange={event => setDraft({ ...draft, department: event.target.value })} /></label></div>}
                </section>
                <section className="school-admin-section" ref={accountSection}><header><h4>로그인·권한</h4><p>{editing ? '아이디는 변경할 수 없습니다. 비밀번호는 초기화할 때만 입력하세요.' : '새 계정은 첫 로그인 시 비밀번호를 변경해야 합니다.'}</p></header>
                  <div className="school-profile-grid"><label>아이디<input required disabled={Boolean(editing)} autoComplete="off" pattern={schoolUsernamePattern} maxLength={schoolUsernameMaxLength} placeholder={schoolUsernameLabel} value={username} onChange={event => setUsername(event.target.value)} /></label><label>계정 권한<select value={role} onChange={event => setRole(event.target.value as 'admin' | 'member' | 'timetable_manager')}><option value="member">교직원</option><option value="timetable_manager">시간표 관리자</option><option value="admin">관리자</option></select></label></div>
                  <p className="work-help">{role === 'timetable_manager' ? '시간표 등록, 결보강 배정, 수업 교환을 관리합니다.' : role === 'admin' ? '관리자: 계정 등록, 사용 중지, 비밀번호 초기화와 권한 변경이 가능합니다.' : '교직원: 대화와 업무 기능을 사용하며, 다른 사람의 계정을 관리할 수 없습니다.'}</p>
                  <label className="school-admin-password-label">{editing ? '새 임시 비밀번호' : '임시 비밀번호'}<span className="school-admin-password"><input aria-label={editing ? '새 임시 비밀번호' : '임시 비밀번호'} type={showPassword ? 'text' : 'password'} autoComplete="new-password" required={!editing} minLength={schoolPasswordMinLength} maxLength={schoolPasswordMaxLength} placeholder={`${editing ? '변경할 때만 ' : ''}${schoolPasswordMinLength}자 이상 입력`} value={password} onChange={event => setPassword(event.target.value)} /><button type="button" aria-label={showPassword ? '비밀번호 숨기기' : '비밀번호 보기'} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? '숨기기' : '보기'}</button></span></label>
                  {editing && <label className="school-admin-account-status"><span><b>계정 사용 허용</b><small>{active ? '이 계정으로 학교 업무에 로그인할 수 있습니다.' : '저장하면 로그인이 차단되고 기존 접속이 종료됩니다.'}</small></span><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} /></label>}
                  {editing && (password || role !== editing.role) && <p className="school-admin-impact">비밀번호 또는 권한을 변경하면 기존 접속이 종료됩니다.{password && ' 전달한 임시 비밀번호는 다음 로그인 시 변경해야 합니다.'}</p>}
                </section>
              </fieldset>
            </div>
            <footer className="school-admin-save-bar">
              <div aria-live="polite">{error ? <p className="work-form-error" role="alert">{error}</p> : notice && !dirty ? <p className="school-admin-success" role="status">{notice}</p> : <p>{photoBusy ? '사진을 준비하고 있습니다.' : dirty ? '변경 사항을 확인한 뒤 저장해 주세요.' : '수정한 내용은 저장 후 적용됩니다.'}</p>}</div>
              <div className="school-admin-save-actions">{awaitingRefresh ? <button type="button" className="button secondary" disabled={busy} onClick={() => void refreshSaved()}>목록 새로고침</button> : <button type="button" className="button secondary" disabled={locked || !dirty} onClick={() => guard(() => { load(editing); setNotice('') })}>변경 취소</button>}<button type="submit" className="button primary" disabled={locked || (!dirty && !pending)}>{busy ? '저장 중…' : pending ? '소속 확인 및 저장' : editing ? '변경 저장' : '계정 등록'}</button></div>
            </footer>
          </form> : <div className="school-admin-welcome"><span aria-hidden="true">◎</span><h3>관리할 교직원을 선택하세요</h3><p>왼쪽에서 계정을 선택하면 프로필과<br />로그인·권한을 수정할 수 있습니다.</p><button type="button" className="button primary" onClick={() => select(null)}>＋ 새 계정 등록</button><small>현재 로그인한 본인 계정의 권한은 변경할 수 없습니다.</small></div>}
        </div>
      </div>
    </Modal>
    {discardAction && <Modal title="수정 중인 내용이 있습니다" subtitle="저장하지 않고 이동하면 변경 내용이 사라집니다." size="small" onClose={() => setDiscardAction(null)}><div className="school-admin-discard"><button type="button" className="button secondary" autoFocus onClick={() => setDiscardAction(null)}>계속 수정</button><button type="button" className="button primary" onClick={() => { const action = discardAction; setDiscardAction(null); action() }}>변경 버리기</button></div></Modal>}
  </>
}
