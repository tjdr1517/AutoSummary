import { useEffect, useMemo, useRef, useState } from 'react'
import { deleteReview,listReviews,readDocument,saveReview,type ReviewPosition,type ReviewSnapshot } from './calendar-review-store'
import { CalendarReview } from './CalendarReview'
import type { PlanSource } from './calendar-document'
import { WorkIcon } from './work-icons'
import { CalendarAI, CalendarUsage } from './CalendarAI'
import { Modal } from './components'
import { schoolError, type SchoolState } from './school-hooks'
import { confirmAction } from './confirmation'
import { addDays,todayIso } from './date-utils'
import { calendarLabels,importDestinations } from './calendar-sources'
import { compareEvents,candidateIssues, existingRanges, prepareCandidates, requestImport, services, type Batch, type Candidate, type Config, type Credential, type Provider, type SchoolMatch } from './calendar-import'
import './calendar-import.css'

const tabs = {document:'문서 분석',neis:'나이스 학사일정',history:'등록 내역',settings:'API 설정',usage:'사용량'}
type Tab = keyof typeof tabs
const tabIcons={document:'file',neis:'calendar',history:'clock',settings:'settings',usage:'table'}
const names = {...services,neis:'나이스'}
const examples = {openai:'gpt-6.1-terra',anthropic:'claude-sonnet-4-6',gemini:'gemini-2.5-flash'}

export function CalendarImport({school,close,open}:{school:SchoolState;close:()=>void;open:(id:string)=>void}) {
  const data=school.data!
  const admin=data.user.role==='admin'
  const [tab,setTab]=useState<Tab>('document')
  const [config,setConfig]=useState<Config>()
  const [keys,setKeys]=useState<Partial<Record<Credential,string|null>>>({})
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  const [message,setMessage]=useState('')
  const [source,setSource]=useState<PlanSource>()
  const [draft,setDraft]=useState<Candidate>()
  const [drag,setDrag]=useState(false)
  const [paste,setPaste]=useState(false)
  const [text,setText]=useState('')
  const [filename,setFilename]=useState('')
  const [from,setFrom]=useState(todayIso().slice(0,7))
  const [to,setTo]=useState(from)
  const [search,setSearch]=useState('')
  const [matches,setMatches]=useState<SchoolMatch[]>([])
  const [batches,setBatches]=useState<Batch[]>([])
  const [rows,setRows]=useState<Candidate[]>([])
  const scope=JSON.stringify([school.connection?.serverUrl,data.user.id])
  const [savedReviews,setSavedReviews]=useState<ReviewSnapshot[]>([])
  const [reviewId,setReviewId]=useState('')
  const position=useRef<ReviewPosition|undefined>(undefined)
  const timer=useRef<number|undefined>(undefined)
  const [target,setTarget]=useState('')
  const options=importDestinations(data)
  const destination=options.find(o=>o.id===target)
  const manageEvents=admin || data.calendar?.groups?.some(g=>g.id===target && g.role==='manager')
  const events=data.calendar?.events || []
  const existing=events.filter(e=>!e.selectedAudience && (e.groupId || e.kind)===target)
  const comparisons=useMemo(()=>compareEvents(rows,events,target),[rows,events,target])
  const issues=candidateIssues(rows,existing).map((issue,i)=>{
    const comparison=comparisons[i]
    if(!comparison || issue==='문서 내 중복')return issue
    if(comparison.separate && rows[i].separateFrom===comparison.event.id)return ''
    if(rows[i].keptEvent===comparison.event.id+':'+comparison.event.version)return '이미 등록됨'
    if(comparison.reasons)return '비슷한 일정'
    return comparison.other?'다른 캘린더에 등록됨':'변경 후보'
  })
  const ranges=existingRanges(rows,existing).map(range=>{
    if(range?.event && !range.correct && !manageEvents && range.event.author!==data.user.id)
      return {...range,reason:'작성자 또는 관리자만 기간을 변경할 수 있습니다.'}
    return range
  })
  const chosen=rows.filter((row,i)=>row.selected && !issues[i])
  async function work(label:string,fn:()=>Promise<void>) {
    setBusy(label);setError('');setMessage('')
    try { await fn() } catch(reason) { setError(schoolError(reason)) } finally {setBusy('')}
  }
  async function settings() {
    setConfig(await requestImport<Config>({action:'settings'}))
    setKeys({})
  }
  async function history() { setBatches(await requestImport<Batch[]>({action:'history'})) }
  const defaultTarget=options.find(o=>o.id==='staff')?.id ?? options[0]?.id ?? ''
  async function reloadReviews(){
    setSavedReviews((await listReviews(scope)).filter(item=>admin || item.tab==='document'))
  }
  useEffect(()=>{void work('설정 확인 중',async()=>{await settings();await reloadReviews()})},[])
  function snapshot():ReviewSnapshot{
    return {id:reviewId,updated:Date.now(),tab:tab==='neis'?'neis':'document',target,rows,draft,
      position:position.current,filename:tab==='document'?filename:'',from,to}
  }
  function persist(){
    clearTimeout(timer.current)
    return saveReview(scope,snapshot())
  }
  useEffect(()=>{
    if(!reviewId || !rows.length)return
    timer.current=window.setTimeout(()=>{void persist().catch(()=>setError('임시 저장 실패 · 창을 닫을 때 다시 시도합니다.'))},400)
    return ()=>clearTimeout(timer.current)
  },[reviewId,rows,target,draft])
  async function leave(back:boolean){
    if(busy)return
    if(!rows.length){close();return}
    await work('검토 저장 중',async()=>{
      await persist()
      if(!back){close();return}
      await reloadReviews()
      setRows([]);setDraft(undefined);setReviewId('');position.current=undefined
      setText('');setSource(undefined);setFilename('');setPaste(false)
    })
  }
  async function resume(item:ReviewSnapshot){
    const doc=await readDocument(scope,item.id)
    if(!doc)throw new Error('저장된 원문을 찾지 못했습니다.')
    await school.refresh()
    setSource(doc.source);setText(doc.text);setFilename(item.filename)
    setTab(item.tab);setFrom(item.from);setTo(item.to);setReviewId(item.id)
    position.current=item.position
    setTarget(item.target);setDraft(item.draft);setRows(item.rows)
    setMessage('저장한 검토를 열고 현재 일정과 비교했습니다.')
  }
  async function discard(item:ReviewSnapshot){
    if(!await confirmAction({title:'저장한 검토를 삭제할까요?',description:'이 PC의 검토 내용과 원문 사본만 삭제합니다. 등록된 일정은 유지합니다.',confirmLabel:'검토 삭제',destructive:true}))return
    await work('삭제 중',async()=>{await deleteReview(scope,item.id);await reloadReviews()})
  }
  const neisSettings = useRef<HTMLHeadingElement>(null)
  function changeTab(next:Tab) {
    if (next===tab || busy) return
    setTab(next);setRows([]);setError('');setMessage('')
    document.querySelector('.import-scroll')?.scrollTo(0,0)
    if (tab==='settings') {
      setKeys({})
      void work('설정 확인 중',async()=>{ await settings(); if(next==='history') await history() })
    } else if (next==='history') void work('내역 조회 중',history)
  }
  function load(file:File) {
    if(busy)return
    void work('문서 읽는 중',async()=>{
      const {readCalendarDocument}=await import('./calendar-document')
      const doc=await readCalendarDocument(file)
      setSource(doc);setText(doc.text);setFilename(file.name);setPaste(false)
    })
  }
  async function preview() {
    const neis=tab==='neis'
    const items=await requestImport<Candidate[]>(neis?{action:'neis',from,to,version:config?.version}:{action:'analyze',text,version:config?.version})
    document.querySelector('.import-scroll')?.scrollTo(0,0)
    if (!items.length){setMessage('해당하는 일정을 찾지 못했습니다.');return}
    const id=crypto.randomUUID(), nextTarget=neis?'official':defaultTarget
    const candidates=prepareCandidates(items,neis?'':text)
    const doc=neis?{text:''}:{source,text}
    if(doc.source?.pdf){
      const file=doc.source.pdf
      doc.source={...doc.source,pdf:new File([await file.arrayBuffer()],file.name,{type:file.type})}
    }
    await saveReview(scope,{id,updated:Date.now(),tab:neis?'neis':'document',target:nextTarget,rows:candidates,
      filename:neis?'':filename,from,to},doc)
    position.current=undefined
    setReviewId(id);setTarget(nextTarget);setRows(candidates)
  }
  async function correctRange(index:number) {
    const match=ranges[index], row=rows[index]
    if(!destination || !match?.event || match.reason || match.correct || !row.suggestion || busy)return
    const {event,end}=match
    const last=row.suggestion.end
    if(!await confirmAction({title:'기존 일정의 종료일을 변경할까요?',subject:event.title,
      description:destination?.name+' · 종료일 '+end+' → '+last+'\n기존 제목과 메모는 그대로 유지됩니다.',confirmLabel:'종료일 변경'}))return
    await work('종료일 변경 중',async()=>{
      const {id,version,kind,groupId,title,description,date}=event
      await window.coolcalendar.school.request('change-calendar',{action:'update',id,version,kind,groupId,
        title,description,date,allDay:true,timeText:'',endTimeText:'',endDate:addDays(last,1)})
      await school.refresh()
      setMessage('기존 일정의 종료일을 '+last+'로 변경했습니다.')
    })
  }
  async function applyChange(i:number){
    const comparison=comparisons[i],row=rows[i]
    if(!comparison || comparison.other || comparison.ambiguous || !destination || busy || !['변경 후보','비슷한 일정'].includes(issues[i]))return
    const {event,changes}=comparison
    if(event.announcementId || (!manageEvents && event.author!==data.user.id))return
    if(!await confirmAction({title:'기존 일정을 변경할까요?',subject:event.title,
      description:changes.map(c=>c.label+'  '+c.before+' → '+c.after).join('\n'),confirmLabel:'변경 적용'}))return
    await work('변경 중',async()=>{
      const {id,version,kind,groupId}=event
      const title=comparison.reasons?row.title:event.title
      const {date,timeText,endTimeText,endDate}=row
      await window.coolcalendar.school.request('change-calendar',{action:'update',id,version,kind,groupId,title,date,
        description:row.description.trim() || event.description,allDay:!timeText,timeText,endTimeText,
        endDate:timeText?endDate:addDays(endDate||date,1)})
      await school.refresh()
      setMessage('기존 일정을 변경했습니다.')
    })
  }
  const reviewed=(i:number)=>ranges[i]?ranges[i]?.correct:issues[i]==='이미 등록됨' || issues[i]==='문서 내 중복'
  const complete=rows.length>0 && rows.every((_,i)=>reviewed(i))
  async function finish(){
    clearTimeout(timer.current)
    await deleteReview(scope,reviewId)
    setRows([]);setReviewId('');setText('');setFilename('');setSource(undefined);setPaste(false)
    position.current=undefined
    await reloadReviews()
    setMessage('검토를 완료하고 이 PC의 임시 저장본을 삭제했습니다.')
  }
  async function commit() {
    if (!destination || !chosen.length) return
    const result=await requestImport<{added:number;skipped:number}>({action:'commit',source:tab,label:filename,version:config?.version,
      kind:destination.kind,groupId:'members' in destination?destination.id:undefined,
      rows:chosen.map(({title,date,endDate,timeText,endTimeText,description})=>({
        title,date,timeText,endTimeText,description,endDate:timeText?endDate:addDays(endDate||date,1)
      }))})
    await school.refresh()
    const remaining=rows.filter((row,i)=>!chosen.includes(row) && !reviewed(i))
    clearTimeout(timer.current)
    position.current=undefined
    setRows(remaining)
    if(!remaining.length){
      setReviewId('')
      await deleteReview(scope,reviewId);await reloadReviews()
    }else await saveReview(scope,{...snapshot(),rows:remaining,position:undefined})
    if (!remaining.length && tab==='document') {setText('');setFilename('');setSource(undefined);setPaste(false)}
    setMessage(destination.name+'에 '+result.added+'건 등록했습니다.'+(result.skipped?' 중복 '+result.skipped+'건 제외':''))
  }
  async function undo(batch:Batch) {
    if (!await confirmAction({title:'가져온 일정을 취소할까요?',description:batch.label+'에서 등록한 미수정 일정 '+batch.unchanged+'건을 삭제합니다. 직접 수정한 일정은 유지합니다.',confirmLabel:'등록 취소',destructive:true})) return
    await work('취소 중',async()=>{
      const result=await requestImport<{removed:number}>({action:'undo',id:batch.id})
      await school.refresh();await history()
      setMessage(result.removed+'건을 취소했습니다.')
    })
  }
  const provider=config?.provider || 'openai'
  const model=config?.models?.[provider] || config?.model
  const ready=admin ? config?.configured.includes(provider) && model : config?.enabled && model
  function credential(name:Credential) {
    const saved=config?.configured?.includes(name)
    return <label>{names[name]} API 키
      <span className="import-line"><input type="password" aria-label={name+' API 키'} autoComplete="new-password" value={keys[name] || ''}
        placeholder={keys[name]===null?'저장 시 삭제':saved?'저장됨 · 교체할 때만 입력':'키 입력'}
        onChange={e=>setKeys({...keys,[name]:e.target.value.trim()})}/>
        {saved && <button className="button secondary small" onClick={()=>setKeys({...keys,[name]:keys[name]===null?'':null})}>{keys[name]===null?'유지':'삭제'}</button>}
      </span></label>
  }
  return <Modal size="large" title={rows.length?'일정 검토':'일정 가져오기'} onClose={()=>void leave(false)}
    headerActions={!!rows.length && <div className="plan-bar">
        <button className="button secondary small" aria-label="돌아가기" title="돌아가기" disabled={!!busy || !!draft} onClick={()=>void leave(true)}><WorkIcon name="chevronLeft" size={18}/></button>
        <div className="review-file" title="창을 닫으면 이 PC에 임시 저장됩니다.">{tab==='neis'?'나이스 학사일정':filename || '주간계획'}</div>
        <strong>등록 위치</strong>
        <select aria-label="등록할 캘린더" disabled={tab==='neis'||!!busy||!!draft} value={target} onChange={e=>setTarget(e.target.value)}>
          {!destination && <option value={target} disabled>등록 위치 선택</option>}
          {options.map(option=><option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
        <span>{destination && 'members' in destination?'구성원과 관리자에게 공개':'전 교직원에게 공개'}</span>
      </div>}>
    <div className="calendar-import" data-tab={rows.length ? "review" : tab}>
      {!rows.length && admin && <nav aria-label="일정 가져오기 메뉴">{(Object.keys(tabs) as Tab[]).filter(key=>key!=='usage' || config?.aiControls).map(key=>
        <button key={key} disabled={!!busy} aria-pressed={tab===key} onClick={()=>changeTab(key)}><WorkIcon name={tabIcons[key]} size={17}/>{tabs[key]}</button>)}</nav>}
      <div className="import-scroll"><fieldset disabled={!!busy} className="import-body">
        {!rows.length && tab==='document' && savedReviews.length>0 && <section className="review-resume">
          <strong>이어서 검토하기 · 이 PC에 저장됨</strong>
          {savedReviews.map(item=><div key={item.id}>
            <div><b>{item.filename || (item.tab==='neis'?'나이스 학사일정':'붙여넣은 주간계획')}</b>
              <small>{options.find(o=>o.id===item.target)?.name || '등록 위치 확인'} · {item.rows.length}건 · {new Date(item.updated).toLocaleString('ko-KR')}</small></div>
            <button className="button secondary" onClick={()=>void work('검토 불러오는 중',()=>resume(item))}>이어보기</button>
            <button className="button secondary" aria-label="저장한 검토 삭제" title="저장한 검토 삭제" onClick={()=>void discard(item)}><WorkIcon name="trash" size={16}/></button>
          </div>)}
        </section>}
        {tab==='usage' && admin && <CalendarUsage/>}
        {config && tab==='settings' && admin && <>
          <h3>문서 분석</h3>
          <div className="import-grid">
            <label>사용할 서비스<select value={provider} onChange={e=>setConfig({...config,provider:e.target.value as Provider})}>
              {Object.entries(services).map(([key,name])=><option key={key} value={key}>{name}</option>)}
            </select></label>
            <label>모델 ID<input aria-label="모델 ID" placeholder={'예) '+examples[provider]} list="calendar-models" value={config.models[provider]}
              onChange={e=>setConfig({...config,models:{...config.models,[provider]:e.target.value.trim()},effort:{...config.effort,[provider]:'auto'}})}/>
              <datalist id="calendar-models">{[...new Set([examples[provider],...(config.recent?.[provider]||[])])].map(id=><option key={id} value={id}/>)}</datalist>
            </label>
            {credential(provider)}
            <label className="import-check"><input type="checkbox" checked={config.allowStaff} onChange={e=>setConfig({...config,allowStaff:e.target.checked})}/>교직원도 학교 키로 문서 분석 허용</label>
          </div>
          <small>제공사별 키와 모델을 저장하며 선택한 서비스만 사용합니다. 외부 API 사용료가 발생할 수 있습니다.</small>
          {config.aiControls && <CalendarAI key={provider} config={config} change={setConfig} keys={keys} work={work}/>}
          <h3 ref={neisSettings} tabIndex={-1}>나이스 교육정보 개방포털</h3>
          <div className="import-grid">{credential('neis')}
            <label>학교명 검색<span className="import-line"><input placeholder="키를 먼저 저장하세요" value={search} onChange={e=>setSearch(e.target.value)}/>
              <button className="button secondary" disabled={!config.configured.includes('neis') || search.trim().length<2}
                onClick={()=>void work('학교 검색 중',async()=>{
                  const schools=await requestImport<SchoolMatch[]>({action:'schools',name:search})
                  setMatches(schools);if(!schools.length)setMessage('검색된 학교가 없습니다.')
                })}>검색</button></span></label>
            {!!matches.length && <label className="import-wide">학교 선택<select value="" onChange={e=>{
              const m=matches[Number(e.target.value)];setConfig({...config,school:m.school,office:m.office});setSearch(m.name);setMatches([])
            }}><option value="" disabled>주소를 확인하고 선택하세요</option>{matches.map((m,i)=><option key={i} value={i}>{m.name} · {m.address}</option>)}</select></label>}
            <label>시도교육청 코드<input placeholder="예) B10" aria-label="교육청 코드" value={config.office} onChange={e=>setConfig({...config,office:e.target.value.trim().toUpperCase()})}/></label>
            <label>표준학교코드<input placeholder="7자리" aria-label="학교 코드" value={config.school} onChange={e=>setConfig({...config,school:e.target.value.trim()})}/></label>
          </div>
          <small>키는 학교 서버에 암호화해 저장합니다.</small>
        </>}
        {!rows.length && tab==='document' && config && <>
          <h3>주간계획에서 일정 찾기</h3>
          <label className="import-file" data-drag={drag} data-loaded={!!filename} onDragOver={e=>{e.preventDefault();setDrag(true)}}
            onDragLeave={()=>setDrag(false)} onDrop={e=>{e.preventDefault();setDrag(false);if(e.dataTransfer.files[0])load(e.dataTransfer.files[0])}}>
            <input type="file" aria-label="주간계획 파일 선택" accept=".pdf,.hwp,.hwpx,.docx" onChange={e=>{
              const file=e.target.files?.[0]
              e.target.value=''
              if(file)load(file)
            }}/>
            <span className="plan-file-icon"><WorkIcon name="file" size={24}/></span>
            <span><strong>{filename || '주간계획 파일을 여기에 놓으세요'}</strong>
              <small>{filename?'다른 파일을 선택하면 본문이 교체됩니다.':'PDF · HWP · HWPX · DOCX　최대 20 MB'}</small></span>
            <span className={filename?"button secondary":"button primary"}><WorkIcon name="paperclip" size={16}/>{filename?'파일 변경':'파일 선택'}</span>
          </label>
          {!filename && !paste && <button className="plan-paste button secondary" onClick={()=>setPaste(true)}><WorkIcon name="copy" size={16}/>본문 직접 붙여넣기</button>}
          {(paste || filename) && <label>분석할 본문 · {text.length.toLocaleString()} / 60,000자
            <textarea autoFocus={paste} rows={8} value={text} placeholder="주간계획을 붙여넣으세요." onChange={e=>setText(e.target.value)}/></label>}
          {!ready && <p className="import-guidance">{admin?'API 설정에서 사용할 모델과 키를 먼저 저장하세요.':'관리자의 문서 분석 허용과 API 설정이 필요합니다.'}</p>}
          <footer><small>{services[provider]}{model && ' · '+model}<br/>분석 시 본문을 전송합니다. 학생·교직원 개인정보는 먼저 지워 주세요.</small>
            <button disabled={!ready || !text.trim() || text.length>60000 || !options.length} className="button primary" onClick={()=>void work('AI 분석 중',preview)}><WorkIcon name="calendar" size={17}/>{busy==='AI 분석 중'?'분석 중…':'AI 일정 분석'}</button></footer>
          {!options.length && <p>등록 권한이 있는 캘린더가 없습니다.</p>}
        </>}
        {!rows.length && tab==='neis' && config && <>
          <h3>나이스 학사일정 조회</h3>
          <div className="neis-destination"><WorkIcon name="calendar" size={19}/>공식 학사일정
            <small>{config.office && config.school ? config.office+' · '+config.school : '학교 설정 필요'}</small>
          </div>
          <small>최대 12개월을 조회합니다. 토요휴업일과 이미 등록한 동일 일정은 제외합니다.</small>
          <div className="import-grid">
            <label>시작 월<input type="month" value={from} onChange={e=>{setFrom(e.target.value);if(to<e.target.value)setTo(e.target.value)}}/></label>
            <label>마지막 월<input type="month" value={to} min={from} onChange={e=>setTo(e.target.value)}/></label>
          </div>
          <footer>{config.configured.includes('neis') && config.school && config.office?
            <button className="button primary" onClick={()=>void work('나이스 조회 중',preview)}>학사일정 조회</button>:
            <button className="button secondary" onClick={()=>{
              changeTab('settings')
              requestAnimationFrame(()=>{neisSettings.current?.scrollIntoView({block:'start'}); neisSettings.current?.focus({preventScroll:true})})
            }}>나이스 키와 학교 설정하기</button>}</footer>
        </>}
        {tab==='history' && <>
          <h3>일괄 등록 내역</h3>
          <small>일정을 열어 수정하거나 삭제할 수 있습니다. 등록 취소는 수정하지 않은 일정에만 적용됩니다.</small>
          {!batches.length && <p className="import-empty"><WorkIcon name="clock" size={28}/>아직 일괄 등록한 일정이 없습니다.</p>}
          {batches.map(batch=><details className="import-batch" key={batch.id}>
            <summary>{batch.label} · {batch.ids.length}건 · {batch.author} · {new Date(batch.created).toLocaleDateString('ko-KR')}</summary>
            {events.filter(event=>event.importBatch===batch.id).map(event=>
              <button className="import-entry" key={event.id} onClick={()=>{close();open(event.id)}}>{event.date}　{event.title} {event.version>1 && '· 수정됨'}</button>)}
            <button className="button secondary small" disabled={!batch.unchanged} onClick={()=>void undo(batch)}>등록 취소 ({batch.unchanged}건)</button>
          </details>)}
        </>}
        {!!rows.length && <CalendarReview
          feedback={error || busy || message ? <span role="status" className={error?'form-error':'review-message'}>{error || busy || message}</span> : null}
          actions={<>
        {complete && !draft && <button className="button primary" title="등록된 일정은 유지하고 임시 저장본 삭제" disabled={!!busy}
          onClick={()=>void work('검토 마치는 중',finish)}><WorkIcon name="check" size={18}/>검토 완료</button>}
        {rows.length>0 && !draft && !complete && <div className="import-line"><small>{chosen.length?null:issues.some(issue=>issue==='비슷한 일정' || issue==='변경 후보')?'일정을 눌러 기존 내용과 비교하세요':'등록할 일정을 선택하세요'}</small>
          <button className="button primary" disabled={!!busy || !!draft || !chosen.length || !destination} onClick={()=>void work('등록 중',commit)}>{chosen.length?chosen.length+"건 등록":"일정 등록"}</button></div>}
          </>}
          key={reviewId+'-'+rows.length} position={position} comparisons={comparisons} applyChange={applyChange}
          editor={manageEvents?'admin':data.user.id} calendarName={id=>options.find(o=>o.id===id)?.name || (id==='staff'?'교직원 공유':id==='official'?'공식 학사일정':'다른 그룹')} rows={rows} issues={issues} ranges={ranges} correctRange={correctRange} text={text} source={source}
          filename={filename} neis={tab==='neis'} update={setRows} draft={draft} setDraft={setDraft}/>}
      </fieldset></div>
      {!rows.length && <footer className="import-status" role="status">
        {error?<span className="form-error">{error}</span>:<span>{busy || message}</span>}
        {config && admin && tab==='settings' && <button disabled={!!busy} className="button primary" onClick={()=>void work('저장 중',async()=>{
              const saved=await requestImport<Config>({...config,action:'save',keys})
              setConfig(saved);setKeys({});setMessage('학교 서버에 설정을 저장했습니다.')
            })}>설정 저장</button>}
      </footer>}
    </div>
  </Modal>
}
