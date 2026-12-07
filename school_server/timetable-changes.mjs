import { timetableRoster } from './timetables.mjs'

export function installTimetableChanges(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS timetable_changes (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, reason TEXT NOT NULL, legs TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at TEXT NOT NULL, cancelled_by TEXT, cancelled_at TEXT
  )`)
}

export function requireTimetableManager(user, check) {
  check(['admin', 'timetable_manager'].includes(user.role), '시간표 관리자 권한이 필요합니다.', 403)
}

export function timetableDate(value, check) {
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), '날짜를 확인해 주세요.')
  const date = new Date(value + 'T00:00:00Z')
  check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value, '날짜를 확인해 주세요.')
  return date
}

function allChanges(db) {
  return db.prepare(`SELECT id,kind,reason,legs,created_by AS createdBy,created_at AS createdAt,
    cancelled_by AS cancelledBy,cancelled_at AS cancelledAt FROM timetable_changes ORDER BY created_at DESC,id`).all()
    .map(row => ({ ...row, legs: JSON.parse(row.legs) }))
}

export function timetableDay(db, date, check) {
  const day = timetableDate(date, check).getUTCDay()
  const roster = timetableRoster(db)
  const changes = allChanges(db).filter(change => change.legs.some(leg => leg.date === date))
  const rows = roster.rows.map(row => {
    const slots = day > 0 && day < 6 ? row.slots.slice((day - 1) * 7, day * 7) : Array(7).fill('')
    const annotations = Array(7).fill(null)
    for (const change of changes.filter(item => !item.cancelledAt)) {
      for (const leg of change.legs.filter(item => item.number === row.number && item.date === date)) {
        slots[leg.period - 1] = leg.after
        annotations[leg.period - 1] = { ...leg, changeId: change.id }
      }
    }
    return { ...row, slots, annotations }
  })
  return { date, revision: roster.revision, rows, changes }
}

export function personalWeek(db, userId, date, check) {
  const start = timetableDate(date, check)
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7)
  const dates = Array.from({ length: 5 }, (_, index) => new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10))
  const days = dates.map(day => timetableDay(db, day, check).rows.find(row => row.userId === userId))
  return { dates, slots: days[0] ? days.flatMap(row => row.slots) : null, annotations: days.flatMap(row => row?.annotations ?? Array(7).fill(null)) }
}

// Run in the caller's transaction together with the revision check and all writes.
export function createTimetableChange(db, input, user, check) {
  requireTimetableManager(user, check)
  check(typeof input.id === 'string' && /^[0-9a-f-]{36}$/i.test(input.id), '변경 요청 번호를 확인해 주세요.')
  const existing = db.prepare('SELECT id FROM timetable_changes WHERE id=?').get(input.id)
  if (existing) return { id: existing.id }
  check(input.revision === timetableRoster(db).revision, '시간표가 변경되었습니다. 새로고침 후 다시 선택해 주세요.', 409)
  check(['cover', 'cancel', 'exchange'].includes(input.kind), '변경 종류를 선택해 주세요.')
  check(typeof input.reason === 'string' && input.reason.trim().length <= 300, '사유는 300자 이내로 입력해 주세요.')
  function cell(number, date, period) {
    const day = timetableDate(date, check).getUTCDay()
    check(day >= 1 && day <= 5 && Number.isInteger(period) && period >= 1 && period <= 7, '월~금 1~7교시를 선택해 주세요.')
    const row = timetableDay(db, date, check).rows.find(item => item.number === number)
    check(row && row.userId && db.prepare('SELECT active FROM users WHERE id=?').get(row.userId)?.active, '사용 중인 계정에 연결된 교사를 선택해 주세요.')
    check(!row.annotations[period - 1], '이미 변경된 교시입니다. 기존 변경을 취소한 뒤 등록해 주세요.', 409)
    return { number, name: row.name, userId: row.userId, date, period, before: row.slots[period - 1], after: '', label: '', peer: '' }
  }
  const first = cell(input.number, input.date, input.period)
  check(first.before.trim(), '수업이 있는 교시를 선택해 주세요.')
  const legs = [first]
  if (input.kind === 'cancel') first.label = '결강'
  else {
    check(input.targetNumber !== input.number, '다른 교사를 선택해 주세요.')
    const exchange = input.kind === 'exchange'
    const second = cell(input.targetNumber, exchange ? input.targetDate : input.date, exchange ? input.targetPeriod : input.period)
    first.peer = second.name; second.peer = first.name
    if (exchange) {
      check(second.before.trim(), '교환할 수업이 있는 교시를 선택해 주세요.')
      if (first.date === second.date && first.period === second.period) {
        first.after = second.before; second.after = first.before
        first.label = second.label = '교환'
        legs.push(second)
      } else {
        const firstDestination = cell(first.number, second.date, second.period)
        const secondDestination = cell(second.number, first.date, first.period)
        check(!firstDestination.before.trim() && !secondDestination.before.trim(), '교환받을 시간에 다른 수업이 있습니다. 공강인 교시를 선택해 주세요.', 409)
        first.label = second.label = '교환 전'
        firstDestination.after = second.before; firstDestination.label = '교환'; firstDestination.peer = second.name
        secondDestination.after = first.before; secondDestination.label = '교환'; secondDestination.peer = first.name
        legs.push(second, firstDestination, secondDestination)
      }
    } else {
      check(!second.before.trim(), '대체 교사에게 같은 시간의 수업이 있습니다.', 409)
      first.label = '결강'; second.label = '보강'; second.after = first.before
      legs.push(second)
    }
  }
  db.prepare('INSERT INTO timetable_changes (id,kind,reason,legs,created_by,created_at) VALUES (?,?,?,?,?,?)')
    .run(input.id, input.kind, input.reason.trim(), JSON.stringify(legs), user.id, new Date().toISOString())
  db.exec('UPDATE timetable_import SET revision=revision+1 WHERE id=1')
  return { id: input.id }
}

export function cancelTimetableChange(db, input, user, check) {
  requireTimetableManager(user, check)
  const row = db.prepare('SELECT cancelled_at FROM timetable_changes WHERE id=?').get(input.id)
  check(row, '변경 기록을 찾을 수 없습니다.', 404)
  if (row.cancelled_at) return { ok: true }
  check(input.revision === timetableRoster(db).revision, '시간표가 변경되었습니다. 새로고침 후 다시 확인해 주세요.', 409)
  db.prepare('UPDATE timetable_changes SET cancelled_by=?,cancelled_at=? WHERE id=?').run(user.id, new Date().toISOString(), input.id)
  db.exec('UPDATE timetable_import SET revision=revision+1 WHERE id=1')
  return { ok: true }
}

export function protectChangedTimetables(db, rows, check) {
  const roster = timetableRoster(db).rows
  for (const change of allChanges(db).filter(item => !item.cancelledAt)) {
    for (const leg of change.legs) {
      const before = roster.find(row => row.number === leg.number)
      const after = rows.find(row => row?.number === leg.number)
      const index = (new Date(leg.date + 'T00:00:00Z').getUTCDay() - 1) * 7 + leg.period - 1
      check(after && before && after.userId === before.userId && Array.isArray(after.slots) && after.slots[index] === before.slots[index],
        `${leg.name}의 ${leg.date} ${leg.period}교시 변경 기록이 있습니다. 해당 변경을 취소한 뒤 기본 시간표를 수정해 주세요.`, 409)
    }
  }
}
