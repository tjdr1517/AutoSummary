import test from 'node:test'
import assert from 'node:assert/strict'
import { eventEndDate, eventInputForSave, occursOn } from '../src/renderer/src/date-utils.ts'

test('종일 하루 일정은 입력·표시·재저장 모두 같은 날짜로 보존한다',()=>{
  const form={date:'2026-10-20',allDay:true,endDate:'',title:'하루 일정',timeText:'',description:''}
  const saved=eventInputForSave(form)
  assert.equal(saved.endDate,'2026-10-21')
  assert.equal(eventEndDate(saved),'2026-10-20')
  assert.equal(occursOn(saved,'2026-10-20'),true)
  assert.equal(occursOn(saved,'2026-10-21'),false)
  assert.equal(eventInputForSave({...saved,endDate:eventEndDate(saved)}).endDate,saved.endDate)
})
test('종일 마지막 날을 포함하며 월·윤년 경계를 넘겨도 하루가 빠지지 않는다',()=>{
  for(const [start,end,exclusive] of [['2026-10-30','2026-11-02','2026-11-03'],['2028-02-28','2028-02-29','2028-03-01'],['2026-12-31','2027-01-01','2027-01-02']]){
    const saved=eventInputForSave({date:start,endDate:end,allDay:true})
    assert.equal(saved.endDate,exclusive)
    assert.equal(eventEndDate(saved),end)
    assert.equal(occursOn(saved,end),true)
    assert.equal(occursOn(saved,exclusive),false)
  }
})
test('시간이 있는 일정의 종료 날짜와 시간은 변환하지 않는다',()=>{
  const form={date:'2026-10-20',endDate:'2026-10-21',timeText:'23:00',endTimeText:'01:00',allDay:false}
  assert.deepEqual(eventInputForSave(form),form)
  assert.equal(eventEndDate(form),'2026-10-21')
  assert.equal(occursOn(form,'2026-10-21'),true)
})
