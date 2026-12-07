import type { TaskNotification } from './school'

export function isTaskReply(note: TaskNotification): boolean {
  // Older servers stored only the notification text.
  return Boolean(note.commentId) || note.message === '업무에 새 댓글이 등록되었습니다.'
}

export function taskNewsLabel(notes: TaskNotification[]): string {
  const replies = notes.filter(isTaskReply).length
  const changes = notes.length - replies
  return [replies ? `새 답글 ${replies}` : '', changes ? `새 소식 ${changes}` : ''].filter(Boolean).join(' · ')
}

export function groupTaskNews(notes: TaskNotification[]): Map<string, TaskNotification[]> {
  const grouped = new Map<string, TaskNotification[]>()
  for (const note of notes) {
    const existing = grouped.get(note.taskId)
    if (existing) existing.push(note)
    else grouped.set(note.taskId, [note])
  }
  return grouped
}
