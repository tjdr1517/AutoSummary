import { useEffect, useState } from 'react'
import { efforts, explicitCache } from '../../../../school_server/calendar-models.mjs'
import { requestImport,services,type Config,type Credential,type Provider } from './calendar-import'
import { schoolError } from './school-hooks'

type Row={day:string;userId:string;name:string;provider:Provider;model:string;calls:number;success:number;tests:number;input:number;cached:number;written:number;output:number}
type Report={month:string;limit:number;rows:Row[]}
type Diagnostic={model:string;ms:number;input:number;output:number;cached:number;written:number}
const labels:Record<string,string>={auto:'자동 · 모델 기본값',none:'추론 끄기',minimal:'최소',low:'낮음',medium:'중간',high:'높음',xhigh:'매우 높음',max:'최대'}
const format=(n:number)=>n.toLocaleString('ko-KR')

export function CalendarAI({config,change,keys,work}:{
  config:Config;change:(setting:Config)=>void;keys:Partial<Record<Credential,string|null>>
  work:(label:string,fn:()=>Promise<void>)=>Promise<void>
}) {
  const provider=config.provider, model=config.models[provider]
  const [models,setModels]=useState<string[]>([])
  const [status,setStatus]=useState('')
  const [result,setResult]=useState<Diagnostic>()
  const level=config.effort?.[provider] || 'auto'
  const supported=efforts(provider,model)
  const cache=explicitCache(provider,model)
  const available=keys[provider]!==null && (keys[provider] || config.configured.includes(provider))
  const [reload,setReload]=useState(0)
  useEffect(()=>{
    let active=true
    setModels([]);setStatus('')
    if(!available || (keys[provider] && !reload)) return
    setStatus('모델 목록 확인 중…')
    requestImport<string[]>({...config,keys,action:'models'}).then(ids=>{
      if(active){setModels(ids);setStatus(ids.length?ids.length+'개 모델 조회됨':'조회된 모델이 없습니다. 직접 입력하세요.')}
    }).catch(e=>{if(active)setStatus(schoolError(e))})
    return ()=>{active=false}
  },[provider,config.version,reload])
  useEffect(()=>{setResult(undefined)},[provider,model,level,keys[provider],config.guidance,config.cache])
  function choose(id:string) {
    change({...config,models:{...config.models,[provider]:id},effort:{...config.effort,[provider]:'auto'}})
  }
  return <>
    <div className="import-grid">
      <label>계정 모델 목록
        <span className="import-line">
          <select aria-label="계정 모델 목록" value={models.includes(model)?model:''} onChange={e=>choose(e.target.value)}>
            <option value="" disabled>모델 선택 또는 위에 직접 입력</option>
            {models.map(id=><option key={id} value={id}>{id}</option>)}
          </select>
          <button className="button secondary small" disabled={!available} onClick={()=>setReload(n=>n+1)}>목록 조회</button>
        </span>
        <small>{status || '키를 입력하고 목록을 조회하세요.'}</small>
      </label>
      <label>추론 강도
        <select aria-label="추론 강도" value={level} disabled={supported.length===1} onChange={e=>change({...config,effort:{...config.effort,[provider]:e.target.value}})}>
          {supported.map(value=><option key={value} value={value}>{labels[value]}</option>)}
        </select>
        <small>{supported.length===1?'지원 범위가 확인되지 않아 기본값을 사용합니다.':'강도가 높을수록 시간과 비용이 늘어날 수 있습니다.'}</small>
      </label>
      <label>학교 월간 AI 호출 한도
        <input aria-label="월간 호출 한도" type="number" min="0" max="1000000" value={config.monthlyLimit??0} onChange={e=>change({...config,monthlyLimit:Number(e.target.value)})}/>
        <small>0은 무제한입니다. 테스트와 실패한 요청도 포함합니다.</small>
      </label>
      <label>캐시 입력
        {cache && <span className="import-line"><input type="checkbox" aria-label="지침 캐시" checked={!!config.cache} onChange={e=>change({...config,cache:e.target.checked})}/>반복되는 분석 지침 캐시 요청</span>}
        <small>{cache?'문서 본문은 캐시 요청에서 제외합니다. 짧은 지침은 캐시되지 않을 수 있고 쓰기 비용이 발생할 수 있습니다.':'제공사의 자동 캐시 정책을 따릅니다. 실제 사용량은 사용량 탭에서 확인하세요.'}</small>
      </label>
    </div>
    <details className="import-batch"><summary>기본 분석 지침 보기</summary><p style={{whiteSpace:'pre-wrap',lineHeight:1.65}}>{config.basePrompt}</p></details>
    <label>학교 추가 분석 지침
      <textarea aria-label="학교 추가 분석 지침" maxLength={4000} rows={4} placeholder="예) 부서와 장소는 메모에 넣고, 연수 신청 기한과 실제 연수일은 구분해 주세요." value={config.guidance||''} onChange={e=>change({...config,guidance:e.target.value})}/>
      <small>모든 제공사에 적용됩니다. 비우면 기본 지침만 사용합니다.</small>
    </label>
    <div className="import-line">
      <button className="button secondary" disabled={!available || !model} onClick={()=>void work('연결 테스트 중',async()=>{
        setResult(undefined)
        setResult(await requestImport<Diagnostic>({...config,keys,action:'test'}))
      })}>API 연결 테스트</button>
      <small>현재 입력값으로 예시 일정 한 건을 분석합니다. 저장되지 않으며 API 비용이 발생할 수 있습니다.</small>
    </div>
    {result && <p className="ai-test-result" role="status">연결 성공 · {result.model} · {(result.ms/1000).toFixed(1)}초 · 입력 {format(result.input)} (캐시 {format(result.cached)}) · 출력 {format(result.output)}</p>}
  </>
}

export function CalendarUsage() {
  const [month,setMonth]=useState(()=>new Date(Date.now()+32400000).toISOString().slice(0,7))
  const [report,setReport]=useState<Report>()
  const [error,setError]=useState('')
  const [reload,setReload]=useState(0)
  const [person,setPerson]=useState('')
  useEffect(()=>{
    let active=true
    setError('');setReport(undefined);setPerson('')
    if(month)requestImport<Report>({action:'usage',month}).then(value=>{if(active)setReport(value)}).catch(reason=>{if(active)setError(schoolError(reason))})
    return ()=>{active=false}
  },[month,reload])
  const rows=(report?.rows||[]).filter(row=>!person || row.userId===person)
  const sum=(key:'calls'|'success'|'tests'|'input'|'cached'|'written'|'output')=>rows.reduce((total,row)=>total+row[key],0)
  const total=report?.rows.reduce((n,r)=>n+r.calls,0)||0
  const users=new Map(report?.rows.map(row=>[row.userId,row.name]))
  return <>
    <div className="import-line">
      <label>조회 월<input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label>
      <label>교직원<select value={person} onChange={e=>setPerson(e.target.value)}><option value="">전체 교직원</option>
        {[...users].map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <button className="button secondary small" onClick={()=>setReload(n=>n+1)}>새로고침</button>
    </div>
    {error && <p className="form-error">{error}</p>}
    {report && <>
      <h3>학교 전체 {format(total)}회 사용 · {report.limit?'현재 월 한도 '+format(report.limit)+'회':'현재 한도 없음'}</h3>
      <div className="ai-totals">
        {([['호출',sum('calls')],['입력',sum('input')],['캐시 읽기',sum('cached')],['캐시 쓰기',sum('written')],['출력',sum('output')]] as const).map(([key,count])=>
          <div key={key}><small>{key}</small><strong>{format(count)}</strong></div>)}
      </div>
      <small>성공 {sum('success')}회 · 실패 또는 진행 중 {sum('calls')-sum('success')}회 · 테스트 {sum('tests')}회 포함. 캐시 읽기와 쓰기는 입력 토큰에 포함됩니다.</small>
      <div className="ai-report"><table><thead><tr>{['날짜','교직원','모델','호출','성공','입력','캐시 읽기','캐시 쓰기','출력'].map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((r,i)=><tr key={i}><td>{r.day.slice(5)}</td><td>{r.name}</td><td title={services[r.provider]}>{r.model}</td>
          {[r.calls,r.success,r.input,r.cached,r.written,r.output].map((n,j)=><td key={j}>{format(n)}</td>)}</tr>)}</tbody>
      </table></div>
      {!rows.length && <p>이 달의 사용 내역이 없습니다.</p>}
      <small>한국 시간 기준으로 이 서버에서 요청한 일정 분석과 연결 테스트만 집계합니다. 모델 목록 조회는 제외하며 제공사가 보고하지 않은 토큰은 0으로 표시합니다.</small>
    </>}
  </>
}
