import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { HomeAppearance, HomeLibrary, WidgetOptions } from './HomeOptions'
import { HomeWidget, linkedTimetable, type HomeData } from './HomeWidgets'
import { TimetableSample } from './TeacherTimetables'
import { applyLayout, defaultLayout, duplicateWidget, isOriginal, moveWidget, originalWidgets, parseLayout, repeatable,
  widgetTypes, type HomeLayout, type OriginalKind, type Widget } from './home-layout'
import { arrangeHome } from './home-grid'
import { useHomeDrag } from './use-home-drag'
import { calendarLabels } from './calendar-sources'
import { pickerWeek } from './date-picker-utils'
import { calendarAgenda } from './date-utils'
import type { HomeCalendar } from './HomeWidgets'
import { schoolDate } from './timetable-clock'
import { WorkIcon } from './work-icons'
import './home-dashboard.css'
import './widget-design.css'
import './home-clock.css'

type Change = (id: string, patch: Partial<Widget>) => void
type Tools = {
  select: (id: string) => void; selected?: string; showOptions: boolean
  remove: (item: Widget) => void; drag: ReturnType<typeof useHomeDrag>['preview']
}

function useCanvasSize(grid: React.RefObject<HTMLDivElement | null>, active: boolean, timetable: 'linked' | 'sample' | undefined) {
  const [size, setSize] = useState({ width: 900, timetable: 70 })
  useLayoutEffect(() => {
    const node = grid.current
    if (!node || !active) return
    const week = node.querySelector<HTMLElement>('.tt-home')
    const measure = () => {
      if (!node.clientWidth) return
      // Include the card border and round outward at fractional Electron zoom levels.
      const height = week ? Math.max(96, week.offsetHeight + 4) : 70
      setSize(last => last.width === node.clientWidth && last.timetable === height ?
        last : { width: node.clientWidth, timetable: height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    if (week) observer.observe(week)
    return () => observer.disconnect()
  }, [active, timetable, grid])
  return size
}

function Board({ layout, data, change, tools, onEdit, preview }: {
  layout: HomeLayout; data: HomeData; change: Change; tools?: Tools; onEdit?: () => void; preview?: boolean
}) {
  const grid = useRef<HTMLDivElement>(null)
  const originalLayout = !tools && isOriginal(layout)
  const timetable = layout.widgets.some(w => w.kind === 'timetable') ?
    linkedTimetable(data.original.timetable) ? 'linked' : tools?.showOptions && tools.selected === 'timetable' ? 'sample' : undefined
    : undefined
  const drag = tools?.drag
  const size = useCanvasSize(grid, !originalLayout && !drag, timetable)
  const [, tick] = useState(0)
  const { widgets, style } = layout
  const needsClock = !!data.calendar?.schoolEvents?.length || widgets.some(widget => ['calendar', 'countdown', 'deadlines'].includes(widget.kind))
  useEffect(() => {
    if (!needsClock) return
    let timer: number
    const sync = () => {
      window.clearTimeout(timer)
      tick(value => value + 1)
      timer = window.setTimeout(sync, 60000 - Date.now() % 60000)
    }
    sync()
    window.addEventListener('focus', sync)
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', sync) }
  }, [needsClock])
  const today = schoolDate()
  const week = !preview && !tools && <SchoolWeek calendar={data.calendar} today={today} />
  // Use the existing markup and styles verbatim until the layout actually changes.
  if (originalLayout) {
    const contents = <>
      <div className="hub-stats" role="group" aria-label="업무 현황과 바로가기">
        {data.original.pending}{data.original.today}{data.original.reviews}{data.original.compose}
      </div>
      {week}{data.original.notices}{data.original.timetable}
    </>
    return preview ? <div className="hub-page"><div className="hub-home-page" inert>{contents}</div></div>
      : <div className="hub-page hub-home-page">{contents}</div>
  }
  const visible = tools ? widgets : widgets.filter(item =>
    !Object.hasOwn(data.original, item.kind) || !!data.original[item.kind as OriginalKind])
  const gap = { tight: 10, normal: 16, wide: 24 }[style.gap]
  const dimensions = { ...size, gap, notices: data.original.notices ? 150 : 70 }
  const boxes = arrangeHome(visible, dimensions)
  const cards = drag?.addition ? [...visible, drag.addition] : visible
  if (drag?.addition) boxes.set(drag.id, arrangeHome([drag.addition], dimensions).get(drag.id)!)
  return <div className="hub-page home-board" data-pattern={style.background}
    data-gap={style.gap} data-edit={!!tools} style={{
      '--gap': gap + 'px', '--home-accent': style.accent || '#405f99', '--home-paper': style.paper || 'var(--bg)'
    } as CSSProperties}>
    {week}
    <div className="home-grid" ref={grid} inert={preview}>
      {tools && <div className="home-drop-target" aria-hidden="true" hidden/>}
      {cards.map(item => {
        const { kind, id, design } = item
        const original = originalWidgets.some(key => key === kind)
        const label = item.title || widgetTypes[kind].label
        const box = boxes.get(id)!
        const active = drag?.id === id
        return <div className="home-tile" key={id} data-id={id} data-kind={kind} data-width={item.width}
          data-x={box.x} data-y={box.y} data-span={box.width}
          data-shape={item.shape || style.shape} data-fixed={!!item.height}
          data-effect={design?.effect || style.effect} data-texture={design?.pattern} data-font={item.font} data-size={design?.size}
          data-align={item.align} data-cells={design?.cells} data-density={design?.density}
          data-hide-times={design?.hideTimes} data-hide-details={design?.hideDetails} data-hide-icon={design?.hideIcon}
          data-square-days={design?.squareDays} data-monochrome={design?.monochrome}
          data-selected={tools?.selected === id} data-dragging={active && !drag.resizing}
          data-resizing={active && drag.resizing} data-adding={active && !!drag.addition}
          style={{ gridColumn: `${box.x + 1} / span ${box.width}`, marginTop: box.y, height: box.height,
            '--tint': item.tint || undefined, '--widget-accent': design?.accent } as CSSProperties}>
          {tools && <div className="home-tile-actions">
            <button aria-label={label + ' 위젯 설정'} title="끌어서 이동" aria-pressed={tools.selected === id}
              onClick={() => tools.select(id)}><WorkIcon name="grip" size={15}/></button>
            {tools.selected !== id && <button className="home-customize" aria-label={label + ' 꾸미기'}
              onClick={() => tools.select(id)}><WorkIcon name="palette" size={14}/>꾸미기</button>}
            <button className="home-discard" aria-label={label + ' 홈에서 빼기'} title="홈에서 빼기"
              onClick={() => tools.remove(item)}><WorkIcon name="close" size={14}/></button>
          </div>}
          <div className="home-face" onClick={tools ? () => tools.select(id) : undefined}>
            <div className={original ? 'home-original' : 'home-widget'} inert={!!tools && kind !== 'memo' && kind !== 'checklist'}>
              {kind === 'timetable' && timetable === 'sample' ? <TimetableSample design={design} title={item.title}/> :
                <HomeWidget item={item} today={today} data={data} change={patch => change(id, patch)}/>}
            </div>
          </div>
          {tools && <span className="home-grip" title="끌어서 크기 조절"><svg width="14" height="14" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 12 12 3M8 12l4-4"/></svg></span>}
        </div>
      })}
    </div>
    {tools && <button className="home-insert" onClick={onEdit}><WorkIcon name="plus" size={16}/>위젯을 여기로 끌어 놓으세요</button>}
    {!tools && !visible.length && <div className="home-empty"><WorkIcon name="board" size={32}/>
      <p>표시할 위젯이 없습니다.</p>
      <button onClick={onEdit}>홈 편집</button>
    </div>}
  </div>
}

function updateItem(layout: HomeLayout, id: string, patch: Partial<Widget>): HomeLayout {
  return { ...layout, widgets: layout.widgets.map(item => item.id === id ? { ...item, ...patch } : item) }
}

const panels = { library: '위젯', appearance: '꾸미기', options: '설정' }
function HomeEditor({ initial, data, cancel, save }: {
  initial: HomeLayout; data: HomeData; cancel: () => void; save: (layout: HomeLayout) => void
}) {
  const [history, setHistory] = useState({ past: [] as HomeLayout[], draft: initial, future: [] as HomeLayout[] })
  const { past, draft, future } = history
  const [selected, setSelected] = useState('')
  const [panel, setPanel] = useState<keyof typeof panels>('library')
  const [preview, setPreview] = useState(false)
  const group = useRef({ key: '', time: 0 })
  const editor = useRef<HTMLDivElement>(null)
  const drag = useHomeDrag(draft.widgets, (widgets, id) => {
    apply({ ...draft, widgets })
    setSelected(id)
  })
  const index = draft.widgets.findIndex(widget => widget.id === selected)
  const current = draft.widgets[index]
  const active = panel === 'options' && !current ? 'library' : panel
  function apply(next: HomeLayout, key = '') {
    const now = Date.now()
    const merge = key && group.current.key === key && now - group.current.time < 650
    group.current = { key, time: now }
    setHistory({ past: merge ? past : [...past.slice(-39), draft], draft: next, future: [] })
  }
  function undo() {
    group.current.key = ''
    if (past.length) setHistory({ past: past.slice(0, -1), draft: past.at(-1)!, future: [draft, ...future] })
  }
  function redo() {
    group.current.key = ''
    if (future.length) setHistory({ past: [...past, draft], draft: future[0], future: future.slice(1) })
  }
  function select(id: string, reveal = false) {
    setSelected(id)
    setPanel('options')
    if (reveal) requestAnimationFrame(() => {
      editor.current?.querySelector('.home-tile[data-selected=true]')?.scrollIntoView({ block: 'nearest' })
    })
  }
  function add(item: Widget) {
    apply({ ...draft, widgets: [...draft.widgets, item], stored: draft.stored.filter(w => w.id !== item.id) })
    select(item.id, true)
  }
  function remove(item: Widget) {
    apply({ ...draft, widgets: draft.widgets.filter(w => w.id !== item.id),
      stored: repeatable.includes(item.kind) ? [item, ...draft.stored] : draft.stored })
    setPanel('library')
  }
  function move(from: number, to: number) {
    if (from === to) return
    const widgets = moveWidget(draft.widgets, from, to).map((item, i) =>
      ({ ...item, position: draft.widgets[i].position, newRow: draft.widgets[i].newRow }))
    apply({ ...draft, widgets })
    select(draft.widgets[from].id, true)
  }
  const change: Change = (id, patch) => {
    const field = Object.keys(patch)[0]
    const continuous = ['text', 'title', 'width', 'height', 'tint'].includes(field)
    if ('newRow' in patch) patch.position = undefined
    apply(updateItem(draft, id, patch), continuous ? id + field : '')
  }
  function replace(next: HomeLayout) {
    apply(next)
    setSelected(''); setPanel('library'); setPreview(false)
    editor.current?.querySelector('.home-board')?.scrollTo(0, 0)
  }
  return <div className="home-editor" ref={editor} onPointerDown={drag.begin} onClickCapture={event => {
    if (drag.ignoreClick.current && event.detail) { event.preventDefault(); event.stopPropagation() }
    drag.ignoreClick.current = false
  }} onKeyDown={event => {
    if (drag.preview || event.nativeEvent.isComposing || (event.target as Element).closest('textarea, input, select, [role=dialog]')) return
    if (event.key === 'Escape' && preview) setPreview(false)
    if (!event.ctrlKey && !event.metaKey) return
    if (event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo() }
    if (event.key.toLowerCase() === 'y') { event.preventDefault(); redo() }
  }}>
    <div className="home-toolbar">
      <strong><WorkIcon name="board" size={18}/>홈 편집</strong>
      <button title="실행 취소" aria-label="실행 취소" disabled={!past.length} onClick={undo}><WorkIcon name="undo" size={16}/></button>
      <button title="다시 실행" aria-label="다시 실행" disabled={!future.length} onClick={redo}><WorkIcon name="redo" size={16}/></button>
      <button onClick={() => replace(applyLayout(draft, 'original'))} className="home-reset" title="개인 위젯은 보관함으로 이동합니다" disabled={isOriginal(draft)}>
        <WorkIcon name="restore" size={15}/>기본값 복원
      </button>
      <button className="home-preview" aria-pressed={preview} onClick={() => setPreview(!preview)}><WorkIcon name={preview ? 'edit' : 'eye'} size={16}/>{preview ? '편집으로' : '미리보기'}</button>
      <button onClick={cancel}>취소</button>
      <button className="home-save" onClick={() => save(draft)}><WorkIcon name="check" size={16}/>저장</button>
    </div>
    <div className="home-workspace">
      <Board layout={draft} data={data} change={change}
        tools={preview ? undefined : { select, selected, showOptions: active === 'options', remove, drag: drag.preview }}
        preview={preview} onEdit={() => { setPanel('library'); editor.current?.querySelector('.home-controls')?.scrollTo(0, 0) }}/>
      {!preview && <aside className="home-inspector" aria-label="홈 편집 도구">
        <nav>{(Object.keys(panels) as (keyof typeof panels)[]).map(key => <button key={key}
          aria-pressed={active === key} disabled={key === 'options' && !current} onClick={() => setPanel(key)}>
          <WorkIcon name={{ library: 'tiles', appearance: 'palette', options: 'settings' }[key]} size={16}/>{panels[key]}</button>)}</nav>
        <div className="home-controls" key={active === 'options' ? selected : active}>
          {active === 'library' && <HomeLibrary layout={draft} update={replace} add={add}/>}
          {active === 'appearance' && <HomeAppearance style={draft.style} update={style => apply({ ...draft, style })}/>}
          {active === 'options' && current && <WidgetOptions item={current} index={index} length={draft.widgets.length}
            slots={linkedTimetable(data.original.timetable)?.props.slots}
            duplicate={repeatable.includes(current.kind) ? () => add(duplicateWidget(current)) : undefined}
            change={patch => change(current.id, patch)} move={to => move(index, to)} remove={() => remove(current)}/>}
        </div>
        <small><WorkIcon name="lock" size={13}/>이 PC의 내 학교 계정에만 저장됩니다.</small>
      </aside>}
    </div>
  </div>
}

function load(key: string) {
  try { return { layout: parseLayout(localStorage.getItem(key)), error: '' } }
  catch { return { layout: defaultLayout(), error: '저장된 홈을 읽을 수 없어 기본 홈을 표시합니다. 저장하면 이전 설정을 덮어씁니다.' } }
}

// The parent keys this component by school server and user ID.
export function HomeDashboard({ scope, editing, onEdit, data }: {
  scope: string; editing: boolean; onEdit: (edit: boolean) => void; data: HomeData
}) {
  const key = scope + ':home:v1'
  const [{ layout, error }, setState] = useState(() => load(key))
  function save(next: HomeLayout) {
    try {
      localStorage.setItem(key, JSON.stringify(next))
      setState({ layout: next, error: '' })
      onEdit(false)
    } catch {
      setState({ layout: editing ? layout : next, error: '홈을 저장하지 못했습니다. 창을 닫기 전에 작성한 내용을 복사하거나 다시 저장해 주세요.' })
    }
  }
  return <>
    {error && <div className="work-alert" role="alert">{error}
      {!editing && <button onClick={() => save(layout)}>다시 저장</button>}
    </div>}
    {editing ? <HomeEditor initial={layout} data={data} cancel={() => onEdit(false)} save={save}/> :
      <Board layout={layout} data={data} change={(id, patch) => save(updateItem(layout, id, patch))} onEdit={() => onEdit(true)}/>}
  </>
}

function SchoolWeek({calendar,today}:{calendar?:HomeCalendar;today:string}) {
  if (!calendar?.schoolEvents?.length) return null
  const days = pickerWeek(today,true)
  const week = calendarAgenda(calendar.schoolEvents,days[0],days[6])
  if (!week.length) return null
  return <section className="school-week" aria-label="이번 주 학교 일정">
    <header><strong>이번 주 학교 일정</strong><small>{days[0].slice(5).replace('-','.')} – {days[6].slice(5).replace('-','.')}</small></header>
    <div>{week.map(({date,event,time})=>{
      const item = event.schoolEvent!
      const name = calendar.groups?.find(group=>group.id===item.groupId)?.name || calendarLabels[item.kind]
      return <button key={item.id} data-calendar={item.kind} data-group={item.groupId} title={name+' · '+item.title} onClick={()=>calendar.openSchoolEvent?.(item.id)}>
        <small>{Number(date.slice(-2))}일 {'월화수목금토일'[days.indexOf(date)]} · {time || (item.allDay?'종일':'진행 중')} · {name}</small>
        <b>{item.title}</b>
      </button>
    })}</div>
  </section>
}
