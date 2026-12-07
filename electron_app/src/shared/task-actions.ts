import type { SchoolTask, WorkStatus } from './school'

type TaskAction = { label: string; status: WorkStatus; memberId?: string } | { label: string; open: 'compose' }

export function nextTaskAction(task: SchoolTask, userId: string): TaskAction | null {
  if (task.archived) return null
  const creator = task.creatorId === userId
  const member = task.members.find(m => m.userId === userId && m.role === 'assignee')
  if (task.kind === 'submission') {
    if (task.submissionCheck) return member ? { label: member.status === 'done' ? '제출 표시 취소' : '제출 완료', status: member.status === 'done' ? 'todo' : 'done', memberId: userId } : null
    // The requester reviews each submission separately; never complete the whole request implicitly.
    if (creator || !member || member.status === 'done' || member.status === 'review') return null
    return { label: task.documentName ? '문서 작성' : '제출하기', open: 'compose' }
  }
  if ((!creator && !member) || task.status === 'done') return null
  if (task.status === 'todo') return { label: '시작', status: 'doing' }
  if (creator || task.approvalRequired === false) return { label: creator ? '확인 후 완료' : '완료 처리', status: 'done' }
  return task.status === 'doing' ? { label: '제출하기', status: 'review' } : null
}
