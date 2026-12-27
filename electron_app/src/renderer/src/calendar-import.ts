import type { SchoolEvent } from '../../shared/school'
export const services = {openai:'OpenAI · GPT',anthropic:'Anthropic · Claude',gemini:'Google · Gemini'}
export type Provider = keyof typeof services
export type Credential = Provider | 'neis'
export type Config = {
  aiControls?:boolean; basePrompt?:string; effort?:Partial<Record<Provider,string>>
  guidance?:string; monthlyLimit?:number; cache?:boolean
  recent?:Partial<Record<Provider,string[]>>;provider:Provider;version:number;models:Record<Provider,string>;configured:Credential[]
  office:string;school:string;allowStaff:boolean;enabled?:boolean;model?:string
}
export type Candidate = {
  title:string;date:string;endDate:string;timeText:string;endTimeText:string;description:string
  allDay?:boolean;evidence:string;warning:string;selected:boolean;originalTitle?:string;sourceOffset?:number;separateFrom?:string;keptEvent?:string
  suggestion?:{end:string;previous:string;warning:string;applied?:boolean}
}
export type Batch = {id:string;source:string;label:string;author:string;created:string;ids:string[];unchanged:number}
export type SchoolMatch = {name:string;address:string;office:string;school:string}
export const requestImport = <T>(input:Record<string,unknown>)=>window.coolcalendar.school.request<T>('calendar-import',input)
export const blank:Candidate={title:'',date:'',endDate:'',timeText:'',endTimeText:'',description:'',evidence:'',warning:'',selected:false}
function dateOK(date:string) {
  return /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)
}
export function problem(row:Candidate) {
  if (!row.title.trim()) return '제목 필요'
  if (!dateOK(row.date) || (row.endDate && (!dateOK(row.endDate)||row.endDate<row.date))) return '날짜 확인'
  if ([row.timeText,row.endTimeText].some(time=>time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return '시간 확인'
  if (row.endTimeText && (!row.timeText || ((!row.endDate || row.endDate===row.date) && row.endTimeText<=row.timeText))) return '종료 시각 확인'
  return ''
}
export function fingerprint(row:Pick<SchoolEvent,'date'|'title'|'timeText'>) {
  return [row.date,row.timeText||'',row.title.trim().replace(/\s+/g,' ')].join('|')
}

export function planIndex(text:string) {
  const positions:number[]=[]
  const compact=text.replace(/[\s\u200b\u00ad]+|[^\s\u200b\u00ad]/g,(value,offset)=>{
    if (/^[\s\u200b\u00ad]/.test(value)) return ''
    positions.push(offset)
    return value
  })
  return {compact,positions}
}
export function searchSource(pages:ReturnType<typeof planIndex>[],query:string) {
  const needle=query.replace(/[\s\u200b\u00ad]/g,'')
  const hits:{page:number;start:number;end:number;exact:boolean}[]=[]
  if(!needle)return hits
  for(const [page,index] of pages.entries()){
    let at=index.compact.indexOf(needle)
    while(at>=0){
      hits.push({page,start:index.positions[at],end:index.positions[at+needle.length-1]+1,exact:true})
      at=index.compact.indexOf(needle,at+needle.length)
    }
  }
  return hits
}

export function locateSource(pages:ReturnType<typeof planIndex>[],row:Candidate,search='') {
  const terms=search.trim()?[search]:[row.evidence,row.originalTitle || row.title,...row.evidence.split(/[\n·,;…]/).filter(t=>t.trim().length>=5)]
  for (const term of terms) {
    const needle=term.replace(/[\s\u200b\u00ad]/g,'')
    if(!needle || (!search && needle.length<2)) continue
    for (const [page,index] of pages.entries()) {
      const at=index.compact.indexOf(needle)
      if(at!==-1) return {page,start:index.positions[at],end:index.positions[at+needle.length-1]+1,exact:term===row.evidence}
    }
  }
  return null
}

// Only suggest a year change when both printed weekdays corroborate the range.
function suggestedEnd(row:Candidate) {
  const evidence=row.evidence.replace(/[\s\u200b\u00ad]/g,'').normalize('NFKC')
  const dates=[...evidence.matchAll(/(\d{4})[.년/-](\d{1,2})[.월/-](\d{1,2})[.일]?\(([일월화수목금토])(?:요일)?\)/g)]
  if(dates.length!==2)return
  const [a,b]=dates
  const separator=evidence.slice(a.index!+a[0].length,b.index)
  if(!/^[~∼〜–—-]$/.test(separator))return
  const iso=(m:RegExpMatchArray)=>[m[1],m[2].padStart(2,'0'),m[3].padStart(2,'0')].join('-')
  const start=iso(a), printed=iso(b)
  const weekday=(date:string)=>'일월화수목금토'[new Date(date).getUTCDay()]
  if(start!==row.date || !dateOK(start) || weekday(start)!==a[4] || !dateOK(printed) || weekday(printed)===b[4])return
  const year=Number(a[1])+(printed.slice(5)<start.slice(5)?1:0)
  const end=year+printed.slice(4)
  if(Math.abs(year-Number(b[1]))!==1 || !dateOK(end) || weekday(end)!==b[4])return
  const days=(Date.parse(end)-Date.parse(start))/86400000
  if(days<1 || days>31 || (row.endDate && row.endDate!==printed && row.endDate!==end) || problem({...row,endDate:end}))return
  return {end,previous:row.endDate,warning:row.warning || '종료 연도 확인'}
}

export const sortLabels={asc:'빠른 날짜순',desc:'늦은 날짜순',review:'확인 필요 우선',selected:'선택 우선',title:'제목순',source:'원문 순서'}
export type ReviewSort=keyof typeof sortLabels
const byTitle=new Intl.Collator('ko',{numeric:true,sensitivity:'base'})

// Sort indices only. Editing, evidence and registration all refer to the original rows.
export function reviewOrder(rows:Candidate[],sort:ReviewSort,status:(i:number)=>number,selected:(i:number)=>boolean) {
  const rank=[1,0,2]
  const keys=rows.map((row,i)=>({
    date:dateOK(row.date)?row.date:'',
    priority:sort==='review'?rank[status(i)]:sort==='selected'?Number(!selected(i)):
      sort==='source'?(row.sourceOffset??Number.MAX_SAFE_INTEGER):0
  }))
  return rows.map((_,i)=>i).sort((i,j)=>{
    const a=keys[i], b=keys[j]
    if(a.priority!==b.priority)return a.priority-b.priority
    if(sort==='title'){
      const cmp=byTitle.compare(rows[i].title,rows[j].title)
      if(cmp)return cmp
    }
    if(!a.date || !b.date)return Number(!a.date)-Number(!b.date)
    const cmp=a.date.localeCompare(b.date) || rows[i].timeText.localeCompare(rows[j].timeText)
    return sort==='desc'?-cmp:cmp
  })
}

export function prepareCandidates(items:Candidate[],source:string) {
  const index=planIndex(source)
  const rows=items.map(item=>{
    const row:Candidate={...blank,...item,suggestion:undefined}
    row.title=row.title.replace(/\s+/g,' ').trim()
    row.originalTitle=row.title
    row.description=row.description.trim()
    for (const key of ['timeText','endTimeText'] as const) {
      row[key]=row[key].replace(/^(\d):(\d\d)$/,'0$1:$2')
    }
    if(row.endDate===row.date) row.endDate=''
    const hit=source?locateSource([index],row):null
    row.sourceOffset=hit?.start
    const supported=hit?.exact
    if(source && !row.warning && !supported) row.warning='원문 근거를 확인하세요'
    if(row.endDate && Date.parse(row.endDate)-Date.parse(row.date)>31*86400000 && !row.warning) row.warning='한 달을 넘는 일정입니다'
    if(supported) {
      row.suggestion=suggestedEnd(row)
      if(row.suggestion)row.warning=row.suggestion.warning
    }
    row.selected=!row.warning && !problem(row)
    return row
  }).sort((a,b)=>(a.date||'9999').localeCompare(b.date||'9999') || a.timeText.localeCompare(b.timeText))
  const issues=candidateIssues(rows,[])
  rows.forEach((row,i)=>{if(issues[i])row.selected=false})
  return rows
}

const key=(r:Pick<Candidate,'title'|'date'|'timeText'>)=>fingerprint(r).normalize('NFKC').replace(/\s/g,'').toLowerCase()

export type ExistingRange = {event:SchoolEvent;end:string;correct:boolean;reason?:string}
  | {reason:string;event?:never;end?:never;correct?:never}

export function existingRanges(rows:Candidate[],events:SchoolEvent[]):(ExistingRange|undefined)[] {
  const byKey=new Map<string,SchoolEvent[]>()
  for(const event of events){
    const id=key(event)
    const matches=byKey.get(id)
    if(matches)matches.push(event)
    else byKey.set(id,[event])
  }
  return rows.map(row=>{
    if(!row.suggestion)return
    const matches=byKey.get(key(row))
    if(!matches)return
    if(matches.length!==1)return {reason:'같은 일정이 여러 건입니다. 캘린더에서 확인하세요.'}
    const event=matches[0]
    if(!event.allDay || row.timeText || event.announcementId)return {reason:'연결된 공지나 시간 지정 일정은 직접 확인하세요.'}
    const end=event.endDate && event.endDate>event.date
      ?new Date(Date.parse(event.endDate)-86400000).toISOString().slice(0,10):event.date
    return {event,end,correct:end===row.suggestion.end}
  })
}

export function candidateIssues(rows:Candidate[],existing:SchoolEvent[]) {
  const known=new Set(existing.map(key))
  const first=new Map<string,number>()
  rows.forEach((row,i)=>{
    if(problem(row))return
    const id=key(row), previous=first.get(id)
    if(previous===undefined || (rows[previous].warning && !row.warning))first.set(id,i)
  })
  return rows.map((row,i)=>{
    const id=key(row)
    const issue=problem(row) || (known.has(id)?'이미 등록됨':first.get(id)!==i?'문서 내 중복':'')
    return issue
  })
}

export type EventComparison={
  event:SchoolEvent;changes:{label:string;before:string;after:string}[]
  other?:string;ambiguous:boolean;separate:boolean;reasons?:string[]
}
const normalized=(value:string)=>value.normalize('NFKC').replace(/\s/g,'').toLowerCase()
// A missing time or place is unknown, not evidence of agreement.
function features(value:Pick<Candidate,'title'|'description'> & {evidence?:string}){
  const title=normalized(value.title).replace(/[^\p{L}\p{N}]/gu,'')
  const core=title.replace(/20\d{2}학년도?|제?(\d+)차(?!시)/g,'').replace(/(개최|실시|안내|진행|예정|공지|참석)+$/g,'')
  const pairs=new Set<string>()
  for(let i=1;i<core.length;i++)pairs.add(core.slice(i-1,i+1))
  const markers=new Map<string,string>()
  for(const [,n,unit] of title.matchAll(/(\d+)(학년도|학년|반|차시|차|기|회|학기|교시)/g))markers.set(unit,n)
  const places=new Set<string>()
  const locationText=(value.description+' '+value.title+' '+(value.evidence||'')).normalize('NFKC').toLowerCase()
  for(const [place] of locationText.matchAll(/\d{2,4}호(?:실)?|시청각실|다목적실|과학실|음악실|미술실|컴퓨터실|방송실|상담실|보건실|교무실|교장실|교실|체육관|강당|도서관|운동장|회의실|급식실|아고라|줌|zoom/g))
    places.add(place.replace(/호실$/,'호').replace(/^zoom$/,'줌'))
  const labeled=locationText.match(/장소\s*[:：]\s*([^,·;|\n()]{2,24})/)
  if(labeled)places.add(normalized(labeled[1]))
  return {core,pairs,places,markers}
}
type Features=ReturnType<typeof features>
function likeness(a:Features,b:Features){
  for(const [unit,n] of a.markers)if(b.markers.has(unit) && b.markers.get(unit)!==n)return 0
  if(!a.core || !b.core)return 0
  if(a.core===b.core)return 1
  const short=Math.min(a.core.length,b.core.length)
  if(short>=4 && (a.core.includes(b.core)||b.core.includes(a.core)))return .9
  let overlap=0
  for(const pair of a.pairs)if(b.pairs.has(pair))overlap++
  return overlap?2*overlap/(a.pairs.size+b.pairs.size):0
}
function minutes(time:string){return Number(time.slice(0,2))*60+Number(time.slice(3))}

function similar(row:Candidate,events:SchoolEvent[],index:Map<SchoolEvent,Features>,target:string){
  const a=features(row)
  const ranked=[]
  for(const event of events){
    const b=index.get(event)!
    const score=likeness(a,b)
    if(score<.18)continue
    const days=Math.abs(Date.parse(event.date)-Date.parse(row.date))/86400000
    const gap=row.timeText && event.timeText?Math.abs(minutes(row.timeText)-minutes(event.timeText)):Infinity
    // A shared building or room type cannot outweigh two different room numbers.
    const numbers=(places:Set<string>)=>[...places].filter(p=>/^\d+호$/.test(p))
    const left=numbers(a.places),right=numbers(b.places)
    const room=left.length && right.length?left.find(p=>right.includes(p)):[...a.places].find(place=>b.places.has(place))
    const conflict=a.places.size && b.places.size && !room
    if(score<.32 && !(room && !days && gap===0))continue
    const sameMemo=!!row.description.trim() && normalized(row.description)===normalized(event.description||'')
    const samePeriod=!!row.endDate && row.endDate!==row.date && row.endDate===lastDate(event)
    // A date shift needs stronger support than a same-day title variation.
    if(days && !(score>=.8 && gap===0 && room && days<=3))continue
    if(conflict && score<.8)continue
    if(gap>90 && Number.isFinite(gap) && score<.85)continue
    const weight=score*60+(days?0:20)+(gap===0?20:gap<=60?10:0)+(room?15:sameMemo?8:0)+(samePeriod?8:0)
    if(weight<70 && !(room && !days && gap===0 && score>=.18))continue
    const reasons:string[]=[]
    if(!days)reasons.push(samePeriod?'기간 일치':'날짜 일치')
    if(gap===0)reasons.push('시작 시간 일치')
    else if(gap<=60)reasons.push(gap+'분 차이')
    if(room)reasons.push('장소 일치 ('+room+')')
    else if(sameMemo)reasons.push('메모 일치')
    reasons.push('제목 유사')
    ranked.push({event,reasons,weight:weight+((event.groupId||event.kind)===target?3:0)})
  }
  ranked.sort((a,b)=>b.weight-a.weight)
  return ranked
}
function lastDate(event:SchoolEvent){
  return event.allDay && event.endDate && event.endDate>event.date
    ?new Date(Date.parse(event.endDate)-86400000).toISOString().slice(0,10):event.endDate||event.date
}
export function compareEvents(rows:Candidate[],events:SchoolEvent[],target:string){
  const titles=new Map<string,SchoolEvent[]>()
  const byDate=new Map<string,SchoolEvent[]>()
  const index=new Map<SchoolEvent,Features>()
  const dates=new Map<string,string[]>()
  for(const row of rows){
    if(!dateOK(row.date) || dates.has(row.date))continue
    const start=Date.parse(row.date)
    dates.set(row.date,Array.from({length:7},(_,i)=>new Date(start+(i-3)*86400000).toISOString().slice(0,10)))
  }
  const windowDates=new Set([...dates.values()].flat())
  const counts=new Map<string,number>()
  for(const e of events){
    if(e.selectedAudience)continue
    if(windowDates.has(e.date)){
      index.set(e,features(e))
      const day=byDate.get(e.date)
      if(day)day.push(e)
      else byDate.set(e.date,[e])
    }
    const name=normalized(e.title)
    const list=titles.get(name)
    if(list)list.push(e)
    else titles.set(name,[e])
  }
  for(const row of rows){
    const name=normalized(row.title)
    counts.set(name,(counts.get(name)??0)+1)
  }
  return rows.map((row):EventComparison|undefined=>{
    if(problem(row) || (row.suggestion && !row.suggestion.applied))return
    const name=normalized(row.title)
    const matches=titles.get(name)??[]
    const local=matches.filter(e=>(e.groupId||e.kind)===target)
    const exact=local.filter(e=>e.date===row.date && e.timeText===row.timeText)
    const sameDay=local.filter(e=>e.date===row.date)
    const other=matches.filter(e=>(e.groupId||e.kind)!==target && e.date===row.date && e.timeText===row.timeText)
    const nearby=local.filter(e=>Math.abs(Date.parse(e.date)-Date.parse(row.date))<=7*86400000)
    const candidates=exact.length?exact:other.length?other:sameDay.length?sameDay:nearby
    const ranked=candidates.length?[]:similar(row,(dates.get(row.date)??[]).flatMap(d=>byDate.get(d)??[]),index,target)
    const event=candidates[0]??ranked[0]?.event
    if(!event)return
    const external=(event.groupId||event.kind)!==target
    const changes:EventComparison['changes']=[]
    const diff=(label:string,before:string,after:string)=>{
      if(normalized(before)!==normalized(after))changes.push({label,before:before||'없음',after:after||'없음'})
    }
    const end=lastDate(event)
    diff('제목',event.title,row.title)
    const formatRange=(start:string,last:string)=>start+(last && last!==start?' ~ '+last:'')
    const times=(start:string,last:string)=>start?start+(last?' ~ '+last:''):'종일'
    diff('날짜',formatRange(event.date,end),formatRange(row.date,row.endDate))
    diff('시간',times(event.timeText,event.endTimeText),times(row.timeText,row.endTimeText))
    if(row.description.trim())diff('메모',event.description||'',row.description)
    if(!external && !changes.length && exact.length)return
    const separate=external || !exact.length
    const ambiguous=ranked.length>1 || candidates.length>1 || (separate && ((counts.get(name)??0)>1 || local.length>1))
    return {event,changes,reasons:ranked[0]?.reasons,other:external?event.groupId||event.kind:undefined,ambiguous,separate}
  })
}
