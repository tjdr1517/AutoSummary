import { useId } from 'react'
import './default-channel-options.css'

export function DefaultChannelOptions({ enabled, locked, disabled, onEnable, onLock }: {
  enabled: boolean; locked: boolean; disabled?: boolean; onEnable: (value: boolean) => void; onLock: (value: boolean) => void
}): React.JSX.Element {
  const group = useId()
  return <fieldset className="default-channel-options" disabled={disabled}>
    <legend>학교 기본 채널</legend>
    <div className="default-channel-rows">
      <label className="default-channel-row">
        <span><strong id={group + '-auto'}>전체 교직원 자동 참여</strong>
          <small id={group + '-auto-help'}>현재 교직원과 새로 등록되는 교직원이 자동으로 참여합니다.</small></span>
        <input type="checkbox" role="switch" aria-labelledby={group + '-auto'} aria-describedby={group + '-auto-help'} checked={enabled} onChange={e => onEnable(e.target.checked)}/>
        <span className="default-channel-switch" aria-hidden="true"/>
      </label>
      <label className="default-channel-row">
        <span><strong id={group + '-lock'}>채널 나가기 제한</strong>
          <small id={group + '-lock-help'}>{enabled ? '켜면 교직원이 이 채널에서 나갈 수 없습니다.' : '자동 참여를 켜면 설정할 수 있습니다.'}</small></span>
        <input type="checkbox" role="switch" aria-labelledby={group + '-lock'} aria-describedby={group + '-lock-help'} disabled={!enabled} checked={enabled && locked} onChange={e => onLock(e.target.checked)}/>
        <span className="default-channel-switch" aria-hidden="true"/>
      </label>
    </div>
  </fieldset>
}
