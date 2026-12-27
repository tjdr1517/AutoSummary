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

import { compareEvents, searchSource, reviewOrder, candidateIssues, existingRanges, locateSource, planIndex, prepareCandidates } from '../src/renderer/src/calendar-import.ts'

test('가져오기 원문에서 줄바꿈과 띄어쓰기를 넘겨 근거 위치를 찾는다',()=>{
  const pages=['제목','둘째 쪽\n교 육과정\n위원회 (15:30)']
  const match=locateSource(pages.map(planIndex),{title:'회의',evidence:'교육과정위원회'})
  assert.equal(match.page,1)
  assert.equal(pages[1].slice(match.start,match.end),'교 육과정\n위원회')
  assert.equal(locateSource(pages.map(planIndex),{title:'제목',evidence:'생략된 문장'}).exact,false)
  assert.equal(locateSource(pages.map(planIndex),{title:'없는 제목',evidence:''}),null)
})

test('불확실한 일시와 원문에 없는 후보를 보류하고 동일 일정은 한 번만 선택한다',()=>{
  const item={date:'2026-12-15',title:'학생 회의',evidence:'학생 회의',timeText:'9:00'}
  const rows=prepareCandidates([item,{...item,title:'학생회의'},{...item,date:'2026-12-14'},
    {...item,evidence:'없는 근거',date:'2026-12-16'},{...item,date:'2026-12-17',endDate:'2026-01-02'}],'학생 회의')
  assert.equal(rows[0].date,'2026-12-14')
  assert.equal(rows[0].timeText,'09:00')
  assert.equal(rows[2].selected,false)
  rows[1].selected=false
  assert.equal(candidateIssues(rows,[])[2],'문서 내 중복')
  assert.equal(rows[3].selected,false)
  assert.equal(rows[4].selected,false)
  assert.deepEqual(candidateIssues(rows,[rows[0]]),['이미 등록됨','','문서 내 중복','','날짜 확인'])
})

test('원문과 양쪽 요일이 뒷받침하는 종료 연도만 추천하고 적용 전에는 보류한다',()=>{
  const evidence='2027. 2.11.(목) ~ 2026. 2.12.(금)'
  const item={title:'연수',date:'2027-02-11',warning:'연도 확인',evidence}
  for(const endDate of ['','2026-02-12','2027-02-12']){
    const [row]=prepareCandidates([{...item,endDate}],evidence)
    assert.equal(row.suggestion.end,'2027-02-12')
    assert.equal(row.selected,false)
    assert.equal(row.endDate,endDate)
  }
  for(const text of [evidence.replace('목','수'),evidence.replace('금','목'),evidence.replace('금','일'),evidence.replace('(금)','')]){
    assert.equal(prepareCandidates([{...item,evidence:text}],text)[0].suggestion,undefined)
  }
  assert.equal(prepareCandidates([item],'다른 원문')[0].suggestion,undefined)
  const rollover='2026.12.31.(목)~2026.1.1.(금)'
  assert.equal(prepareCandidates([{...item,date:'2026-12-31',evidence:rollover}],rollover)[0].suggestion.end,'2027-01-01')
})

test('하루만 저장된 일정과 추천 기간까지 등록된 일정을 구분한다',()=>{
  const evidence='2027. 2.11.(목) ~ 2026. 2.12.(금)'
  const rows=prepareCandidates([{title:'신학년 연수',date:'2027-02-11',endDate:'',evidence}],evidence)
  const event={id:'saved',title:'신학년연수',date:'2027-02-11',allDay:true,endDate:'2027-02-12'}
  assert.equal(existingRanges(rows,[event])[0].end,'2027-02-11')
  assert.equal(existingRanges(rows,[event])[0].correct,false)
  assert.equal(existingRanges(rows,[{...event,endDate:'2027-02-13'}])[0].correct,true)
  assert.equal(existingRanges(rows,[event,event])[0].event,undefined)
  assert.equal(existingRanges(rows,[{...event,announcementId:'notice'}])[0].event,undefined)
  assert.equal(existingRanges(rows,[])[0],undefined)
})

test('검토 목록은 날짜 미정을 뒤로 보내고 원문·우선순위별로 원본 인덱스만 정렬한다',()=>{
  const rows=prepareCandidates([
    {title:'연수 10',date:'2027-01-02',evidence:'둘째'},
    {title:'연수 2',date:'2027-01-02',timeText:'09:00',evidence:'첫째'},
    {title:'연수 3',date:'',evidence:''}
  ],'첫째 둘째')
  const order=sort=>reviewOrder(rows,sort,i=>[2,0,1][i],i=>i===1)
  assert.deepEqual(order('asc'),[0,1,2])
  assert.deepEqual(order('desc'),[1,0,2])
  assert.deepEqual(order('source'),[1,0,2])
  assert.deepEqual(order('title'),[1,2,0])
  assert.deepEqual(order('review'),[2,1,0])
  assert.deepEqual(order('selected'),[1,0,2])
  assert.equal(rows[0].title,'연수 10')
})

test('원문 검색은 줄바꿈을 건너 모든 쪽의 일치 위치를 순서대로 돌려준다',()=>{
  const pages=['학 년 / 학년','다음 학\n년']
  const results=searchSource(pages.map(planIndex),'학년')
  assert.deepEqual(results.map(hit=>pages[hit.page].slice(hit.start,hit.end)),['학 년','학년','학\n년'])
  assert.deepEqual(searchSource(pages.map(planIndex),'  '),[])
})

test('일정 비교는 기존 메모를 지우지 않고 변경과 별도 등록을 구별한다',()=>{
  const event={id:'a',kind:'staff',date:'2027-01-04',endDate:'2027-01-06',title:'교직원 회의',description:'강당',timeText:'',endTimeText:'',allDay:true}
  const row={...event,title:'교직원회의',endDate:'2027-01-05',description:''}
  const diff=(patch,events=[event])=>compareEvents([{...row,...patch}],events,'staff')[0]
  assert.equal(diff({}),undefined)
  assert.deepEqual(diff({description:'회의실',endDate:''}).changes.map(c=>c.label),['날짜','메모'])
  assert.equal(diff({timeText:'09:00'}).separate,true)
  assert.equal(diff({date:'2027-01-05'}).changes[0].label,'날짜')
  assert.equal(diff({date:'2027-02-02',endDate:''}),undefined)
  assert.equal(diff({},[{...event,kind:'official'}]).other,'official')
  assert.equal(diff({},[{...event,selectedAudience:true}]),undefined)
  assert.equal(diff({timeText:'09:00'},[event,event]).ambiguous,true)
})

test('제목이 달라도 날짜·시각·장소·공통 표현을 비교하고 학년이나 회차가 다른 행사는 구분한다',()=>{
  const event={id:'A',kind:'staff',title:'제5차 교육과정위원회',date:'2027-03-03',timeText:'15:30',endTimeText:'',endDate:'',description:'교무부 · 아고라(325호)'}
  const row={...event,title:'교육과정 위원회 5차 회의 개최',description:'325호'}
  const compare=(patch={},events=[event])=>compareEvents([{...row,...patch}],events,'staff')[0]
  const result=compare()
  assert.ok(result.reasons.includes('장소 일치 (325호)'))
  assert.ok(result.reasons.includes('시작 시간 일치'))
  assert.equal(result.changes[0].label,'제목')
  assert.equal(compare({title:'제6차 교육과정위원회'}),undefined)
  assert.equal(compare({title:'진로 상담'}),undefined)
  const lesson={...event,title:'학부모 공개수업',description:'본관 회의실 301호'}
  assert.ok(compare({title:'수업 공개의 날',description:'회의실 301호'},[lesson]).reasons)
  assert.equal(compare({title:'수업 공개의 날',description:'회의실 302호'},[lesson]),undefined)
  assert.equal(compare({date:'2027-05-01'}),undefined)
  assert.equal(compare({title:'2학년 학부모 설명회'},[{...event,title:'1학년 학부모 설명회'}]),undefined)
  assert.equal(compare({},[{...event,selectedAudience:true}]),undefined)
  assert.equal(compare({},[event,{...event,id:'B'}]).ambiguous,true)
  assert.equal(compare({},[{...event,kind:'official'}]).other,'official')
  assert.equal(compare({timeText:'16:00'}).reasons.includes('30분 차이'),true)
  const allDay={...event,allDay:true,timeText:'',title:'교직원 안전연수',description:''}
  assert.ok(compare({title:'교직원 안전 연수 실시',timeText:'',description:''},[allDay]).reasons)
  assert.equal(compare({title:'학생 진로연수',timeText:'',description:''},[allDay]),undefined)
})

import { weekLayout, dayLayout, monthRows } from '../src/renderer/src/date-utils.ts'

test('평일만 표시하면 주말을 넘는 일정은 금요일과 다음 월요일에 이어지고 주말 일정은 숨긴다', () => {
  const range={date:'2026-12-18',endDate:'2026-12-22',allDay:true,timeText:''}
  const weekend={...range,date:'2026-12-19',endDate:'2026-12-21'}
  const layout=date=>weekLayout(calendarWeek(date).slice(1,6),[range,weekend],3)
  assert.deepEqual(layout('2026-12-18').counts,[0,0,0,0,1])
  assert.deepEqual(layout('2026-12-21').counts,[1,0,0,0,0])
  assert.equal(layout('2026-12-18').segments[0].endCol,4)
  assert.equal(layout('2026-12-21').segments[0].startCol,0)
})

test('겹치는 기간 일정은 주 안에서 같은 줄로 이어지고 숨은 개수는 날짜별로 계산한다', () => {
  const days = Array.from({length:7}, (_,i) => '2026-12-'+(20+i))
  const range = {date:days[1],endDate:days[5],allDay:true,timeText:''}
  const overlap = {...range,date:days[3],endDate:'2026-12-31'}
  const single = {...range,date:days[0],endDate:''}
  const layout = weekLayout(days,[single,overlap,range],1)
  assert.deepEqual(layout.segments.map(s=>[s.startCol,s.endCol,s.lane]),[[1,4,0],[0,0,0]])
  assert.deepEqual(layout.hidden,[0,0,0,1,1,1,1])
  assert.deepEqual(weekLayout(days,[{...range,date:'2026-12-18'}],1).counts,[1,1,1,1,1,0,0])
})

test('일간 보기에서 종일, 전날 시작한 일정과 같은 시간대의 일정을 구분한다', () => {
  const date = '2026-12-24'
  const early = {date,timeText:'09:05'}
  const late = {date,timeText:'09:30'}
  const overnight = {date:'2026-12-23',timeText:'23:00',endDate:date,endTimeText:'01:00'}
  const all = {date,allDay:true}
  const {hours,untimed} = dayLayout(date,[late,all,early,overnight,{date:'2026-12-25'}])
  assert.deepEqual(hours[0],[overnight])
  assert.deepEqual(hours[9],[early,late])
  assert.deepEqual(untimed,[all])
})

import { calendarWeek, timedBlocks } from '../src/renderer/src/date-utils.ts'

test('주간 보기에서 연도 경계를 넘겨도 일요일부터 토요일까지 표시한다', () => {
  const days = calendarWeek('2027-01-01')
  assert.equal(days[0],'2026-12-27')
  assert.equal(days[6],'2027-01-02')
  const event = {date:'2026-12-25',endDate:'2027-01-04',allDay:true,timeText:''}
  assert.equal(weekLayout(days,[event],Infinity).segments[0].endCol,6)
  assert.equal(weekLayout([days[0]],[event],Infinity).segments[0].endCol,0)
})

test('시간표에서 겹치는 일정만 열을 나누고 이후에는 전체 폭으로 돌아간다', () => {
  const date = '2026-12-24'
  const events = [['09:00','11:00'],['09:30','10:00'],['10:00','11:00'],['11:00','11:30']]
    .map(([timeText,endTimeText]) => ({date,timeText,endTimeText}))
  assert.deepEqual(timedBlocks(date,events).map(b => [b.lane,b.columns]),[[0,2],[1,2],[1,2],[0,1]])
  const overnight = {date,timeText:'23:00',endDate:'2026-12-25',endTimeText:'01:00'}
  assert.equal(timedBlocks(date,[overnight])[0].bottom,1440)
  assert.equal(timedBlocks(overnight.endDate,[overnight])[0].top,0)
  assert.equal(timedBlocks(overnight.endDate,[overnight])[0].bottom,60)
})

import { lastOccupiedDay, shiftAppointment } from '../src/renderer/src/date-utils.ts'

test('자정 종료는 다음 날에 다시 표시하지 않고 편집용 종료 날짜를 유지한다', () => {
  const event = {date:'2026-12-31',endDate:'2027-01-01',timeText:'23:30',endTimeText:'00:00',allDay:false}
  assert.equal(eventEndDate(event),'2027-01-01')
  assert.equal(lastOccupiedDay(event),event.date)
  assert.equal(occursOn(event,event.endDate),false)
  assert.equal(weekLayout(calendarWeek(event.date),[event],3).counts[5],0)
  assert.equal(dayLayout(event.endDate,[event]).hours.flat().length,0)
  assert.equal(occursOn({...event,endTimeText:'00:01'},event.endDate),true)
  assert.equal(timedBlocks(event.date,[{...event,timeText:'23:55'}])[0].top,1435)
})

test('드래그는 기간과 분 단위를 유지하고 종료 시각만 조절할 수도 있다', () => {
  const event={date:'2026-12-31',timeText:'23:30',endDate:'2027-01-01',endTimeText:'00:00'}
  assert.deepEqual(shiftAppointment(event,45),{...event,date:'2027-01-01',timeText:'00:15',endTimeText:'00:45'})
  assert.deepEqual(shiftAppointment(event,-15,true),{...event,endDate:'2026-12-31',endTimeText:'23:45'})
  assert.equal(shiftAppointment(event,-30,true),null)
  const allDay={date:'2028-02-28',endDate:'2028-03-01',allDay:true}
  assert.deepEqual(shiftAppointment(allDay,1440),{...allDay,date:'2028-02-29',endDate:'2028-03-02'})
})

import { calendarBars, recordOn } from '../src/renderer/src/date-utils.ts'

test('나이스 종일 일정은 등록 묶음과 연도 경계를 넘어 이어지고 날짜별 원본을 유지한다', () => {
  const rows = ['2026-12-31','2027-01-01','2027-01-02','2027-01-04'].map((date,i) => ({
    title:'방학',date,timeText:'',allDay:true,filePath:'day'+i,description:'메모'+i,
    schoolEvent:{kind:'official',importSource:'neis',importBatch:i?'new':'old'}
  }))
  const bars = calendarBars([...rows].reverse())
  assert.equal(bars.length,2)
  assert.equal(eventEndDate(bars[0]),'2027-01-02')
  assert.equal(recordOn(bars[0],'2027-01-01'),rows[1])
  assert.equal(rows[0].endDate,undefined)
  assert.equal(bars[1],rows[3])
  assert.deepEqual(weekLayout(calendarWeek('2027-01-01'),bars,2).counts,[0,0,0,0,1,1,1])
})

test('개인·문서·시각 지정·다른 제목은 나이스 연속 일정에 합치지 않는다', () => {
  const base={date:'2026-12-20',title:'방학',timeText:'',allDay:true,schoolEvent:{kind:'official',importSource:'neis'}}
  for (const patch of [{schoolEvent:undefined},{schoolEvent:{kind:'official',importSource:'document'}},
      {allDay:false,timeText:'09:00'},{title:'개학'},{endDate:'2026-12-25'}]) {
    assert.equal(calendarBars([base,{...base,date:'2026-12-21',...patch}]).length,2)
  }
})

import { selectedSources, validSources, syncSchoolCopies, isSchoolCopy } from '../src/main/services/google-school.ts'

test('Google 학교 일정은 계정별 명시적 선택만 허용하고 개인 일정에서 제외한다',async()=>{
  assert.deepEqual(selectedSources({},'a'),['personal'])
  assert.equal(validSources(['personal','unknown']),false)
  const config={googleSources:{scope:'a',selected:['personal','official','task']}}
  assert.deepEqual(selectedSources(config,'b'),['personal'])
  const items=new Map()
  const api={events:{
    list:async()=>({data:{items:[...items.values()]}}),
    insert:async({requestBody:b})=>{assert.ok(!items.has(b.id));items.set(b.id,{...b,etag:'v1'})},
    patch:async({eventId,requestBody:b},options)=>{
      assert.equal(options.headers['If-Match'],'v1')
      items.set(eventId,{...b,id:eventId,etag:'v2'})
    },
    delete:async({eventId},options)=>{assert.equal(options.headers['If-Match'],'v2');items.delete(eventId)}
  }}
  const event={kind:'official',id:'1',title:'개학',description:'비공개 메모',date:'2027-03-02',allDay:true}
  const task={id:'2',title:'보고',creatorId:'me',dueDate:event.date,dueTime:'14:00',members:[]}
  const data={user:{id:'me'},calendar:{events:[event,{...event,kind:'staff',id:'3'}]},tasks:[task,{...task,id:'4',creatorId:'other'}]}
  const feed={scope:'a',active:()=>true,snapshot:async()=>data}
  const sync=(sources=selectedSources(config,'a'))=>syncSchoolCopies(api,'primary','Asia/Seoul',feed,sources,row=>({
    start:{date:row.date},end:{date:row.endDate},description:'비공개 메모'
  }))
  assert.deepEqual(await sync(),{pushed:2,deleted:0})
  assert.ok([...items.values()].every(item=>isSchoolCopy(item) && item.visibility==='private' && !item.description))
  assert.equal(isSchoolCopy({id:'user-event'}),false)
  assert.deepEqual(await sync(),{pushed:0,deleted:0})
  event.title='개학식'
  assert.deepEqual(await sync(),{pushed:1,deleted:0})
  data.calendar.events=[]
  assert.deepEqual(await sync(['task']),{pushed:0,deleted:0})
  data.calendarUnchanged=true
  await assert.rejects(sync(),/전체/)
  data.calendarUnchanged=false
  assert.deepEqual(await sync(),{pushed:0,deleted:1})
  assert.equal(items.size,1)
  feed.active=()=>false
  await assert.rejects(sync(),/계정/)
})

test('월간 보기에서 다음 주로 이어지는 일정을 같은 순서로 위쪽에 배치한다',()=>{
  const rows=['07','08','09'].map((day,i)=>({date:'2026-12-'+day,endDate:'2026-12-'+(i?14+i:12),allDay:true,timeText:''}))
  const layout=date=>weekLayout(calendarWeek(date),rows,2,true)
  for(const date of ['2026-12-09','2026-12-14']){
    assert.deepEqual(layout(date).segments.filter(item=>item.event!==rows[0]).map(({event,lane})=>[event.date,lane]),[['2026-12-08',0],['2026-12-09',1]])
  }
  const first=layout('2026-12-09')
  assert.deepEqual(first.hidden,[0,1,1,1,1,1,0])
  assert.deepEqual(first.segments.filter(item=>item.event===rows[0]).map(item=>[item.startCol,item.endCol]),[])
})

test('바쁜 주에 남는 공간을 배분하고 작은 창에서도 연속 일정의 중간을 자르지 않는다',()=>{
  for(const count of [5,6]){
    for(const height of [310,440,600,900]){
      const rows=monthRows([0,0,1,9,3,4].slice(0,count),height,32,24)
      assert.ok(Math.abs(rows.reduce((total,row)=>total+row.size,0)-height)<.01)
      assert.ok(rows.every(row=>row.size<=height/count*1.25 && row.size>=Math.floor(height/count*.8)))
      assert.ok(rows.every(row=>row.capacity<=4 && row.capacity*24+32<=row.size))
    }
  }
  assert.equal(monthRows([0,0,1,9,3],600,32,24)[3].capacity,4)
  assert.deepEqual(monthRows([2,2,2,2,2],600,32,24).map(row=>row.size),[120,120,120,120,120])
  const days=calendarWeek('2026-12-24')
  const span={date:'2026-12-18',endDate:'2027-01-09',allDay:true,timeText:'',filePath:'vacation'}
  const timed={date:days[4],allDay:false,timeText:'09:10',filePath:'meeting'}
  const task={date:days[4],allDay:true,timeText:'',filePath:'school-task:1'}
  const full=weekLayout(days,[timed,task,span],3,true)
  assert.equal(full.segments[0].event,span)
  const busy=weekLayout(days,[timed,task,span],2,true)
  assert.deepEqual(busy.hidden,[0,0,0,0,1,0,0])
  assert.deepEqual(busy.segments.filter(v=>v.event===span).map(v=>[v.startCol,v.endCol]),[[0,6]])
  assert.equal(busy.segments.length,2)
})

test('24일 일정이 몰려도 21~24일 막대와 24일 시작 막대를 모두 유지한다',()=>{
  const days=calendarWeek('2026-12-24')
  const vacation={date:'2026-12-18',endDate:'2027-01-09',allDay:true,timeText:''}
  const deadline={...vacation,date:days[1],endDate:days[5]}
  const prep={...vacation,date:days[4],endDate:'2026-12-30'}
  const meetings=Array.from({length:6},(_,i)=>({date:days[4],allDay:false,timeText:'09:'+i+'0'}))
  for(const capacity of [3,4]){
    const layout=weekLayout(days,[...meetings,deadline,prep,vacation],capacity,true)
    const range=event=>layout.segments.filter(x=>x.event===event).map(x=>[x.startCol,x.endCol])
    assert.deepEqual(range(deadline),[[1,4]])
    assert.deepEqual(range(prep),[[4,6]])
    assert.deepEqual(range(vacation),[[0,6]])
    assert.deepEqual(layout.hidden,[0,0,0,0,9-capacity,0,0])
  }
})

test('연속 일정 5개와 8개를 모두 펼쳐도 하루짜리 일정은 기존 더 보기에 남는다',()=>{
  const days=calendarWeek('2026-12-24')
  for(const count of [5,8]){
    const spans=Array.from({length:count},(_,i)=>({
      date:days[i%4],endDate:days[5+i%2],allDay:true,timeText:'',filePath:'span-'+i
    }))
    const single={date:days[4],allDay:false,timeText:'10:00',filePath:'single'}
    const events=[single,...spans]
    const collapsed=weekLayout(days,events,4,true)
    assert.equal(collapsed.overflowSpans.length,count-4)
    assert.equal(collapsed.hidden[4],count-4+1)
    const open=weekLayout(days,events,4,true,true)
    assert.equal(open.overflowSpans.length,0)
    assert.equal(open.segments.length,count)
    assert.equal(new Set(open.segments.map(item=>item.lane)).size,count)
    assert.deepEqual(open.hidden,[0,0,0,0,1,0,0])
    for(const {event,startCol,endCol} of open.segments){
      assert.equal(days[startCol],event.date)
      assert.equal(days[endCol],eventEndDate(event))
    }
    assert.deepEqual(weekLayout(days,events,4,true),collapsed)
  }
})
