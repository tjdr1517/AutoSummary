import { useEffect, useState } from 'react'
import type { AppUpdateState } from '../../shared/types'
import { WorkIcon } from './work-icons'
import './app-updates.css'

const statusText: Record<AppUpdateState['phase'], string> = {
  development: '개발 모드',
  unconfigured: '업데이트 설정 필요',
  idle: '새 버전 확인',
  checking: '새 버전 확인 중',
  current: '최신 버전입니다',
  downloading: '업데이트 다운로드 중',
  ready: '업데이트 설치 준비 완료',
  installing: '설치를 위해 재시작 중',
  error: '업데이트 실패'
}
const details: Partial<Record<AppUpdateState['phase'], string>> = {
  development: '정식 업데이트는 설치형 앱에서 받을 수 있습니다.',
  unconfigured: '이 설치본에 업데이트 확인용 공개키가 없습니다.',
  idle: '교내 서버에 새 버전이 있는지 확인할 수 있습니다.',
  downloading: '다운로드가 끝날 때까지 계속 작업할 수 있습니다.',
  ready: '작업을 저장하고 재시작하면 새 버전이 적용됩니다.'
}

function reminderTime(time: number): string {
  return new Date(time).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
}

function TitleUpdate({ state }: { state: AppUpdateState }): React.JSX.Element | null {
  if (state.phase === 'downloading') return <span className="update-chip" data-phase="downloading">
    <WorkIcon name="download" size={14} />
    {state.progress === 100 ? '설치 파일 확인 중' : <>업데이트 다운로드 중 {state.progress !== undefined && `${state.progress}%`}</>}
    <progress aria-label="업데이트 다운로드" max={100} value={state.progress} />
  </span>
  if (state.phase === 'ready' && state.remindAt) return <button type="button" className="update-chip" data-phase="ready"
    title={`교무.zip ${state.version} 설치 준비 완료 · ${reminderTime(state.remindAt)}에 다시 알림`}
    onClick={() => void window.coolcalendar.updates.install()}>
    <WorkIcon name="refresh" size={14} />업데이트 설치
  </button>
  if (state.phase === 'error') return <button type="button" className="update-chip" data-phase="error"
    title={state.message} onClick={() => void window.coolcalendar.updates.check()}>
    <WorkIcon name="refresh" size={14} />업데이트 재시도
  </button>
  if (state.phase === 'installing') return <span className="update-chip" role="status">{statusText.installing}</span>
  return null
}

export function AppUpdates({ placement = 'settings' }: { placement?: 'title' | 'banner' | 'settings' }): React.JSX.Element | null {
  const [state, setState] = useState<AppUpdateState>()
  useEffect(() => {
    let active = true, received = false
    const unsubscribe = window.coolcalendar.updates.onChange(value => { received = true; setState(value) })
    void window.coolcalendar.updates.status().then(value => { if (active && !received) setState(value) })
    return () => { active = false; unsubscribe() }
  }, [])
  if (!state) return null
  if (placement === 'title') return <TitleUpdate state={state} />
  const banner = placement === 'banner'
  const { phase, version, progress, remindAt } = state
  const ready = phase === 'ready'
  const downloading = phase === 'downloading'
  if (banner && (!ready || remindAt || !version)) return null
  const canCheck = ['idle', 'current', 'error'].includes(phase)
  const icon = phase === 'current' ? 'check' : downloading ? 'download'
    : ['error', 'unconfigured', 'development'].includes(phase) ? 'info' : 'refresh'
  const description = state.message || details[phase]
  return <section className={banner ? 'app-update-banner' : 'app-update-settings'} aria-label="앱 업데이트">
    {!banner && <header><h3>앱 업데이트</h3><span>현재 버전 <b>{state.installed}</b></span></header>}
    <div className="app-update-card" data-phase={phase}>
      <span className="app-update-icon"><WorkIcon name={icon} size={18}/></span>
      <div className="app-update-status">
        <div className="app-update-heading" role="status">
          <strong>{downloading && progress === 100 ? '설치 파일 확인 중' : statusText[phase]}</strong>
          {version && <span className="app-update-version">
            {banner && <>{state.installed}<WorkIcon name="arrow" size={13}/></>}
            <b>{version}</b>
          </span>}
        </div>
        {downloading && <div className="app-update-progress">
          <progress aria-label="업데이트 다운로드" max={100} value={progress} />
          {progress !== undefined && <span>{progress}%</span>}
        </div>}
        {description && <p>{description}{remindAt && ` ${reminderTime(remindAt)}에 다시 알려드립니다.`}</p>}
      </div>
      {ready && <div className="app-update-actions">
        {banner && version && <button type="button" className="button update-later"
          onClick={() => void window.coolcalendar.updates.remindLater(version)}>
          <WorkIcon name="clock" size={15}/>1시간 뒤 알림
        </button>}
        <button type="button" className="button update-install" onClick={() => void window.coolcalendar.updates.install()}>재시작하여 설치</button>
      </div>}
      {canCheck && <button type="button" className="button secondary" onClick={() => void window.coolcalendar.updates.check()}>{phase === 'error' ? '다시 시도' : '업데이트 확인'}</button>}
    </div>
  </section>
}
