import { useEffect, useRef, useState } from 'react'
import type { DiscoveredSchoolServer, SchoolConnection } from '../../shared/school'
import { schoolError } from './school-hooks'

export function SchoolServerAddress({ connection, value, onChange, busy }: {
  connection: SchoolConnection | null; value: string; onChange: (url: string) => void; busy: boolean
}): React.JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<DiscoveredSchoolServer[] | null>(null)
  const [error, setError] = useState('')
  const edited = useRef(false)
  const firstLogin = Boolean(connection && !connection.authenticated && !connection.username)
  useEffect(() => {
    if (!firstLogin && !attempt) return
    let active = true
    setSearching(true)
    setError('')
    void window.coolcalendar.school.discover().then(servers => {
      if (active) {
        setResults(servers)
        if (firstLogin && !connection?.serverUrl && !edited.current && servers.length === 1) onChange(servers[0].url)
      }
    }).catch(reason => {
      if (active) { setError(schoolError(reason)); setResults(null) }
    }).finally(() => { if (active) setSearching(false) })
    return () => { active = false }
  }, [firstLogin, attempt])

  const saved = connection?.username ? connection.serverUrl : ''
  const defaults = [...new Set([saved, connection?.bundledServerUrl].filter((url): url is string => Boolean(url)))]
  return <div className="school-server-address">
    <label htmlFor="school-server-address">학교 서버 주소</label>
    <div className="school-address-entry">
      <input id="school-server-address" required inputMode="url" autoCapitalize="none" spellCheck={false} value={value}
        disabled={!connection || busy} onChange={event => { edited.current = true; onChange(event.target.value) }} placeholder="10.45.67.2:17454" />
      <button type="button" className="button secondary small" disabled={!connection || busy || searching}
        onClick={() => setAttempt(n => n + 1)}>{searching ? '찾는 중…' : '서버 찾기'}</button>
    </div>
    <div className="school-address-status" role="status">
      {searching ? '같은 네트워크에서 학교 서버를 찾고 있습니다.' : error || (results?.length === 0
        ? '찾은 서버가 없습니다. 교내망 연결을 확인하거나 주소를 직접 입력하세요.'
        : results ? `찾은 서버 ${results.length}개` : saved && value === saved ? '최근 로그인한 서버입니다.' : '')}
    </div>
    {!searching && results && results.length > 0 && <ul aria-label="찾은 학교 서버">
      {results.map(server => <li key={server.url}>
        <button type="button" className="school-address-option" aria-pressed={value === server.url}
          disabled={busy} onClick={() => { edited.current = true; onChange(server.url) }}>
          <span><strong>{server.name || '학교 서버'}</strong><small>{server.url}</small></span>
          {value === server.url && <span>선택됨</span>}
        </button>
      </li>)}
    </ul>}
    {defaults.filter(url => url !== value && !results?.some(server => server.url === url)).map(url =>
      <button type="button" key={url} className="button secondary small school-address-default" disabled={busy}
        onClick={() => onChange(url)}>{url === saved ? '최근 접속 주소 사용' : '설치본의 학교 주소 사용'}</button>)}
  </div>
}
