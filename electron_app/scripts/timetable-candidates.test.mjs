import test from 'node:test'
import assert from 'node:assert/strict'
import { candidateProblem } from '../src/renderer/src/timetable-candidates.ts'
const makeRow = (number, slots) => ({number, name: `교사 ${number}`, userId: `u${number}`, slots, annotations: Array(7).fill(null)})
function fixture() {
 const source = makeRow(1,['국어','','국어','','','',''])
 const other = makeRow(2,['','수학','수학','','','',''])
 const day = {date:'2026-11-19',revision:1,rows:[source,other],changes:[]}
 return {row:other,period:1,kind:'cover',sourceNumber:1,sourcePeriod:1,date:day.date,targetDate:day.date,day,targetDay:day}
}
test('보강은 결강 교시의 공강 칸만 선택할 수 있다', () => {
 const f=fixture()
 assert.equal(candidateProblem(f),'')
 assert.match(candidateProblem({...f,period:2}),/같은 교시/)
 f.row.slots[0]='수학';assert.equal(candidateProblem(f),'수업 있음')
})
test('교환은 각 칸을 따로 검사해 받을 교시가 빈 수업만 허용한다', () => {
 const f={...fixture(),kind:'exchange'}
 assert.equal(candidateProblem({...f,period:2}),'')
 assert.match(candidateProblem({...f,period:3}),/원래 교사/)
 assert.equal(candidateProblem({...f,period:1}),'공강')
 f.row.slots[0]='수학'
 assert.match(candidateProblem({...f,period:2}),/상대 교사/)
 assert.equal(candidateProblem({...f,period:1}),'')
})
test('다른 날짜 교환도 양쪽 받을 시간과 기존 변경을 확인한다', () => {
 const f={...fixture(),kind:'exchange',period:2,targetDate:'2026-11-20'}
 f.targetDay=structuredClone(f.day);f.targetDay.date=f.targetDate;f.row=f.targetDay.rows[1]
 assert.equal(candidateProblem(f),'')
 f.targetDay.rows[0].annotations[1]={label:'보강'}
 assert.match(candidateProblem(f),/원래 교사/)
 f.targetDay.rows[0].annotations[1]=null; f.day.rows[1].annotations[0]={label:'결강'}
 assert.match(candidateProblem(f),/상대 교사/)
})
test('미연결 교사, 원래 교사, 변경된 칸은 선택할 수 없다', () => {
 const f=fixture()
 assert.equal(candidateProblem({...f,row:{...f.row,userId:null}}),'계정 미연결')
 assert.equal(candidateProblem({...f,row:f.day.rows[0]}),'선택한 교사')
 f.row.annotations[0]={label:'결강'}
 assert.equal(candidateProblem(f),'이미 변경된 수업')
})
