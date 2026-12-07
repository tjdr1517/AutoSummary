import type { SchoolTask } from '../../shared/school'
import { NoticeRichBody } from './NoticeRichEditor'

export function TaskConversationMessages({messages,name,newCommentIds=new Set()}: {
  messages:SchoolTask['comments'];name:(id:string)=>string;newCommentIds?:Set<string|null|undefined>
}):React.JSX.Element {
  return <div className="work-comments">{messages.map(item => <article key={item.id} className={newCommentIds.has(item.id)?'task-comment-new':undefined}><span className="task-comment-avatar" aria-hidden="true">{name(item.authorId).slice(0,1)}</span><div><header tabIndex={-1} data-task-comment={item.id}><b>{name(item.authorId)}</b>{newCommentIds.has(item.id) && <span className="task-comment-new-label">새 답글</span>}<time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString('ko-KR')}>{new Date(item.createdAt).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></header><div className="task-comment-body">{item.richBody?<NoticeRichBody doc={item.richBody}/>:<p>{item.body}</p>}</div></div></article>)}<span data-task-legacy-replies aria-hidden="true" className="task-read-end"/></div>
}
