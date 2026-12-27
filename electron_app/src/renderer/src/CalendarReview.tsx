import { EventSchedule } from './EventSchedule'
import { useState, useRef, useLayoutEffect } from 'react'
import type { ReviewPosition } from './calendar-review-store'
import { CalendarSource } from './CalendarSource'
import type { PlanSource } from './calendar-document'
import { blank, problem, reviewOrder, sortLabels, type ReviewSort, type EventComparison, type ExistingRange, type Candidate } from './calendar-import'
import { WorkIcon } from './work-icons'

const filters=['전체','확인 필요','중복','등록할 일정','변경'] as const
function dateLabel(value:string) {
  return value.replaceAll('-','.')+' ('+'일월화수목금토'[new Date(value).getUTCDay()]+')'
}
function dayParts(date:string) {
  const parsed=new Date(date+'T12:00:00')
  if(!Number.isFinite(parsed.getTime())) return null
  return {year:parsed.getFullYear(),month:parsed.getMonth()+1,day:parsed.getDate(),weekday:'일월화수목금토'[parsed.getDay()]}
}

// Preserve the chosen order, including when the same date occurs twice in document order.
function dayGroups(visible:number[],rows:Candidate[]) {
  const days:{date:string;indices:number[]}[]=[]
  for(const index of visible){
    const date=rows[index].date
    const last=days.at(-1)
    if(last && last.date===date) last.indices.push(index)
    else days.push({date,indices:[index]})
  }
  return days
}

function ReviewDivider({initial}:{initial:number}){
  const ref=useRef<HTMLDivElement>(null)
  const [stacked,setStacked]=useState(false)
  const [size,setSize]=useState(0)
  const [width,setWidth]=useState(initial)
  const [height,setHeight]=useState(34)
  const origin=useRef<number|null>(null)
  const value=stacked?height:width
  const setValue=stacked?setHeight:setWidth
  const min=size?Math.min(40,100*(stacked?150:365)/size):30
  const max=size?Math.max(52,100-100*(stacked?185:410)/size):70
  const clamp=(n:number)=>Math.max(min,Math.min(max,n))
  useLayoutEffect(()=>{
    const divider=ref.current!
    const panel=divider.parentElement!
    const observer=new ResizeObserver(()=>{
      const vertical=divider.offsetWidth>divider.offsetHeight
      if(!divider.offsetWidth)return
      setStacked(vertical)
      setSize(vertical?panel.clientHeight:panel.clientWidth)
    })
    observer.observe(panel)
    observer.observe(divider)
    return ()=>observer.disconnect()
  },[])
  useLayoutEffect(()=>{
    ref.current!.parentElement!.style.setProperty('--source-size',clamp(value)+'%')
  },[size,stacked,value])
  return <div ref={ref} className="plan-divider" role="separator" tabIndex={0}
    aria-label="원문과 일정 목록 크기 조절" aria-orientation={stacked?'horizontal':'vertical'}
    aria-valuenow={Math.round(clamp(value))} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)}
    title="드래그로 크기 조절 · 두 번 클릭하면 기본 크기"
    onDoubleClick={()=>setValue(stacked?34:initial)}
    onKeyDown={e=>{
      const keys=stacked?['ArrowUp','ArrowDown']:['ArrowLeft','ArrowRight']
      if(!keys.includes(e.key))return
      e.preventDefault()
      setValue(clamp(clamp(value)+(e.key===keys[0]?-2:2)))
    }}
    onPointerDown={e=>{
      if(e.button!==0)return
      const rect=e.currentTarget.getBoundingClientRect()
      origin.current=stacked?e.clientY-rect.top:e.clientX-rect.left
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e=>{
      if(origin.current===null || !e.currentTarget.hasPointerCapture(e.pointerId))return
      const rect=e.currentTarget.parentElement!.getBoundingClientRect()
      const offset=stacked?e.clientY-rect.top:e.clientX-rect.left
      setValue(clamp((offset-origin.current)*100/(stacked?rect.height:rect.width)))
    }}
    onLostPointerCapture={()=>{origin.current=null}}/>
}

type Props={
  actions:React.ReactNode;feedback:React.ReactNode
  comparisons:(EventComparison|undefined)[];applyChange:(index:number)=>Promise<void>
  position:{current:ReviewPosition|undefined};editor:string;calendarName:(id:string)=>string
  ranges:(ExistingRange|undefined)[];correctRange:(index:number)=>Promise<void>
  rows:Candidate[];issues:string[];text:string;source?:PlanSource;filename:string;neis:boolean
  draft?:Candidate;setDraft:(draft?:Candidate)=>void
  update:(rows:Candidate[])=>void
}
export function CalendarReview({actions,feedback,rows,issues,comparisons,applyChange,position:memory,editor,calendarName,ranges,correctRange,text,source,filename,neis,update,draft,setDraft}:Props) {
  const previous=memory.current
  const [sort,setSort]=useState<ReviewSort>(previous?.sort??'asc')
  const [filter,setFilter]=useState<number>(draft?0:previous?.filter??0)
  const [query,setQuery]=useState(draft?'':previous?.query??'')
  const [searching,setSearching]=useState(!!query)
  const [focus,setFocus]=useState(previous?.focus??0)
  const [collapsed,setCollapsed]=useState(()=>!neis && (previous?.collapsed ?? (!source?.pdf || window.matchMedia('(max-width:900px)').matches)))
  const [adding,setAdding]=useState(!!draft && !!previous?.adding)
  const [inspected,setInspected]=useState<number>()
  const returnFocus=useRef(false)
  const list=useRef<HTMLDivElement>(null)
  const duplicate=(i:number)=>['이미 등록됨','문서 내 중복'].includes(issues[i])
  function status(i:number) {
    if(ranges[i])return ranges[i]?.correct?2:1
    if(duplicate(i))return 2
    return issues[i] || rows[i].warning?1:0
  }
  const selected=(i:number)=>rows[i].selected && !issues[i]
  const ids=reviewOrder(rows,sort,status,selected)
  const normalize=(s:string)=>s.toLowerCase().replace(/[\s.\-/]/g,'')
  const term=normalize(query)
  const found=term?ids.filter(i=>{
    const r=rows[i]
    return [r.title,r.description,r.date,r.endDate,r.timeText,r.evidence].some(value=>normalize(value).includes(term))
  }):ids
  const changes=found.filter(i=>issues[i]==='변경 후보' || issues[i]==='비슷한 일정' || (ranges[i] && !ranges[i]?.correct))
  const groups=[found,found.filter(i=>status(i)===1),found.filter(i=>status(i)===2),found.filter(selected),changes]
  const visible=groups[filter]
  const reviewing=filter===1 || filter===4
  const lastList=useRef({filter,query,visible})
  // When a decision removes the current row, continue from its previous position.
  useLayoutEffect(()=>{
    const prev=lastList.current
    lastList.current={filter,query,visible}
    if(!reviewing || draft || prev.filter!==filter || prev.query!==query || visible.includes(focus))return
    const index=prev.visible.indexOf(focus)
    if(index<0)return
    if(!visible.length){setFilter(0);setInspected(undefined);return}
    const next=visible[Math.min(index,visible.length-1)]
    setFocus(next);setInspected(next)
  })
  function filterBy(next:number){
    setFilter(next);setFocus(groups[next][0]??0);setInspected(next===1 || next===4?groups[next][0]:undefined)
    if(list.current)list.current.scrollTop=0
  }
  const active=visible.includes(focus)?focus:visible[0]??0
  const position=visible.indexOf(active)
  useLayoutEffect(()=>{
    memory.current={focus:active,adding,sort,filter,query,collapsed}
  },[active,adding,sort,filter,query,collapsed])
  const current=rows[active] || rows[0]
  const totals=groups.map(group=>group.length)
  const canSelect=visible.some(i=>!status(i) && !rows[i].selected)
  const hasSelection=visible.some(selected)
  const selectedCount=ids.filter(selected).length
  const outside=selectedCount-visible.filter(selected).length
  function selectVisible(value:boolean) {
    const scope=new Set(visible)
    update(rows.map((row,i)=>scope.has(i) && (value?!status(i):selected(i))?{...row,selected:value}:row))
  }
  function move(delta:number,from?:number) {
    const next=(from===undefined?position:visible.indexOf(from))+delta
    const index=visible[next]
    if(index===undefined || draft)return
    setInspected(reviewing?index:undefined);setFocus(index)
    if(from!==undefined)list.current?.querySelectorAll<HTMLButtonElement>('.plan-pick')[next]?.focus({preventScroll:true})
  }
  function resetSearch(){
    setQuery('');setSearching(false)
  }
  useLayoutEffect(()=>{
    if(!list.current)return
    if(draft)return
    const item=list.current.querySelector<HTMLElement>('[aria-current=true]')
    if(returnFocus.current){
      item?.querySelector<HTMLButtonElement>('.plan-pick')?.focus({preventScroll:true})
      returnFocus.current=false
    }
    if(!item)return
    const reveal=()=>{
      if(!position && list.current){list.current.scrollTop=0;return}
      item.scrollIntoView({block:'nearest'})
    }
    reveal()
    const observer=new ResizeObserver(reveal)
    observer.observe(list.current)
    return ()=>observer.disconnect()
  },[!!draft,active,filter,query,collapsed,position,inspected])
  function change(index:number,fields:Partial<Candidate>){
    update(rows.map((row,i)=>i===index?{...row,...fields}:row))
  }
  function edit(i:number){
    returnFocus.current=true;setFocus(i);setAdding(false);setDraft({...rows[i]})
  }
  const allDay=draft?.allDay ?? !(draft?.timeText || draft?.endTimeText)
  const candidate=draft && {...draft,allDay:undefined,...(allDay ? {timeText:'',endTimeText:''} : {})}
  const draftError=candidate && (!allDay && !candidate.timeText ? '시작 시간을 선택하세요' : problem(candidate))
  function save(){
    if(!candidate || draftError)return
    const row={...candidate,separateFrom:undefined,keptEvent:undefined,suggestion:undefined,warning:'',selected:true,title:candidate.title.trim()}
    if(adding){
      update([...rows,row]);resetSearch();setFilter(0);setFocus(rows.length)
    } else {
      if(filter===1 && visible.length===1){ setFilter(0); resetSearch() }
      change(active,row)
    }
    setDraft(undefined);setAdding(false)
  }
  const fields=draft && <div className="plan-editor" data-handles-escape="true" onKeyDown={e=>{
    if(e.nativeEvent.isComposing)return
    if(e.key==='Escape'){e.stopPropagation();setDraft(undefined);setAdding(false)}
    if(e.key==='Enter' && e.target instanceof HTMLInputElement){e.preventDefault();save()}
  }}>
    <div className="review-edit-heading">
      <strong>{adding?'일정 직접 추가':'일정 수정'}</strong>
      {collapsed && <button className="button secondary small" onClick={()=>setCollapsed(false)}><WorkIcon name="eye" size={16}/>원문 보기</button>}
    </div>
    <div className="review-edit-body">
    <label>제목<input autoFocus aria-label="제목" maxLength={200} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
    <EventSchedule form={{...draft,allDay}} updateSchedule={patch=>setDraft({...draft,...patch})}/>
    <label>메모<textarea rows={3} placeholder="장소, 대상, 준비물 등 필요한 내용을 입력하세요." maxLength={4000} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/></label>
    {!adding && current.evidence && <div className="plan-quote"><b>{neis?'출처':'원문 근거'}</b>{current.evidence}</div>}
    </div>
    <footer><small role="status">{draftError}</small>
      <button className="button secondary small" onClick={()=>{setDraft(undefined);setAdding(false)}}>취소</button>
      <button className="button primary small" disabled={!!draftError} onClick={save}>적용 및 선택</button>
    </footer>
  </div>
  return <><div className={'plan-review'+(neis?' plan-neis':'')} data-collapsed={collapsed}>
    {!neis && <CalendarSource source={source} text={text} filename={filename} row={current} empty={!visible.length && !adding} collapse={()=>setCollapsed(true)}/>}
    {!neis && <ReviewDivider initial={source?.pdf?46:40}/>}
    <section className="plan-results" aria-label="일정 검토">
      {fields}
      <header>
        <select className="plan-filter" aria-label="일정 필터" value={filter} disabled={!!draft}
          onChange={e=>filterBy(Number(e.target.value))}>
          {filters.map((name,i)=>i===4 && !changes.length && filter!==4?null:
            <option key={name} value={i}>{i===0?'전체 일정':name} {totals[i]}건</option>)}
        </select>
        {(totals[1]>0 || filter===1) && <button type="button" className="review-issues" aria-pressed={filter===1}
          onClick={()=>filterBy(filter===1?0:1)}>{filter===1?'전체 보기':'확인 필요 '+totals[1]+'건'}</button>}
        {collapsed && <button className="plan-toggle"  aria-expanded={false} onClick={()=>setCollapsed(false)}>
          <WorkIcon name="file" size={16}/>원문 보기
        </button>}
        <select className="plan-sort" aria-label="일정 정렬" title="일정 정렬" value={sort} disabled={!!draft}
          onChange={e=>{setFocus(active);setSort(e.target.value as ReviewSort)}}>
          {Object.entries(sortLabels).filter(([key])=>key!=='source' || !neis).map(([key,name])=>
            <option key={key} value={key}>{name}</option>)}
        </select>
        <button className="plan-find" aria-label="일정 검색" title="일정 검색" disabled={!!draft} aria-pressed={searching}
          onClick={()=>searching?resetSearch():setSearching(true)}><WorkIcon name="search" size={17}/></button>
        {!neis && <button disabled={!!draft} className="plan-add" onClick={()=>{setAdding(true);setDraft({...blank,date:current.date})}}><WorkIcon name="plus" size={16}/>직접 추가</button>}
      </header>
      {searching && <div className="plan-query" data-handles-escape="true">
        <WorkIcon name="search" size={16}/>
        <input autoFocus aria-label="일정 검색어" placeholder="제목, 날짜, 메모, 원문으로 검색" value={query} disabled={!!draft}
          onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return
            if(e.key==='Escape'){e.stopPropagation();resetSearch()}
            if(e.key==='Enter')list.current?.querySelector<HTMLButtonElement>('[aria-current=true] .plan-pick')?.focus()
          }}/>
        <button aria-label="일정 검색 닫기" disabled={!!draft} onClick={resetSearch}><WorkIcon name="close" size={16}/></button>
      </div>}
      <div className="plan-list" ref={list} hidden={!!draft}>
        {dayGroups(visible,rows).map(({date,indices})=>{
          const d=dayParts(date)
          return <section key={indices[0]} className="review-day" aria-label={d?dateLabel(date):'날짜 미정'}>
            <div className="review-date" data-weekday={d?.weekday}>
              {d ? <><strong>{d.year}년 {d.month}월 {d.day}일</strong> {d.weekday}요일</> : '날짜 미정'}
            </div>
            <div className="review-entries">
            {indices.map(i=>{
          const row=rows[i], issue=issues[i], warning=row.warning
          const tip=row.suggestion, match=ranges[i]
          const savedEnd=match?.end
          const comparison=['변경 후보','비슷한 일정','다른 캘린더에 등록됨'].includes(issue)?comparisons[i]:undefined
          const decision=comparisons[i] && !comparison && (row.keptEvent || row.separateFrom) && (issue==='이미 등록됨' || !issue)
          const editable=comparison && !comparison.other && !comparison.ambiguous && !comparison.event.announcementId &&
            (editor==='admin' || comparison.event.author===editor)
          const registered=match ? !!match.correct : issue==='이미 등록됨'
          const time=row.timeText?row.timeText+(row.endTimeText?' – '+row.endTimeText:''):'종일'
          const last=savedEnd || (tip && !tip.applied ? '' : row.endDate)
          const through=last && last>row.date ? dayParts(last) : null
          const expanded=active===i && inspected===i
          const blocked=!!issue || (!!tip && !tip.applied) || registered
          const label=registered?'등록됨':comparison?issue:tip && !tip.applied?'기간 확인':issue || warning
          const repair=!comparison && !registered && !tip && !duplicate(i) && problem(row)
          const differences=comparison?.changes.map(change=>{
            if(change.label!=='날짜' || comparison.event.date!==row.date)return change
            const end=(value:string)=>value.split(' ~ ').pop() || value
            return {label:'종료일',before:end(change.before),after:end(change.after)}
          }) ?? []
          const details=differences.map(change=>change.label).join('·')
          const statusText=comparison?.other ? calendarName(comparison.other)+'에 이미 등록됨'
            : comparison?.reasons ? '비슷한 일정 있음'
            : comparison && details ? '기존 일정과 '+details+' 다름'
            : registered ? '이미 등록됨'
            : match || (tip && !tip.applied) ? '종료일 확인 필요'
            : label
          const compareLabel=comparison?.other?'다른 캘린더':comparison?.reasons?'비슷한 일정':details || '변경 내용'
          const showEvidence=(collapsed || neis) && row.evidence && normalize(row.evidence)!==normalize(row.title)
          return <article key={i} className="import-row" aria-current={i===active} data-status={status(i)} data-registered={registered} data-expanded={expanded}>
            <div className="plan-item">
              {!blocked && <input type="checkbox" aria-label={row.title+' 등록'} checked={row.selected} disabled={!!draft}
                onChange={e=>{setFocus(i);change(i,{selected:e.target.checked})}}/>}
              <button className="plan-pick" data-blocked={blocked} title={label || undefined} aria-expanded={comparison ? expanded : tip ? i===active : row.description || showEvidence ? expanded : undefined}
                onClick={()=>{setFocus(i);setInspected(expanded?undefined:i)}} onKeyDown={e=>{
                if(e.key==='F2'){e.preventDefault();edit(i);return}
                if(e.key==='ArrowDown' || e.key==='ArrowUp'){
                  e.preventDefault();move(e.key==='ArrowDown'?1:-1,i)
                }
              }} disabled={!!draft}>
                <span className="plan-day">{time}</span>
                <span className="plan-name"><strong>{row.title || '제목 없음'}</strong>
                  {through && <span className="review-end">{d?.year!==through.year && through.year+'년 '}{through.month}월 {through.day}일까지</span>}
                  {!registered && !comparison && statusText && <span className="plan-attention">
                    {repair && row.date && row.endDate && row.endDate<row.date?'종료일이 시작일보다 빠릅니다':repair && warning || statusText}
                  </span>}
                  {row.description && !(expanded && comparison?.changes.some(c=>c.label==='메모')) && <small title={row.description}>{row.description}</small>}
                </span>
                {comparison && <span className="plan-attention review-compare">
                  {expanded?'비교 닫기':compareLabel+' 비교'}
                </span>}
                {registered && !decision && <span className="plan-registered">{statusText}</span>}
              </button>
              <button className="plan-edit" data-repair={!!repair} title="일정 수정 (F2)" aria-label={row.title+' 수정'} disabled={!!draft} onClick={()=>edit(i)}>
                {repair?repair.split(' ')[0]+' 수정':<WorkIcon name="edit" size={16}/>}
              </button>
            </div>
            {comparison && expanded && !draft && <div className="event-changes">
              <strong className="compare-summary">{comparison.other?statusText:comparison.reasons?'같은 일정인가요?':'기존 일정과 다른 부분'}</strong>
              {comparison.ambiguous && <small>후보가 여러 건이라 가장 비슷한 일정을 표시합니다.</small>}
              {comparison.reasons && <div className="match-reasons">{comparison.reasons.join(' · ')}</div>}
              {!!differences.length && <div className="change-grid">
                <div className="change-heading"><span/><b>기존 일정</b><b>가져온 일정</b></div>
                {differences.map(c=><div className="change-line" key={c.label}>
                  <b>{c.label}</b><span>{c.before}</span><strong>{c.after}</strong>
                </div>)}
              </div>}
              {warning && <small>{warning}</small>}
              {!editable && !comparison.other && <small>{comparison.ambiguous?'캘린더에서 변경할 일정을 직접 확인하세요.':'작성자 또는 관리자가 원래 일정에서 변경해야 합니다.'}</small>}
              <div className="change-actions">
                {!comparison.other && <button disabled={!!draft} className="button secondary small" onClick={()=>{
                  setFocus(i);change(i,{keptEvent:comparison.event.id+':'+comparison.event.version,separateFrom:undefined,selected:false})
                }}>기존 일정 유지</button>}
                {comparison.separate && <button disabled={!!draft} className="button secondary small" onClick={()=>{
                  setFocus(i);change(i,{separateFrom:comparison.event.id,keptEvent:undefined,selected:true})
                }}>새 일정으로 선택</button>}
                {editable && <button disabled={!!draft} className="button primary small" onClick={()=>void applyChange(i)}>기존 일정 변경</button>}
              </div>
            </div>}
            {decision && <div className="match-decision">
              {registered?'기존 일정 유지':'새 일정으로 선택함'}
              <button disabled={!!draft} onClick={()=>{setFocus(i);setInspected(i);change(i,{separateFrom:undefined,keptEvent:undefined,selected:false})}}>다시 비교</button>
            </div>}
            {tip && !comparison && !decision && (match?!match.correct:!duplicate(i)) && i===active && !draft && <div className="plan-suggestion">
              <div><b>{match?'추천 기간':tip.applied?'추천 적용됨':'추천 일정'}</b>
                <strong>{dateLabel(row.date)} – {dateLabel(tip.end)}</strong>
                {savedEnd && <small>현재 {savedEnd===row.date?'하루만 등록되어 있습니다.':'종료일은 '+savedEnd+'입니다.'} 기존 일정의 종료일만 변경합니다.</small>}
                {match?.reason && <small>{match.reason}</small>}
                {(!tip.applied || match) && <small>원문의 요일에 맞춰 종료 연도를 {tip.end.slice(0,4)}년으로 제안합니다.</small>}
              </div>
              {match ? !match.reason && <button className="button primary small" disabled={!!draft} onClick={()=>void correctRange(i)}>
                <WorkIcon name="edit" size={15}/>기존 기간 수정</button> :
              <button className={tip.applied?"button secondary small":"button primary small"} disabled={!!draft} onClick={()=>{
                setFocus(i)
                if(filter===1 && visible.length===1)setFilter(0)
                change(i,{endDate:tip.applied?tip.previous:tip.end,selected:!tip.applied,
                  warning:tip.applied?tip.warning:'',suggestion:{...tip,applied:!tip.applied}})
              }}><WorkIcon name={tip.applied?'undo':'check'} size={15}/>{tip.applied?'되돌리기':'추천 적용'}</button>}
            </div>}
            {!repair && i===active && warning && !match && !tip && !comparison && issue && warning!==issue && <div className="plan-quote">{warning}</div>}
            {expanded && showEvidence && <div className="plan-quote">
              <b>{neis?'출처':'원문'}</b>{row.evidence}
            </div>}
          </article>
            })}
            </div>
          </section>
        })}
        {!visible.length && !adding && <div className="plan-empty">
          <WorkIcon name={term?'search':filter===1?'check':'calendar'} size={26}/>
          <strong>{term?'검색 결과가 없습니다.':['일정이 없습니다.','확인할 일정을 모두 검토했습니다.','중복된 일정이 없습니다.','선택한 일정이 없습니다.','변경할 일정이 없습니다.'][filter]}</strong>
          <button className="button secondary" onClick={()=>{resetSearch();setFilter(0)}}>전체 일정 보기</button>
        </div>}
      </div>
    </section>
  </div>
  <footer className="import-status review-bottom">
    {feedback}
    {!draft && <div className="plan-selection">
        {canSelect && <button disabled={!!draft} onClick={()=>selectVisible(true)}>
          <WorkIcon name="check" size={16}/>{term?'검색된 확실한 일정 선택':'확실한 일정 선택'}
        </button>}
        {hasSelection && <button disabled={!!draft} onClick={()=>selectVisible(false)}>
          <WorkIcon name="close" size={16}/>{term || filter?'현재 목록 해제':'전체 해제'}
        </button>}
        {visible.length>0 && <div className="plan-step">
          <span aria-live="polite">{position+1} / {visible.length}</span>
          <button aria-label="이전 일정" title="이전 일정 (↑)" disabled={!!draft || position<=0} onClick={()=>move(-1)}><WorkIcon name="chevronUp" size={16}/></button>
          <button aria-label="다음 일정" title="다음 일정 (↓)" disabled={!!draft || position===visible.length-1} onClick={()=>move(1)}><WorkIcon name="chevronDown" size={16}/></button>
        </div>}
      </div>}
    {!draft && outside>0 ?
      <button className="button secondary review-selected" onClick={()=>{
        resetSearch();setFilter(3);setFocus(ids.find(selected)??0);setInspected(undefined)
      }}>선택한 {selectedCount}건 보기<WorkIcon name="chevronRight" size={15}/></button>
      : actions}
  </footer></>
}
