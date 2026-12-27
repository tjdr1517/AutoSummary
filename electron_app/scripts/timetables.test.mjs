import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { readTeacherWorkbook } from '../src/main/services/timetable-import.ts'
import { teacherWorkbook } from '../src/main/services/timetable-export.ts'
import { writeFile } from 'node:fs/promises'
import { suggestTimetableAccounts } from '../src/shared/timetable-matching.ts'
import { schoolWeekDates, schoolWeekLabel, timetableStatus } from '../src/renderer/src/timetable-clock.ts'

test('주 이동 날짜 범위는 주말에도 월~금 기준이며 월말과 연말에 바뀐 달과 해를 표시한다', () => {
  assert.equal(schoolWeekLabel(schoolWeekDates('2026-12-20')), '2026년 12월 14일 – 18일')
  assert.equal(schoolWeekLabel(schoolWeekDates('2026-10-01')), '2026년 9월 28일 – 10월 2일')
  assert.equal(schoolWeekLabel(schoolWeekDates('2027-01-01')), '2026년 12월 28일 – 2027년 1월 1일')
})

test('한국 시간 기준으로 각 교시의 시작은 포함하고 종료부터 다음 교시 전까지는 쉬는 시간으로 표시한다', () => {
  const at = (time, date = '2026-11-17') => timetableStatus(Date.parse(date + 'T' + time + ':00+09:00'))
  const starts = ['08:40', '09:40', '10:40', '11:40', '13:20', '14:20', '15:20']
  const ends = ['09:30', '10:30', '11:30', '12:30', '14:10', '15:10', '16:10']
  assert.equal(at('08:39').detail, '1교시 08:40 시작')
  starts.forEach((time, i) => {
    assert.equal(at(time).currentSlot, 7 + i) // 화요일
    const after = at(ends[i])
    assert.equal(after.currentSlot, null)
    assert.equal(after.label, i === 6 ? '오늘 수업 종료' : i === 3 ? '점심시간' : '쉬는 시간')
    if (i < 6) assert.equal(after.detail, (i + 2) + '교시 ' + starts[i + 1] + ' 시작')
  })
  assert.equal(at('15:09').currentSlot, 12)
  assert.equal(at('08:40', '2026-11-16').currentSlot, 0) // UTC 일요일, 한국 월요일
  assert.equal(at('08:40', '2026-11-21').label, '주말')
})

test('교사 시트만 추출하고 공강·요일 경계·학급 표기를 유지한다', async t => {
  const dir = await mkdtemp(join(tmpdir(),'teacher-workbook-')); t.after(() => rm(dir,{recursive:true,force:true}))
  const path = join(dir,'시간표.xlsx'), w = new ExcelJS.Workbook()
  w.addWorksheet('명렬').getCell('B3').value='제외할 행'
  const sheet = w.addWorksheet('교사')
  sheet.getCell('A2').value='번호'; sheet.getCell('B2').value='이름'
  for (let i=0;i<35;i++) {
    if (!(i%7)) sheet.getCell(1,i+6).value='월화수목금'[Math.floor(i/7)]
    sheet.getCell(2,i+6).value=i%7+1
  }
  sheet.getCell('A3').value=1;sheet.getCell('B3').value='교사 가'
  sheet.getCell('L3').value='체육\n102';sheet.getCell('M3').value='자치';sheet.getCell('AN3').value='영어\n306'
  await w.xlsx.writeFile(path)
  const [row,...others]=await readTeacherWorkbook(path)
  assert.equal(others.length,0);assert.equal(row.slots.length,35)
  assert.deepEqual([row.slots[0],row.slots[6],row.slots[7],row.slots[34]],['','체육\n102','자치','영어\n306'])
  sheet.getCell('M2').value=2;await w.xlsx.writeFile(path)
  await assert.rejects(readTeacherWorkbook(path),/1~7교시/)
})
test('동명이인은 자동 연결하지 않고 기존에 확인한 계정 연결을 우선한다', () => {
  const names=['가','나','나','다','라'], rows=names.map((name,i)=>({name,number:i+1,slots:[],userId:null}))
  const users=['가','나','다','다','계정 별칭'].map((name,i)=>({name,id:String(i),active:true}))
  const linked=suggestTimetableAccounts(rows,[{...rows[4],userId:'4'}],users)
  assert.deepEqual(linked.map(r=>r.userId),['0',null,null,null,'4'])
})

test('등록본과 작성한 빈 양식은 같은 형식으로 다시 가져올 수 있다', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'timetable-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '시간표.xlsx')
  const slots = Array.from({ length: 35 }, (_, i) => i % 3 ? `수업 ${i}\n201` : '')
  slots[34] = '=문자 그대로'
  const row = { number: 17, name: '교사 가', slots, userId: 'account-id' }
  await writeFile(path, await teacherWorkbook([row]))
  assert.deepEqual(await readTeacherWorkbook(path), [{ ...row, userId: null }])
  await writeFile(path, await teacherWorkbook([]))
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(path)
  assert.deepEqual(book.worksheets.map(sheet => sheet.name), ['교사'])
  const sheet = book.getWorksheet('교사')
  assert.equal(sheet.actualRowCount, 2)
  sheet.getCell('A3').value = 1
  sheet.getCell('B3').value = '교사 나'
  sheet.getCell('AN3').value = '자치'
  await book.xlsx.writeFile(path)
  const [filled] = await readTeacherWorkbook(path)
  assert.deepEqual(filled.slots, [...Array(34).fill(''), '자치'])
})
