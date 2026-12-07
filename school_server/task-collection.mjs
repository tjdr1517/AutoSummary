export function installTaskCollection(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS task_forms (
    task_id TEXT PRIMARY KEY REFERENCES tasks(id), columns_json TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS task_responses (
    task_id TEXT NOT NULL REFERENCES tasks(id), user_id TEXT NOT NULL REFERENCES users(id),
    rows_json TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(task_id,user_id)
  );`)
}

export function collectionService({ db, requireThat }) {
  function columns(input) {
    requireThat(Array.isArray(input) && input.length > 0 && input.length <= 20, '입력 항목은 1~20개로 만들어 주세요.')
    const result = input.map(c => {
      requireThat(c && typeof c.label === 'string' && c.label.trim().length > 0 && c.label.trim().length <= 60, '항목 이름은 1~60자로 입력해 주세요.')
      requireThat(['text','number','date','select'].includes(c.type) && typeof c.required === 'boolean', '입력 항목 형식을 확인해 주세요.')
      const options = c.type === 'select' ? c.options : []
      requireThat(Array.isArray(options) && (c.type !== 'select' || options.length > 0) && options.length <= 30 && options.every(o => typeof o === 'string' && o.trim().length > 0 && o.trim().length <= 60), '선택지는 1~30개, 각 60자 이내로 입력해 주세요.')
      requireThat(c.example === undefined || typeof c.example === 'string' && c.example.length <= 120 && !/[\x00-\x1f]/.test(c.example), '예시 값은 줄바꿈 없이 120자 이내로 입력해 주세요.')
      if (c.answerField) {
        requireThat(c.answerField === true && ['text','select'].includes(c.type), '응답 양식의 질문 형식을 확인해 주세요.')
        if (c.type === 'select') requireThat(options.length >= 2 && new Set(options.map(o => o.trim())).size === options.length, '서로 다른 선택지를 두 개 이상 입력해 주세요.')
      }
      return { ...(c.answerField ? {answerField:true} : {}), ...(c.example?.trim() ? { example: c.example.trim() } : {}), label: c.label.trim(), type: c.type, required: c.required, options: [...new Set(options.map(o => o.trim()))] }
    })
    requireThat(!result.some(c=>c.answerField) || result.every(c=>c.answerField), '응답 양식은 응답 질문으로만 구성해 주세요.')
    requireThat(new Set(result.map(c => c.label)).size === result.length, '항목 이름이 중복되지 않게 해 주세요.')
    return result
  }
  function schema(taskId) {
    const form = db.prepare('SELECT columns_json FROM task_forms WHERE task_id=?').get(taskId)
    return form ? JSON.parse(form.columns_json) : null
  }
  function validateRows(value, fields) {
    requireThat(Array.isArray(value) && value.length > 0 && value.length <= 100, '자료는 1~100행으로 입력해 주세요.')
    if (fields[0].answerField) requireThat(value.length === 1, '한 사람당 하나의 응답을 제출할 수 있습니다.')
    const rows = value.map((row, r) => {
      requireThat(Array.isArray(row) && row.length === fields.length, '표의 열 개수를 확인해 주세요.')
      return row.map((value, i) => {
        const c = fields[i], label = `${r + 1}행 ${c.label}`
        requireThat(typeof value === 'string' && value.length <= 500 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value), `${label}: 500자 이내로 입력해 주세요.`)
        const v = value.trim()
        requireThat(!c.required || v.length > 0, `${label}: 필수 항목입니다.`)
        if (v && c.type === 'number') requireThat(/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v) && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 1e12, `${label}: 올바른 숫자를 입력해 주세요. (최대 1조)`)
        if (v && c.type === 'date') requireThat(/^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v, `${label}: 올바른 날짜를 입력해 주세요.`)
        if (v && c.type === 'select') requireThat(c.options.includes(v), `${label}: 지정된 선택지 중에서 골라 주세요.`)
        return v
      })
    })
    requireThat(rows.every(row => row.some(Boolean)), '빈 행은 삭제한 뒤 제출해 주세요.')
    requireThat(Buffer.byteLength(JSON.stringify(rows)) <= 80000, '입력 자료가 너무 큽니다. 80 KB 이내로 줄여 주세요.')
    return rows
  }
  function view(task, user) {
    const fields = schema(task.id)
    requireThat(fields, '바로 입력형 업무가 아닙니다.', 404)
    const creator = task.creator_id === user.id
    const responses = db.prepare('SELECT user_id AS userId, rows_json, version, updated_at AS updatedAt FROM task_responses WHERE task_id=?' + (creator ? '' : ' AND user_id=?')).all(task.id, ...(creator ? [] : [user.id]))
      .map(({rows_json, ...r}) => ({...r, rows: JSON.parse(rows_json)}))
    return { title: task.title, columns: fields, responses, members: task.members.filter(m => m.role === 'assignee' && (creator || m.userId === user.id)).map(m => ({...m, name: db.prepare('SELECT name FROM users WHERE id=?').get(m.userId)?.name || '기존 사용자'})) }
  }
  return { columns, schema, validateRows, view }
}
