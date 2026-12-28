import { useEffect, useMemo, useState } from 'react'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import { compareDirectory, mergeDirectory, rosterPayload, type CoolRoster, type CoolRow, type RosterUser } from './cool-roster'
import { schoolUsernameError, schoolPasswordMinLength, schoolPasswordMaxLength } from '../../../../school_server/account-policy.mjs'
import './cool-directory.css'

export interface DirectoryConnection { connected: boolean; accountId?: string; onConnect: () => void }
type Props = {
  active: boolean; messenger?: DirectoryConnection; onDirty: (value: boolean) => void
  onBusy: (value: boolean) => void; onSaved: () => Promise<void>
}
const userLabel = (u: RosterUser) => [u.name, u.username, u.department, !u.active && '사용 중지'].filter(Boolean).join(' · ')
const filters = ['전체', '연결 추천', '확인 필요', '미연결', '연결', '연동 제외', '변경 사항']
const needsReview = ['동명이인', '재확인', '사용 중지', '명단에서 빠짐']
const readSaved = () => window.coolcalendar.school.request<CoolRoster>('admin-cool-directory')
const pageSize = 30

export function CoolDirectoryAdmin({active, messenger, onDirty, onBusy, onSaved}: Props): React.JSX.Element {
  const [saved, setSaved] = useState<CoolRoster | null>(null), [draft, setDraft] = useState<CoolRoster | null>(null)
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [filter, setFilter] = useState('전체'), [group, setGroup] = useState(''), [query, setQuery] = useState(''), [page, setPage] = useState(0)
  const [review, setReview] = useState(false), [createKey, setCreateKey] = useState<number | null>(null)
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
  const selected = new Set(draft.departmentGroups)
  const departmentNames = draft.groups.filter(g => selected.has(g.key)).map(g => g.name)
  const moves = rows.filter(r => r.c.departmentKey !== undefined).length
  const multiple = rows.filter(r => r.multiple).length
  const users = [...draft.users].sort((a,b) => a.name.localeCompare(b.name, 'ko') || a.username.localeCompare(b.username))
  const free = users.filter(u => u.active && !taken.has(u.id))
  const pending = rows.filter(r => r.c.review)
  const linked = rows.filter(({c}) => !c.missing && (c.userId || c.account)).length
  const changed = rows.filter(r => r.changed)
  const needle = query.trim().toLowerCase()
  const visible = rows.filter(({c, groups, status, current, candidate, changed}) =>
    (!group || (group === 'none' ? !groups.length : groups.some(g => String(g.key) === group))) &&
    (filter === '전체' || (filter === '확인 필요' ? needsReview.includes(status) : filter === '변경 사항' ? changed : status === filter)) &&
    [c.name, c.displayName, c.key, current && userLabel(current), candidate && userLabel(candidate), ...groups.map(g => g.name)].join(' ').toLowerCase().includes(needle))
  const suggestions = visible.filter(r => r.candidate)
  const currentPage = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1))
  const reset = () => { setGroup(''); setQuery(''); setPage(0); setFilter('전체') }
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
      const merged = mergeDirectory(latest, incoming)
      setSaved(latest); setDraft(merged); reset()
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy('') }
  }
  async function save(): Promise<void> {
    if (!draft || busy || pending.length) return
    setReview(false); setBusy('저장 중…'); setError(''); setNotice('')
    try {
      const result = await window.coolcalendar.school.request<CoolRoster>('save-cool-directory', rosterPayload({...draft, contacts: rows.map(r => r.c)}))
      setSaved(result); setDraft(result); reset()
      setNotice('조직도와 연결 정보를 저장했습니다. 연결 ' + linked + '명 · 신규 계정 ' + draft.contacts.filter(c => c.account).length + '명')
      try { await onSaved() } catch { setError('저장은 완료했습니다. 학교 명단을 새로고침해 주세요.') }
    } catch (reason) { setError(schoolError(reason)) }
    finally { setBusy('') }
  }
  const newPerson = rows.find(r => r.c.key === createKey)
  return <div className="cool-roster">
    <section className="cool-roster-source school-control-card">
      <div><h4>{dirty ? draft.source + ' · 변경 검토 중' : messenger?.connected ? (messenger.accountId || '이 PC') + ' · 쿨메신저 연결됨' : '이 PC에서 쿨메신저 로그인이 필요합니다'}</h4>
        <small>{saved.updatedAt ? '마지막 저장 ' + new Date(saved.updatedAt).toLocaleString('ko-KR') + ' · ' + saved.source : '조회 가능한 그룹과 명단을 가져옵니다. 쪽지와 비밀번호는 가져오지 않습니다.'}</small>
      </div>
      {dirty ? <span>검토 후 저장하거나 변경을 취소하세요.</span> : messenger && !messenger.connected ? <button className="button primary" disabled={!!busy} onClick={messenger.onConnect}>쿨메신저 로그인</button> :
        <button className="button primary" disabled={!!busy || dirty} onClick={() => void load()}>{busy || '조직도 및 교직원 불러오기'}</button>}
    </section>
    {error && <p role="alert" className="school-control-error">{error}</p>}
    {notice && <p role="status" className="school-control-success">{notice}</p>}
    {!draft.contacts.length ? <p className="school-control-caption">명단을 불러온 뒤 같은 이름이 양쪽에 한 명씩인 경우만 연결을 추천합니다. 직접 확인하고 저장할 때까지 학교 명단은 바뀌지 않습니다.</p> : <>
      <div className="cool-roster-stat"><strong>{dirty ? '저장 전 미리보기' : '저장된 조직도'}</strong>
        <span>그룹 {draft.groups.length}개</span><span>구성원 {rows.filter(r => !r.c.missing).length}명</span><span>연결 {linked}명</span><span>확인 필요 {rows.filter(r => needsReview.includes(r.status)).length}명</span>
      </div>
      <details className="cool-roster-details"><summary>학교 조직도에 표시할 그룹 선택 · {draft.groups.filter(g => g.published).length}개 공개</summary>
        <p>연결된 활성 교직원이 있는 그룹만 표시합니다. 교무.zip 부서와 주 소속은 아래에서 따로 지정합니다.</p>
        <div>{draft.groups.map(g => <label key={g.key}><input type="checkbox" disabled={!!busy} checked={!!g.published} onChange={e => {
          const published = e.target.checked
          setNotice('')
          setDraft({...draft, groups:draft.groups.map(item => item.key === g.key ? {...item, published} : item)})
        }}/>{g.name} ({g.memberKeys.length})</label>)}</div>
      </details>
      {draft.supportsDepartmentImport ? <details className="cool-roster-details cool-departments">
        <summary>교무.zip 부서로 가져오기 · {selected.size}개 선택 · 소속 변경 {moves}명</summary>
        <p>없는 부서는 새로 만듭니다. 선택한 부서 중 한 곳에만 속한 연결 교직원은 주 소속과 부서 캘린더가 바뀝니다. 여러 곳에 속하면 기존 소속을 유지하며, 아래 표에서 직접 바꿀 수 있습니다.</p>
        <div>{draft.groups.map(g => <label key={g.key}><input type="checkbox" disabled={!!busy || g.name.length > 60} checked={selected.has(g.key)} onChange={e => {
          const next = new Set(selected)
          if (e.target.checked) next.add(g.key)
          else next.delete(g.key)
          setDraft({...draft, departmentGroups:[...next]})
          setNotice('')
        }}/>{g.name} ({g.memberKeys.length}){g.name.length > 60 && ' · 60자 초과'}</label>)}</div>
      </details> : <p>그룹을 부서로 일괄 가져오려면 학교 서버를 업데이트해 주세요.</p>}
      <details className="cool-roster-details"><summary>교무.zip 미연결 계정 {free.length}명</summary>
        <div>{free.map(u => <span key={u.id}>{userLabel(u)}</span>)}</div>
      </details>
      <div className="cool-roster-tools">
        <input type="search" placeholder="이름·아이디·소속 검색" aria-label="명단 검색" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }}/>
        <select aria-label="쿨메신저 그룹" value={group} onChange={e => { setGroup(e.target.value); setPage(0) }}>
          <option value="">전체 그룹</option>{draft.groups.map(g => <option key={g.key} value={g.key}>{g.name} ({g.memberKeys.length})</option>)}<option value="none">소속 없음</option>
        </select>
        <select aria-label="연결 상태" value={filter} onChange={e => { setFilter(e.target.value); setPage(0) }}>{filters.map(f => <option key={f}>{f}</option>)}</select>
        <button className="button secondary" disabled={!suggestions.length || !!busy} onClick={suggest}>추천 {suggestions.length}명 일괄 선택</button>
      </div>
      {pending.length > 0 && <p className="school-control-error">이름이 바뀌었거나 다시 나타난 {pending.length}명의 연결을 확인해 주세요. ‘확인 필요’에서 확인할 수 있습니다.</p>}
      <div className="school-control-table-wrap"><table className="school-control-table"><thead><tr><th>쿨메신저 · 소속</th><th>매칭 상태</th><th>교무.zip 계정</th><th>교무.zip 부서</th></tr></thead>
      <tbody>{visible.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(({c, current, prev, groups, previousGroups, status, change, candidate}) =>
        <tr key={c.key} data-member-key={c.key}>
          <td><b>{c.name}</b> <small>{c.displayName !== c.name && c.displayName} #{c.key}</small>
            <small>{groups.map(g => g.name).join(' · ') || '—'}</small>
            {change && <small className="cool-change">{change}{change === '이름 변경' ? ' · 이전 ' + prev?.name : change === '소속 변경' ? ' · 이전 ' + previousGroups.map(g => g.name).join(', ') : ''}</small>}
          </td>
          <td><span className={'school-control-status ' + (needsReview.includes(status) ? 'warning' : status === '연결' ? '' : 'muted')}>{status}</span>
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
            <option value="">{current?.department || '미지정'} 유지</option>{groups.filter(g => g.name.length <= 60 && g.name !== current?.department).map(g => <option key={g.key} value={g.key}>{g.name} 적용</option>)}
          </select> : current?.department || '—'}</td>
        </tr>)}</tbody></table>
        {!visible.length && <p className="school-control-empty">조건에 맞는 구성원이 없습니다. <button className="button secondary" onClick={reset}>전체 보기</button></p>}
      </div>
      <div className="cool-roster-actions">
        <span>검색 결과 {visible.length}명</span>
        {visible.length > pageSize && <><button className="button secondary" disabled={!currentPage} onClick={() => setPage(currentPage-1)}>이전</button><span>{currentPage+1} / {Math.ceil(visible.length/pageSize)}</span><button className="button secondary" disabled={(currentPage+1)*pageSize >= visible.length} onClick={() => setPage(currentPage+1)}>다음</button></>}
        <div className="cool-grow"/>
        {!dirty && <button className="button secondary" disabled={!!busy} onClick={() => void exportRoster()}>명단 엑셀 저장</button>}
        <button className="button secondary" disabled={!!busy || !dirty} onClick={() => {setDraft(saved); setNotice(''); setError(''); reset()}}>변경 취소</button>
        <button className="button primary" disabled={!!busy || !dirty || !!pending.length} onClick={() => setReview(true)}>{busy || '변경 검토'}</button>
      </div>
    </>}
    {active && review && <Modal title="조직도와 계정 연결을 저장할까요?" subtitle={draft.source + ' · 그룹 ' + draft.groups.length + '개 · 연결 ' + linked + '명'} size="small" onClose={() => setReview(false)}>
      <div className="cool-review"><p>불러온 명단 전체와 선택한 연결을 학교 서버에 저장합니다. 명단에서 빠진 교직원의 계정과 기록은 유지됩니다.</p>
        <strong>구성원 변경 {changed.length}명 · 신규 계정 {draft.contacts.filter(c => c.account).length}명 · 부서 반영 {moves}명</strong>
        {!!selected.size && <p>교무.zip 부서로 가져오기 · {departmentNames.join(', ')}<br/>여러 부서에 속해 기존 소속 유지 {multiple}명 · 빈 부서는 조직도 관리에서만 표시됩니다.</p>}
        <p>학교 조직도 공개 그룹 · {draft.groups.filter(g => g.published).map(g => g.name).join(', ') || '없음'}</p>
        <ul>{changed.map(({c, prev, current, change, status, groups}) => <li key={c.key}>{c.name} #{c.key} {change} · {prev?.userId && prev.userId !== c.userId && byId.get(prev.userId)?.username + ' → '}{current ? userLabel(current) : c.account ? '신규 ' + c.account.username : status}{c.departmentKey !== undefined && ' → ' + groups.find(g => g.key === c.departmentKey)?.name}</li>)}</ul>
        <footer><button className="button secondary" onClick={() => setReview(false)}>계속 수정</button><button className="button primary" onClick={() => void save()}>조직도 및 연결 저장</button></footer>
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
