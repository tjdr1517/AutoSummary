import { protectChangedTimetables } from './timetable-changes.mjs'
export function installTimetables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS timetable_import (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, source TEXT NOT NULL);
    INSERT OR IGNORE INTO timetable_import VALUES (1,0,'');
    CREATE TABLE IF NOT EXISTS teacher_timetables (number INTEGER PRIMARY KEY, name TEXT NOT NULL, slots TEXT NOT NULL, user_id TEXT UNIQUE REFERENCES users(id));`)
}
export function timetableRoster(db) {
  const meta = db.prepare('SELECT revision,source FROM timetable_import WHERE id=1').get()
  const rows = db.prepare('SELECT number,name,slots,user_id AS userId FROM teacher_timetables ORDER BY number').all()
  return { ...meta, rows: rows.map(row => ({ ...row, slots: JSON.parse(row.slots) })) }
}
export function personalTimetable(db, userId) {
  const row = db.prepare('SELECT slots FROM teacher_timetables WHERE user_id=?').get(userId)
  return row ? JSON.parse(row.slots) : null
}
export function timetableChoices(db, userId) {
  const rows = db.prepare('SELECT number,name FROM teacher_timetables WHERE user_id IS NULL ORDER BY name,number').all()
  const current = db.prepare('SELECT number,name FROM teacher_timetables WHERE user_id=?').get(userId) ?? null
  return { rows, current }
}

// Called within a write transaction so a switch releases the old timetable only if the new one is available.
export function selectTimetable(db, userId, input, check) {
  check(Number.isSafeInteger(input.number) && typeof input.name === 'string', '연결할 시간표를 선택해 주세요.')
  const target = db.prepare('SELECT name,user_id FROM teacher_timetables WHERE number=?').get(input.number)
  check(target && target.name === input.name, '시간표 목록이 바뀌었습니다. 다시 선택해 주세요.', 409)
  if (target.user_id === userId) return
  check(target.user_id === null, '다른 교사가 이 시간표를 먼저 연결했습니다. 목록에서 다시 선택해 주세요.', 409)
  const current = db.prepare('SELECT number FROM teacher_timetables WHERE user_id=?').get(userId)
  check((current?.number ?? null) === input.previousNumber, '현재 연결된 시간표가 변경되었습니다. 다시 확인해 주세요.', 409)
  protectChangedTimetables(db, timetableRoster(db).rows.map(row => ({ ...row, userId: row.number === input.number ? userId : row.userId === userId ? null : row.userId })), check)
  db.prepare('UPDATE teacher_timetables SET user_id=NULL WHERE user_id=?').run(userId)
  db.prepare('UPDATE teacher_timetables SET user_id=? WHERE number=?').run(userId, input.number)
  db.exec('UPDATE timetable_import SET revision=revision+1 WHERE id=1')
}
// Caller owns the write transaction, including the revision check.
export function replaceTimetables(db, input, check) {
  check(input.revision === db.prepare('SELECT revision FROM timetable_import WHERE id=1').get().revision, '다른 관리자가 시간표를 변경했습니다. 새로고침 후 다시 확인해 주세요.', 409)
  check(typeof input.source === 'string' && input.source.trim() && input.source.length <= 255, '시간표 파일 이름을 확인해 주세요.')
  check(Array.isArray(input.rows) && input.rows.length > 0 && input.rows.length <= 1000, '교사 수는 1~1,000명이어야 합니다.')
  protectChangedTimetables(db, input.rows, check)
  const numbers = new Set(), users = new Set()
  const accounts = new Set(db.prepare('SELECT id FROM users WHERE active=1').all().map(row => row.id))
  db.exec('DELETE FROM teacher_timetables')
  const insert = db.prepare('INSERT INTO teacher_timetables VALUES (?,?,?,?)')
  for (const row of input.rows) {
    check(row && Number.isSafeInteger(row.number) && row.number > 0 && !numbers.has(row.number), '교사 번호가 잘못되었거나 중복되었습니다.')
    check(typeof row.name === 'string' && row.name.trim() && row.name.length <= 100, '교사 이름을 확인해 주세요.')
    check(Array.isArray(row.slots) && row.slots.length === 35 && row.slots.every(v => typeof v === 'string' && v.length <= 200), '월~금 1~7교시의 수업 내용을 확인해 주세요.')
    check(row.userId === null || (accounts.has(row.userId) && !users.has(row.userId)), '사용 중인 계정을 교사 한 명에게만 연결해 주세요.')
    numbers.add(row.number); users.add(row.userId)
    insert.run(row.number, row.name.trim(), JSON.stringify(row.slots), row.userId)
  }
  db.prepare('UPDATE timetable_import SET source=?,revision=revision+1 WHERE id=1').run(input.source.trim())
}
