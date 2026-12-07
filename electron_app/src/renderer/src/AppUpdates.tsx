import { useEffect, useState } from 'react'
import type { AppUpdateState } from '../../shared/types'

import { WorkIcon } from './work-icons'
import './app-updates.css'

const statusText: Record<AppUpdateState['phase'], string> = {
  development: '개발 모드',
  unconfigured: '업데이트 설정 필요',
  idle: '업데이트 확인',
  checking: '새 버전 확인 중…',
  current: '최신 버전입니다',
  downloading: '새 버전 다운로드 중…',
  ready: '새 버전 설치 준비 완료',
  installing: '설치를 위해 재시작 중…',
  error: '업데이트 확인 실패'
}
const details: Partial<Record<AppUpdateState['phase'], string>> = {
  development: '정식 업데이트는 설치형 앱에서 받을 수 있습니다.',
  unconfigured: '이 설치본에 업데이트 확인용 공개키가 없습니다.',
  idle: '교내 서버에 새 버전이 있는지 확인할 수 있습니다.',
  ready: '작성 중인 내용을 저장한 뒤 재시작해 주세요.',
  error: '교내망 연결을 확인한 뒤 다시 시도해 주세요.'
}

export function AppUpdates({ compact = false }: { compact?: boolean }): React.JSX.Element | null {
  const [state, setState] = useState<AppUpdateState>()
  useEffect(() => {
    let active = true, received = false
    const unsubscribe = window.coolcalendar.updates.onChange(value => { received = true; setState(value) })
    void window.coolcalendar.updates.status().then(value => { if (active && !received) setState(value) })
    return () => { active = false; unsubscribe() }
  }, [])
  if (!state) return null
  const ready = state.phase === 'ready'
  if (compact) return ready ? <button className="top-action active" onClick={() => void window.coolcalendar.updates.install()}>{state.version} 업데이트</button> : null
  const canCheck = ['idle', 'current', 'error'].includes(state.phase)
  const description = state.message || details[state.phase]
  const icon = ready || state.phase === 'current' ? 'check' : state.phase === 'downloading' ? 'download' : canCheck || state.phase === 'checking' ? 'refresh' : 'info'
  return <section className="app-update-settings" aria-label="앱 업데이트">
    <header><h3>앱 업데이트</h3><span>현재 버전 <b>{state.installed}</b></span></header>
    <div className="app-update-card" data-phase={state.phase}>
      <div className="app-update-status" role="status">
        <span className="app-update-icon"><WorkIcon name={icon} size={18}/></span>
        <div><strong>{statusText[state.phase]}{state.version && <span className="app-update-version">v{state.version}</span>}</strong>
          {description && <p>{description}</p>}
        </div>
      </div>
      {ready && <button type="button" className="button primary" onClick={() => void window.coolcalendar.updates.install()}>재시작하여 설치</button>}
      {canCheck && <button type="button" className="button secondary" onClick={() => void window.coolcalendar.updates.check()}>{state.phase === 'error' ? '다시 확인' : '업데이트 확인'}</button>}
    </div>
  </section>
}
