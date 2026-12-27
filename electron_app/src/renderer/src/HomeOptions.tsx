import { useState, type CSSProperties } from 'react'
import { ClockGallery } from './HomeClock'
import { WidgetSample } from './HomeArt'
import { DatePicker } from './DatePicker'
import { WorkIcon } from './work-icons'
import {
  alignments, applyLayout, backgrounds, destinations, effects, fonts, gaps, illustrations, layouts, newWidget, originalWidgets, repeatable,
  clockCities, clockFaces, dialStyles, timerStyles, cellStyles, densities, lessonColors, normalizeDesign, resetWidgetDesign, shapes, textSizes, themes, themeStyle,
  widgetTypes, widths, type HomeLayout, type HomeStyle, type Widget, type WidgetDesign
} from './home-layout'

function keys<T extends object>(options: T) { return Object.keys(options) as (keyof T & string)[] }

function Choices<T extends Record<string, string>>({ label, options, value, choose }: {
  label: string; options: T; value: keyof T; choose: (key: keyof T & string) => void
}) {
  return <div role="group" aria-label={label}>
    <h4>{label}</h4>
    <div className="home-choices">{keys(options).map(key => <button key={key} aria-pressed={value === key}
      onClick={() => choose(key)}>{options[key]}</button>)}</div>
  </div>
}

const swatches = {
  기본: '', 노랑: '#eab542', 주황: '#ef8651', 분홍: '#d76490', 보라: '#9670df',
  파랑: '#519ce1', 청록: '#28a798', 초록: '#87ad45'
}
function Colors({ label, value, choose }: { label: string; value?: string; choose: (hex: string) => void }) {
  return <div role="group" aria-label={label}>
    <h4>{label}</h4>
    <div className="home-colors">{keys(swatches).map(name => <button key={name} title={name}
      style={{ backgroundColor: swatches[name] || 'var(--panel)' }} aria-label={label + ' ' + name}
      aria-pressed={(value || '') === swatches[name]} onClick={() => choose(swatches[name])}/>)}
      <label title="직접 선택" style={{ '--custom': value && !Object.values(swatches).includes(value) ? value : undefined } as CSSProperties}>
        <input type="color" aria-label={label + ' 직접 선택'} value={value || '#7855bd'} onChange={e => choose(e.target.value)}/>
      </label>
    </div>
  </div>
}

export function HomeAppearance({ style, update }: { style: HomeStyle; update: (next: HomeStyle) => void }) {
  return <>
    <div><h4>홈 테마</h4><div className="home-themes">
      {keys(themes).map(key => {
        const [label, accent, paper] = themes[key]
        return <button key={key} aria-pressed={key === style.theme} onClick={() => update({ ...themeStyle(key), gap: style.gap })}>
          <span style={{ background: paper || '#eae9e7', color: accent || '#9080b0' }}><i/><i/><i/></span>
          {label}
        </button>
      })}
    </div></div>
    <Colors label="강조색" value={style.accent} choose={accent => update({ ...style, accent })}/>
    <Colors label="배경색" value={style.paper} choose={paper => update({ ...style, paper })}/>
    <Choices label="배경 무늬" options={backgrounds} value={style.background} choose={background => update({ ...style, background })}/>
    <Choices label="카드 모양" options={shapes} value={style.shape} choose={shape => update({ ...style, shape })}/>
    <Choices label="카드 효과" options={effects} value={style.effect} choose={effect => update({ ...style, effect })}/>
    <Choices label="위젯 간격" options={gaps} value={style.gap} choose={gap => update({ ...style, gap })}/>
  </>
}

export function HomeLibrary({ layout, update, add }: {
  layout: HomeLayout; update: (next: HomeLayout) => void; add: (widget: Widget) => void
}) {
  const [discard, setDiscard] = useState('')
  return <>
    <div><h4>위젯 추가</h4>
      <div className="home-library">{keys(widgetTypes).filter(kind => !originalWidgets.some(key => key === kind)).map(kind => {
        const { label } = widgetTypes[kind]
        const active = !repeatable.includes(kind) && layout.widgets.some(widget => widget.kind === kind)
        return <button key={kind} data-add={kind} disabled={active} aria-label={label + (active ? ' 사용 중' : ' 추가')}
          title={active ? '사용 중' : '클릭하거나 홈으로 끌어 놓기'} onClick={() => add(newWidget(kind))}>
          <WidgetSample kind={kind}/>{label}{active && <WorkIcon name="check" size={13}/>}
        </button>
      })}</div>
    </div>
    <div><h4>추천 배치</h4>
      <div className="home-presets">{keys(layouts).filter(key => key !== 'original').map(key =>
        <button key={key} onClick={() => update(applyLayout(layout, key))}>
          <span data-layout={key} aria-hidden="true"><i/><i/><i/><i/><i/><i/></span>{layouts[key]}
        </button>)}
      </div>
    </div>
    <details className="home-builtins" open={originalWidgets.some(kind => !layout.widgets.some(w => w.kind === kind))}>
      <summary>학교 위젯<WorkIcon name="chevronDown" size={15}/></summary>
      {originalWidgets.map(kind => {
        const { label, icon } = widgetTypes[kind]
        const active = layout.widgets.find(item => item.kind === kind)
        return <button key={kind} data-add={active ? undefined : kind} aria-label={label + (active ? ' 빼기' : ' 추가')}
          onClick={() => active ? update({ ...layout, widgets: layout.widgets.filter(item => item !== active) }) : add(newWidget(kind))}>
          <WorkIcon name={icon} size={16}/>{label}<WorkIcon name={active ? 'check' : 'plus'} size={15}/>
        </button>
      })}
    </details>
    <div className="home-stored">
      <h4>보관함 · {layout.stored.length}</h4>
      {!layout.stored.length && <p>홈에서 뺀 개인 위젯이 여기에 보관됩니다.</p>}
      {layout.stored.map(widget => <div key={widget.id}>
        <button title="홈에 다시 추가" onClick={() => add(widget)}>
          <WorkIcon name="plus" size={15}/><span>{widget.title || widgetTypes[widget.kind].label}
          <small>{widget.kind === 'clock' ? clockCities[widget.city || 'Asia/Seoul'] + ' · ' + clockFaces[widget.design?.clockFace || 'scenic']
            : widget.text || widget.items?.[0]?.text || widget.date}</small></span>
        </button>
        {discard === widget.id ? <>
          <button className="home-danger" onClick={() => {
            update({ ...layout, stored: layout.stored.filter(item => item.id !== widget.id) })
            setDiscard('')
          }}>삭제</button><button onClick={() => setDiscard('')}>취소</button>
        </> : <button aria-label="보관함에서 삭제" onClick={() => setDiscard(widget.id)}><WorkIcon name="trash" size={15}/></button>}
      </div>)}
    </div>
  </>
}

function TimetableOptions({ slots, design, update }: {
  slots?: string[] | null; design: WidgetDesign; update: (patch: WidgetDesign) => void
}) {
  const [selected, setSelected] = useState('')
  const colors = lessonColors(slots || [], design.subjects)
  const subject = colors.has(selected) ? selected : colors.keys().next().value
  const style = design.cells || 'lines'
  return <>
    <div><h4>시간표 스타일</h4>
      <div className="home-table-styles">{keys(cellStyles).map(cells =>
        <button key={cells} data-style={cells} aria-pressed={style === cells} onClick={() => update({ cells })}>
          <span aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <i key={i}/>)}</span>
          {cellStyles[cells]}
        </button>)}</div>
    </div>
    {(style === 'blocks' || style === 'stripe') && (subject ? <div className="home-subjects">
      <h4>과목별 색상</h4>
      <div className="home-subject-list">{[...colors].map(([name, color]) =>
        <button key={name} title={name} aria-pressed={name === subject} onClick={() => setSelected(name)}>
          <i style={{ background: color }}/><span>{name}</span>
        </button>)}</div>
      <Colors label={subject + ' 색상'} value={design.subjects && Object.hasOwn(design.subjects, subject) ? design.subjects[subject] : undefined} choose={hex =>
        update({ subjects: { ...design.subjects, [subject]: hex } })}/>
    </div> : <p>시간표에 수업이 있으면 과목별로 색을 지정할 수 있어요.</p>)}
    <Colors label="오늘 강조색" value={design.accent} choose={accent => update({ accent })}/>
    <Choices label="교시 간격" value={design.density || 'normal'} options={densities} choose={density => update({ density })}/>
    <div className="home-table-toggles">
      <label><input type="checkbox" checked={!design.hideTimes} onChange={e => update({ hideTimes: !e.target.checked })}/>시작 시각</label>
      <label><input type="checkbox" checked={!design.hideDetails} onChange={e => update({ hideDetails: !e.target.checked })}/>수업 상세 정보</label>
    </div>
    <label className="home-week-toggle">
      <span>주 이동 허용<small>시간표에 마우스를 올리면 이동 화살표가 나타납니다.</small></span>
      <input type="checkbox" role="switch" aria-label="주 이동 허용" checked={!design.hideWeekNav}
        onChange={e => update({ hideWeekNav: !e.target.checked })}/>
    </label>
  </>
}

const finishes = {
  cream: ['크림', '#eab542', '#976022', 'soft', 'line', 'plain'],
  lilac: ['라일락', '#ac8ee4', '#7852b5', 'round', 'raised', 'mist'],
  forest: ['숲', '#61b89d', '#208467', 'leaf', 'line', 'dots'],
  blue: ['블루', '#7bade5', '#3569ae', 'square', 'line', 'grid']
} as const

export function WidgetOptions({ item, index, length, change, move, remove, slots, duplicate }: {
  item: Widget; index: number; length: number; slots?: string[] | null
  duplicate?: () => void
  change: (patch: Partial<Widget>) => void; move: (to: number) => void; remove: () => void
}) {
  const { kind, design = {} } = item
  const update = (patch: WidgetDesign) => change({ design: normalizeDesign({ ...design, ...patch }) })
  const { icon, label } = widgetTypes[kind]
  const links = item.links || []
  const stat = ['pending', 'today', 'reviews', 'compose'].includes(kind)
  const landscape = kind === 'banner' || (kind === 'clock' && !design.clockFace)
  return <>
    <div className="home-options-head"><WorkIcon name={icon} size={18}/><strong>{label}</strong>
      <button className="home-reset-design" title="내용과 배치는 그대로 두고 이 위젯의 디자인만 초기화합니다"
        onClick={() => change(resetWidgetDesign(kind))}><WorkIcon name="restore" size={14}/>스타일 초기화</button>
      {duplicate && <button aria-label="위젯 복제" title="위젯 복제" onClick={duplicate}><WorkIcon name="copy" size={15}/></button>}
      <button aria-label="앞으로 이동" title="앞으로 이동" disabled={index === 0} onClick={() => move(index - 1)}><WorkIcon name="chevronUp" size={17}/></button>
      <button aria-label="뒤로 이동" title="뒤로 이동" disabled={index === length - 1} onClick={() => move(index + 1)}><WorkIcon name="chevronDown" size={17}/></button>
    </div>
    {kind === 'clock' && <>
      <ClockGallery selected={design.clockFace} choose={clockFace => update({ clockFace })}/>
      {design.clockFace === 'analog' && <Choices label="시계판" options={dialStyles}
        value={design.dial || 'numbers'} choose={dial => update({ dial })}/>}
      <label>시간대<select aria-label="시간대" value={item.city || 'Asia/Seoul'}
        onChange={e => change({ city: e.target.value as Widget['city'] })}>
        {keys(clockCities).map(zone => <option key={zone} value={zone}>{clockCities[zone]}{zone === 'Asia/Seoul' ? ' (기본)' : ''}</option>)}
      </select></label>
      {design.clockFace !== 'korean' && !(design.clockFace === 'analog' && design.hideDigital) &&
        <Choices label="시간 표시" options={{ full: '24시간', half: '12시간' }}
        value={item.twelveHour ? 'half' : 'full'} choose={mode => change({ twelveHour: mode === 'half' })}/>}
      <div className="clock-toggles">
        <label className="home-check-option"><input type="checkbox" checked={!design.hideDate} onChange={e => update({ hideDate: !e.target.checked })}/>날짜 표시</label>
        <label className="home-check-option"><input type="checkbox" checked={!!design.seconds} onChange={e => update({ seconds: e.target.checked })}/>
          {design.clockFace === 'analog' ? '초침 표시' : '초 표시'}</label>
      </div>
      {design.clockFace === 'analog' && <label className="home-check-option"><input type="checkbox"
        checked={!design.hideDigital} onChange={e => update({ hideDigital: !e.target.checked })}/>숫자 시간 함께 표시</label>}
      <label>시계 이름<input type="text" value={item.title || ''} maxLength={24}
        placeholder={item.city && item.city !== 'Asia/Seoul' ? clockCities[item.city] : '선택 사항'} onChange={e => change({ title: e.target.value })}/></label>
    </>}
    {kind === 'timetable' ? <TimetableOptions slots={slots} design={design} update={update}/> :
      <div><h4>빠른 스타일</h4><div className="home-finishes">
        {keys(finishes).map(key => {
          const [name, tint, accent, shape, effect, pattern] = finishes[key]
          return <button key={key} onClick={() => change({
            tint, shape, design: normalizeDesign({ ...design, accent, effect, pattern }),
            ...(landscape && (!item.art || item.art === 'hills') ? { art: 'none' } : {}),
            ...(kind === 'memo' ? { lined: pattern === 'plain' } : {})
          })}>
            <span data-shape={shape} data-texture={pattern} style={{ '--swatch': tint, color: accent } as CSSProperties}>
              <WorkIcon name={icon} size={19}/>
            </span>{name}
          </button>
        })}
      </div></div>}
    {['memo', 'checklist', 'countdown', 'timer', 'shortcuts', 'deadlines', 'timetable'].includes(kind) &&
      <label>제목<input type="text" value={item.title || ''} placeholder={kind === 'timetable' ? '비워 두면 제목 숨기기' : label} maxLength={40} onChange={e => change({ title: e.target.value })}/></label>}
    {kind === 'countdown' && <div><h4>기준일</h4><DatePicker label="디데이 기준일" value={item.date || ''} onChange={date => change({ date })}/></div>}
    {kind === 'banner' && <label>문구<textarea value={item.text || ''} placeholder="오늘도 좋은 하루 보내세요" maxLength={140}
      onChange={e => change({ text: e.target.value })}/></label>}
    {landscape && <Choices label="배경 그림" options={illustrations} value={item.art || 'hills'} choose={art => change({ art })}/>}
    {(landscape || stat || kind === 'memo' || kind === 'countdown') &&
      <Choices label="글자 정렬" options={alignments} value={item.align || 'left'}
        choose={align => change({ align: align === 'left' ? undefined : align })}/>}
    {(stat || ['checklist', 'timer', 'memo', 'shortcuts', 'deadlines', 'countdown'].includes(kind)) &&
      <label className="home-check-option"><input type="checkbox" checked={!design.hideIcon} onChange={e => update({ hideIcon: !e.target.checked })}/>아이콘 표시</label>}
    {kind === 'checklist' && <label className="home-check-option"><input type="checkbox" checked={!design.hideProgress} onChange={e => update({ hideProgress: !e.target.checked })}/>진행 막대 표시</label>}
    {kind === 'timer' && <Choices label="남은 시간 표시" options={timerStyles}
      value={design.timerStyle || 'ticks'} choose={timerStyle => update({ timerStyle })}/>}
    {kind === 'calendar' && <>
      <Choices label="달력 보기" options={{ month: '월간', week: '주간' }}
        value={design.weekOnly ? 'week' : 'month'} choose={mode => update({ weekOnly: mode === 'week' })}/>
      <Choices label="한 주의 시작" options={{ sunday: '일요일', monday: '월요일' }}
        value={design.mondayFirst ? 'monday' : 'sunday'} choose={day => update({ mondayFirst: day === 'monday' })}/>
      {design.weekOnly && <label className="home-check-option"><input type="checkbox"
        checked={!design.hideAgenda} onChange={e => update({ hideAgenda: !e.target.checked })}/>주간 일정 목록 표시</label>}
    </>}
    {kind === 'calendar' && <Choices label="오늘 표시" options={{ circle: '원형', square: '사각형' }}
      value={design.squareDays ? 'square' : 'circle'} choose={mode => update({ squareDays: mode === 'square' })}/>}
    {kind === 'shortcuts' && <Choices label="메뉴 아이콘" options={{ multi: '여러 색', single: '강조색' }}
      value={design.monochrome ? 'single' : 'multi'} choose={mode => update({ monochrome: mode === 'single' })}/>}
    {kind === 'countdown' && <>
      <Choices label="기간 표시" options={{ days: '디데이', weeks: '주와 일' }}
        value={design.asWeeks ? 'weeks' : 'days'} choose={mode => update({ asWeeks: mode === 'weeks' })}/>
      <label className="home-check-option"><input type="checkbox" checked={!design.hideDate} onChange={e => update({ hideDate: !e.target.checked })}/>날짜 표시</label>
    </>}
    {kind === 'timer' && <label>집중 시간<select value={item.minutes || 25}
      onChange={e => change({ minutes: Number(e.target.value), endsAt: undefined, remaining: undefined })}>
      {[1, 5, 10, 15, 20, 25, 30, 40, 45, 50, 60, 90, 120].map(n => <option key={n} value={n}>{n}분</option>)}
    </select></label>}
    {kind === 'shortcuts' && <div><h4>표시할 메뉴</h4><div className="home-link-options">{keys(destinations).map(link =>
      <label key={link}><input type="checkbox" checked={links.includes(link)} disabled={links.length === 1 && links[0] === link}
        onChange={e => change({ links: e.target.checked ? [...links, link] : links.filter(id => link !== id) })}/>{destinations[link][0]}</label>)}
    </div></div>}
    <div className="home-option-section">글자와 카드</div>
    <Choices label="글꼴" options={fonts} value={item.font || 'normal'} choose={font => change({ font })}/>
    <Choices label="글자 크기" options={textSizes} value={design.size || 'normal'} choose={size => update({ size })}/>
    {kind !== 'timetable' && <Colors label="강조색" value={design.accent} choose={accent => update({ accent })}/>}
    <Colors label="카드 색상" value={item.tint} choose={tint => change({ tint })}/>
    <Choices label="모양" options={{ inherit: '공통', ...shapes }} value={item.shape || 'inherit'}
      choose={shape => change({ shape: shape === 'inherit' ? undefined : shape })}/>
    <Choices label="카드 효과" options={{ inherit: '공통', ...effects }} value={design.effect || 'inherit'}
      choose={effect => update({ effect: effect === 'inherit' ? undefined : effect })}/>
    {kind === 'memo' ? <Choices label="종이 무늬" options={{ plain: '단색', lined: '줄', mist: '안개', dots: '도트', grid: '격자' }}
      value={item.lined ? 'lined' : design.pattern || 'plain'} choose={key => change({
        lined: key === 'lined', design: normalizeDesign({ ...design, pattern: key === 'lined' ? undefined : key })
      })}/> : <Choices label="카드 무늬" options={backgrounds} value={design.pattern || 'plain'} choose={pattern => update({ pattern })}/>}
    <div className="home-option-section">크기와 배치</div>
    <div><h4>너비</h4><div className="home-choices">
      {widths.map((width, i) => <button key={width} aria-pressed={width === item.width}
        onClick={() => change({ width })}>{['¼', '⅓', '½', '⅔', '¾', '전체'][i]}</button>)}
    </div></div>
    {item.position && <button className="home-autoflow" onClick={() => change({ position: undefined })}><WorkIcon name="restore" size={14}/>자동 배치로 되돌리기</button>}
    <label className="home-check-option"><input type="checkbox" checked={!!item.newRow}
      onChange={e => change({ newRow: e.target.checked })}/>새 줄에서 시작</label>
    <div><h4>높이 <small>{item.height ? item.height + ' px' : '자동'}</small></h4>
      <div className="home-height"><input type="range" min={100} max={800} step={10} value={item.height || 200}
        aria-label="위젯 높이" onChange={e => change({ height: Number(e.target.value) })}/>
        <button aria-pressed={!item.height} onClick={() => change({ height: 0 })}>자동</button></div>
    </div>
    <button className="home-remove" onClick={remove}><WorkIcon name="close" size={16}/>홈에서 빼기</button>
  </>
}
