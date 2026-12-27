import { useState } from 'react'
import type { OrganizationRoster } from '../../shared/school'
import { Modal } from './components'
import { readDepartmentPlan } from './department-plan'
import { recipientMatcher } from './message-recipients'
import './department-plan.css'

type View = 'all' | 'missing' | 'changed' | 'totals' | 'paste'
const views: Record<View,string> = { all:'전체', missing:'미배정', changed:'변경', totals:'부서별 현황', paste:'엑셀 붙여넣기' }

export function DepartmentPlan({ users, departments, initial, onClose, onApply }: {
  users: OrganizationRoster['users']
  departments: string[]
  initial: Map<string,string>
  onClose: () => void
  onApply: (updates: Map<string,string>) => void
}): React.JSX.Element {
  const [view, setView] = useState<View>('all')
  const [query, setQuery] = useState('')
  const [source, setSource] = useState('')
  const [changes, setChanges] = useState(new Map<string,string>())
  const [text, setText] = useState('')
  const [discard, setDiscard] = useState(false)
  const people = users.filter(u => u.active).sort((a,b) => a.name.localeCompare(b.name,'ko') || a.username.localeCompare(b.username))
  const before = (id: string) => initial.get(id) ?? ''
  const after = (id: string) => changes.get(id) ?? before(id)
  const counts = new Map(departments.map(d => [d,{ from:0, to:0 }]))
  let missing = 0
  for (const u of people) {
    const a = counts.get(before(u.id)), b = counts.get(after(u.id))
    if (a) a.from++
    if (b) b.to++
    else missing++
  }
  const empty = [...counts.values()].filter(c => !c.to).length
  const terms = query.trim().split(/\s+/).map(recipientMatcher)
  const shown = people.filter(u => {
    if (view === 'missing' && after(u.id)) return false
    if (view === 'changed' && !changes.has(u.id)) return false
    if (source && source !== after(u.id)) return false
    const key = [u.name, u.username, before(u.id), after(u.id)].join(' ').toLowerCase()
    return terms.every(test => test(key))
  })
  const parsed = readDepartmentPlan(view === 'paste' ? text : '', people, departments)
  const incoming = people.filter(u => parsed.updates.has(u.id) && parsed.updates.get(u.id) !== after(u.id))
  function update(values: Map<string,string>) {
    const next = new Map(changes)
    for (const [id, department] of values) {
      if (department === before(id)) next.delete(id)
      else next.set(id, department)
    }
    setChanges(next)
  }
  function open(next: View, department = '') {
    setView(next); setQuery(''); setSource(department)
  }
  function close() {
    if (changes.size || text.trim()) setDiscard(true)
    else onClose()
  }
  const numbers = { all: people.length, missing, changed: changes.size, totals: '', paste: '' }
  const paste = view === 'paste'
  return <Modal size="large" title="부서 배정표" onClose={close}>
    <div className="dept-plan">
      <nav aria-label="배정표 보기">{(Object.keys(views) as View[]).map(key =>
        <button key={key} data-view={key} aria-pressed={view === key} onClick={() => open(key)}>
          {views[key]} {numbers[key]}{key === 'paste' && text.trim() ? ' •' : ''}
        </button>)}</nav>
      {paste ? <div className="dept-import">
        <label>엑셀에서 이름 또는 아이디와 부서명 두 열을 제목 없이 복사해 붙여넣으세요.
          <textarea autoFocus rows={4} placeholder={'김유진\t교육연구부\n@staff02\t교무기획부'} value={text} onChange={e => setText(e.target.value)}/>
        </label>
        <div className="dept-paste-hint"><p>등록된 부서만 사용할 수 있습니다. 명단에 없는 사람은 그대로 유지됩니다.</p>
          {text && <button type="button" onClick={() => setText('')}>입력 지우기</button>}
        </div>
        {parsed.errors.length ? <div role="alert"><b>수정할 항목 {parsed.errors.length}건</b>
          {parsed.errors.map(error => <div key={error}>{error}</div>)}</div> :
          text.trim() && <><strong>변경 {incoming.length}명 · 동일 {parsed.updates.size - incoming.length}명</strong>
            {incoming.map(u => <div className="dept-preview" key={u.id}><span>{u.name} @{u.username}</span>
              <span>{after(u.id) || '미배정'} → {parsed.updates.get(u.id)}</span></div>)}</>}
      </div> : view === 'totals' ? <>
        <p>사용 중인 계정 기준 · 소속 인원이 없는 부서 {empty}개 · 미배정 {missing}명</p>
        <div className="dept-grid" key="totals"><table>
          <thead><tr><th>부서</th><th>배정 전</th><th>배정 후</th><th>증감</th></tr></thead>
          <tbody>{[...counts].map(([name, {from, to}]) => <tr key={name}>
            <td>{to ? <button onClick={() => open('all', name)}>{name}</button> : name}</td>
            <td>{from}명</td><td>{to}명</td><td>{to === from ? '–' : (to > from ? '+' : '') + (to - from)}</td>
          </tr>)}</tbody>
        </table></div>
      </> : <>
        <div className="dept-tools">
          <input type="search" placeholder="이름·초성·아이디·부서 검색" aria-label="배정표 검색" value={query} onChange={e => setQuery(e.target.value)}/>
          {view !== 'missing' && <select aria-label="배정 후 부서 필터" value={source} onChange={e => setSource(e.target.value)}>
            <option value="">모든 부서</option>{departments.map(d => <option key={d}>{d}</option>)}
          </select>}
        </div>
        <div className="dept-grid" key={JSON.stringify([view,source,query])}><table>
          <thead><tr><th>교직원 · {shown.length}명</th><th>배정 전</th><th>배정 후</th></tr></thead>
          <tbody>{shown.map(u => <tr key={u.id} data-changed={changes.has(u.id)}>
            <td><b>{u.name}</b> <small>@{u.username}</small></td>
            <td>{before(u.id) || '미배정'}</td>
            <td><select aria-label={u.name + ' @' + u.username + ' 배정 후'} value={after(u.id)}
              onChange={e => update(new Map([[u.id,e.target.value]]))}>
              <option value="">미배정</option>{departments.map(d => <option key={d}>{d}</option>)}
            </select></td>
          </tr>)}</tbody>
        </table>
        {!shown.length && <p>{query || source ? '조건에 맞는 교직원이 없습니다.' : view === 'missing' ? '모든 교직원이 배정되었습니다.' : '표시할 교직원이 없습니다.'}</p>}
        </div>
      </>}
      <footer>
        <small>{text.trim() && !paste ? '붙여넣은 명단을 먼저 반영하거나 지워 주세요.' : '사용 중인 계정만 표시합니다. 조직도 저장 시 반영됩니다.'}</small>
        <button className="button secondary" onClick={close}>닫기</button>
        {paste ? <button className="button primary" disabled={!!parsed.errors.length || !incoming.length}
          onClick={() => { update(parsed.updates); setText(''); open('changed') }}>배정표에 {incoming.length}명 반영</button> :
          <button className="button primary" disabled={!changes.size || !!text.trim()} onClick={() => onApply(changes)}>변경 {changes.size}명 적용</button>}
      </footer>
    </div>
    {discard && <Modal size="small" title="배정표를 닫을까요?" onClose={() => setDiscard(false)}>
      <div className="org-dialog work-form"><p>배정표에서 작업한 내용이 사라집니다. 기존 조직도 편집 내용은 유지됩니다.</p>
        <footer><button className="button secondary" onClick={() => setDiscard(false)}>계속 편집</button>
          <button className="button primary" onClick={onClose}>저장하지 않고 닫기</button></footer>
      </div>
    </Modal>}
  </Modal>
}
