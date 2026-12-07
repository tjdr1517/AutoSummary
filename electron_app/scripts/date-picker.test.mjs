import test from 'node:test'
import assert from 'node:assert/strict'
import {parsePickerDate,pickerIso,pickerAddDays,pickerMonth,pickerAllowed,pickerDays} from '../src/renderer/src/date-picker-utils.ts'
test('날짜 선택은 윤년·연말·1~99년을 보존하고 잘못된 날짜를 거부한다',()=>{
 for(const value of ['2028-02-29','2026-12-31','0001-01-01','0099-02-28','9999-12-31'])assert.equal(pickerIso(parsePickerDate(value)),value)
 for(const value of ['2026-02-29','2026-04-31','2026-13-01','0000-01-01','26-01-01','2026-1-1',''])assert.equal(parsePickerDate(value),null)
 assert.equal(pickerAddDays('2028-02-28',1),'2028-02-29');assert.equal(pickerAddDays('2026-12-31',1),'2027-01-01')
 assert.equal(pickerMonth('2026-03-31',-1),'2026-02-01')
})
test('달력은 6주를 표시하며 경계 날짜와 선택 가능 범위를 유지한다',()=>{
 for(const month of ['0001-01-01','2028-02-01','9999-12-01']){const days=pickerDays(month);assert.equal(days.length,42);assert.equal(new Set(days).size,42);assert.ok(days.includes(month))}
 assert.ok(pickerDays('2028-02-01').includes('2028-02-29'))
 assert.equal(pickerAllowed('2026-11-10','2026-11-10','2026-11-20'),true)
 assert.equal(pickerAllowed('2026-11-09','2026-11-10'),false)
 assert.equal(pickerAllowed('2026-11-21',undefined,'2026-11-20'),false)
})
