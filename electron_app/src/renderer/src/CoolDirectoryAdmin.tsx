import { useEffect, useMemo, useState } from 'react'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import { compareDirectory, departmentOptions, importDirectory, legacyAssignments, rosterPayload, withOrganization, type CoolRoster, type CoolRow, type RosterUser } from './cool-roster'
import type { OrganizationRoster } from '../../shared/school'
import { schoolUsernameError, schoolPasswordMinLength, schoolPasswordMaxLength } from '../../../../school_server/account-policy.mjs'
import { WorkIcon } from './work-icons'
import './cool-directory.css'

export interface DirectoryConnection { connected: boolean; accountId?: string; onConnect: () => void }
type Props = {
  active: boolean; messenger?: DirectoryConnection; onDirty: (value: boolean) => void
  onBusy: (value: boolean) => void; onSaved: () => Promise<void>
}
const userLabel = (u: RosterUser) => [u.name, u.username, u.department, !u.active && '사용 중지'].filter(Boolean).join(' · ')
const filters = ['전체', '연결 추천', '확인 필요', '미연결', '연결', '연동 제외', '변경 사항']
const needsReview = ['미연결', '동명이인', '재확인', '사용 중지', '명단에서 빠짐']
const readOrganization = () => window.coolcalendar.school.request<OrganizationRoster>('admin-organization')
async function readSaved() {
  const data = await window.coolcalendar.school.request<CoolRoster>('admin-cool-directory')
  return data.supportsSecondaryImport ? data : withOrganization(data, await readOrganization())
}
const pageSize = 30

export function CoolDirectoryAdmin({active, messenger, onDirty, onBusy, onSaved}: Props): React.JSX.Element {
  const [saved, setSaved] = useState<CoolRoster | null>(null), [draft, setDraft] = useState<CoolRoster | null>(null)
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [filter, setFilter] = useState('전체'), [group, setGroup] = useState(''), [query, setQuery] = useState(''), [page, setPage] = useState(0)
  const [review, setReview] = useState(false), [createKey, setCreateKey] = useState<number | null>(null)
  const [section, setSection] = useState('교직원')
  const dirty = draft !== saved
  useEffect(() => { onDirty(dirty); return () => onDirty(false) }, [dirty, onDirty])
  useEffect(() => { onBusy(Boolean(busy)); return () => onBusy(false) }, [busy, onBusy])
  useEffect(() => {
    let cancelled = false
    void readSaved().then(result => { if (!cancelled) { setSaved(result); setDraft(result) } })
      .catch(reason => { if (!cancelled) setError(schoolError(reason)) })
    return () => { cancelled = true }
  }, [])
  const comparison = useMemo(() => saved && draft ? compareDirectory(saved, draft) : null, [saved, draft])
  if (!saved || !draft || !comparison) return <p className={error ? 'school-control-error' : 'school-control-caption'}>{error || '저장된 연결 정보를 확인하고 있습니다.'}</p>
  const { rows, taken, byId } = comparison
  const options = departmentOptions(draft)
  const eligible = options.filter(g => !g.reason)
  const blocked = new Set(options.filter(g => g.reason).map(g => g.key))
  const selected = new Set(draft.departmentGroups)
  const departmentNames = [...new Set(eligible.filter(g => selected.has(g.key)).map(g => g.name))]
  const moves = rows.filter(r => r.c.departmentKey !== undefined).length
  const secondaryChanges = rows.filter(r => r.secondaryChanged).length
  const legacy = !draft.supportsSecondaryImport && selected.size > 0
  const users = [...draft.users].sort((a,b) => a.name.localeCompare(b.name, 'ko') || a.username.localeCompare(b.username))
  const free = users.filter(u => u.active && !taken.has(u.id))
  const pending = rows.filter(r => r.c.review)
  const linked = rows.filter(({status}) => status === '연결' || status === '신규 등록').length
  const changed = rows.filter(r => r.changed)
  const attention = rows.filter(r => needsReview.includes(r.status))
  const needle = query.trim().toLowerCase()
  const visible = rows.filter(({c, groups, status, current, candidate, changed}) =>
    (!group || (group === 'none' ? !groups.length : groups.some(g => String(g.key) === group))) &&
    (filter === '전체' || (filter === '확인 필요' ? needsReview.includes(status) : filter === '변경 사항' ? changed : status === filter || (filter === '연결' && status === '신규 등록'))) &&
    [c.name, c.displayName, c.key, current && userLabel(current), candidate && userLabel(candidate), ...groups.map(g => g.name)].join(' ').toLowerCase().includes(needle))
  const suggestions = visible.filter(r => r.candidate)
  const currentPage = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1))
  const reset = () => { setSection('교직원'); setGroup(''); setQuery(''); setPage(0); setFilter('전체') }
  function update(key: number, patch: Partial<CoolRow>): void {
    setDraft(prev => prev && ({...prev, contacts: prev.contacts.map(c => c.key === key ? {...c, ...patch} : c)}))
    setNotice('')
  }
  function suggest(): void {
    const matches = new Map(suggestions.map(r => [r.c.key, r.candidate!.id]))
    setDraft(prev => prev && ({ ...prev, contacts: prev.contacts.map(c => matches.has(c.key) ? { ...c, userId: matches.get(c.key)! } : c) }))
    setNotice(matches.size + '명의 연결을 선택했습니다. 저장 전 확인해 주세요.')
  }
  async function exportRoster(): Promise<void> {
    if (!saved || dirty || busy) return
    setBusy('내보내는 중…'); setNotice(''); setError('')
    try {
      const result = await window.coolcalendar.school.request<{ saved:boolean }>('export-cool-directory', { revision:saved.revision, usersVersion:saved.usersVersion })
      if (result.saved) setNotice('저장된 명단과 그룹 구성을 엑셀 파일로 내보냈습니다.')
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy('') }
  }
  async function load(): Promise<void> {
    if (!saved || busy || dirty) return
    setBusy('불러오는 중…'); setError(''); setNotice('')
    try {
      const incoming = await window.coolcalendar.readSchoolDirectory()
      const latest = await readSaved()
      const merged = importDirectory(latest, incoming)
      setSaved(latest); setDraft(merged); reset()
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy('') }
  }
  async function save(): Promise<void> {
    if (!draft || busy || pending.length) return
    setReview(false); setBusy('저장 중…'); setError(''); setNotice('')
    try {
      if (legacy && !(await readOrganization()).supportsSecondary) throw new Error('겸임 부서 등록을 지원하는 학교 서버로 업데이트해 주세요.')
      let result = await window.coolcalendar.school.request<CoolRoster>('save-cool-directory', rosterPayload({...draft, contacts: rows.map(r => r.c)}))
      if (legacy) {
        try {
          const org = await readOrganization()
          const changes = legacyAssignments(org,result,draft)
          const updated = await window.coolcalendar.school.request<OrganizationRoster>('save-organization',changes)
          result = withOrganization(result,updated)
        } catch (reason) {
          setSaved(result); setDraft(result); reset()
          setError('계정 연결과 주 소속은 저장됐지만 겸임 저장을 확인하지 못했습니다. 다시 가져와 주세요. ' + schoolError(reason))
          await onSaved()
          return
        }
      }
      setSaved(result); setDraft(result); reset()
      setNotice('조직도와 연결 정보를 저장했습니다. 연결 ' + linked + '명 · 신규 계정 ' + draft.contacts.filter(c => c.account).length + '명')
      try { await onSaved() } catch { setError('저장은 완료했습니다. 학교 명단을 새로고침해 주세요.') }
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy('') }
  }
  const newPerson = rows.find(r => r.c.key === createKey)
  return <div className="cool-roster">
    <section className="cool-roster-source school-control-card">
      <span className="cool-source-icon"><WorkIcon name={dirty ? 'check' : 'link'}/></span>
      <div className="cool-grow"><h4>{dirty ? '저장 전 미리보기' : saved.updatedAt ? '저장된 조직도' : messenger?.connected ? '쿨메신저 연결됨' : '쿨메신저 로그인이 필요합니다'}</h4>
        <small>{dirty ? '그룹 ' + draft.groups.filter(g => g.published).length + '개 학교 공개 · 부서 ' + departmentNames.length + '개 반영 · 주 소속 변경 ' + moves + '명 · 겸임 변경 ' + secondaryChanges + '명' :
          saved.updatedAt ? saved.source + ' · 마지막 저장 ' + new Date(saved.updatedAt).toLocaleString('ko-KR') :
          '부서와 교직원을 한 번에 가져오고, 이름이 양쪽에서 유일한 계정을 자동 연결합니다.'}</small>
        {!dirty && messenger?.connected && <small style={{display:'block'}}>전체 가져오기 후 저장하면 이전에 숨긴 그룹도 학교 조직도에 표시됩니다.</small>}
      </div>
      {dirty ? <button className="button secondary" disabled={!!busy} onClick={() => setReview(true)}>변경 내역</button> : messenger && !messenger.connected ?
        <button className="button primary" disabled={!!busy} onClick={messenger.onConnect}>쿨메신저 로그인</button> :
        <button className="button primary" disabled={!!busy} onClick={() => void load()}><WorkIcon name="download" size={16}/>{busy || '조직도 전체 가져오기'}</button>}
    </section>
    {error && <p role="alert" className="school-control-error">{error}</p>}
    {notice && <p role="status" className="school-control-success">{notice}</p>}
    {!!draft.contacts.length && <>
      <div className="cool-roster-stat">
        {([['교직원', rows.length], ['연결', linked], ['확인 필요', attention.length], ['부서·그룹', options.length], ['남은 학교 계정', free.length]] as const).map(([title, count]) =>
          <button key={title} aria-pressed={section === title} onClick={() => {
            reset(); setSection(title)
            if (title === '확인 필요' || title === '연결') setFilter(title)
          }}>{title}<b>{count}</b></button>)}
      </div>
      {pending.length > 0 && <p className="school-control-error">저장하려면 ‘확인 필요’에서 이름이 바뀌었거나 다시 나타난 {pending.length}명의 연결을 확인하세요.</p>}
      {legacy && <p className="school-control-caption">현재 서버에서는 기존 겸임을 유지하고 새 겸임을 추가합니다.</p>}
      {!!blocked.size && <p className="school-control-caption">부서 등록에서 제외된 그룹 {blocked.size}개가 있습니다. 부서·그룹에서 사유를 확인하세요.</p>}
      {section === '부서·그룹' ? <div className="cool-departments">
        <p>전체 가져오기 때마다 모든 그룹이 공개로 설정됩니다. 연결된 활성 교직원은 소속된 그룹마다 표시됩니다. 여러 부서에 속하면 주 소속 외의 부서도 겸임으로 등록하고 해당 캘린더에 반영합니다.</p>
        <div className="cool-roster-tools">
          <input type="search" aria-label="그룹 검색" placeholder="그룹 이름 검색" value={query} onChange={e => setQuery(e.target.value)}/>
          <button className="button secondary" disabled={!!busy || !eligible.length} onClick={() => setDraft({...draft, departmentGroups:selected.size === eligible.length ? [] : eligible.map(g => g.key)})}>{selected.size === eligible.length ? '부서 전체 해제' : '부서 전체 선택'}</button>
          <button className="button secondary" disabled={!!busy || !options.length} onClick={() => {
            const published = !draft.groups.every(g => g.published)
            setDraft({...draft, groups:draft.groups.map(g => ({...g,published}))})
          }}>{draft.groups.every(g => g.published) ? '전체 비공개' : '그룹 전체 공개'}</button>
        </div>
        <div className="school-control-table-wrap"><table className="school-control-table"><thead><tr><th>쿨메신저 그룹</th><th>구성원</th><th>부서 반영</th><th>그룹 공개</th></tr></thead>
        <tbody>{options.filter(g => g.name.toLowerCase().includes(needle)).map(g => <tr key={g.key}>
          <td>{g.name}</td><td>{g.memberKeys.length}명</td>
          <td>{g.reason || <input type="checkbox" aria-label={g.name + ' 부서 반영'} checked={selected.has(g.key)} disabled={!!busy} onChange={e => {
            const next = new Set(selected)
            if (e.target.checked) next.add(g.key)
            else next.delete(g.key)
            setDraft({...draft, departmentGroups:[...next]})
          }}/>}</td>
          <td><input type="checkbox" aria-label={g.name + ' 그룹 공개'} checked={!!g.published} disabled={!!busy} onChange={e => {
            setDraft({...draft, groups:draft.groups.map(item => item.key === g.key ? {...item,published:e.target.checked} : item)})
          }}/></td>
        </tr>)}</tbody></table></div>
      </div> : section === '남은 학교 계정' ? <div className="cool-free">
        <p>쿨메신저 명단에 연결되지 않은 교무.zip 계정입니다.</p>
        {!free.length && <div>모든 활성 계정이 연결되었습니다.</div>}
        {free.map(u => <div key={u.id}>{userLabel(u)}</div>)}
      </div> : <>
      <div className="cool-roster-tools">
        <input type="search" placeholder="이름·아이디·소속 검색" aria-label="명단 검색" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }}/>
        <select aria-label="쿨메신저 그룹" value={group} onChange={e => { setGroup(e.target.value); setPage(0) }}>
          <option value="">전체 그룹</option>{draft.groups.map(g => <option key={g.key} value={g.key}>{g.name} ({g.memberKeys.length})</option>)}<option value="none">소속 없음</option>
        </select>
        <select aria-label="연결 상태" value={filter} onChange={e => { setSection(['연결','확인 필요'].includes(e.target.value) ? e.target.value : '교직원'); setFilter(e.target.value); setPage(0) }}>{filters.map(f => <option key={f}>{f}</option>)}</select>
        {!!suggestions.length && <button className="button secondary" disabled={!!busy} onClick={suggest}>추천 {suggestions.length}명 일괄 선택</button>}
      </div>
      <div className="school-control-table-wrap"><table className="school-control-table"><thead><tr><th>쿨메신저 · 소속</th><th>매칭 상태</th><th>교무.zip 계정</th><th>주 소속 · 겸임</th></tr></thead>
      <tbody>{visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(({c, current, prev, groups, previousGroups, status, change, candidate, secondary}) =>
        <tr key={c.key} data-member-key={c.key}>
          <td><b title={'#' + c.key}>{c.name}</b>{c.displayName && c.displayName !== c.name && <small>{c.displayName}</small>}
            <small>{groups.map(g => g.name).join(' · ') || '—'}</small>
            {change && change !== '새 구성원' && <small className="cool-change">{change}{change === '이름 변경' ? ' · 이전 ' + prev?.name : change === '소속 변경' ? ' · 이전 ' + previousGroups.map(g => g.name).join(', ') : ''}</small>}
          </td>
          <td><span className={'school-control-status ' + (needsReview.includes(status) ? 'warning' : status === '연결' ? '' : 'muted')}>{status === '연결' && prev?.userId !== c.userId ? '연결 예정' : status}</span>
            {candidate && <button className="cool-text-btn" disabled={!!busy} onClick={() => update(c.key, {userId:candidate.id})}>{candidate.username} 선택</button>}
            {c.review && <button className="cool-text-btn" disabled={!!busy} onClick={() => update(c.key,{review:false})}>현재 선택 확인</button>}
          </td>
          <td><select aria-label={c.name + ' 계정 연결 ' + c.key} disabled={!!busy} value={c.account ? 'new' : c.excluded ? 'skip' : c.userId || ''}
            onChange={e => {
              const value = e.target.value
              if (value === 'new') { setCreateKey(c.key); return }
              update(c.key, { userId: value && value !== 'skip' ? value : null, excluded: value === 'skip', review:false, account:undefined, departmentKey:undefined, keepDepartment:false })
            }}>
            <option value="">연결 안 함</option><option value="skip">연동 제외</option>
            {!c.missing && <option value="new">{c.account ? '신규 · ' + c.account.username : '＋ 신규 계정 등록'}</option>}
            {users.filter(u => u.id === c.userId || (!c.missing && u.active && !taken.has(u.id))).map(u => <option key={u.id} value={u.id}>{userLabel(u)}</option>)}
          </select>
          {c.account && <button className="cool-text-btn" disabled={!!busy} onClick={() => setCreateKey(c.key)}>등록 정보 수정</button>}
          {prev?.userId && prev.userId !== c.userId && <small>이전 연결 · {byId.get(prev.userId)?.username}</small>}</td>
          <td>{!c.missing && (current?.active || c.account) && groups.length ? <select aria-label={c.name + ' 부서 반영 ' + c.key} value={c.departmentKey ?? ''} disabled={!!busy} onChange={e => update(c.key, {keepDepartment:e.target.value === '', departmentKey:e.target.value === '' ? undefined : Number(e.target.value)})}>
            <option value="">{current?.department ? current.department + ' 유지' : '소속 지정 안 함'}</option>{groups.filter(g => !blocked.has(g.key) && g.name !== current?.department).map(g => <option key={g.key} value={g.key}>{g.name} (주)</option>)}
          </select> : current?.department || '—'}{!!secondary.length && <div className="cool-secondary"><span>겸임</span>{secondary.map(name => <b key={name}>{name}</b>)}</div>}</td>
        </tr>)}</tbody></table>
        {!visible.length && <p className="school-control-empty">{filter === '확인 필요' && !attention.length ? '확인이 필요한 교직원이 없습니다.' : '조건에 맞는 구성원이 없습니다.'} <button className="button secondary" onClick={reset}>전체 보기</button></p>}
      </div>
      </>}
      <div className="cool-roster-actions">
        {section !== '부서·그룹' && section !== '남은 학교 계정' && <>
        <span>총 {visible.length}명</span>
        {visible.length > pageSize && <><button className="button secondary" disabled={!currentPage} onClick={() => setPage(currentPage-1)}>이전</button><span>{currentPage+1} / {Math.ceil(visible.length/pageSize)}</span><button className="button secondary" disabled={(currentPage+1)*pageSize >= visible.length} onClick={() => setPage(currentPage+1)}>다음</button></>}
        </>}
        <div className="cool-grow"/>
        {!dirty && <button className="button secondary" disabled={!!busy} onClick={() => void exportRoster()}>명단 엑셀 저장</button>}
        {dirty && <>
          <button className="button secondary" disabled={!!busy} onClick={() => {setDraft(saved); setNotice(''); setError(''); reset()}}>변경 취소</button>
          <button className="button primary" disabled={!!busy || !!pending.length} onClick={() => void save()}>{busy || '조직도 저장'}</button>
        </>}
      </div>
    </>}
    {active && review && <Modal title="조직도와 계정 연결을 저장할까요?" subtitle={draft.source + ' · 그룹 ' + draft.groups.length + '개 · 연결 ' + linked + '명'} size="small" onClose={() => setReview(false)}>
      <div className="cool-review"><p>불러온 명단 전체와 선택한 연결을 학교 서버에 저장합니다. 명단에서 빠진 교직원의 계정과 기록은 유지됩니다.</p>
        <strong>구성원 변경 {changed.length}명 · 신규 계정 {draft.contacts.filter(c => c.account).length}명 · 부서 반영 {moves}명</strong>
        {!!selected.size && <p>교무.zip 부서로 가져오기 · {departmentNames.join(', ')}<br/>겸임 변경 {secondaryChanges}명 · 빈 부서는 조직도 관리에서만 표시됩니다.</p>}
        <p>학교 조직도 공개 그룹 · {draft.groups.filter(g => g.published).map(g => g.name).join(', ') || '없음'}</p>
        <ul>{changed.map(({c, prev, current, change, status, groups, secondary, secondaryChanged}) => <li key={c.key}>{c.name} #{c.key} {change} · {prev?.userId && prev.userId !== c.userId && byId.get(prev.userId)?.username + ' → '}{current ? userLabel(current) : c.account ? '신규 ' + c.account.username : status}{c.departmentKey !== undefined && ' → ' + groups.find(g => g.key === c.departmentKey)?.name}{secondaryChanged && ' · 겸임 ' + (secondary.join(', ') || '없음')}</li>)}</ul>
        <footer><button className="button secondary" onClick={() => setReview(false)}>계속 수정</button><button className="button primary" disabled={!!pending.length || !!busy} onClick={() => void save()}>조직도 및 연결 저장</button></footer>
      </div>
    </Modal>}
    {active && newPerson && <NewAccount row={newPerson.c} draft={draft} onClose={() => setCreateKey(null)} onChoose={account => {
      update(newPerson.c.key, {userId:null, account, excluded:false, review:false, departmentKey:undefined}); setCreateKey(null)
    }}/>}
  </div>
}

function NewAccount({row, draft, onClose, onChoose}: {row:CoolRow; draft:CoolRoster; onClose:()=>void; onChoose:(a:NonNullable<CoolRow['account']>)=>void}): React.JSX.Element {
  const [username, setUsername] = useState(row.account?.username || ''), [password, setPassword] = useState('')
  const [error, setError] = useState('')
  return <Modal title={row.name + ' · 신규 교직원 등록'} subtitle="연동 내용을 저장하면 일반 교직원 계정이 생성됩니다." size="small" onClose={onClose}>
    <form className="cool-review" onSubmit={e => {
      e.preventDefault()
      const id = username.trim().normalize('NFC').toLowerCase()
      const message = schoolUsernameError(id)
      if (message || draft.users.some(u => u.username === id) || draft.contacts.some(c => c.key !== row.key && c.account?.username === id)) {
        setError(message || '이미 사용 중인 아이디입니다.'); return
      }
      onChoose({ username:id, password })
    }}>
      <label>교무.zip 아이디<input required autoFocus maxLength={60} value={username} onChange={e => setUsername(e.target.value)} autoComplete="off"/></label>
      <label>임시 비밀번호<input required type="password" autoComplete="new-password" minLength={schoolPasswordMinLength} maxLength={schoolPasswordMaxLength} value={password} onChange={e => setPassword(e.target.value)}/></label>
      <p>{schoolPasswordMinLength}자 이상 입력하세요. 첫 로그인에 비밀번호 변경이 필요합니다.</p>
      {error && <p className="school-control-error" role="alert">{error}</p>}
      <footer><button type="button" className="button secondary" onClick={onClose}>취소</button><button className="button primary">등록 대상에 추가</button></footer>
    </form>
  </Modal>
}
