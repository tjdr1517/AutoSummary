import { fileDrop } from './file-drop'
import { NoticeRichEditor, noticeImageIds } from './NoticeRichEditor'
import { pickTaskPhoto } from './task-rich-photo'
import type { RichNode } from '../../shared/school'
import { useId, useRef, useState } from 'react'
import { useStoredState } from './CollaborationTools'
import { WorkIcon } from './work-icons'
import { PendingTaskFiles, useTaskAttachments } from './TaskAttachments'
import { schoolError } from './school-hooks'

// Remount for each conversation so drafts and in-flight sends never cross recipients.
export function TaskReplyComposer({ draftKey, taskId, conversationId, label, busy, online, act, onSent, onSubmit, submitted = false, hasRegisteredMaterials = false, richEnabled = false, focusOnEntry = false }: {
  focusOnEntry?: boolean
  draftKey: string; taskId: string; conversationId?: string; label: string; busy: boolean; online: boolean
  act: (fn: () => Promise<unknown>, success?: string) => Promise<void>; onSent?: () => void
  onSubmit?: () => Promise<void>; submitted?: boolean; hasRegisteredMaterials?: boolean; richEnabled?: boolean
}): React.JSX.Element {
  const descriptionId = useId()
  const [comment,setComment,draftError]=useStoredState(draftKey,'')
  const [richBody,setRichBody,richDraftError]=useStoredState<RichNode|null>(`${draftKey}:rich`,null)
  const [editorVersion,setEditorVersion]=useState(0)
  const [localBusy,setLocalBusy]=useState(false)
  const [commentId,setCommentId]=useState(()=>crypto.randomUUID())
  const attachments = useTaskAttachments(draftKey)
  const locked=busy||localBusy||attachments.choosing
  const sending = useRef(false)
  const [feedback,setFeedback] = useState<{text:string;error:boolean}|null>(null)
  const [submissionPending,setSubmissionPending] = useState(false)
  const [addingMaterials,setAddingMaterials] = useState(false)
  const hasContent = Boolean(comment.trim() || richEnabled && noticeImageIds(richBody).length || attachments.files.length)
  const canSubmit = hasContent || submissionPending || (!submitted && hasRegisteredMaterials)
  async function send(submit = false): Promise<void> {
    if(!(submit ? canSubmit : hasContent) || locked || !online || sending.current) return
    if(comment.length>5000){setFeedback({text:'전체 안내는 5,000자 이내로 적어 주세요.',error:true});return}
    sending.current = true;setLocalBusy(true)
    setFeedback(null)
    if(submit) setSubmissionPending(true)
    const sent=comment, sentDoc=richEnabled?richBody:null
    let delivered=false
    try { await act(async()=>{
      try {
        await attachments.upload(taskId,conversationId)
        if(sent.trim() || sentDoc && noticeImageIds(sentDoc).length) {
          await window.coolcalendar.school.request('comment',{taskId,id:commentId,body:sent,conversationId,...(sentDoc?{richBody:sentDoc}:{})})
          setComment(current=>current===sent?'':current)
          if(richEnabled){setRichBody(null);setEditorVersion(n=>n+1)}
          setCommentId(crypto.randomUUID())
        }
        if(submit) await onSubmit?.()
        if(submit) {setSubmissionPending(false);setAddingMaterials(false)}
        delivered=true
        setFeedback(submit ? null : {text:onSubmit?'자료를 등록했습니다.':'전송했습니다.',error:false})
      } catch(reason) { setFeedback({text:schoolError(reason),error:true});throw reason }
    }) }
    finally { sending.current = false;setLocalBusy(false) }
    if(delivered) onSent?.()
  }
  async function insertPhoto() {
    if(locked||sending.current)return null
    setLocalBusy(true);setFeedback(null)
    try{return await pickTaskPhoto(richBody)}
    catch(reason){setFeedback({text:schoolError(reason),error:true});return null}
    finally{setLocalBusy(false)}
  }
  const notices = <>
    {(draftError || richEnabled && richDraftError) && <p className="work-alert" role="alert">{draftError || richDraftError}</p>}
    {(feedback && (feedback.error || conversationId!=='group') || attachments.error) && <p className="task-composer-feedback" role={feedback?.error || attachments.error?'alert':'status'}>{attachments.error || feedback?.text}</p>}
  </>
  if (onSubmit) return <section className="task-material-form" aria-label={label}>
    {submitted && <button type="button" className="button secondary" aria-expanded={addingMaterials} aria-controls={descriptionId+'-form'} disabled={locked}
      onClick={()=>setAddingMaterials(value=>!value)}><WorkIcon name={addingMaterials?'close':'plus'} size={15}/>{addingMaterials?'입력란 접기':'제출 자료 추가'}{!addingMaterials && hasContent && ' · 작성 중'}</button>}
    <form {...fileDrop(attachments.choose, locked || !online || attachments.choosing)} id={descriptionId+'-form'} hidden={submitted && !addingMaterials} onSubmit={event=>{event.preventDefault();void send(true)}}>
      <div className="task-material-picker">
        <button type="button" className="button secondary" disabled={locked || !online || attachments.files.length>=5} onClick={()=>void attachments.choose()}>
          <WorkIcon name="plus" size={16}/>{attachments.choosing?'선택 중…':'파일 선택'}
        </button>
        <small>파일당 20 MB · 최대 5개</small>
      </div>
      <PendingTaskFiles files={attachments.files} disabled={locked} onRemove={attachments.remove}/>
      <label htmlFor={descriptionId}>제출 설명 <small>(선택)</small></label>
      <textarea id={descriptionId} autoFocus={focusOnEntry && !submitted} value={comment} onChange={e=>setComment(e.target.value)} rows={3} maxLength={5000} readOnly={locked}
        placeholder="요청자에게 전달할 내용을 적어 주세요."/>
      <div className="task-material-actions task-panel-actions">
        <button type="button" className="button quiet" disabled={locked || !online || !hasContent} onClick={()=>void send()}>자료만 먼저 등록</button>
        <button type="submit" className="button primary" disabled={locked || !online || !canSubmit}>{localBusy && submissionPending?'제출 중…':submitted?'다시 제출':'제출하기'}</button>
      </div>
    </form>
    {notices}
  </section>
  return <footer className="task-reply-footer">
    {label && <div className={`task-reply-recipient${conversationId==='all'?' is-broadcast':''}`}><WorkIcon name={conversationId==='all'?'people':'chat'} size={14}/>{label}</div>}
    {notices}
    <form {...fileDrop(attachments.choose, locked || !online || attachments.choosing)} className={`task-reply-composer${richEnabled?' task-rich-reply':''}`} onSubmit={event=>{event.preventDefault();void send()}}>
      {richEnabled?<NoticeRichEditor key={editorVersion} initialDoc={richBody} initialText={comment} label="전체 안내 작성" placeholder="제출 대상 모두에게 전달할 안내를 작성해 주세요." inlineImages disabled={locked} onImage={insertPhoto} onChange={(text,doc)=>{setComment(text);setRichBody(doc)}}/>:<textarea aria-label={conversationId==='all'?'전체 안내 작성':conversationId==='group'?'전체 대화 작성':'업무 답글'} readOnly={locked} rows={2} maxLength={5000} value={comment} onChange={e=>setComment(e.target.value)} placeholder={conversationId==='all'?'제출 대상 모두에게 전달할 안내를 작성해 주세요…':conversationId==='group'?'참여자 모두에게 메시지 보내기…':'답글 남기기…'} onKeyDown={event=>{if(event.key==='Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode!==229){event.preventDefault();event.currentTarget.form?.requestSubmit()}}}/>}
      <PendingTaskFiles files={attachments.files} disabled={locked} onRemove={attachments.remove}/>
      <div className="task-reply-toolbar"><button type="button" className="task-attach-button" aria-label="대화에 파일 첨부" title="파일당 20 MB, 최대 5개 · 보내기 전 확인" disabled={locked || !online || attachments.choosing || attachments.files.length>=5} onClick={()=>void attachments.choose()}><WorkIcon name="plus" size={20}/><span>파일 선택</span></button><small>{attachments.choosing?'파일 선택 중…':richEnabled?'Enter 줄바꿈 · 보내기로 등록':'Enter 전송 · Shift+Enter 줄바꿈'}</small><button type="submit" className="task-send-button" aria-label={conversationId==='all'?'전체 안내 보내기':conversationId==='group'?'전체 대화 보내기':'업무 답글 보내기'} disabled={locked || !online || attachments.choosing || !hasContent}><WorkIcon name="send" size={17}/><span>보내기</span></button></div>
    </form>
  </footer>
}
