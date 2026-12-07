import type { Survey, SurveyAnswer, SurveyReply, SurveyStatistics, SurveyDraft, SurveyParticipation, SurveyResultAnswer, SurveyResponseDetails } from '../../shared/survey'

export class SurveyCountError extends Error {}

class Reader {
  offset=0
  constructor(readonly data:Buffer) { if(data.length>8*1024*1024)throw new Error('설문 데이터가 너무 큽니다.') }
  int():number { if(this.offset+4>this.data.length)throw new Error('설문 응답이 잘렸습니다.');const n=this.data.readInt32BE(this.offset);this.offset+=4;return n }
  count(max=10000):number { const n=this.int();if(n<0||n>max)throw new SurveyCountError('설문 항목 수가 올바르지 않습니다.');return n }
  wide():string { const start=this.offset;while(this.offset+2<=this.data.length){if(this.data.readUInt16LE(this.offset)===0){const s=this.data.subarray(start,this.offset).toString('utf16le');this.offset+=2;return s}this.offset+=2}throw new Error('설문 문자열이 잘렸습니다.') }
  header():void { const part=this.int(),last=this.int();if(part!==0||last!==1)throw new Error('분할된 설문 응답은 아직 처리할 수 없습니다.') }
  end():void { if(this.offset!==this.data.length)throw new Error('설문 응답 형식을 확인할 수 없습니다.') }
}
export const surveyInt=(n:number):Buffer=>{const b=Buffer.alloc(4);b.writeInt32BE(n);return b}
export const surveyWide=(s:string):Buffer=>{if(s.includes('\0'))throw new Error('올바르지 않은 문자가 있습니다.');return Buffer.from(s+'\0','utf16le')}
export function parseSurvey(data:Buffer,expectedId:number):Survey {
 const r=new Reader(data);r.header();if(r.count(1)!==1)throw new Error('설문이 없거나 조회 권한이 없습니다.')
 const survey:Survey={id:r.int(),title:r.wide(),description:r.wide(),createdAt:r.wide(),deadline:r.wide(),type:r.int(),author:r.wide(),authorId:r.int(),flags:r.int(),recipientCount:r.count(),recipientNames:r.wide(),replyCount:r.count(),questions:[],recipients:[]}
 if(survey.id!==expectedId)throw new Error('요청한 설문과 응답이 다릅니다.')
 r.wide();r.wide();r.wide() // Existing attachment description/session; never execute or open server paths.
 const recipientCount=r.count(),questionCount=r.count(100)
 for(let i=0;i<recipientCount;i++)survey.recipients.push({id:r.int(),memberId:r.int(),name:r.wide(),read:r.int()})
 for(let i=0;i<questionCount;i++){
  const q={id:r.int(),order:r.int(),multiple:r.int(),minEnabled:r.int(),min:r.int(),maxEnabled:r.int(),max:r.int(),text:r.wide(),options:[] as Survey['questions'][number]['options']}
  const count=r.count(100);for(let j=0;j<count;j++)q.options.push({id:r.int(),order:r.int(),kind:r.int(),text:r.wide()});survey.questions.push(q)
 }
 r.end();return survey
}
export function parseSurveyReply(data:Buffer,expectedId:number,userId:number):SurveyReply|null {
 const r=new Reader(data);r.header();if(r.int()!==expectedId)throw new Error('설문 응답 번호가 다릅니다.')
 const count=r.count(10000);let result:SurveyReply|null=null
 for(let i=0;i<count;i++){
  const id=r.int(),memberId=r.int(),name=r.wide(),date=r.wide(),questionId=r.int(),optionId=r.int(),kind=r.int(),text=kind===1?r.wide():undefined
  if(memberId!==userId)throw new Error('다른 사용자의 응답은 표시할 수 없습니다.')
  if(!result)result={id,memberId,name,date,answers:[]}
  result.answers.push({questionId,optionId,text})
 }
 r.end();return result
}
export function parseSurveyStatistics(data:Buffer,expectedId:number):SurveyStatistics {
 const r=new Reader(data);r.header();const id=r.int()
 if(id!==expectedId)throw new Error('설문 결과 번호가 다릅니다.')
 const result:SurveyStatistics={id,total:r.count(),replied:r.count(),items:[]}
 const count=r.count();for(let i=0;i<count;i++){r.int();result.items.push({questionId:r.int(),optionId:r.int(),kind:r.int(),count:r.count()})}r.end();return result
}

// Command 93 contains one row per selected answer. Server names, reply IDs and
// timestamps are intentionally excluded from both participation and answer views.
function readSurveyResponseRows(data:Buffer,expectedId:number):Array<SurveyAnswer & {memberId:number;kind:number}> {
 const r=new Reader(data)
 r.header()
 if(r.int()!==expectedId)throw new Error('설문 응답 번호가 다릅니다.')
 const count=r.count(100000),rows:Array<SurveyAnswer & {memberId:number;kind:number}>=[]
 for(let index=0;index<count;index++){
  r.int()
  const memberId=r.int()
  r.wide();r.wide()
  const questionId=r.int(),optionId=r.int(),kind=r.int()
  let text:string|undefined
  if(kind===1)text=r.wide()
  else if(kind!==0)throw new Error('설문 응답 형식을 확인할 수 없습니다.')
  rows.push({memberId,questionId,optionId,kind,text})
 }
 r.end()
 return rows
}

// Reconstruct counts only when the detail response accounts for the whole survey.
export function statisticsFromResponses(data:Buffer,survey:Survey):SurveyStatistics {
 const incomplete=()=>new Error('전체 응답을 확인할 수 없어 집계를 표시할 수 없습니다. 현황을 새로고침해 주세요.')
 const recipients=new Set(survey.recipients.map(person=>person.memberId))
 const questions=new Map(survey.questions.map(q=>[q.id,q]))
 const selections=new Map<number,Map<number,Set<number>>>()
 const items=survey.questions.flatMap(q=>q.options.map(o=>({questionId:q.id,optionId:o.id,kind:o.kind,count:0})))
 const options=new Map(items.map(item=>[item.questionId+':'+item.optionId,item]))
 for(const row of readSurveyResponseRows(data,survey.id)){
  const item=options.get(row.questionId+':'+row.optionId)
  if(!item||item.kind!==row.kind||!recipients.has(row.memberId))throw incomplete()
  const answers=selections.get(row.memberId)??new Map<number,Set<number>>()
  const chosen=answers.get(row.questionId)??new Set<number>()
  if(chosen.has(row.optionId))throw incomplete()
  chosen.add(row.optionId);answers.set(row.questionId,chosen);selections.set(row.memberId,answers)
  item.count++
 }
 if(recipients.size!==survey.recipientCount||selections.size!==survey.replyCount)throw incomplete()
 for(const answers of selections.values()){
  if(answers.size!==questions.size)throw incomplete()
  for(const [id,chosen] of answers){
   const q=questions.get(id)!
   if((!q.multiple&&chosen.size!==1)||(q.minEnabled&&chosen.size<q.min)||(q.maxEnabled&&chosen.size>q.max))throw incomplete()
  }
 }
 return {id:survey.id,total:recipients.size,replied:selections.size,items}
}

export function parseSurveyParticipation(data:Buffer,survey:Survey,statistics:SurveyStatistics):SurveyParticipation {
 if(statistics.id!==survey.id)throw new Error('설문 응답 번호가 다릅니다.')
 const responders=new Set(readSurveyResponseRows(data,survey.id).map(row=>row.memberId))
 const recipients=new Map(survey.recipients.map(person=>[person.memberId,{memberId:person.memberId,name:person.name}]))
 // Missing/anonymous identities and racing responses must not label people as pending.
 if(recipients.size!==statistics.total||responders.size!==statistics.replied||[...responders].some(id=>!recipients.has(id))){
  return {available:false,reason:'서버 응답에서 참여자 명단을 확정할 수 없습니다. 현황을 새로고침해 주세요. 무기명 설문은 서버가 명단을 제공하지 않을 수 있습니다.'}
 }
 const people=[...recipients.values()].sort((a,b)=>a.name.localeCompare(b.name,'ko')||a.memberId-b.memberId)
 return {available:true,responded:people.filter(person=>responders.has(person.memberId)),pending:people.filter(person=>!responders.has(person.memberId))}
}

export function parseSurveyResponses(data:Buffer,survey:Survey,statistics:SurveyStatistics):SurveyResponseDetails {
 if(statistics.id!==survey.id)throw new Error('설문 응답 번호가 다릅니다.')
 if(![0,1,2,3].includes(survey.type))throw new Error('설문 공개 설정을 확인할 수 없습니다.')
 const rows=readSurveyResponseRows(data,survey.id),anonymous=(survey.type&1)!==0
 const recipients=new Map(survey.recipients.map(person=>[person.memberId,{memberId:person.memberId,name:person.name}]))
 const counts=new Map<string,number>(),answers:SurveyResultAnswer[]=[]
 for(const row of rows){
  const option=survey.questions.find(question=>question.id===row.questionId)?.options.find(option=>option.id===row.optionId)
  if(!option||option.kind!==row.kind)throw new Error('설문 문항과 답변이 일치하지 않습니다.')
  const respondent=recipients.get(row.memberId)
  if(!anonymous&&!respondent)throw new Error('답변 작성자를 확인할 수 없습니다.')
  const key=`${row.questionId}:${row.optionId}`
  counts.set(key,(counts.get(key)||0)+1)
  answers.push({questionId:row.questionId,optionId:row.optionId,...(row.kind===1?{text:row.text}:{}),...(!anonymous?{respondent}: {})})
 }
 // Read requests can race with submissions/cancellations. Do not show stale
 // identities or incomplete answers alongside newer aggregate counts.
 const expected=new Map(statistics.items.map(item=>[`${item.questionId}:${item.optionId}`,item.count]))
 if([...counts].some(([key,count])=>expected.get(key)!==count)||[...expected].some(([key,count])=>(counts.get(key)||0)!==count)){
  return {available:false,reason:'응답 현황이 변경되었습니다. 현황을 새로고침해 주세요.'}
 }
 // Anonymous ordering must not follow recipient order, reply IDs or timestamps.
 answers.sort((a,b)=>a.questionId-b.questionId||(anonymous?a.optionId-b.optionId||(a.text||'').localeCompare(b.text||'','ko'):(a.respondent!.name.localeCompare(b.respondent!.name,'ko')||a.respondent!.memberId-b.respondent!.memberId||a.optionId-b.optionId)))
 return {available:true,anonymous,answers}
}
export function validateSurveyAnswers(survey:Survey,answers:SurveyAnswer[]):SurveyAnswer[] {
 if(!Array.isArray(answers)||answers.length>1000)throw new Error('설문 답변이 올바르지 않습니다.')
 const deadline=survey.deadline.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/)
 const deadlineTime=deadline?Date.parse(`${deadline[1]}-${deadline[2]}-${deadline[3]}T${deadline[4]}:${deadline[5]}:${deadline[6]}+09:00`):NaN
 if(!Number.isFinite(deadlineTime)||deadlineTime<=Date.now())throw new Error('마감된 설문입니다.')
 const keys=new Set<string>()
 for(const answer of answers){
  const q=survey.questions.find(q=>q.id===answer.questionId),option=q?.options.find(o=>o.id===answer.optionId)
  if(!q||!option||![0,1].includes(option.kind))throw new Error('설문 선택지가 올바르지 않습니다.')
  const key=`${q.id}:${option.id}`;if(keys.has(key))throw new Error('중복된 답변입니다.');keys.add(key)
  if(option.kind===1&&(typeof answer.text!=='string'||!answer.text.trim()||answer.text.length>5000||answer.text.includes('\0')))throw new Error('주관식 답변을 입력해 주세요.')
 }
 for(const q of survey.questions){const count=answers.filter(a=>a.questionId===q.id).length;if(!count||(!q.multiple&&count!==1)||(q.minEnabled&&count<q.min)||(q.maxEnabled&&count>q.max))throw new Error(`${q.order+1}번 문항의 선택 개수를 확인해 주세요.`)}
 return answers
}
export function encodeSurveyReply(survey:Survey,answers:SurveyAnswer[],userId:number,userName:string,date:string):Buffer {
 validateSurveyAnswers(survey,answers)
 return Buffer.concat([surveyInt(0),surveyInt(1),surveyWide(userName),surveyInt(userId),surveyWide(date),surveyInt(survey.id),surveyInt(answers.length),...answers.flatMap(a=>{const option=survey.questions.find(q=>q.id===a.questionId)!.options.find(o=>o.id===a.optionId)!;return [surveyInt(a.questionId),surveyInt(a.optionId),surveyInt(option.kind),...(option.kind===1?[surveyWide(a.text!.trim())]:[])]})])
}

export function encodeSurveyDraft(input:SurveyDraft,author:{key:number;name:string},recipients:Array<{key:number;name:string}>,createdAt:string,requestId:string):Buffer {
 if(!input||typeof input.title!=='string'||!input.title.trim()||input.title.length>200||typeof input.description!=='string'||input.description.length>5000)throw new Error('설문 제목과 설명을 확인해 주세요.')
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input.deadline)||!Number.isFinite(Date.parse(input.deadline+':00+09:00'))||Date.parse(input.deadline+':00+09:00')<=Date.now())throw new Error('마감일은 현재 이후로 선택해 주세요.')
 if(!recipients.length||recipients.length>500||!Array.isArray(input.questions)||!input.questions.length||input.questions.length>30)throw new Error('대상자와 문항 수를 확인해 주세요.')
 const questions=input.questions.flatMap((q,index)=>{
  if(typeof q.text!=='string'||!q.text.trim()||q.text.length>1000||!Array.isArray(q.options)||!q.options.length||q.options.length>20)throw new Error('질문과 선택지를 입력해 주세요.')
  if(!Number.isInteger(q.min)||!Number.isInteger(q.max)||q.min<0||q.max<0||q.min>q.options.length||q.max>q.options.length||(q.max>0&&q.min>q.max))throw new Error('최소·최대 선택 개수가 올바르지 않습니다.')
  return [surveyInt(index),surveyInt(q.multiple?1:0),surveyInt(q.multiple&&q.min>0?1:0),surveyInt(q.min),surveyInt(q.multiple&&q.max>0?1:0),surveyInt(q.max),surveyWide(q.text.trim()),surveyInt(q.options.length),...q.options.flatMap((o,i)=>{
   if(typeof o.text!=='string'||!o.text.trim()||o.text.length>500)throw new Error('선택지 내용을 입력해 주세요.')
   return [surveyInt(i),surveyInt(o.freeText?1:0),surveyWide(o.text.trim())]
  })]
 })
 return Buffer.concat([surveyInt(0),surveyInt(1),surveyInt(0),surveyWide(requestId),surveyWide(input.title.trim()),surveyWide(input.description.trim()),surveyWide(createdAt),surveyWide(input.deadline.replace('T',' ')+':00'),surveyInt((input.anonymous?1:0)|(input.authorOnly?2:0)),surveyWide(author.name),surveyInt(author.key),surveyInt(0),surveyInt(recipients.length),surveyWide(recipients.map(p=>p.name).join('; ')),surveyWide(''),surveyWide(''),surveyWide(''),surveyInt(recipients.length),surveyInt(input.questions.length),...recipients.flatMap(p=>[surveyInt(p.key),surveyWide(p.name)]),...questions])
}
