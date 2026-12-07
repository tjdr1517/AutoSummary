import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { SchoolTask, TaskNotification } from '../../shared/school'
import { TaskConversationMessages } from './TaskConversationMessages'
import { WorkIcon } from './work-icons'
import { TaskReplyComposer } from './TaskReplyComposer'
import { useTaskNewsRead } from './useTaskNewsRead'
import './task-broadcast.css'

export function TaskBroadcastPanel({task,name,draftKey,busy,online,act,notifications,onReadNews,scrollRef}: {
  task:SchoolTask;userId:string;name:(id:string)=>string;draftKey:string;busy:boolean;online:boolean
  act:(fn:()=>Promise<unknown>,success?:string)=>Promise<void>;notifications:TaskNotification[]
  onReadNews:(ids:number[])=>Promise<void>;scrollRef:RefObject<HTMLDivElement|null>
}):React.JSX.Element {
  const chat=useRef<HTMLDivElement>(null)
  const messages=task.comments.filter(c=>c.conversationId==='group'||c.conversationId==='all')
  const followLatest=useRef(true)
  useLayoutEffect(()=>{if(followLatest.current && chat.current)chat.current.scrollTop=chat.current.scrollHeight},[messages.length])
  const notes=notifications.filter(n=>['all','group'].includes(n.conversationId || ''))
  const error=useTaskNewsRead(scrollRef,notes,online,onReadNews)
  const files=task.files.filter(file=>['all','group'].includes(file.conversationId || ''))
  return <div className="task-broadcast-board" ref={scrollRef}>
    <div className="work-detail task-board-chat" ref={chat} onScroll={event=>{const area=event.currentTarget;followLatest.current=area.scrollHeight-area.scrollTop-area.clientHeight<64}} role="region" aria-label="전체 대화 내역">
      <div className="task-page-conversation-heading"><div><WorkIcon name="chat" size={18}/><h3>전체 대화</h3></div></div>
      {error&&<p role="status">{error}</p>}
      {!messages.length&&<p className="task-page-empty">아직 대화가 없습니다. 아래에서 질문이나 의견을 남겨 보세요.</p>}
      {files.length>0&&<section className="task-file-section" aria-label="업무 첨부파일"><div className="work-section-head"><h3>첨부파일 <span>{files.length}</span></h3></div><div className="work-files">{files.map(file=><button key={file.id} disabled={busy||!online} onClick={()=>void act(()=>window.coolcalendar.school.download(file.id,file.name))}><WorkIcon name="file" size={22}/><span><b>{file.name}</b><small>{name(file.authorId)} · {(file.size/1024).toFixed(0)} KB · 저장</small></span></button>)}</div></section>}
      <section className="task-discussion" aria-label="업무 대화"><TaskConversationMessages messages={messages} name={name} newCommentIds={new Set(notes.map(note=>note.commentId))}/></section>

    </div>
    {task.archived?<p className="task-page-empty">보관된 업무입니다. 대화는 읽기만 가능합니다.</p>:<TaskReplyComposer key="group" draftKey={`${draftKey}:conversation:group`} taskId={task.id} conversationId="group" label="전체 대화 · 업무 참여자 모두에게 공개" busy={busy} online={online} act={act} onSent={()=>requestAnimationFrame(()=>{if(chat.current)chat.current.scrollTop=chat.current.scrollHeight})}/>}

  </div>
}
