import { fileDrop } from './file-drop'
import { TemplatePicker, templateDraft } from './TaskDocuments'
import type { TaskDocument } from '../../shared/school'
import { TimePicker } from './TimePicker'
import { DatePicker } from './DatePicker'
import { pickTaskPhoto } from './task-rich-photo'
import { NoticeRichEditor } from './NoticeRichEditor'
import type { RichNode } from '../../shared/school'
import { confirmAction } from './confirmation'
import { CollectionFields } from './CollectionFields'
import type { CollectionColumn } from '../../shared/school'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { SchoolChannel, SchoolTask, SchoolUser } from '../../shared/school'
import type { WorkDraft } from './SchoolWorkspace'
import { Modal } from './components'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import { TaskAnswerForm, newQuestion, type FormQuestion } from './TaskAnswerForm'
import { TaskRecipientPicker } from './TaskRecipientPicker'
import './task-editor.css'
import { useEditorDraft } from './useEditorDraft'
import { PendingTaskFiles, useTaskAttachments } from './TaskAttachments'

type LegacyAnswerMode = 'short' | 'choice'
interface EditorDraft {
  documentMode?: boolean
  typeChosen?: boolean
  responseForm?: boolean
  questions?: FormQuestion[]
  answerForms?: Record<LegacyAnswerMode,FormQuestion[]>
  shortQuestions?: Array<Pick<FormQuestion,'label'|'required'|'example'>>; answerMode?: LegacyAnswerMode | null; answerQuestion?: string; answerOptions?: string[]
  richDescription?: RichNode | null; submissionCheck?: boolean; collectionColumns?: CollectionColumn[]; directInput?: boolean
  title: string; description: string; kind: 'shared' | 'submission'; owner: string
  recipients: string[]; participants: string[]; date: string; time: string; channel: string
  approval: boolean; reminders: boolean; requestId: string; savedId: string; hadFiles: boolean
}
function validQuestions(value: unknown): value is FormQuestion[] {
  return Array.isArray(value) && value.length<=20 && value.every(q=>
    q && ['text','select'].includes(q.type) && typeof q.label==='string' && typeof q.example==='string' &&
    typeof q.required==='boolean' && Array.isArray(q.options) && q.options.every((o:unknown)=>typeof o==='string'))
}
function restoreQuestions(draft: EditorDraft | null): FormQuestion[] {
  if (draft?.questions) return draft.questions
  if (draft?.answerForms) {
    if (draft.answerMode) return draft.answerForms[draft.answerMode]
    return Object.values(draft.answerForms).find(form=>form.some(q=>q.label || q.example || q.options.some(Boolean))) ?? []
  }
  if (draft?.answerMode==='choice') return [{...newQuestion('select'),label:draft.answerQuestion || '',options:draft.answerOptions ?? ['','']}]
  if (draft?.shortQuestions) return draft.shortQuestions.map(q=>({...newQuestion('text'),...q}))
  if (draft?.answerMode==='short') return [{...newQuestion('text'),label:draft.answerQuestion || ''}]
  return []
}
function isEditorDraft(value: unknown): value is EditorDraft {
  if (!value || typeof value !== 'object') return false
  const v = value as EditorDraft
  return ['title','description','owner','date','time','channel','requestId','savedId'].every(k => typeof v[k as keyof EditorDraft] === 'string')
    && /^[a-f0-9-]{36}$/.test(v.requestId) && (!v.savedId || /^[a-f0-9-]{36}$/.test(v.savedId))
    && ['shared','submission'].includes(v.kind) && [v.recipients,v.participants].every(a => Array.isArray(a) && a.every(x => typeof x === 'string'))
    && (v.shortQuestions===undefined || Array.isArray(v.shortQuestions) && v.shortQuestions.length>0 && v.shortQuestions.length<=20 &&
      v.shortQuestions.every(q=>q && typeof q.label==='string' && typeof q.example==='string' && typeof q.required==='boolean'))
    && (v.responseForm===undefined || typeof v.responseForm==='boolean')
    && (v.questions===undefined || validQuestions(v.questions))
    && (v.answerMode==null || v.answerMode==='short' || v.answerMode==='choice')
    && (v.answerForms===undefined || (['short','choice'] as const).every(mode=>validQuestions(v.answerForms?.[mode])))
    && typeof v.approval === 'boolean' && typeof v.reminders === 'boolean'
}


export function TaskEditor({ draftScope, task, draft, users, user, online, channels = [], taskRecipientAdditions = false, submissionConversations = false, taskLists = false, taskReminders = false, collaboration = false, taskDocuments = false, taskCollection = false, taskAnswers = false, shortAnswerForms = false, mixedAnswerForms = false, submissionCheckEnabled = false, taskRichText = false, onClose, onSaved }: {
  draftScope: string; task?: SchoolTask; draft?: WorkDraft; users: SchoolUser[]; user: SchoolUser; online: boolean
  taskDocuments?: boolean; taskRecipientAdditions?: boolean; submissionConversations?: boolean; taskRichText?: boolean; submissionCheckEnabled?: boolean; taskCollection?: boolean; taskAnswers?: boolean; shortAnswerForms?: boolean; mixedAnswerForms?: boolean; channels?: SchoolChannel[]; taskLists?: boolean; taskReminders?: boolean; collaboration?: boolean
  onClose: () => void; onSaved: (id: string) => Promise<void>
}): React.JSX.Element {
  const storage = useEditorDraft<EditorDraft>(`${draftScope}:task-editor:${draft?.sourceMessageId || draft?.sharedChannelId || 'new'}`, !task, isEditorDraft)
  const recovered = storage.restored
  const [requestId] = useState(() => recovered?.requestId || crypto.randomUUID())
  const [title,setTitle]=useState(recovered?.title ?? (task?.title || draft?.title || '')), [description,setDescription]=useState(recovered?.description ?? (task?.description || draft?.description || ''))
  // Existing tasks keep their type; new tasks and unsaved legacy drafts use submission.
  const [richDescription,setRichDescription]=useState<RichNode|null>(task?.richDescription ?? recovered?.richDescription ?? null)
  const [kind]=useState<'shared'|'submission'>(task?.kind ?? (recovered?.savedId ? recovered.kind : 'submission'))
  const [submissionCheck,setSubmissionCheck]=useState(task?.submissionCheck ?? recovered?.submissionCheck ?? false)
  const [directInput,setDirectInput]=useState(task ? Boolean(task.collectionColumns) : recovered?.kind === 'submission' ? Boolean(recovered.directInput) : taskCollection)
  const [collectionColumns,setCollectionColumns]=useState<CollectionColumn[]>(recovered?.collectionColumns ?? task?.collectionColumns ?? [{label:'항목 1',type:'text',required:true,options:[]},{label:'항목 2',type:'text',required:false,options:[]},{label:'항목 3',type:'text',required:false,options:[]}])
  const existingAnswer=task?.collectionColumns?.find(c=>c.answerField)
  const [responseForm,setResponseForm]=useState(task ? Boolean(existingAnswer) : recovered?.responseForm ?? Boolean(recovered?.answerMode))
  const [questions,setQuestions]=useState<FormQuestion[]>(()=>existingAnswer && task?.collectionColumns
    ? task.collectionColumns.map(c=>({type:c.type==='select'?'select':'text',label:c.label,example:c.example || '',required:c.required,options:c.options}))
    : restoreQuestions(recovered))
  const allowMultipleShort=mixedAnswerForms || (shortAnswerForms && questions.every(q=>q.type==='text'))
  const answerFields:CollectionColumn[]=questions.map(q=>({answerField:true,type:q.type,label:q.label.trim(),example:q.example.trim(),required:q.required,options:q.options.map(o=>o.trim())}))
  function validateAnswers():string {
    if(!responseForm)return ''
    if(!questions.length)return '단답형 또는 선택형 질문을 하나 이상 추가해 주세요.'
    const labels=new Set<string>()
    for(const [i,q] of answerFields.entries()){
      if(!q.label)return `질문 ${i+1}의 내용을 입력해 주세요.`
      if(labels.has(q.label))return `질문 ${i+1}의 내용이 앞 질문과 같습니다.`
      labels.add(q.label)
      if(q.type==='select' && (q.options.length<2 || q.options.some(o=>!o) || new Set(q.options).size!==q.options.length))
        return `질문 ${i+1}에 서로 다른 선택지를 두 개 이상 입력해 주세요.`
      if(!mixedAnswerForms && (answerFields.length>1 || !q.required) && (!shortAnswerForms || answerFields.some(f=>f.type==='select')))
        return '이 응답 양식을 등록하려면 학교 서버를 업데이트해 주세요.'
    }
    return ''
  }
  const answerError=validateAnswers()
  const [owner,setOwner]=useState(recovered?.owner ?? (task?.members.find(m=>m.role==='assignee')?.userId || user.id))
  const [recipients,setRecipients]=useState<string[]>(recovered?.recipients ?? (task?.kind==='submission'?task.members.filter(m=>m.role==='assignee').map(m=>m.userId):[]))
  const [participants,setParticipants]=useState<string[]>(recovered?.participants ?? (task?.members.filter(m=>m.role==='participant').map(m=>m.userId)||[]))
  const [date,setDate]=useState(recovered?.date ?? task?.dueDate ?? ''), [time,setTime]=useState(recovered?.time ?? task?.dueTime ?? '')
  const [channel,setChannel]=useState(recovered?.channel ?? (task?.sharedChannelId || draft?.sharedChannelId || ''))
  const [approval,setApproval]=useState(recovered?.approval ?? task?.approvalRequired ?? true), [reminders,setReminders]=useState(recovered?.reminders ?? (task?Boolean(task.remindersEnabled):true))
  const [busy,setBusy]=useState(false), [error,setError]=useState('')
  const acting=useRef(false)
  const attachments=useTaskAttachments()
  const [savedId,setSavedId]=useState(recovered?.savedId || '')
  const staff=users.filter(u=>u.active).sort((a,b)=>a.name.localeCompare(b.name,'ko'))
  const assignees=kind==='submission'?recipients:owner?[owner]:[]
  const originalRecipients = task?.members.filter(m=>m.role==='assignee').map(m=>m.userId) ?? []
  const additionalRecipients = recipients.filter(id=>!originalRecipients.includes(id))
  const referenceFiles = task?.files.filter(file=>kind==='shared' || file.conversationId==='all') ?? []
  const actualParticipants=participants.filter(id=>id!==owner)
  const [documentMode,setDocumentMode]=useState(Boolean(task?.documentName || recovered?.documentMode))
  const [template,setTemplate]=useState<TaskDocument>()
  const templateKey=`${draftScope}:template:${requestId}`
  useEffect(()=>{
    let active=true
    if(recovered?.documentMode) void templateDraft(templateKey).then(doc=>{if(active)setTemplate(doc)}).catch(()=>{if(active)setError('양식 초안을 복원하지 못했습니다. 파일을 다시 선택해 주세요.')})
    return ()=>{active=false}
  },[templateKey])
  const [typeChosen,setTypeChosen]=useState(Boolean(task || recovered && (recovered.typeChosen ?? true)))
  const values=JSON.stringify({documentMode,typeChosen,richDescription,submissionCheck,directInput,collectionColumns,responseForm,questions,title,description,kind,owner,recipients,participants,date,time,channel,approval,reminders})
  const initial=useRef(values)
  const dirty=attachments.files.length>0 || values!==initial.current || Boolean(!task && (draft?.title || draft?.description))
  const [peopleOpen,setPeopleOpen]=useState(false)
  const [activeSection,setActiveSection]=useState('type')
  const scrollArea=useRef<HTMLDivElement>(null)
  const mode=kind==='shared'?'shared':documentMode?'document':submissionCheck?'check':responseForm?'form':directInput?'table':'file'
  function chooseMode(next:'check'|'table'|'file'|'form'|'document'):void {
    setDocumentMode(next==='document');setTypeChosen(true);setError('');setSubmissionCheck(next==='check'); setDirectInput(next==='table'||next==='form'); setResponseForm(next==='form')
  }
  const tableInvalid=collectionColumns.some(c=>!c.label.trim() || c.type==='select' && (!c.options.length || c.options.some(o=>!o.trim()))) ||
    new Set(collectionColumns.map(c=>c.label.trim())).size!==collectionColumns.length
  const formSection=typeChosen && (responseForm || mode==='table' || documentMode)
  const sections=[
    {id:'type',label:'업무 유형',required:true,done:typeChosen},
    {id:'title',label:'업무 제목',required:true,done:Boolean(title.trim())},
    {id:'instructions',label:'제출 안내',required:false,done:Boolean(description.trim() || richDescription?.content?.some(node=>node.type==='image'))},
    {id:'recipients',label:kind==='submission'?'제출 대상':'담당자',required:true,done:assignees.length>0},
    ...(formSection?[{id:'fields',label:documentMode?'제출 양식':responseForm?'응답 양식':'취합표',required:true,done:documentMode?Boolean(template):responseForm?!answerError:!tableInvalid}]:[]),
    {id:'files',label:'참고 파일',required:false,done:attachments.files.length>0}
  ]
  const requiredSections=sections.filter(item=>item.required)
  const completed=requiredSections.filter(item=>item.done).length
  const percent=Math.round(completed*100/requiredSections.length)
  function jumpTo(id:string):void {
    const target=scrollArea.current?.querySelector<HTMLElement>(`[data-compose-section="${id}"]`)
    if (!target)return
    target.focus({preventScroll:true})
    target.scrollIntoView({block:'start',behavior:'instant'})
    setActiveSection(id)
  }
  function trackScroll():void {
    const root=scrollArea.current
    if(!root || task)return
    const threshold=root.getBoundingClientRect().top+Math.min(96,root.clientHeight/4)
    let id='type'
    for(const section of root.querySelectorAll<HTMLElement>('[data-compose-section]')){
      if(section.getBoundingClientRect().top>threshold)break
      id=section.dataset.composeSection || id
    }
    if(root.scrollTop+root.clientHeight>=root.scrollHeight-2)id='files'
    setActiveSection(id)
  }
  useEffect(() => {
    if (dirty || recovered || savedId) storage.save({ documentMode,typeChosen,richDescription,submissionCheck,directInput,collectionColumns,responseForm,questions,title,description,kind,owner,recipients,participants,date,time,channel,approval,reminders,requestId,savedId,hadFiles:attachments.files.length>0 })
  }, [values, savedId, attachments.files.length])
  async function saved(id: string): Promise<void> { storage.clear(); void templateDraft(templateKey,null).catch(()=>{}); await onSaved(id) }
  async function close():Promise<void> {
    if(acting.current) return
    if(savedId) { if(!attachments.files.length || await confirmAction({ title: '남은 파일 없이 업무를 열까요?', description: '저장된 업무를 엽니다. 남은 첨부파일은 전송되지 않습니다.', confirmLabel: '업무 열기', cancelLabel: '계속 첨부' })) void saved(savedId); return }
    if(!task || !dirty || await confirmAction({ title: '변경 내용을 버릴까요?', description: '저장하지 않은 내용은 사라집니다.', confirmLabel: '버리고 닫기', cancelLabel: '계속 작성', destructive: true })) onClose()
  }
  async function submit(event:FormEvent):Promise<void> {
    event.preventDefault();if(acting.current || attachments.choosing)return
    if(!task && !typeChosen){setError('업무 유형을 선택해 주세요.');jumpTo('type');return}
    if(description.length>20000){setError('제출 안내는 20,000자 이내로 적어 주세요.');return}
    if(!online){setError('학교 서버에 연결한 뒤 다시 저장해 주세요.');return}
    if(!title.trim()){setError('업무 제목을 입력해 주세요.');jumpTo('title');return}
    if(!assignees.length){setError(kind==='submission'?'제출 대상자를 선택해 주세요.':'책임 담당자를 선택해 주세요.');jumpTo('recipients');return}
    if(!task && [...assignees,...(kind==='shared'?actualParticipants:[])].some(id=>!staff.some(u=>u.id===id))){setError('선택한 교직원 중 사용할 수 없는 계정이 있습니다. 대상을 다시 선택해 주세요.');return}
    if(assignees.length>300 || (kind==='shared'&&actualParticipants.length>300)){setError('대상자와 참여자는 각각 300명까지 선택할 수 있습니다.');return}
    if(submissionCheck&&!submissionCheckEnabled){setError('학교 서버를 업데이트한 뒤 제출 확인을 사용해 주세요.');return}
    if(kind==='submission'&&directInput&&!taskCollection){setError('학교 서버를 업데이트한 뒤 바로 입력형을 사용해 주세요.');return}
    if(responseForm && (!taskAnswers || answerError)){setError(answerError || '학교 서버 업데이트가 필요합니다.');jumpTo('fields');return}
    if(!task && !savedId && documentMode && (!template || !taskDocuments)){setError('한글 또는 Word 양식을 준비해 주세요.');jumpTo('fields');return}
    if(mode==='table' && tableInvalid){setError('열 이름과 선택지를 확인해 주세요.');jumpTo('fields');return}
    acting.current=true;setBusy(true);setError('')
    try {
      const result=savedId?{id:savedId}:await window.coolcalendar.school.request<{id?:string}>(task?'update-task':'create-task',{
        id:requestId,...(!task && documentMode ? {documentTemplate:template}:{}),taskId:task?.id,version:task?.version,title:title.trim(),description,kind,...(taskRichText?{richDescription}:{}),...(submissionCheck?{submissionCheck:true}:{}),
        ...(!task && kind==='submission'&&directInput?{collectionColumns:responseForm?answerFields:collectionColumns}:{}),
        ...(task?.collectionColumns?{collectionExamples:collectionColumns.map(c=>c.example||'')}:{}),
        ...(task && taskRecipientAdditions && kind==='submission' && additionalRecipients.length ? {additionalAssigneeIds:additionalRecipients} : {}),
        assigneeIds:assignees,participantIds:kind==='shared'?actualParticipants:[],dueDate:date,dueTime:date?time:'',
        ...(taskLists?{sharedChannelId:kind==='shared'?channel||null:null,sourceMessageId:draft?.sourceMessageId,...(task?.kind==='shared'?{assigneeId:owner}:{})}:{}),
        ...(taskReminders?{remindersEnabled:reminders}:{}),...(collaboration?{approvalRequired:approval}:{})
      })
      const id=task?.id || result.id || requestId
      setSavedId(id)
      await attachments.upload(id,kind==='submission'?'all':undefined)
      await saved(id)
    }catch(reason){setError(schoolError(reason))}finally{acting.current=false;setBusy(false)}
  }
  const overdue=Boolean(date && Date.parse(`${date}T${time||'23:59'}:00+09:00`)<Date.now())
  async function insertDescriptionPhoto() {
    if(acting.current)return null
    acting.current=true;setBusy(true);setError('')
    try{return await pickTaskPhoto(richDescription)}
    catch(reason){setError(schoolError(reason));return null}
    finally{acting.current=false;setBusy(false)}
  }
  const descriptionField=<section data-compose-section="instructions" tabIndex={-1} className="task-compose-description" aria-label={kind==='submission'?'제출 안내':'업무 내용'}><span>{kind==='submission'?'제출 안내':'업무 내용'} <small>선택</small></span>{taskRichText?<NoticeRichEditor placeholder="내용 입력" label={kind==='submission'?'제출 안내':'업무 내용'} initialText={description} initialDoc={richDescription} inlineImages disabled={busy||Boolean(savedId)} onChange={(text,doc)=>{setDescription(text);setRichDescription(doc)}} onImage={insertDescriptionPhoto}/>:<textarea aria-label={kind==='submission'?'제출 안내':'업무 내용'} rows={mode==='table'?2:4} maxLength={20000} value={description} onChange={e=>setDescription(e.target.value)} placeholder="내용 입력"/>}</section>
  return <><Modal title={task?'업무 수정':'업무 등록'} onClose={close} size="large"><form {...fileDrop(attachments.choose, busy || attachments.choosing || Boolean(task && kind !== 'shared' && !submissionConversations))} noValidate className={`work-form task-editor${task ? ' task-existing-editor' : ' task-scroll-editor'}`} onSubmit={event=>void submit(event)}>
    <div className="task-editor-layout">
    <div className="task-editor-scroll" ref={scrollArea} onScroll={trackScroll}><fieldset className="task-editor-fields" disabled={busy || Boolean(savedId)}>
      <div className="task-step-panel">
      {!task && <fieldset className="task-editor-kind" data-compose-section="type" tabIndex={-1}><legend>업무 유형</legend>{([{id:'check',title:'제출 확인'}, {id:'table',title:'표로 자료 취합'}, {id:'file',title:'파일 제출'}, {id:'form',title:'응답 양식'}, {id:'document',title:'문서 양식'}] as const).map(k=><label key={k.id} className={typeChosen && mode===k.id?'selected':''}><input data-autofocus={k.id==='check' || undefined} type="radio" name="task-kind" checked={typeChosen && mode===k.id} disabled={k.id==='document'&&!taskDocuments || k.id==='form'&&!taskAnswers || k.id==='table'&&!taskCollection || k.id==='check'&&!submissionCheckEnabled} onChange={()=>chooseMode(k.id)}/><WorkIcon name={{check:"check",table:"board",file:"file",form:"list",document:"file"}[k.id]} size={18}/><b>{k.title}</b></label>)}</fieldset>}
      {!task && recovered?.kind==='shared' && !savedId && <p className="task-editor-note">공동 업무 등록이 종료되어 초안을 제출 업무로 전환했습니다. 업무 방식과 제출 대상을 확인해 주세요.</p>}
      {!task&&!taskAnswers&&<p className="task-editor-hint">응답 양식은 학교 서버 업데이트 후 사용할 수 있습니다.</p>}
      {!task&&!submissionCheckEnabled&&<p className="task-editor-hint">제출 확인은 학교 서버를 업데이트한 뒤 사용할 수 있습니다.</p>}
      {!task&&!taskCollection&&<p className="task-editor-hint">표 취합은 학교 서버를 업데이트한 뒤 사용할 수 있습니다.</p>}
      {draft && (draft.title || draft.description) && <p className="task-editor-note">대화에서 가져온 초안입니다. 원본 쪽지와 첨부파일은 자동 공유되지 않습니다.</p>}
      <section className="task-compose-content" aria-label="기본 정보">
        <label className="task-compose-title"><span>업무 제목 <small>필수</small></span><input data-compose-section="title" data-autofocus={task || undefined} required maxLength={160} value={title} onChange={e=>setTitle(e.target.value)} placeholder="제목 입력"/></label>
        {descriptionField}
        <div className="task-compose-meta" data-compose-section="recipients" tabIndex={-1}>
          {kind==='shared'?<><label className="task-owner-inline"><span>담당자</span><select required aria-label="책임 담당자" disabled={Boolean(task&&(!taskLists||task.status==='done'))} value={owner} onChange={e=>setOwner(e.target.value)}>{!staff.some(u=>u.id===owner)&&<option value={owner}>기존 담당자 · 비활성 계정</option>}{staff.map(u=><option key={u.id} value={u.id}>{u.name}{u.id===user.id?' (나)':''} · {u.department||'소속 미지정'}</option>)}</select></label>{!task&&<button type="button" className="task-people-trigger" onClick={()=>setPeopleOpen(true)}>참여자 {actualParticipants.length?`${actualParticipants.length}명`:'추가'}</button>}</>:<button type="button" className={`task-people-trigger${recipients.length?' has-people':''}`} title={recipients.map(id=>users.find(u=>u.id===id)?.name||'기존 대상자').join(', ')} onClick={()=>setPeopleOpen(true)}><WorkIcon name="people" size={17}/>{recipients.length?`제출 대상 ${recipients.length}명`:'제출 대상 선택'}{!recipients.length&&<small>필수</small>}</button>}
          <span className="task-meta-divider" aria-hidden="true"/>
          <label className="task-date-inline"><span>마감</span><DatePicker label="마감 날짜" value={date} onChange={value=>{setDate(value);if(!value)setTime('');else if(!time)setTime('16:30')}}/></label>
          {date&&<><TimePicker label="마감 시간" value={time} onChange={setTime}/><button type="button" className="task-meta-clear" onClick={()=>{setDate('');setTime('')}}>기한 해제</button></>}
          {date&&taskReminders&&<label className="task-meta-check"><input type="checkbox" checked={reminders} onChange={e=>setReminders(e.target.checked)}/>마감 알림</label>}
        </div>

        {overdue&&<p className="task-editor-date-warning" role="status">이미 지난 마감입니다.</p>}

      </section>
      </div><div className="task-step-panel">
      {!task && typeChosen && documentMode && <TemplatePicker value={template} onChange={async doc=>{await templateDraft(templateKey,doc);setTemplate(doc)}}/>}
      {(responseForm || (!task && typeChosen && mode==='table')) && <div className="task-form-block" data-compose-section="fields" tabIndex={-1}>
      {responseForm && <TaskAnswerForm questions={questions} fields={answerFields} onChange={setQuestions}
        allowShort={!questions.length || allowMultipleShort} allowChoice={!questions.length || mixedAnswerForms}
        allowOptional={allowMultipleShort} existing={Boolean(task)}/>}
      {!task && mode==='table' && <section className="task-compose-sheet" aria-label="취합표 만들기"><CollectionFields columns={collectionColumns} onChange={setCollectionColumns} disabled={busy||Boolean(savedId)}/></section>}
      </div>}
      {task && mode==='table' && <section className="task-edit-examples"><h4>입력표 예시 값</h4>
        {collectionColumns.map((column,index)=><label key={index}><span>{column.label}</span>
          <input maxLength={120} value={column.example || ''} onChange={event=>setCollectionColumns(collectionColumns.map((c,i)=>i===index ? {...c,example:event.target.value} : c))}/>
        </label>)}
      </section>}
      </div>
      {kind==='shared' && (!task || collaboration) && <div className="task-step-panel">
        <section className="task-compose-options"><h4>공유 및 완료 설정</h4>
          <div className="task-compose-options-body">
            {!task && taskLists ? <label>공유 범위<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">지정한 사람만</option>{channels.filter(c=>!c.archived).map(c=><option key={c.id} value={c.id}>{c.name} · 참여자 전체</option>)}</select></label> : <span>{channel?channels.find(c=>c.id===channel)?.name||'연결된 채널':'지정한 사람만'}</span>}
            {collaboration && <label>완료 방식<select value={approval?'approval':'direct'} onChange={e=>setApproval(e.target.value==='approval')}><option value="approval">요청자 확인 후 완료</option><option value="direct">담당자가 직접 완료</option></select></label>}
            {channel && <p className="task-editor-hint">채널의 현재·새 참여자 모두 내용과 파일을 볼 수 있습니다.</p>}
          </div>
        </section>
      </div>}
    </fieldset>
    {(!task || kind==='shared' || submissionConversations) && <section className="task-compose-attachments" data-compose-section="files" tabIndex={-1}><h4>참고 파일 첨부 <small>선택</small></h4><div>{referenceFiles.length>0 && <ul className="task-existing-files">{referenceFiles.map(file=><li key={file.id}><WorkIcon name="file" size={15}/>{file.name}</li>)}</ul>}{!task && kind==='submission'&&<p className="task-editor-hint">제출 대상 전체 공개</p>}{savedId&&<p role="status">업무를 저장했습니다. 남은 파일을 다시 전송해 주세요.</p>}<div className="task-attachment-picker"><button type="button" className="button secondary small" disabled={busy||attachments.choosing||attachments.files.length>=5} onClick={()=>void attachments.choose()}><WorkIcon name="plus" size={16}/>파일 선택</button><small>파일당 20 MB · 최대 5개</small></div><PendingTaskFiles files={attachments.files} disabled={busy} onRemove={attachments.remove}/>{attachments.error&&<p className="work-form-error" role="alert">{attachments.error}</p>}</div></section>}
    </div>
    {!task && <aside className="task-compose-progress" aria-label="작성 현황">
      <div className="task-progress-card">
        <header><h3>작성 현황</h3><strong>{percent}%</strong></header>
        <progress value={completed} max={requiredSections.length} aria-label="필수 항목 작성률"/>
        <small>필수 항목 {completed} / {requiredSections.length}</small>
        <nav aria-label="작성 항목 바로가기">{sections.map(item=><button type="button" key={item.id}
          aria-current={activeSection===item.id?'location':undefined} onClick={()=>jumpTo(item.id)}>
          <i className={item.done?'complete':''} aria-label={item.done?'작성 완료':'미작성'}>{item.done && <WorkIcon name="check" size={12}/>}</i>
          <span>{item.label}</span>{!item.required && <small>선택</small>}
        </button>)}</nav>
        <select className="task-section-select" aria-label="작성 항목 이동" value={activeSection} onChange={e=>jumpTo(e.target.value)}>{sections.map(item=><option key={item.id} value={item.id}>{item.label}{item.done?' · 완료':item.required?'':' · 선택'}</option>)}</select>
      </div>
    </aside>}
    </div>
    <footer className="task-editor-footer"><div>{error&&<p className="work-form-error" role="alert">{error}</p>}{!online&&<p className="work-form-error" role="status">학교 서버 연결을 확인해 주세요.</p>}{!task&&(dirty || recovered || storage.error)&&<p className="task-draft-status" role="status">{storage.error||(recovered?'초안 복원':'초안 자동 저장')}{(recovered?.hadFiles||attachments.files.length>0)&&' · 첨부는 다시 선택 필요'}<button type="button" disabled={busy} onClick={async ()=>{if(await confirmAction({ title: '초안을 삭제할까요?', description: '이 PC에 저장된 작성 내용이 삭제됩니다.', confirmLabel: '초안 삭제', destructive: true })){storage.clear();void templateDraft(templateKey,null).catch(()=>{});onClose()}}}>초안 삭제</button></p>}</div><div className="work-form-actions"><button type="button" className="button secondary" disabled={busy||attachments.choosing} onClick={()=>void close()}>취소</button><button type="submit" className="button primary" disabled={busy||attachments.choosing||!online||Boolean(task&&!dirty&&!savedId)}>{busy?'저장 중…':task && savedId?'남은 파일 전송':savedId?'업무 열기 · 남은 파일 전송':task?'변경 저장':'업무 등록'}</button></div></footer>
  </form></Modal>
  {peopleOpen && <TaskRecipientPicker
    label={kind==='submission'?'제출 대상':'참여자'}
    users={kind==='submission'?users:staff.filter(u=>u.id!==owner)}
    selected={kind==='submission'?recipients:actualParticipants}
    fixed={originalRecipients} readOnly={Boolean(task && !taskRecipientAdditions)}
    onClose={()=>setPeopleOpen(false)} onApply={ids=>{
      if(kind==='submission')setRecipients(ids);else setParticipants(ids)
      setPeopleOpen(false)
    }}/>}
  </>
}
