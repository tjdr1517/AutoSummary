import { fileDrop } from './file-drop'
import { useEffect, useRef, useState } from 'react'
import type { PendingTaskFile } from '../../shared/school'
import { schoolError } from './school-hooks'
import { WorkIcon } from './work-icons'
import './task-attachments.css'

const attachmentDrafts = new Map<string, PendingTaskFile[]>()
const draftListeners = new Map<string, Set<(files: PendingTaskFile[]) => void>>()

export function useTaskAttachments(draftKey?: string) {
  const [files, setFiles] = useState<PendingTaskFile[]>(()=>draftKey ? attachmentDrafts.get(draftKey) || [] : [])
  const [choosing, setChoosing] = useState(false), [error, setError] = useState('')
  const current = useRef(files), mounted = useRef(true), selecting = useRef(false)
  function update(next: PendingTaskFile[]): void {
    current.current = next
    if (draftKey) {
      if(next.length) attachmentDrafts.set(draftKey,next); else attachmentDrafts.delete(draftKey)
      draftListeners.get(draftKey)?.forEach(listener=>listener(next))
    }
    if (mounted.current) setFiles(next)
  }
  useEffect(() => {
    mounted.current = true
    const receive = (next: PendingTaskFile[]): void => { current.current=next;setFiles(next) }
    if(draftKey) {
      const listeners=draftListeners.get(draftKey) || new Set()
      listeners.add(receive);draftListeners.set(draftKey,listeners)
      receive(attachmentDrafts.get(draftKey) || [])
    }
    return () => {
      mounted.current = false
      if(draftKey) { const listeners=draftListeners.get(draftKey);listeners?.delete(receive);if(!listeners?.size)draftListeners.delete(draftKey) }
      else void window.coolcalendar.school.discardTaskFiles(current.current.map(f=>f.id))
    }
  }, [])
  async function choose(dropped?: File[]): Promise<void> {
    if (selecting.current) return
    selecting.current = true; setChoosing(true); setError('')
    try {
      if (dropped && dropped.length + current.current.length > 5) throw new Error('첨부파일은 최대 5개까지 추가할 수 있습니다.')
      const added = await window.coolcalendar.school.chooseTaskFiles(5 - current.current.length, dropped)
      if (!mounted.current) { await window.coolcalendar.school.discardTaskFiles(added.map(f=>f.id)); return }
      update([...current.current, ...added])
    } catch (reason) { if (mounted.current) setError(schoolError(reason)) }
    finally { selecting.current = false; if (mounted.current) setChoosing(false) }
  }
  function remove(id: string): void {
    update(current.current.filter(f=>f.id!==id))
    void window.coolcalendar.school.discardTaskFiles([id])
    setError('')
  }
  async function upload(taskId: string, conversationId?: string): Promise<void> {
    if(mounted.current) setError('')
    let sent = 0
    for (const file of [...current.current]) {
      try { await window.coolcalendar.school.sendTaskFile(file.id, taskId, conversationId) }
      catch (reason) {
        const message=`${sent ? `${sent}개 파일은 전송됐습니다. ` : ''}${file.name}: ${schoolError(reason)} 남은 파일은 다시 전송할 수 있습니다.`
        if(mounted.current) setError(message)
        throw new Error(message)
      }
      sent++
      update(current.current.filter(f=>f.id!==file.id))
      void window.coolcalendar.school.discardTaskFiles([file.id])
    }
  }
  return { files, choosing, error, choose, remove, upload }
}

export function PendingTaskFiles({files, disabled, onRemove}: { files: PendingTaskFile[]; disabled: boolean; onRemove: (id: string)=>void }): React.JSX.Element | null {
  return files.length ? <div className="task-pending-files" aria-label="전송 대기 첨부파일">{files.map(file=><div data-attachment-row key={file.id}><WorkIcon name="file" size={18}/><span><b>{file.name}</b><small>{file.size<1024?`${file.size} B`:`${Math.ceil(file.size/1024)} KB`} · 전송 대기</small></span><button type="button" disabled={disabled} aria-label={`${file.name} 첨부 빼기`} onClick={()=>onRemove(file.id)}><WorkIcon name="close" size={16}/></button></div>)}</div> : null
}

export function TaskFilePicker({draftKey, taskId, conversationId, label, disabled, act}: {
  draftKey: string; taskId: string; conversationId?: string; label: string; disabled: boolean
  act: (fn:()=>Promise<unknown>, success?:string)=>Promise<void>
}): React.JSX.Element {
  const attachments = useTaskAttachments(draftKey)
  return <div {...fileDrop(attachments.choose, disabled || attachments.choosing)}>
    <div className="task-attachment-picker"><button type="button" className="task-inline-action" title="파일당 20 MB · 최대 5개" disabled={disabled || attachments.choosing || attachments.files.length>=5} onClick={()=>void attachments.choose()}><WorkIcon name="plus" size={14}/>{label}</button></div>
    {attachments.error && <p className="work-alert" role="alert">{attachments.error}</p>}
    <PendingTaskFiles files={attachments.files} disabled={disabled} onRemove={attachments.remove}/>
    {attachments.files.length>0 && <button type="button" className="button primary small" disabled={disabled || attachments.choosing} onClick={()=>void act(()=>attachments.upload(taskId,conversationId),'파일을 등록했습니다.')}>파일 등록</button>}
  </div>
}
