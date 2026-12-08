import { fileDrop } from './file-drop'
import { useEffect, useId, useRef, useState } from 'react'
import type { SchoolTask, TaskDocument } from '../../shared/school'
import { checkDocument, maxDocumentBytes } from '../../../../school_server/document-format.mjs'
import { DocumentEditor, documentData } from './DocumentEditor'
import { WorkIcon } from './work-icons'
import { schoolError } from './school-hooks'

// Large template drafts belong outside the small localStorage quota.
export async function templateDraft(key: string, value?: TaskDocument | null): Promise<TaskDocument | undefined> {
  return new Promise((resolve,reject) => {
    const open=indexedDB.open('school-document-drafts',1)
    open.onupgradeneeded=()=>open.result.createObjectStore('templates')
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result, tx=db.transaction('templates',value===undefined?'readonly':'readwrite'), store=tx.objectStore('templates')
      const request=value===undefined?store.get(key):value===null?store.delete(key):store.put(value,key)
      tx.oncomplete=()=>{db.close();resolve(value===undefined?request.result:undefined)}
      tx.onabort=()=>{db.close();reject(tx.error || new Error('이 PC에 문서 초안을 저장하지 못했습니다.'))}
    }
  })
}

export function TemplatePicker({ value, onChange }: { value?: TaskDocument; onChange:(doc:TaskDocument)=>Promise<void> }): React.JSX.Element {
  const picker=useRef<HTMLInputElement>(null)
  const [editing,setEditing]=useState<TaskDocument>(), [error,setError]=useState(''), [loading,setLoading]=useState(false)
  async function choose(file?: File) {
    if(!file)return
    setLoading(true);setError('')
    try {
      if(file.size>maxDocumentBytes)throw new Error('문서는 8 MB 이내로 올려 주세요.')
      const bytes=new Uint8Array(await file.arrayBuffer())
      checkDocument(file.name,bytes);setEditing({name:file.name,data:documentData(bytes)})
    } catch(reason){setError(schoolError(reason))} finally {setLoading(false)}
  }
  return <section {...fileDrop(files => {
    if (files.length === 1) return choose(files[0])
    else setError('제출 양식은 한 파일씩 선택해 주세요.')
  }, loading || Boolean(editing))} className="document-picker" data-compose-section="fields" tabIndex={-1}>
    <h4>제출 양식</h4>
    {value && <button type="button" className="document-filename" disabled={loading} onClick={()=>setEditing(value)}><WorkIcon name="file" size={18}/><strong>{value.name}</strong><span>양식 편집</span></button>}
    <div className="document-choices">
      <input hidden ref={picker} type="file" accept=".hwp,.hwpx,.docx" onChange={e=>{void choose(e.target.files?.[0]);e.target.value=''}}/>
      <button type="button" className="button secondary" disabled={loading} onClick={()=>picker.current?.click()}>{loading?'파일 확인 중…':value?'다른 파일 선택':'양식 파일 선택'}</button>
      <button type="button" className="button secondary" disabled={loading} onClick={()=>setEditing({name:'제출 양식.hwpx',data:''})}>새 한글 문서</button>
      <button type="button" className="button secondary" disabled={loading} onClick={()=>setEditing({name:'제출 양식.docx',data:''})}>새 Word 문서</button>
    </div><small>HWP · HWPX · DOCX · 최대 8 MB</small>
    {error && <p role="alert">{error}</p>}
    {editing && <DocumentEditor initial={editing} title="제출 양식 편집" action="양식으로 사용" allowRename onSave={onChange} onClose={()=>setEditing(undefined)}/>}
  </section>
}

function useTaskDocument(taskId: string, canEdit: boolean, disabled: boolean, onSaved?: ()=>void) {
  const [opened,setOpened]=useState<{doc:TaskDocument; memberId?:string; editable:boolean}>()
  const [error,setError]=useState(''), [loading,setLoading]=useState(false)
  const opening=useRef(false)
  const last=useRef<{data:string;operation:string}>(undefined)
  async function open(memberId: string | undefined, editable: boolean) {
    if(opening.current)return
    opening.current=true
    setLoading(true);setError('')
    try {
      const doc=await window.coolcalendar.school.request<TaskDocument>('task-document',{taskId,memberId})
      last.current=undefined;setOpened({doc,memberId,editable})
    } catch(e){setError(schoolError(e))} finally{opening.current=false;setLoading(false)}
  }
  async function save(value:TaskDocument) {
    if(last.current?.data!==value.data)last.current={data:value.data,operation:crypto.randomUUID()}
    await window.coolcalendar.school.request('save-task-document',{...value,taskId,memberId:opened?.memberId,operation:last.current.operation})
    onSaved?.()
  }
  const writable = opened?.editable && canEdit
  const editor = opened && <DocumentEditor initial={opened.doc} title={writable?(opened.memberId?'내 제출 문서':'제출 양식 편집'):(opened.memberId?'제출 문서':'제출 양식')} action={opened.memberId?'제출하기':'양식 저장'}
    onEdit={!opened.editable && opened.memberId && canEdit ? ()=>setOpened({...opened,editable:true}) : undefined} editDisabled={disabled}
    onSave={writable?save:undefined} onClose={()=>setOpened(undefined)}/>
  return {open,loading,error,editor}
}

export function TaskDocumentButton({taskId,memberId,label,editable=false,openInPreview=false,appearance,disabled=false,onSaved}: {
  taskId:string; memberId?:string; label:string; editable?:boolean; openInPreview?:boolean; appearance?:'primary'|'secondary'|'quiet'; disabled?:boolean; onSaved?:()=>void
}): React.JSX.Element {
  const {open,loading,error,editor}=useTaskDocument(taskId,editable,disabled,onSaved)
  return <div className="document-open"><button type="button" className={'button '+(appearance || (editable?'primary':'secondary'))} disabled={disabled || loading} onClick={()=>void open(memberId,editable && !openInPreview)}>{loading?'여는 중…':label}</button>
    {error && <p role="alert">{error}</p>}
    {editor}
  </div>
}

export function SubmissionDocumentRow({taskId,templateName,file,memberId,editable,viewFirst,disabled,onSaved,onDownload,openOnEntry = false}: {
  openOnEntry?:boolean
  taskId:string; templateName:string; file?:SchoolTask['files'][number]; memberId:string
  editable:boolean; viewFirst:boolean; disabled:boolean; onSaved:()=>void; onDownload:()=>void
}): React.JSX.Element {
  const {open,loading,error,editor}=useTaskDocument(taskId,editable,disabled,onSaved)
  const menuId=useId(), menu=useRef<HTMLDivElement>(null)
  const name=file?.name || templateName
  const action=viewFirst?'열기':file?'수정하기':'작성하기'
  const extension=name.match(/\.(hwpx?|docx)$/i)?.[1].toUpperCase()
  const owner=file || !viewFirst ? memberId : undefined
  const openedOnEntry = useRef(false)
  useEffect(() => {
    if (!openOnEntry || openedOnEntry.current || disabled || !editable || viewFirst) return
    openedOnEntry.current = true
    void open(memberId, true)
  }, [openOnEntry, disabled, editable, viewFirst, memberId, open])
  const locked=disabled || loading
  return <>
    <div className="submission-document-row">
      <button type="button" className="submission-file-open" disabled={locked} aria-busy={loading} onClick={()=>void open(owner,!viewFirst)}
        aria-label={name+' '+action}>
        <span className="submission-file-details">
          <span className="submission-file-glyph" aria-hidden="true">{extension || <WorkIcon name="file" size={20}/>}</span>
          <span className="submission-file-info"><strong>{name}</strong>
            {file && <small><time dateTime={file.createdAt}>{new Date(file.createdAt).toLocaleString('ko-KR',{month:'long',day:'numeric',hour:'numeric',minute:'2-digit'})} 제출</time> · {Math.max(1,Math.round(file.size/1024))} KB</small>}
          </span>
        </span>
        <span className="task-panel-actions"><span className={`submission-file-action button ${viewFirst ? 'secondary' : 'primary'}`}>{loading?'여는 중…':action}<WorkIcon name="arrow" size={14}/></span></span>
      </button>
      {file && <>
        <button type="button" className="submission-file-more" aria-label="제출 문서 더보기" title="제출 문서 더보기" popoverTarget={menuId} disabled={disabled}><WorkIcon name="more" size={18}/></button>
        <div id={menuId} ref={menu} popover="auto" role="group" aria-label="제출 문서 작업" className="submission-file-menu"
          onClick={event=>{if ((event.target as Element).closest('button')) menu.current?.hidePopover()}}>
          {editable && <button type="button" disabled={locked} onClick={()=>void open(memberId,viewFirst)}><WorkIcon name={viewFirst?'edit':'file'} size={16}/>{viewFirst?'제출 문서 수정':'제출 문서 보기'}</button>}
          <button type="button" disabled={locked} onClick={onDownload}><WorkIcon name="download" size={16}/>내려받기</button>
          <button type="button" disabled={locked} onClick={()=>void open(undefined,false)}><WorkIcon name="file" size={16}/>원본 양식 보기</button>
        </div>
      </>}
    </div>
    {error && <p className="work-alert" role="alert">{error}</p>}
    {editor}
  </>
}
