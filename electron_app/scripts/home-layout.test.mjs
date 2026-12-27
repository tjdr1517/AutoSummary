import test from 'node:test'
import assert from 'node:assert/strict'
import { clockReader, koreanTime } from '../src/renderer/src/clock-time.ts'
import { clockCities, duplicateWidget } from '../src/renderer/src/home-layout.ts'
import { calendarAgenda } from '../src/renderer/src/date-utils.ts'
import { pickerDays, pickerWeek } from '../src/renderer/src/date-picker-utils.ts'
import { arrangeHome, dropAt, edgeSpeed, placeWidget, resizeStops } from '../src/renderer/src/home-grid.ts'
import { applyLayout, dayLabel, defaultLayout, isOriginal, lessonColors, moveWidget, newWidget, parseLayout, resetWidgetDesign, themeStyle, widths } from '../src/renderer/src/home-layout.ts'

test('시계가 각 도시의 날짜, 자정과 서머타임을 표시한다', () => {
  const midnight = Date.parse('2026-12-14T15:00:02Z')
  for (const zone of Object.keys(clockCities)) assert.equal(clockReader(zone)(midnight).second, '02')
  const seoul = clockReader('Asia/Seoul')
  assert.deepEqual(seoul(midnight), { hour: '00', minute: '00', second: '02', period: '오전', date: '12월 15일 화요일' })
  const ny = clockReader('America/New_York')
  assert.deepEqual(ny(midnight), { hour: '10', minute: '00', second: '02', period: '오전', date: '12월 14일 월요일' })
  assert.equal(ny(Date.parse('2026-07-14T15:00:02Z')).hour, '11')
  assert.equal(seoul(midnight + 43200000).period, '오후')
  assert.deepEqual(koreanTime(0, 0), { hour: '열두 시', minute: '정각' })
  assert.deepEqual(koreanTime(13, 10), { hour: '한 시', minute: '십 분' })
  assert.deepEqual(koreanTime(23, 59), { hour: '열한 시', minute: '오십구 분' })
})

test('여러 시계와 기존 시계가 함께 저장되고 배치 복원 후에도 도시와 개별 옵션을 유지한다', () => {
  let layout = defaultLayout()
  const old = { ...newWidget('clock'), id: 'clock', art: 'stars', twelveHour: true }
  const design = { clockFace: 'analog', dial: 'roman', seconds: true }
  const clock = { ...newWidget('clock'), design, city: 'Europe/London' }
  const bad = { ...newWidget('clock'), city: 'unknown', design: { clockFace: 'invalid', dial: 'bad', seconds: 'true' } }
  const legacyTimer = { ...newWidget('timer'), design: { hideDial: true } }
  layout.widgets.push(old, clock, bad, legacyTimer)
  layout = parseLayout(JSON.stringify(applyLayout(layout, 'original')))
  assert.ok(isOriginal(layout))
  const [first, second, third, timer] = layout.stored
  assert.equal(new Set([first.id, second.id, third.id]).size, 3)
  assert.equal(first.art, 'stars')
  assert.equal(first.twelveHour, true)
  assert.deepEqual(second.design, design)
  assert.equal({ ...second, ...resetWidgetDesign('clock') }.city, 'Europe/London')
  assert.equal(third.city, undefined)
  assert.equal(third.design, undefined)
  assert.deepEqual(timer.design, { timerStyle: 'digits' })
})

test('주간 달력과 월간 달력은 시작 요일에 맞춰 연도와 월 경계를 넘는다', () => {
  assert.equal(pickerDays('2026-02-01')[0], '2026-02-01')
  assert.equal(pickerDays('2026-02-01', true)[0], '2026-01-26')
  assert.equal(pickerDays('2026-02-01', true).length, 42)
  assert.deepEqual(pickerWeek('2027-01-01', true), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'])
  assert.equal(pickerWeek('2027-01-01')[0], '2026-12-27')
  assert.equal(dayLabel('2027-01-16', '2026-12-30', true), '2주 3일 남음')
  assert.equal(dayLabel('2027-01-16', '2027-01-16', true), 'D-Day')
  assert.equal(dayLabel('2027-01-16', '2027-01-23', true), '1주 지남')
})

test('주간 목록은 여러 날에 걸친 일정을 한 번만 표시하고 날짜와 시간에 따라 정렬한다', () => {
  const agenda = calendarAgenda([
    { title: '회의', date: '2026-12-15', timeText: '14:30' },
    { title: '워크숍', date: '2026-12-13', endDate: '2026-12-16', allDay: true },
    { title: '수업', date: '2026-12-15', timeText: '09:30' },
    { title: '지난주', date: '2026-12-12', endDate: '2026-12-14', allDay: true },
    { title: '다음 주', date: '2026-12-21' }
  ], '2026-12-14', '2026-12-20')
  assert.equal(agenda[0].date, '2026-12-14')
  assert.deepEqual(agenda.map(row => row.event.title), ['워크숍', '수업', '회의'])
})

test('위젯을 복제하면 스타일과 내용은 유지하고 위치와 타이머 동작은 초기화한다', () => {
  const timer = { ...newWidget('timer'), minutes: 15, title: '독서', endsAt: 10000, position: { x: 2, y: 4, priority: 1 }, design: { timerStyle: 'ring' } }
  const copy = duplicateWidget(timer)
  assert.notEqual(timer.id, copy.id)
  assert.equal(copy.minutes, 15)
  assert.equal(copy.title, '독서')
  assert.equal(copy.position, undefined)
  assert.equal(copy.endsAt, undefined)
  assert.deepEqual(copy.design, timer.design)
})

test('시간표만 꾸민 경우도 새로 열면 복원되고 스타일만 초기화할 수 있다', () => {
  const layout = defaultLayout()
  const design = { cells: 'blocks', subjects: { 국어: '#254ba1' }, density: 'compact', hideDetails: true, hideWeekNav: true, size: 'large' }
  layout.widgets.at(-1).design = design
  const restored = parseLayout(JSON.stringify(layout))
  assert.ok(!isOriginal(restored))
  const tt = restored.widgets.at(-1)
  assert.deepEqual(tt.design, design)
  assert.deepEqual(applyLayout(restored, 'planner').widgets.find(w => w.kind === 'timetable').design, design)
  Object.assign(tt, resetWidgetDesign('timetable'))
  assert.ok(isOriginal(restored))
  tt.font = 'serif'
  assert.ok(!isOriginal(restored))
  const memo = { ...newWidget('memo'), text: '연구 모임', title: '준비할 일', design, width: 9, position: { x: 1, y: 140, priority: 1 } }
  Object.assign(memo, resetWidgetDesign('memo'))
  assert.equal(memo.text, '연구 모임')
  assert.equal(memo.title, '준비할 일')
  assert.equal(memo.lined, true)
  assert.equal(memo.width, 9)
  assert.equal(memo.position.y, 140)
})

test('과목은 첫 줄을 기준으로 반과 교실에 상관없이 같은 색을 쓰며 저장값을 검증한다', () => {
  const slots = ['국어\n1-1', ' 국어 \n2-1', '', '독서\n도서관', 'constructor', '__proto__']
  const layout = defaultLayout()
  layout.widgets.at(-1).design = { cells: 'bad', density: 'toString', accent: '#fff', hideTimes: 'yes',
    subjects: { 국어: '#eab542', 독서: 'url(test)', ['__proto__']: '#442277' } }
  const { design } = parseLayout(JSON.stringify(layout)).widgets.at(-1)
  assert.deepEqual(design, { subjects: { 국어: '#eab542', ['__proto__']: '#442277' } })
  const colors = lessonColors(slots, design.subjects)
  assert.equal(colors.size, 4)
  assert.equal(colors.get('국어'), '#eab542')
  assert.equal(colors.get('__proto__'), '#442277')
  assert.match(colors.get('constructor'), /^#[0-9a-f]{6}$/)
  assert.equal(colors.get('독서'), lessonColors(slots).get('독서'))
})

test('처음 여는 홈과 기본값 복원은 기존 카드와 조건부 공지·시간표를 유지한다', () => {
  const layout = parseLayout(null)
  assert.deepEqual(layout.widgets.map(w => w.kind), ['pending', 'today', 'reviews', 'compose', 'notices', 'timetable'])
  assert.ok(isOriginal(layout))
  assert.ok(isOriginal(parseLayout(JSON.stringify(layout))))
  assert.ok(!isOriginal({ ...layout, style: themeStyle('mint') }))
  assert.ok(!isOriginal({ ...layout, widgets: moveWidget(layout.widgets, 0, 2) }))
  assert.ok(isOriginal(applyLayout(applyLayout(layout, 'work'), 'original')))
})

test('추천 배치를 바꾸거나 초기화해도 여러 메모와 개인 위젯의 내용이 사라지지 않는다', () => {
  let layout = applyLayout(defaultLayout(), 'planner')
  const memo = layout.widgets.find(w => w.kind === 'memo')
  memo.text = '회의 자료'
  const second = { ...newWidget('memo'), text: '추가 메모' }
  layout.widgets.push(second)
  const items = [{ text: '수업 준비', done: true }]
  layout.widgets.find(w => w.kind === 'checklist').items = items
  for (const name of ['journal', 'work', 'original', 'planner', 'original']) {
    layout = parseLayout(JSON.stringify(applyLayout(layout, name)))
    const all = [...layout.widgets, ...layout.stored]
    assert.equal(all.length, new Set(all.map(w => w.id)).size)
    assert.equal(all.find(w => w.id === memo.id).text, '회의 자료')
    assert.equal(all.find(w => w.id === second.id).text, '추가 메모')
    assert.deepEqual(all.find(w => w.kind === 'checklist').items, items)
  }
  assert.ok(isOriginal(layout))
})

test('위젯 이동은 원본을 보존하고 순서와 개별 설정을 함께 저장한다', () => {
  const layout = defaultLayout()
  const first = layout.widgets[0]
  const widgets = moveWidget(layout.widgets, 0, 4)
  assert.equal(widgets[4], first)
  assert.equal(layout.widgets[0], first)
  assert.equal(moveWidget(widgets, 0, -1), widgets)
  widgets.push({ ...newWidget('memo'), tint: '#dd1212', height: 310, newRow: true, shape: 'leaf', text: '기록' })
  const restored = parseLayout(JSON.stringify({ ...layout, widgets }))
  assert.equal(restored.widgets.at(-1).height, 310)
  assert.equal(restored.widgets.at(-1).newRow, true)
  assert.equal(restored.widgets.at(-1).shape, 'leaf')
  assert.equal(restored.widgets.at(-1).text, '기록')
  assert.equal(restored.widgets.at(-1).tint, '#dd1212')
})

test('이상한 저장값으로 인한 레이아웃 손상을 방지한다', () => {
  const layout = defaultLayout()
  layout.style.paper = 'url(example)'
  layout.widgets[0].height = -50
  layout.widgets[0].width = 23
  const restored = parseLayout(JSON.stringify(layout))
  assert.equal(restored.style.paper, '')
  assert.equal(restored.widgets[0].width, 3)
  assert.equal(restored.widgets[0].height, 0)
  layout.widgets.push(layout.widgets[0])
  assert.throws(() => parseLayout(JSON.stringify(layout)))
  assert.throws(() => parseLayout('{'))
})

test('디데이는 자정과 연말, 윤일을 날짜 단위로 계산한다', () => {
  assert.equal(dayLabel('2028-03-01', '2028-02-28'), 'D-2')
  assert.equal(dayLabel('2027-01-01', '2027-01-01'), 'D-Day')
  assert.equal(dayLabel('2026-12-31', '2027-01-01'), 'D+1')
})

const size = { width: 880, gap: 16, timetable: 470, notices: 130 }
test('좁은 창의 크기 조절은 현재 열에서 실제로 표시할 수 있는 너비만 사용한다', () => {
  const clock = newWidget('clock')
  assert.deepEqual(resizeStops(clock, widths, 560, 0), [4, 6, 8, 12])
  assert.deepEqual(resizeStops(clock, widths, 560, 8), [4])
  assert.deepEqual(resizeStops(clock, widths, 390, 0), [6, 12])
  assert.deepEqual(resizeStops(newWidget('timetable'), widths, 390, 0), [12])
})

test('위젯 가장자리를 지나면 교환하지 않고 충분히 겹친 뒤에는 작은 흔들림을 무시한다', () => {
  const items = defaultLayout().widgets
  const boxes = arrangeHome(items, size)
  const slots = items.map(item => ({ item, ...boxes.get(item.id) }))
  const [origin, target] = slots
  const dest = (x, y = 0, last) => dropAt(slots, origin, { ...origin, x, y }, size.width, size.gap, last)
  assert.equal(dest(124).swap, undefined)
  const over = dest(180)
  assert.equal(over.swap, target)
  assert.equal(dest(131, 0, over).swap, target)
  assert.equal(dest(84, 0, over).swap, undefined)
  assert.equal(dest(224, 50).swap, undefined)
  assert.equal(dropAt(slots, undefined, { ...origin, x: 224 }, size.width, size.gap).swap, undefined)
})

test('열과 줄 경계에서 위치를 유지하고 포인터가 충분히 움직이면 다시 따라간다', () => {
  const item = newWidget('clock')
  const origin = { item, x: 0, y: 120, width: 4, height: 188 }
  const dest = (x, y, last) => dropAt([origin], origin, { ...origin, x, y }, size.width, size.gap, last)
  const aligned = dest(33, 125)
  assert.deepEqual(aligned, { x: 0, y: 120 })
  assert.deepEqual(dest(40, 131, aligned), aligned)
  assert.deepEqual(dest(50, 137, aligned), { x: 1, y: 137 })
  assert.deepEqual(dest(-20, -1), { x: 0, y: 0 })
  assert.deepEqual(dest(980, 245), { x: 8, y: 245 })
})

test('자동 스크롤은 가장자리에 가까워질 때 점진적으로 가속하고 최대 속도를 넘지 않는다', () => {
  assert.equal(edgeSpeed(70), 0)
  assert.ok(edgeSpeed(44) < edgeSpeed(24))
  assert.ok(edgeSpeed(24) < edgeSpeed(4))
  assert.equal(edgeSpeed(-12), edgeSpeed(0))
})

test('체크리스트가 길어져도 자동 배치된 다음 행의 시작 위치는 같다', () => {
  const { widgets } = applyLayout(defaultLayout(), 'journal')
  const checklist = widgets.find(w => w.kind === 'checklist')
  checklist.items = Array(6).fill({ text: '새 할 일', done: false })
  const boxes = arrangeHome(widgets, size)
  const memo = widgets.find(w => w.kind === 'memo')
  assert.equal(boxes.get(memo.id).height, boxes.get(checklist.id).height)
  assert.equal(boxes.get(widgets.find(w => w.kind === 'clock').id).y, boxes.get('shortcuts').y)
})

test('빈 공간에 놓은 위치가 저장되고 좁은 창에서 재배치한 뒤에도 복원된다', () => {
  const layout = defaultLayout()
  const memo = newWidget('memo')
  layout.widgets = placeWidget(layout.widgets, memo, 5, 720)
  const { widgets } = parseLayout(JSON.stringify(layout))
  const original = arrangeHome(widgets, size).get(memo.id)
  assert.equal(original.x, 5)
  assert.equal(original.y, 720)
  assert.equal(arrangeHome(widgets, { ...size, width: 320 }).get(memo.id).x, 0)
  assert.deepEqual(arrangeHome(widgets, size).get(memo.id), original)
  assert.ok(!isOriginal(layout))
  assert.ok(applyLayout(layout, 'planner').widgets.every(w => !w.position))
})

test('같은 크기의 카드 교환은 두 위치와 내용만 교환하고 원본을 변경하지 않는다', () => {
  const widgets = defaultLayout().widgets
  const swapped = placeWidget(widgets, widgets[0], 6, 0, widgets[2])
  assert.deepEqual(swapped.slice(0, 4).map(w => w.kind), ['reviews', 'today', 'pending', 'compose'])
  assert.equal(widgets[0].kind, 'pending')
  assert.equal(arrangeHome(swapped, size).get('pending').x, 6)
})

test('서로 다른 크기와 위치가 겹치면 최근 이동한 위젯을 우선하고 나머지는 빈 위치에 배치한다', () => {
  let widgets = applyLayout(defaultLayout(), 'planner').widgets
  const memo = newWidget('memo')
  const clock = widgets.find(w => w.kind === 'clock')
  widgets = placeWidget(widgets, memo, 4, 200)
  widgets = placeWidget(widgets, clock, 4, 200)
  const { x, y } = arrangeHome(widgets, size).get(clock.id)
  assert.deepEqual([x, y], [4, 200])
  for (const width of [300, 375, 530, 600, 690, 960]) {
    const boxes = [...arrangeHome(widgets, { ...size, width }).values()]
    for (const [index, a] of boxes.entries()) {
      assert.ok(a.x >= 0 && a.x + a.width <= 12 && Number.isFinite(a.y))
      for (const b of boxes.slice(index + 1)) {
        assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width ||
          a.y >= b.y + b.height + size.gap || b.y >= a.y + a.height + size.gap)
      }
    }
  }
})
