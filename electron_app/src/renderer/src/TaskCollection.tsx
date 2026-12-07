import { WorkIcon } from './work-icons'
import { confirmAction } from './confirmation'
import { AnswerInputs } from './TaskAnswerForm'
import { CollectionSheet, type SheetEdit } from './CollectionSheet'
import { TaskPanelHeading, TaskSubmissionPanel } from './TaskSubmissionPanel'
import { filledSheetRows, pasteSheet } from './sheet-utils'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SchoolTask, TaskCollection as CollectionData } from '../../shared/school'
import { schoolError, submissionLabels } from './school-hooks'
import './task-collection.css'

export function TaskCollection({ task, userId, draftKey, disabled, act, renderRoster, submissionPanel, focusOnEntry = false }: {
  focusOnEntry?: boolean
  submissionPanel?: { requester: string; attachments: ReactNode }
  task: SchoolTask; userId: string; draftKey: string; disabled: boolean
  renderRoster?: (data: CollectionData | null, error: string) => ReactNode
  act: (fn: () => Promise<unknown>, success?: string) => Promise<void>
}): React.JSX.Element {
  const creator = task.creatorId === userId
  const key = `${draftKey}:table:${userId}`
  const [data,setData] = useState<CollectionData | null>(null)
  const columns = data?.columns || task.collectionColumns || []
  const answer=columns[0]?.answerField ? columns[0] : null
  const [rows,setRows] = useState<string[][]>(()=>{
    try { const d=JSON.parse(localStorage.getItem(key)||'null'); if(d && Number.isSafeInteger(d.version) && Array.isArray(d.rows) && d.rows.length<=100 && d.rows.every((r: unknown)=>Array.isArray(r)&&r.length===columns.length&&r.every(v=>typeof v==='string'&&v.length<=500))) return d.rows } catch { /* Start an empty table. */ }
    return [columns.map(()=>'')]
  })
  const [responseVersion,setResponseVersion] = useState(()=>{try {return JSON.parse(localStorage.getItem(key)||'null')?.version || 0} catch {return 0}})
  const [dirty,setDirty] = useState(()=>{try {return Boolean(localStorage.getItem(key))} catch {return false}})
  const dirtyRef=useRef(dirty); dirtyRef.current=dirty
  const [error,setError]=useState(''), [message,setMessage]=useState(''), [working,setWorking]=useState(false), [reload,setReload]=useState(0)
  const [editingResponse,setEditingResponse]=useState(false)
  const acting=useRef(false)
  const member=task.members.find(m=>m.userId===userId&&m.role==='assignee')
  const canSubmit=Boolean(member)&&!task.archived&&member?.status!=='done'
  const editable=canSubmit&&!disabled&&!working
  const [cellEdit,setCellEdit] = useState<SheetEdit|null>(null)
  const currentRows = cellEdit && !answer && cellEdit.cell.col < columns.length ? pasteSheet(rows,[[cellEdit.value]],cellEdit.cell,columns.length) : rows
  const filledRows = filledSheetRows(currentRows).map(row=>row.map(cell=>cell.trim()))
  const missingFields = !filledRows.length || filledRows.some(row=>columns.some((field,i)=>field.required && !row[i]))
  const ownResponse = data?.responses.find(response=>response.userId===userId)
  const savedView = !creator && ownResponse && (!canSubmit || member?.status==='review' && !editingResponse && !dirty)
  const unchanged = member?.status==='review' && ownResponse && JSON.stringify(ownResponse.rows)===JSON.stringify(filledRows)
  const form = useRef<HTMLElement>(null)
  const focusedOnEntry = useRef(false)
  useEffect(() => {
    if ((!focusOnEntry && !editingResponse) || !data || !editable || savedView || focusedOnEntry.current) return
    const field = form.current?.querySelector<HTMLInputElement | HTMLSelectElement>(
      '.task-answer-input input:enabled, .collection-sheet[data-editable="true"] [data-sheet-cell] :is(input,select)'
    )
    if (field) {
      focusedOnEntry.current = true
      field.focus({preventScroll:true})
      field.scrollIntoView({block:'nearest', inline:'nearest'})
    }
  }, [focusOnEntry, editingResponse, data, editable, savedView])
  useEffect(()=>{
    let active=true
    window.coolcalendar.school.request<CollectionData>('task-collection',{taskId:task.id}).then(value=>{
      if(!active)return
      setData(value);setError('')
      if(!dirtyRef.current) { const own=value.responses.find(r=>r.userId===userId);setRows(own?.rows || [columns.map(()=>'')]);setResponseVersion(own?.version||0) }
    }).catch(reason=>{if(active)setError(schoolError(reason))})
    return()=>{active=false}
  },[task.id,task.version,reload])
  useEffect(()=>{
    if(!dirty)return
    try { localStorage.setItem(key,JSON.stringify({rows,version:responseVersion})) }
    catch { setError('이 PC에 초안을 저장하지 못했습니다. 입력 내용을 복사해 보관해 주세요.') }
  },[rows,dirty,responseVersion,key])
  function change(next:string[][]):void { setRows(next);setDirty(true);setMessage('') }
  async function submit():Promise<void> {
    if(acting.current||!editable||!data)return
    if(missingFields || unchanged) {
      setMessage(!filledRows.length ? '자료를 한 행 이상 입력해 주세요.' : missingFields ? '작성한 행의 필수 항목을 채워 주세요.' : '수정한 내용이 없습니다.')
      return
    }
    const activeInput=document.activeElement
    if (cellEdit && activeInput instanceof HTMLInputElement && form.current?.contains(activeInput)) activeInput.blur()
    acting.current=true;setWorking(true);setError('');setMessage('')
    await act(async()=>{
      try {
        const result=await window.coolcalendar.school.request<CollectionData>('save-task-collection',{taskId:task.id,rows:filledRows,responseVersion})
        const own=result.responses.find(r=>r.userId===userId)!
        setData(result);setRows(own.rows);setResponseVersion(own.version);dirtyRef.current=false;setDirty(false);setEditingResponse(false)
        try {localStorage.removeItem(key)} catch { /* The server has saved the response. */ }
        setMessage('제출했습니다.')
      } catch(reason) {setError(schoolError(reason));throw reason}
    })
    acting.current=false;setWorking(false)
  }
  const totals=columns.map((c,i)=>c.type==='number'?(data?.responses||[]).reduce((sum,r)=>sum+r.rows.reduce((n,row)=>n+(Number(row[i])||0),0),0):null)
  const requiredCount = columns.filter(field => field.required).length
  const actionsClass = submissionPanel ? 'collection-actions task-panel-actions' : 'collection-actions'
  const requiredAnswered = columns.filter((field,index) => field.required && rows[0]?.[index]?.trim()).length
  const refresh = <button type="button" className="collection-refresh" aria-label="최신 자료 확인" title="최신 자료 확인" disabled={disabled || working} onClick={()=>setReload(n=>n+1)}><WorkIcon name="refresh" size={16}/></button>
  const content = <section ref={form} className={creator ? 'task-collection task-collection-report' : 'task-collection'} aria-label={answer?"업무 응답":"바로 입력형 자료 취합"}>
    {!submissionPanel && <TaskPanelHeading title={creator ? (answer ? '응답 취합표' : '자동 취합표') : (answer ? '내 응답' : '내 입력 자료')} icon="board"
      action={<div className="collection-actions">{refresh}{creator&&<button className="button secondary small" disabled={disabled||working||!data} onClick={()=>void act(async()=>{const result=await window.coolcalendar.school.request<{saved:boolean}>('export-task-collection',{taskId:task.id});setMessage(result.saved?'엑셀 파일을 저장했습니다.':'')})}>엑셀 내려받기</button>}</div>}/>}
    {error&&<p className="work-form-error" role="alert">{error}</p>}
    {!data&&!error&&<p className="collection-help">자료를 불러오는 중…</p>}
    {creator&&data&&<>
      <CollectionSheet label="자동 취합 시트" columns={[{label:'제출자',type:'text',required:false,options:[]},{label:'상태',type:'text',required:false,options:[]},...columns]} rows={data.members.flatMap(m=>{const response=data.responses.find(r=>r.userId===m.userId);return (response?.rows||[columns.map(()=>'')]).map(row=>[m.name,submissionLabels[m.status],...row])})} onChange={()=>{}} disabled minRows={1} maxRows={Math.max(100,data.responses.reduce((n,r)=>n+r.rows.length,0)+data.members.length)}/>

      {totals.some(n=>n!==null) && <div className="collection-totals">{totals.map((n,i)=>n!==null&&<span key={i}>{columns[i].label} 합계 <b>{Number(n.toFixed(10)).toLocaleString('ko-KR')}</b></span>)}</div>}</>}
    {member&&<>{creator && <h3>내 자료 입력</h3>}
      {savedView && answer ? <dl className="submitted-answers">{columns.map((field,index)=>
        <div key={field.label}><dt>{field.label}</dt><dd>{ownResponse.rows[0]?.[index] || '미응답'}</dd></div>
      )}</dl> : answer ? <fieldset className="task-answer-input" disabled={!editable||!data}><legend className={submissionPanel ? 'sr-only' : undefined}>응답 양식</legend>
        <AnswerInputs fields={columns} values={rows[0]} onChange={values=>change([values])}/>
      </fieldset> : <CollectionSheet key={savedView?'saved':'draft'} label={savedView?'내 제출 자료':'내 자료 입력'} columns={columns} rows={savedView?ownResponse.rows:rows} onChange={change} onEditingCellChange={setCellEdit} disabled={Boolean(savedView)||!editable||!data}/>}

      {savedView && canSubmit ? <div className={actionsClass}><button className="button secondary" disabled={!editable}
        onClick={()=>{focusedOnEntry.current=false;setMessage('');setEditingResponse(true)}}>{answer?'응답 수정':'입력표 수정'}</button></div> : !savedView && (canSubmit || dirty) && <div className={actionsClass}>
        {submissionPanel && answer && canSubmit && data && <span className="answer-progress" role="status">
          {unchanged ? '내용을 수정하면 다시 제출할 수 있습니다.' : requiredCount ? <><progress aria-label="필수 응답 작성" value={requiredAnswered} max={requiredCount}/>필수 응답 <b>{requiredAnswered} / {requiredCount}</b></>
            : filledRows.length ? '응답 작성됨' : '한 문항 이상 답해 주세요.'}
        </span>}
        {submissionPanel && !answer && canSubmit && data && <span className="answer-progress" role="status">
          {unchanged ? '내용을 수정하면 다시 제출할 수 있습니다.' : !filledRows.length ? '한 행 이상 입력해 주세요.' : missingFields ? '작성한 행의 필수 칸을 채워 주세요.' : `작성한 행 ${filledRows.length}개`}
        </span>}
        {editingResponse && !dirty && <button className="button secondary small" disabled={working} onClick={()=>setEditingResponse(false)}>수정 닫기</button>}
        {dirty && <button className="button secondary small" disabled={working} onClick={async ()=>{if(await confirmAction({ title: '제출된 자료를 다시 불러올까요?', description: '이 PC에서 작성 중인 내용은 사라지고, 서버에 제출된 자료로 바뀝니다.', confirmLabel: '버리고 불러오기', destructive: true })){dirtyRef.current=false;setDirty(false);setEditingResponse(false);try{localStorage.removeItem(key)}catch{};setReload(n=>n+1)}}}>변경 취소</button>}
        {canSubmit && <button className="button primary small" disabled={!editable||!data||missingFields||Boolean(unchanged)} onClick={()=>void submit()}>{working?'제출 중…':member.status==='review'?'수정한 내용 제출':'제출하기'}</button>}
      </div>}
    </>}
    {message && !savedView && <p className="collection-help" role="status">{message}</p>}
  </section>
  if (submissionPanel && member) return <TaskSubmissionPanel task={task} status={member.status} requester={submissionPanel.requester}
    headerAction={refresh} revising={canSubmit && member.status==='review' && (editingResponse || dirty)}>
    {submissionPanel.attachments}
    {content}
  </TaskSubmissionPanel>
  return <>{creator && renderRoster?.(data, error)}{content}</>
}
