import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { clockCities, clockFaces, type Widget, type WidgetDesign } from './home-layout'
import { clockReader, koreanTime } from './clock-time'
import { Mountains } from './HomeArt'

type Face = keyof typeof clockFaces

function useClock(seconds: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const step = seconds ? 1000 : 60000
    let timer: number
    const sync = () => {
      window.clearTimeout(timer)
      if (document.hidden) return
      const instant = Date.now()
      setNow(instant)
      timer = window.setTimeout(sync, step - instant % step)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [seconds])
  return now
}

const roman = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI']
const Dial = memo(function Dial({ style }: { style: WidgetDesign['dial'] }) {
  return <>
    <circle r="98" fill="var(--clock-paper)" stroke="currentColor" strokeWidth="1.5" strokeOpacity=".28"/>
    <circle r="93" fill="none" stroke="currentColor" strokeOpacity=".12"/>
    {Array.from({ length: 60 }, (_, i) =>
      <path key={i} transform={'rotate(' + i * 6 + ')'} d={i % 5 ? 'M0-89v3' : style === 'marks' ? 'M0-89v15' : 'M0-89v7'}
        stroke="currentColor" strokeLinecap="round" strokeWidth={i % 5 ? 1.3 : 3} opacity={i % 5 ? .5 : 1}/>)}
    {style !== 'marks' && roman.map((numeral, i) =>
      <text key={i} x={67 * Math.sin(i * Math.PI / 6)} y={-67 * Math.cos(i * Math.PI / 6)}
        textAnchor="middle" dominantBaseline="central" fontWeight="600" fontSize={style === 'roman' ? 15 : 18}
        fontFamily={style === 'roman' ? 'Georgia, serif' : 'inherit'} fill="currentColor">
        {style === 'roman' ? numeral : i || 12}
      </text>)}
  </>
})

function Analog({ hour, minute, second, dial }: { hour: number; minute: number; second?: number; dial?: WidgetDesign['dial'] }) {
  const minutes = minute + (second || 0) / 60
  return <svg className="clock-dial" viewBox="-101 -101 202 202" aria-hidden="true">
    <Dial style={dial}/>
    <g stroke="currentColor" strokeLinecap="round">
      <path transform={'rotate(' + (hour * 30 + minutes / 2) + ')'} d="M0 9V-45" strokeWidth="8"/>
      <path transform={'rotate(' + minutes * 6 + ')'} d="M0 12V-72" strokeWidth="5"/>
    </g>
    <circle r="7" fill="currentColor"/>
    {second !== undefined && <path transform={'rotate(' + second * 6 + ')'} d="M0 18V-80" stroke="#ee6749" strokeWidth="2"/>}
    <circle r="3.5" fill="#ee6749"/>
  </svg>
}

const segments = [
  'M6 3H24', 'M27 6V24', 'M27 30V48', 'M6 51H24', 'M3 30V48', 'M3 6V24', 'M6 27H24'
]
const lit = ['012345', '12', '01346', '01236', '1256', '02356', '023456', '012', '0123456', '012356']
function Led({ time }: { time: string }) {
  const digits = [...time]
  let x = 0
  const glyphs = digits.map((char, i) => {
    const start = x
    x += char === ':' ? 16 : 36
    return <g key={i} transform={'translate(' + start + ' 0)'}>
      {char === ':' ? <path d="M5 17v.2M5 37v.2" strokeWidth="6" strokeLinecap="round"/> :
        segments.map((path, j) => <path key={j} d={path} opacity={lit[Number(char)].includes(String(j)) ? 1 : .09}/>)}
    </g>
  })
  return <svg className="clock-led" viewBox={'-2 -2 ' + (x - 2) + ' 58'} aria-hidden="true" stroke="currentColor" strokeWidth="5" strokeLinecap="round">
    {glyphs}
  </svg>
}

function Flip({ time }: { time: string }) {
  return <div className="clock-flip" aria-hidden="true">
    {time.split(':').map((pair, i) => <span key={i}><b key={pair}>{pair}</b></span>)}
  </div>
}

function Korean({ hour, minute, period, second }: { hour: number; minute: number; period: string; second?: string }) {
  const words = koreanTime(hour, minute)
  return <div className="clock-korean">
    <div><small>{period}</small>{words.hour}</div>
    <div>{second && !minute ? '영 분' : words.minute}{second && <small>{second}초</small>}</div>
  </div>
}

export function HomeClock({ item, children }: { item: Widget; children: ReactNode }) {
  const { design = {}, city = 'Asia/Seoul', twelveHour } = item
  const { clockFace: face = 'scenic', seconds, hideDate, dial } = design
  const read = useMemo(() => clockReader(city), [city])
  const now = useClock(!!seconds)
  const { hour, minute, second, date, period } = read(now)
  const title = item.title?.trim() || (city !== 'Asia/Seoul' ? clockCities[city] : '')
  const half = twelveHour && face !== 'korean'
  const h = half ? String(Number(hour) % 12 || 12) : hour
  const time = h.padStart(2, '0') + ':' + minute + (seconds ? ':' + second : '')
  const label = [title, !hideDate && date, half && period, time].filter(Boolean).join(' ')
  if (face === 'scenic') return <div role="timer" aria-label={label} className="home-digits home-clock" data-face={face} data-seconds={seconds}>
    {children}
    {title && <b className="clock-title">{title}</b>}
    <strong>{half && <small>{period}</small>}{h}:{minute}{seconds && <em>:{second}</em>}</strong>
    {!hideDate && <span>{date}</span>}
  </div>
  const heading = title && <b className="clock-title" title={title}>{title}</b>
  const calendar = !hideDate && <span className="clock-date">{date}</span>
  return <div className="clock-display" role="timer" aria-label={label} data-face={face} data-seconds={seconds}>
    {face === 'analog' ? <div className="clock-analog">
      <Analog hour={Number(hour)} minute={Number(minute)} second={seconds ? Number(second) : undefined} dial={dial}/>
      {(heading || calendar || !design.hideDigital) && <div className="clock-aside">
        {heading}{!design.hideDigital && <strong>{half && <small>{period} </small>}{h}:{minute}</strong>}{calendar}
      </div>}
    </div> : <>
      {(heading || half) && <div className="clock-caption">{heading}{half && <span>{period}</span>}</div>}
      {face === 'minimal' && <strong className="clock-minimal">{h}<i>:</i>{minute}{seconds && <em>{second}</em>}</strong>}
      {face === 'flip' && <Flip time={time}/>}
      {face === 'led' && <Led time={time}/>}
      {face === 'korean' && <Korean hour={Number(hour)} minute={Number(minute)} period={period} second={seconds ? second : undefined}/>}
      {calendar}
    </>}
  </div>
}

export function ClockGallery({ selected = 'scenic', choose }: { selected?: Face; choose: (face: Face) => void }) {
  return <div role="group" aria-label="시계 디자인">
    <h4>시계 디자인</h4>
    <div className="clock-gallery">{(Object.keys(clockFaces) as Face[]).map(face =>
      <button key={face} data-pick-face={face} aria-pressed={face === selected} onClick={() => choose(face)}>
        <div className="clock-preview" data-face={face} aria-hidden="true">
          {face === 'scenic' && <><Mountains/><b>10:08</b></>}
          {face === 'minimal' && <strong className="clock-minimal">10<i>:</i>08</strong>}
          {face === 'analog' && <Analog hour={10} minute={8} second={31} dial="marks"/>}
          {face === 'flip' && <Flip time="10:08"/>}
          {face === 'led' && <Led time="10:08"/>}
          {face === 'korean' && <Korean hour={10} minute={8} period="오전"/>}
        </div>{clockFaces[face]}
      </button>
    )}</div>
  </div>
}
