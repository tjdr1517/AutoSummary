import { randomUUID } from 'node:crypto'
import { checkDocument, maxDocumentBytes } from './document-format.mjs'

export const maxDocumentBody = Math.ceil(maxDocumentBytes / 3) * 4 + 4096

export function installTaskDocuments(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS task_documents (
    task_id TEXT NOT NULL REFERENCES tasks(id), owner TEXT NOT NULL, file_id TEXT NOT NULL UNIQUE REFERENCES files(id),
    revision INTEGER NOT NULL, last_operation TEXT NOT NULL, PRIMARY KEY(task_id,owner)
  )`)
}

export function taskDocuments({ db, requireThat, now, touch, announce, transaction }) {
  const metadata = db.prepare('SELECT file_id,revision,last_operation FROM task_documents WHERE task_id=? AND owner=?')
  function decode(input) {
    requireThat(typeof input?.data === 'string' && input.data.length <= maxDocumentBody && /^(?:[A-Za-z0-9+/]+={0,2})$/.test(input.data), '문서 데이터를 확인해 주세요.')
    const bytes = Buffer.from(input.data, 'base64')
    try { checkDocument(input.name, bytes) } catch (error) { requireThat(false, error.message) }
    return bytes
  }
  function write(taskId, owner, author, name, bytes, operation, previous) {
    if (previous) {
      db.prepare('UPDATE files SET content=?,size=?,created_at=? WHERE id=?').run(bytes, bytes.length, now(), previous.file_id)
      db.prepare('UPDATE task_documents SET revision=revision+1,last_operation=? WHERE task_id=? AND owner=?').run(operation,taskId,owner)
    } else {
      const file = randomUUID()
      db.prepare('INSERT INTO files(id,task_id,author_id,name,size,content,created_at,conversation_id) VALUES (?,?,?,?,?,?,?,?)')
        .run(file,taskId,author,name,bytes.length,bytes,now(),owner || 'all')
      db.prepare('INSERT INTO task_documents VALUES (?,?,?,1,?)').run(taskId,owner,file,operation)
    }
  }
  function create(taskId, author, input, bytes) {
    db.prepare('UPDATE tasks SET document_name=? WHERE id=?').run(input.name, taskId)
    write(taskId, '', author, input.name, bytes, taskId)
  }
  function read(task, actor, owner) {
    requireThat(!owner || actor.id === task.creator_id || actor.id === owner, '제출 문서를 열 수 없습니다.', 403)
    const template = metadata.get(task.id, '')
    const own = owner ? metadata.get(task.id, owner) : template
    requireThat(own || actor.id === owner && task.members.some(m => m.userId === owner && m.role === 'assignee'), '아직 제출된 문서가 없습니다.', 404)
    const file = db.prepare('SELECT name,content FROM files WHERE id=?').get((own || template).file_id)
    return { name: file.name, data: Buffer.from(file.content).toString('base64'), revision: own?.revision ?? 0, templateRevision: template.revision }
  }
  function save(task, actor, owner, input, operation) {
    const member = task.members.find(m => m.userId === owner && m.role === 'assignee')
    requireThat(owner ? owner === actor.id && member : actor.id === task.creator_id, '문서를 변경할 권한이 없습니다.', 403)
    const previous = metadata.get(task.id, owner)
    if (previous?.last_operation === operation) return { revision: previous.revision }
    requireThat(!task.archived && member?.status !== 'done', '보관 또는 확인 완료된 문서는 수정할 수 없습니다.', 409)
    requireThat(input.revision === (previous?.revision ?? 0) && (previous || input.templateRevision === metadata.get(task.id, '').revision), '문서가 변경되었습니다. 다시 열어 최신 내용을 확인해 주세요.', 409)
    requireThat(input.name === task.document_name, '등록한 양식과 같은 문서 이름을 사용해 주세요.')
    const bytes = decode(input)
    transaction(() => {
      write(task.id, owner, actor.id, input.name, bytes, operation, previous)
      if (owner) {
        db.prepare("UPDATE members SET status='review' WHERE task_id=? AND user_id=?").run(task.id,owner)
        db.prepare("UPDATE tasks SET status='review' WHERE id=?").run(task.id)
      }
      touch(task.id)
      announce(task.id, actor.id, owner ? '작성한 문서를 제출했습니다.' : '제출 양식을 수정했습니다.', { memberId: owner || null })
    })
    return { revision: (previous?.revision ?? 0) + 1 }
  }
  return { decode, create, read, save, hasSubmission: (id, member) => Boolean(metadata.get(id, member)) }
}
