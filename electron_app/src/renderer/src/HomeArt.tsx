import type { WidgetKind } from './home-layout'
import { WorkIcon } from './work-icons'

export function Mountains() {
  return <><span className="home-sun" aria-hidden="true"/><svg className="home-mountains" aria-hidden="true" viewBox="0 0 420 196" preserveAspectRatio="none">
    <g fill="currentColor">
      <path opacity=".13" d="M0 130 43 124 107 133 164 119 196 127 243 110 271 105 295 95 317 96 385 70 420 78V196H0Z"/>
      <path opacity=".26" d="M0 148 65 137 118 142 146 132 198 126 229 130 278 117 302 111 339 103 368 88 404 97 420 97V196H0Z"/>
      <path opacity=".42" d="M0 153 47 149 126 151 170 146 209 130 245 135 303 143 348 115 384 119 420 104V196H0Z"/>
      <path opacity=".62" d="M0 137Q25 130 84 152T231 161L290 144 320 134 355 139 420 111V196H0Z"/>
      <path opacity=".94" d="M0 159Q32 144 90 163T224 181Q303 163 357 149T420 135V196H0Z"/>
      {Array.from({ length: 52 }, (_, i) => {
        const x = 220 + i * 4
        const h = 6 + (i * 19 % 13) * (i / 31)
        return <path key={i} transform={`translate(${x} ${184 - i * .93}) scale(${h / 20})`} d="m0-20-3 9h1l-3 6h2l-3 6H6L3-5h2l-3-6h1Z"/>
      })}
    </g>
    <path d="M232 55q7-3 13 3 5-9 13-10M265 34q5-1 9 3 4-7 10-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
  </svg></>
}

export function WidgetSample({ kind }: { kind: WidgetKind }) {
  return <span className="home-sample" data-sample={kind} aria-hidden="true">
    {kind === 'banner' && <Mountains/>}
    {kind === 'clock' && <svg viewBox="0 0 40 40">
      {Array.from({ length: 12 }, (_, i) => <path key={i} transform={`rotate(${30 * i} 20 20)`} d="M20 3v3" stroke="#777" strokeWidth="1.4"/>)}
      <path d="M13 14 20 20 29 12" stroke="#272b35" strokeWidth="2.5" strokeLinecap="round" fill="none"/>
      <path d="M20 20v14" stroke="#e85935"/><circle cx="20" cy="20" r="2" fill="#e85935"/>
    </svg>}
    {kind === 'memo' && <i/>}
    {kind === 'timer' && <WorkIcon name="play" size={17}/>}
    {kind === 'countdown' && <b/>}
    {kind === 'deadlines' && <WorkIcon name="tasks" size={22}/>}
    {kind === 'shortcuts' && <><i/><i/><i/><i/></>}
    {kind === 'checklist' && <><i/><i/><i/></>}
    {kind === 'calendar' && <i/>}
  </span>
}
