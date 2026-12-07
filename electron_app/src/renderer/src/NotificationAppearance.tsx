import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { normalizeNotificationStyle, notificationExamples, notificationFonts, notificationTones, notificationHeight, sampleNotification, type NotificationExample, type NotificationStyle } from '../../shared/notification-style'
import { NotificationCard } from './NotificationCard'
import './notification-appearance.css'

const positions = [
  ['왼쪽 위', 0, 0], ['가운데 위', 50, 0], ['오른쪽 위', 100, 0],
  ['왼쪽 가운데', 0, 50], ['정중앙', 50, 50], ['오른쪽 가운데', 100, 50],
  ['왼쪽 아래', 0, 100], ['가운데 아래', 50, 100], ['오른쪽 아래', 100, 100]
] as const
const colors = [['흰색', '#f8fafc'], ['하늘색', '#dceafa'], ['소나무', '#24463d'], ['살구색', '#fff0df'], ['먹색', '#22262e']] as const

export function NotificationAppearance({ style, onChange }: { style: NotificationStyle; onChange: (patch: Partial<NotificationStyle>) => void }): React.JSX.Element {
  const [kind, setKind] = useState<NotificationExample>('memo')
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState('')
  const tested = useRef(false)
  useEffect(() => {
    if (!tested.current) return
    const timer = window.setTimeout(() => { void window.coolcalendar.updateNotificationTest(kind, normalizeNotificationStyle(style)).catch(() => undefined) }, 40)
    return () => window.clearTimeout(timer)
  }, [kind, style])
  useEffect(() => () => { if (tested.current) void window.coolcalendar.updateNotificationTest(null).catch(() => undefined) }, [])
  const example = sampleNotification(kind, style.notificationPreview)
  const custom = style.notificationMode === 'custom'
  const x = style.notificationPositionX, y = style.notificationPositionY
  const w = Math.min(1, style.notificationWidth / Math.max(1, window.screen.availWidth - 24))
  const h = Math.min(1, notificationHeight(style.notificationWidth) / Math.max(1, window.screen.availHeight - 24))
  const setPosition = (x: number, y: number): void => onChange({
    notificationPositionX: Math.round(Math.min(100, Math.max(0, x))), notificationPositionY: Math.round(Math.min(100, Math.max(0, y)))
  })
  function move(event: PointerEvent<HTMLButtonElement>): void {
    const rect = event.currentTarget.getBoundingClientRect()
    setPosition(((event.clientX - rect.left) / rect.width - w / 2) * 100 / (1 - w || 1),
      ((event.clientY - rect.top) / rect.height - h / 2) * 100 / (1 - h || 1))
  }
  async function test(): Promise<void> {
    tested.current = true
    setSending(true); setStatus('')
    try {
      await window.coolcalendar.testNotification(kind, normalizeNotificationStyle(style))
      setStatus('테스트 알림을 표시했습니다.')
    } catch (error) {
      setStatus((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''))
    } finally { setSending(false) }
  }
  return <section className="notice-appearance" aria-label="알림창 설정">
    <div className="notice-settings-heading"><h3>알림창</h3>
      <select aria-label="알림 표시 방식" value={style.notificationMode} onChange={e => onChange({ notificationMode: e.target.value === 'windows' ? 'windows' : 'custom' })}>
        <option value="custom">맞춤 알림창</option><option value="windows">Windows 기본 알림</option>
      </select>
    </div>
    {custom && <>
      <div className="notice-colors"><b>배경색</b>
        {colors.map(([name, color]) => <button type="button" key={color} title={name} aria-label={name} aria-pressed={style.notificationBackground === color}
          style={{ backgroundColor: color }} onClick={() => onChange({ notificationBackground: color })} />)}
        <label className="notice-custom-color">직접 선택<input type="color" aria-label="알림창 배경색 직접 선택" value={style.notificationBackground} onChange={e => onChange({ notificationBackground: e.target.value })}/></label>
      </div>
      <div className="notice-layout-controls">
        <div className="notice-placement">
          <label>화면 위치<select aria-label="알림창 위치" value={positions.findIndex(p => p[1] === x && p[2] === y)} onChange={e => {
            const p = positions[Number(e.target.value)]; if (p) setPosition(p[1], p[2])
          }}>
            <option value={-1} disabled>직접 지정</option>{positions.map(([name], i) => <option key={name} value={i}>{name}</option>)}
          </select></label>
          <button type="button" className="notice-position-map" aria-label={`알림 위치 가로 ${x}%, 세로 ${y}%. 클릭, 드래그 또는 방향키로 이동`}
            style={{ aspectRatio: window.screen.availWidth / Math.max(1, window.screen.availHeight) }}
            onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); move(e) }}
            onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e) }}
            onKeyDown={e => {
              const step = e.shiftKey ? 10 : 1
              const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
              const delta = moves[e.key]; if (delta) { e.preventDefault(); setPosition(x + delta[0], y + delta[1]) }
            }}>
            <i style={{ width: w * 100 + '%', height: h * 100 + '%', left: x * (1 - w) + '%', top: y * (1 - h) + '%', background: style.notificationBackground }} />
          </button>
          <small>화면을 눌러 위치를 지정하세요.</small>
        </div>
        <div className="notice-sliders">
          <label className="notice-font-field"><span>글꼴</span><select aria-label="알림창 글꼴" value={style.notificationFont} onChange={e => onChange({ notificationFont: e.target.value as NotificationStyle['notificationFont'] })}>
            {Object.entries(notificationFonts).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select></label>
          <label><span>배경 투명도 <b>{style.notificationTransparency}%</b></span><input aria-label="알림창 배경 투명도" aria-valuetext={`${style.notificationTransparency}%`} type="range" min={0} max={100} value={style.notificationTransparency} onChange={e => onChange({ notificationTransparency: Number(e.target.value) })}/></label>
          <label><span>창 크기 <b>{style.notificationWidth} × {notificationHeight(style.notificationWidth)}</b></span><input aria-label="알림창 너비" type="range" min={280} max={480} step={10} value={style.notificationWidth} onChange={e => onChange({ notificationWidth: Number(e.target.value) })}/></label>
          <label><span>표시 시간 <b>{style.notificationSeconds}초</b></span><input aria-label="알림 표시 시간" type="range" min={2} max={30} value={style.notificationSeconds} onChange={e => onChange({ notificationSeconds: Number(e.target.value) })}/></label>
        </div>
      </div>
    </>}
    <div className="notice-preview-frame">
      <div className="notice-preview-controls"><label htmlFor="notification-example">미리보기</label>
        <select id="notification-example" aria-label="미리 볼 알림 종류" value={kind} onChange={e => setKind(e.target.value as NotificationExample)}>
          {Object.entries(notificationExamples).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
        <button type="button" className="button secondary small" disabled={sending} onClick={() => void test()}>{sending ? '보내는 중…' : '테스트 알림 보내기'}</button>
      </div>
      {custom ? <div className="notice-preview-surface"><NotificationCard content={{ ...example, style, kind }}/></div> : <div className="notice-native-example"><small>교무.zip</small><strong>{example.title}</strong><p>{example.body}</p></div>}
      <span className="notice-test-status" role="status">{status}</span>
    </div>
  </section>
}

export function NotificationToneField({ style, onChange }: { style: NotificationStyle; onChange: (tone: NotificationStyle['notificationTone']) => void }): React.JSX.Element {
  return <label className="notice-tone-field"><span>알림음 종류</span>
    <select value={style.notificationTone} disabled={!style.notificationSound} onChange={event => onChange(event.target.value as NotificationStyle['notificationTone'])}>
      {Object.entries(notificationTones).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
    </select>
  </label>
}
