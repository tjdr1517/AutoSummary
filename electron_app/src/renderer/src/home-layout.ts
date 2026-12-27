export const widgetTypes = {
  memo: { label: '메모', icon: 'edit', width: 6 },
  checklist: { label: '체크리스트', icon: 'tasks', width: 6 },
  countdown: { label: '디데이', icon: 'star', width: 4 },
  clock: { label: '시계', icon: 'clock', width: 4 },
  calendar: { label: '달력', icon: 'calendar', width: 4 },
  timer: { label: '집중 타이머', icon: 'restore', width: 4 },
  banner: { label: '한마디', icon: 'smile', width: 12 },
  shortcuts: { label: '바로가기', icon: 'board', width: 6 },
  deadlines: { label: '마감 업무', icon: 'list', width: 6 },
  pending: { label: '진행할 업무', icon: 'tasks', width: 3 },
  today: { label: '오늘 마감', icon: 'calendar', width: 3 },
  reviews: { label: '내 확인 대기', icon: 'check', width: 3 },
  compose: { label: '새 쪽지', icon: 'edit', width: 3 },
  notices: { label: '확인할 공지', icon: 'announcement', width: 12 },
  timetable: { label: '내 시간표', icon: 'table', width: 12 }
}
export type WidgetKind = keyof typeof widgetTypes
export const originalWidgets = ['pending', 'today', 'reviews', 'compose', 'notices', 'timetable'] as const
export type OriginalKind = typeof originalWidgets[number]
export const repeatable: WidgetKind[] = ['memo', 'checklist', 'countdown', 'banner', 'timer', 'clock']
export const destinations = {
  activity: ['알림', 'activity'], messages: ['쪽지', 'inbox'], tasks: ['업무', 'tasks'],
  calendar: ['캘린더', 'calendar'], links: ['링크 모음', 'link'], directory: ['조직도', 'people'],
  search: ['통합검색', 'search'], channels: ['채널', 'hash']
}
export type Destination = keyof typeof destinations
export const widths = [3, 4, 6, 8, 9, 12]
export const shapes = { square: '각진', soft: '기본', round: '둥근', leaf: '잎새' }
export const effects = { line: '테두리', raised: '그림자', glass: '유리' }
export const backgrounds = { plain: '단색', mist: '그라데이션', dots: '도트', grid: '격자' }
export const gaps = { tight: '좁게', normal: '보통', wide: '넓게' }
export const fonts = { normal: '기본', serif: '명조', mono: '고정폭' }
export const textSizes = { small: '작게', normal: '보통', large: '크게' }
export const cellStyles = { lines: '기본', blocks: '파스텔', stripe: '색 띠', grid: '격자' }
export const densities = { compact: '좁게', normal: '보통', roomy: '넓게' }
export const clockFaces = { scenic: '풍경', minimal: '미니멀', analog: '아날로그', flip: '플립', led: 'LED', korean: '한글' }
export const dialStyles = { numbers: '숫자', marks: '눈금', roman: '로마자' }
export const clockCities = {
  'Asia/Seoul': '서울', 'Asia/Tokyo': '도쿄', 'Asia/Shanghai': '상하이', 'Asia/Taipei': '타이베이',
  'Asia/Singapore': '싱가포르', 'Asia/Bangkok': '방콕', 'Asia/Kolkata': '뉴델리', 'Asia/Dubai': '두바이',
  'Australia/Sydney': '시드니', 'Pacific/Auckland': '오클랜드', 'Pacific/Honolulu': '호놀룰루',
  'Europe/London': '런던', 'Europe/Paris': '파리', 'Europe/Berlin': '베를린', 'Africa/Cairo': '카이로',
  'America/New_York': '뉴욕', 'America/Chicago': '시카고', 'America/Los_Angeles': '로스앤젤레스',
  'America/Vancouver': '밴쿠버', 'America/Sao_Paulo': '상파울루', UTC: '세계 표준시'
}
export const timerStyles = { ticks: '눈금', ring: '고리', bar: '막대', digits: '숫자' }
const displayFlags = ['hideTimes', 'hideDetails', 'hideWeekNav', 'hideDate', 'hideProgress', 'squareDays', 'monochrome',
  'hideIcon', 'seconds', 'hideDigital', 'mondayFirst', 'weekOnly', 'hideAgenda', 'asWeeks'] as const
export type WidgetDesign = Partial<Record<typeof displayFlags[number], boolean>> & {
  clockFace?: keyof typeof clockFaces
  dial?: keyof typeof dialStyles
  timerStyle?: keyof typeof timerStyles
  accent?: string
  size?: keyof typeof textSizes
  effect?: keyof typeof effects
  pattern?: keyof typeof backgrounds
  cells?: keyof typeof cellStyles
  density?: keyof typeof densities
  subjects?: Record<string, string>
}
export const illustrations = { hills: '언덕', stars: '별자리', flowers: '꽃밭', none: '없음' }
export const alignments = { left: '왼쪽', center: '가운데', right: '오른쪽' }
export const themes = {
  basic: ['기본', '', '', 'plain', 'soft', 'line'],
  lilac: ['라일락', '#8260cb', '#e8dcff', 'mist', 'round', 'glass'],
  sea: ['바다', '#2377b6', '#d4eaff', 'mist', 'soft', 'raised'],
  mint: ['새싹', '#168067', '#cdeedc', 'dots', 'leaf', 'line'],
  peach: ['살구', '#c55c32', '#ffe1c6', 'mist', 'round', 'raised'],
  rose: ['장미', '#c14978', '#ffdaea', 'dots', 'round', 'glass'],
  sand: ['모눈종이', '#94683b', '#f1e4c2', 'grid', 'square', 'line'],
  ink: ['잉크', '#485877', '#cad4e2', 'plain', 'square', 'raised']
} as const
export type ThemeName = keyof typeof themes
export type HomeStyle = {
  theme: ThemeName
  accent: string
  paper: string
  background: keyof typeof backgrounds
  shape: keyof typeof shapes
  effect: keyof typeof effects
  gap: keyof typeof gaps
}
export type Widget = {
  id: string
  kind: WidgetKind
  width: number
  height: number
  newRow?: boolean
  position?: { x: number; y: number; priority: number }
  title?: string
  tint?: string
  design?: WidgetDesign
  shape?: keyof typeof shapes
  text?: string
  font?: keyof typeof fonts
  art?: keyof typeof illustrations
  align?: keyof typeof alignments
  lined?: boolean
  items?: { text: string; done: boolean }[]
  date?: string
  links?: Destination[]
  twelveHour?: boolean
  city?: keyof typeof clockCities
  minutes?: number
  remaining?: number
  endsAt?: number
}
export type HomeLayout = { style: HomeStyle; widgets: Widget[]; stored: Widget[] }

export function themeStyle(theme: ThemeName): HomeStyle {
  const [, accent, paper, background, shape, effect] = themes[theme]
  return { theme, accent, paper, background, shape, effect, gap: 'normal' }
}

export function newWidget(kind: WidgetKind): Widget {
  const id = repeatable.includes(kind) ? crypto.randomUUID() : kind
  const widget: Widget = { id, kind, width: widgetTypes[kind].width, height: 0 }
  if (kind === 'memo') return { ...widget, tint: '#eab542', lined: true }
  if (kind === 'shortcuts') widget.links = ['activity', 'messages', 'calendar', 'links']
  return widget
}

export function defaultLayout(stored: Widget[] = []): HomeLayout {
  return { style: themeStyle('basic'), widgets: originalWidgets.map(newWidget), stored }
}

export function duplicateWidget(item: Widget): Widget {
  return {
    ...item, id: crypto.randomUUID(), position: undefined, newRow: false,
    endsAt: undefined, remaining: undefined
  }
}

// Keep the widget's text, dates, links, timer state and placement intact.
export function resetWidgetDesign(kind: WidgetKind): Partial<Widget> {
  const defaults = newWidget(kind)
  return {
    design: undefined, tint: defaults.tint, lined: defaults.lined, shape: undefined,
    align: undefined, art: undefined, font: undefined, twelveHour: undefined
  }
}

const lessonPalette = ['#358975', '#8467ce', '#d87a3c', '#3977cc', '#ca5c82', '#7c9535', '#3596b3', '#b06847']
export function lessonColors(slots: string[], overrides?: Record<string, string>) {
  const colors = new Map<string, string>()
  for (const slot of slots) {
    const name = slot?.split('\n', 1)[0].trim()
    if (!name || colors.has(name)) continue
    const custom = overrides && Object.hasOwn(overrides, name) && overrides[name]
    colors.set(name, custom || lessonPalette[colors.size % lessonPalette.length])
  }
  return colors
}

export function isOriginal(layout: HomeLayout): boolean {
  const base = defaultLayout()
  return (Object.keys(base.style) as (keyof HomeStyle)[]).every(key => layout.style[key] === base.style[key]) &&
    layout.widgets.length === base.widgets.length && layout.widgets.every((item, index) => {
      const original = base.widgets[index]
      return item.kind === original.kind && item.width === original.width && !item.height && !item.tint && !item.shape &&
        !item.newRow && !item.position && !item.design && (!item.font || item.font === 'normal') && !item.align && !item.title
    })
}

export function moveWidget(widgets: Widget[], from: number, to: number): Widget[] {
  if (from === to || !widgets[from] || !widgets[to]) return widgets
  const next = widgets.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export const layouts = {
  original: '기본 홈',
  work: '업무 중심',
  planner: '데일리 플래너',
  journal: '감성 노트'
}
export type LayoutName = keyof typeof layouts
const presets: Record<Exclude<LayoutName, 'original'>, [ThemeName, ...[WidgetKind, number][]]> = {
  work: ['sea', ['pending', 3], ['today', 3], ['reviews', 3], ['compose', 3], ['notices', 12],
    ['deadlines', 6], ['checklist', 6], ['timetable', 12], ['shortcuts', 12]],
  planner: ['mint', ['clock', 4], ['countdown', 4], ['timer', 4], ['calendar', 4], ['checklist', 4],
    ['memo', 4], ['notices', 12], ['timetable', 12]],
  journal: ['lilac', ['banner', 12], ['memo', 6], ['checklist', 6], ['clock', 4], ['countdown', 4],
    ['shortcuts', 4], ['notices', 12], ['timetable', 12]]
}

// Keep personal writing when switching layouts, even when a preset has fewer cards.
export function applyLayout(current: HomeLayout, name: LayoutName): HomeLayout {
  const stored = [...current.widgets.filter(w => repeatable.includes(w.kind)), ...current.stored]
  if (name === 'original') return defaultLayout(stored)
  const [theme, ...entries] = presets[name]
  const widgets = entries.map(([kind, width]) => {
    const index = stored.findIndex(item => item.kind === kind)
    const widget = index < 0 ? current.widgets.find(item => item.kind === kind) ?? newWidget(kind) : stored.splice(index, 1)[0]
    return { ...widget, width, height: 0, newRow: false, position: undefined }
  })
  return { style: themeStyle(theme), widgets, stored }
}

function color(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : ''
}
function known<T extends object>(options: T, key: unknown): key is keyof T {
  return typeof key === 'string' && Object.hasOwn(options, key)
}
export function normalizeDesign(value?: WidgetDesign): WidgetDesign | undefined {
  if (!value || typeof value !== 'object') return
  const result: WidgetDesign = {}
  if (color(value.accent)) result.accent = value.accent
  if (known(textSizes, value.size) && value.size !== 'normal') result.size = value.size
  if (known(effects, value.effect)) result.effect = value.effect
  if (known(backgrounds, value.pattern) && value.pattern !== 'plain') result.pattern = value.pattern
  if (known(cellStyles, value.cells) && value.cells !== 'lines') result.cells = value.cells
  if (known(densities, value.density) && value.density !== 'normal') result.density = value.density
  if (known(clockFaces, value.clockFace) && value.clockFace !== 'scenic') result.clockFace = value.clockFace
  if (known(dialStyles, value.dial) && value.dial !== 'numbers') result.dial = value.dial
  if (known(timerStyles, value.timerStyle)) {
    if (value.timerStyle !== 'ticks') result.timerStyle = value.timerStyle
  } else if ('hideDial' in value && value.hideDial === true) result.timerStyle = 'digits'
  for (const key of displayFlags) if (value[key] === true) result[key] = true
  if (value.subjects && typeof value.subjects === 'object' && !Array.isArray(value.subjects)) {
    const entries = Object.entries(value.subjects).filter(([name, hex]) => name.trim() && name.length <= 200 && color(hex))
    if (entries.length) result.subjects = Object.fromEntries(entries)
  }
  return Object.keys(result).length ? result : undefined
}
export function parseLayout(raw: string | null): HomeLayout {
  if (!raw) return defaultLayout()
  const value = JSON.parse(raw)
  if (!value?.style || !Array.isArray(value.widgets) || !Array.isArray(value.stored)) throw new Error('Invalid home layout')
  const s: HomeStyle = value.style
  const style = themeStyle(known(themes, s.theme) ? s.theme : 'basic')
  style.accent = color(s.accent)
  style.paper = color(s.paper)
  if (known(backgrounds, s.background)) style.background = s.background
  if (known(shapes, s.shape)) style.shape = s.shape
  if (known(effects, s.effect)) style.effect = s.effect
  if (known(gaps, s.gap)) style.gap = s.gap
  const ids = new Set<string>()
  function read(item: Widget): Widget {
    if (!item || !known(widgetTypes, item.kind) || typeof item.id !== 'string' || !/^[\w-]+$/.test(item.id) || ids.has(item.id)) {
      throw new Error('Invalid home widget')
    }
    ids.add(item.id)
    const pos = item.position
    return {
      id: item.id, kind: item.kind, newRow: item.newRow === true,
      position: pos && Number.isInteger(pos.x) && pos.x >= 0 && pos.x < 12 && Number.isSafeInteger(pos.y) &&
        pos.y >= 0 && pos.y <= 100000 && Number.isSafeInteger(pos.priority)
        ? { x: pos.x, y: pos.y, priority: pos.priority } : undefined,
      width: widths.includes(item.width) ? item.width : widgetTypes[item.kind].width,
      height: Number.isInteger(item.height) && item.height >= 100 && item.height <= 800 ? item.height : 0,
      tint: color(item.tint), shape: known(shapes, item.shape) ? item.shape : undefined,
      design: normalizeDesign(item.design),
      title: typeof item.title === 'string' ? item.title : '', text: typeof item.text === 'string' ? item.text : '',
      font: known(fonts, item.font) ? item.font : 'normal', lined: item.lined === true,
      art: known(illustrations, item.art) ? item.art : undefined,
      align: known(alignments, item.align) ? item.align : undefined,
      date: typeof item.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(item.date) && Number.isFinite(Date.parse(item.date)) ? item.date : '',
      items: Array.isArray(item.items) ? item.items.filter(task => typeof task?.text === 'string' && typeof task.done === 'boolean') : [],
      links: Array.isArray(item.links) ? item.links.filter(link => known(destinations, link)) : [],
      twelveHour: item.twelveHour === true,
      city: known(clockCities, item.city) ? item.city : undefined,
      minutes: item.minutes && Number.isInteger(item.minutes) && item.minutes > 0 && item.minutes <= 120 ? item.minutes : 25,
      remaining: Number.isFinite(item.remaining) ? item.remaining : undefined,
      endsAt: Number.isFinite(item.endsAt) ? item.endsAt : undefined
    }
  }
  return { style, widgets: value.widgets.map(read), stored: value.stored.map(read) }
}

export function dayLabel(date: string, today: string, asWeeks = false): string {
  const days = (Date.parse(date) - Date.parse(today)) / 86400000
  if (asWeeks && days !== 0) {
    const weeks = Math.floor(Math.abs(days) / 7)
    const rest = Math.abs(days) % 7
    return [weeks && weeks + '주', rest && rest + '일', days > 0 ? '남음' : '지남'].filter(Boolean).join(' ')
  }
  return days === 0 ? 'D-Day' : days < 0 ? 'D+' + -days : 'D-' + days
}
