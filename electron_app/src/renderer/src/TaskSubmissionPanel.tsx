import type { ReactNode } from 'react'
import type { SchoolTask, WorkStatus } from '../../shared/school'
import { WorkIcon } from './work-icons'

export function TaskPanelHeading({title, icon, detail, meta, action}: {
  title: string; icon: string; detail?: string; meta?: string; action?: ReactNode
}): React.JSX.Element {
  return <header className="submission-heading">
    <span className="submission-state-icon" aria-hidden="true"><WorkIcon name={icon} size={18}/></span>
    <div className="submission-heading-copy"><div className="submission-heading-title"><h3>{title}</h3>{meta && <small>{meta}</small>}</div>
      {detail && <p>{detail}</p>}
    </div>
    {action}
  </header>
}

export function TaskSubmissionPanel({ task, status, requester, children, headerAction, revising = false }: {
  task: SchoolTask; status: WorkStatus; requester: string; children: ReactNode
  headerAction?: ReactNode; revising?: boolean
}): React.JSX.Element {
  const questions = task.collectionColumns?.[0]?.answerField
  let title = '자료 제출', icon = 'inbox', detail = '파일을 선택하거나 설명을 입력해 주세요.'
  if (task.submissionCheck) {
    title = '직접 제출'; icon = 'check'; detail = '안내된 장소에 제출한 뒤 완료로 표시해 주세요.'
  } else if (task.documentName) {
    title = '제출 문서'; icon = 'file'; detail = ''
  } else if (task.collectionColumns) {
    title = questions ? '질문 응답' : '입력표'
    icon = questions ? 'edit' : 'board'; detail = ''
  }
  if (status === 'done') detail = task.submissionCheck ? '직접 제출을 완료한 것으로 표시했습니다.' : requester + '님이 제출을 확인했습니다.'
  else if (status === 'review' && !task.submissionCheck && !revising) detail = requester + '님의 확인을 기다리고 있습니다.'
  else if (task.archived) detail = '보관된 업무입니다.'
  else if (revising) detail = '수정한 내용을 다시 제출할 수 있습니다.'
  return <section className={`submission-workspace${task.collectionColumns ? ' submission-collection' : ''}${task.documentName ? ' submission-document' : ''}`} aria-label={title}>
    <TaskPanelHeading title={title} icon={icon} detail={detail} meta={questions ? `질문 ${task.collectionColumns?.length}개` : undefined} action={headerAction}/>
    {children}
  </section>
}
