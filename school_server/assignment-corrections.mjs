export function installAssignmentCorrections(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS assignment_corrections (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    requester TEXT NOT NULL REFERENCES users(id), reason TEXT NOT NULL, note TEXT NOT NULL,
    suggested TEXT REFERENCES users(id), decision TEXT NOT NULL DEFAULT 'pending',
    replacement TEXT REFERENCES users(id), reply TEXT NOT NULL DEFAULT '',
    request_notice INTEGER, result_notice INTEGER, created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS correction_pending ON assignment_corrections(task_id,requester) WHERE decision='pending';
  CREATE UNIQUE INDEX IF NOT EXISTS correction_receipt ON assignment_corrections(result_notice);
  CREATE INDEX IF NOT EXISTS correction_requester ON assignment_corrections(requester,task_id);
  CREATE TRIGGER IF NOT EXISTS correction_member_changed AFTER UPDATE OF role,status ON members
    WHEN OLD.role='assignee' AND (NEW.role<>'assignee' OR NEW.status='done')
    BEGIN UPDATE assignment_corrections SET decision='superseded' WHERE task_id=OLD.task_id AND requester=OLD.user_id AND decision='pending'; END;
  CREATE TRIGGER IF NOT EXISTS correction_member_removed AFTER DELETE ON members
    BEGIN UPDATE assignment_corrections SET decision='superseded' WHERE task_id=OLD.task_id AND requester=OLD.user_id AND decision='pending'; END;
  CREATE TRIGGER IF NOT EXISTS correction_task_finished AFTER UPDATE OF status ON tasks WHEN NEW.status='done'
    BEGIN UPDATE assignment_corrections SET decision='superseded' WHERE task_id=NEW.id AND decision='pending'; END;`)
}

export function updateSubmissionStatus(db, id) {
  const states = db.prepare("SELECT status FROM members WHERE task_id=? AND role='assignee'").all(id).map(m => m.status)
  const status = states.every(s => s === 'done') ? 'done' : states.includes('review') ? 'review' : states.some(s => s !== 'todo') ? 'doing' : 'todo'
  db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status, id)
}

export function assignmentCorrections({ db, requireThat, uuid, text, now, touch }) {
  const pending = db.prepare(`SELECT c.task_id, c.id, c.requester AS requesterId, c.reason, c.note,
    c.suggested AS suggestedId, c.request_notice AS noticeId FROM assignment_corrections c JOIN tasks t ON t.id=c.task_id
    WHERE c.decision='pending' AND (c.requester=? OR t.creator_id=?) ORDER BY c.created_at,c.id`)
  const notify = db.prepare('INSERT INTO notifications(user_id,task_id,message,created_at) VALUES (?,?,?,?)')
  const record = db.prepare('SELECT * FROM assignment_corrections WHERE id=?')
  function forUser(userId) {
    const byTask = new Map()
    for (const {task_id, ...request} of pending.all(userId, userId)) {
      if (!byTask.has(task_id)) byTask.set(task_id, [])
      byTask.get(task_id).push(request)
    }
    return byTask
  }
  function retainedReasons(userId) {
    const rows = db.prepare(`SELECT task_id,reply FROM (
      SELECT task_id,reply,decision,ROW_NUMBER() OVER(PARTITION BY task_id ORDER BY rowid DESC) AS latest
      FROM assignment_corrections WHERE requester=?
    ) WHERE latest=1 AND decision='keep'`).all(userId)
    return new Map(rows.map(r => [r.task_id,r.reply]))
  }
  function activeTarget(value, requester) {
    const id = uuid(value)
    requireThat(id !== requester && db.prepare('SELECT 1 FROM users WHERE id=? AND active=1').get(id), '새로 배정할 교직원을 선택해 주세요.')
    return id
  }
  function request(task, user, input) {
    const id = uuid(input.id)
    const existing = record.get(id)
    if (existing) {
      requireThat(existing.task_id === task.id && existing.requester === user.id, '이미 사용된 요청 번호입니다.', 409)
      return
    }
    requireThat(user.id !== task.creator_id && task.members.some(m => m.userId === user.id && m.role === 'assignee' && m.status !== 'done'), '현재 배정된 담당자만 요청할 수 있습니다.', 403)
    requireThat(!task.archived && task.status !== 'done', '진행 중인 업무만 정정을 요청할 수 있습니다.', 409)
    requireThat(!db.prepare("SELECT 1 FROM assignment_corrections WHERE task_id=? AND requester=? AND decision='pending'").get(task.id,user.id), '이미 배정 확인 중입니다.', 409)
    requireThat(input.reason === 'wrong' || (input.reason === 'exempt' && task.kind === 'submission'), '요청 유형을 선택해 주세요.')
    const note = text(input.note ?? '', '정정 사유', 240, true)
    const suggested = input.suggestedId ? activeTarget(input.suggestedId, user.id) : null
    const notice = notify.run(task.creator_id, task.id, `${user.name}님이 배정 정정을 요청했습니다.`, now())
    db.prepare('INSERT INTO assignment_corrections(id,task_id,requester,reason,note,suggested,request_notice,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, task.id, user.id, input.reason, note, suggested, notice.lastInsertRowid, now())
  }
  function resolve(task, user, input) {
    requireThat(task.creator_id === user.id, '업무 요청자만 배정을 정정할 수 있습니다.', 403)
    const item = record.get(uuid(input.id))
    requireThat(item && item.task_id === task.id, '정정 요청을 찾을 수 없습니다.', 404)
    const decision = input.decision
    requireThat(['keep','replace','exclude'].includes(decision), '처리 방식을 선택해 주세요.')
    const reply = text(input.reply ?? '', '처리 사유', 240, decision !== 'keep')
    if (item.decision !== 'pending') {
      requireThat(item.decision === decision && item.reply === reply && item.replacement === (decision === 'replace' ? input.replacementId : null), '이미 처리된 요청입니다.', 409)
      return
    }
    requireThat(!task.archived && task.status !== 'done' && task.members.some(m => m.userId === item.requester && m.role === 'assignee'), '현재 배정 상태를 다시 확인해 주세요.', 409)
    requireThat(decision !== 'exclude' || task.kind === 'submission', '공동 업무의 새 담당자를 선택해 주세요.')
    const target = decision === 'replace' ? activeTarget(input.replacementId, item.requester) : null
    if (target) requireThat(!task.members.some(m => m.userId === target && m.role === 'assignee'), '이미 제출 대상입니다. 기존 담당자를 제외할 수 있습니다.')
    db.prepare('UPDATE assignment_corrections SET decision=?,replacement=?,reply=? WHERE id=?').run(decision,target,reply,item.id)
    if (decision !== 'keep') {
      db.prepare('DELETE FROM members WHERE task_id=? AND user_id=?').run(task.id,item.requester)
      if (target) {
        db.prepare("INSERT INTO members(task_id,user_id,role) VALUES (?,?,'assignee') ON CONFLICT(task_id,user_id) DO UPDATE SET role='assignee',status='todo'").run(task.id,target)
        notify.run(target,task.id,'새 담당자로 배정되었습니다.',now())
      }
      if (task.kind === 'submission') updateSubmissionStatus(db,task.id)
      touch(task.id)
    }
    const result = decision === 'keep' ? `배정 유지 · ${reply}` : decision === 'exclude' ? '제출 대상에서 제외되었습니다.' : '담당자가 변경되었습니다.'
    const receipt = notify.run(item.requester,task.id,`${task.title} · ${result}`,now())
    db.prepare('UPDATE assignment_corrections SET result_notice=? WHERE id=?').run(receipt.lastInsertRowid,item.id)
  }
  return { forUser, retainedReasons, request, resolve }
}
