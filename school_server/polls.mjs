export function installPolls(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS polls (
    message_id TEXT PRIMARY KEY REFERENCES channel_messages(id) ON DELETE CASCADE,
    options_json TEXT NOT NULL, anonymous INTEGER NOT NULL, multiple INTEGER NOT NULL,
    results_after_close INTEGER NOT NULL, closes_at TEXT, closed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS polls_due ON polls(closes_at) WHERE closed=0;
  CREATE TABLE IF NOT EXISTS poll_votes (
    message_id TEXT NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id), choices_json TEXT NOT NULL,
    PRIMARY KEY(message_id,user_id)
  )`)
}

export function createPoll(db, id, input, requireThat) {
  requireThat(input && Array.isArray(input.options) && input.options.length >= 2 && input.options.length <= 10,
    '선택지는 2~10개로 입력해 주세요.')
  requireThat(input.options.every(v => typeof v === 'string' && v.trim().length && v.trim().length <= 80), '선택지는 1~80자로 입력해 주세요.')
  const options = input.options.map(v => v.trim())
  requireThat(new Set(options).size === options.length, '서로 다른 선택지를 입력해 주세요.')
  requireThat([input.anonymous,input.multiple,input.resultsAfterClose].every(v => typeof v === 'boolean'), '투표 설정을 확인해 주세요.')
  const deadline = input.closesAt == null ? null : Date.parse(input.closesAt)
  requireThat(deadline === null || typeof input.closesAt === 'string' && deadline > Date.now() && Number.isFinite(deadline), '마감은 현재 이후로 설정해 주세요.')
  db.prepare('INSERT INTO polls(message_id,options_json,anonymous,multiple,results_after_close,closes_at) VALUES (?,?,?,?,?,?)')
    .run(id,JSON.stringify(options),Number(input.anonymous),Number(input.multiple),Number(input.resultsAfterClose),deadline === null ? null : new Date(deadline).toISOString())
}

export function pollView(db, id, user) {
  const poll = db.prepare('SELECT * FROM polls WHERE message_id=?').get(id)
  if (!poll) return undefined
  const closed = Boolean(poll.closed || poll.closes_at && Date.parse(poll.closes_at) <= Date.now())
  const options = JSON.parse(poll.options_json)
  const visible = closed || !poll.results_after_close
  const results = visible ? options.map(() => poll.anonymous ? {count:0} : {count:0, voterIds:[]}) : null
  let mine = []
  const votes = db.prepare('SELECT user_id,choices_json FROM poll_votes WHERE message_id=?').all(id)
  for (const vote of votes) {
    const choices = JSON.parse(vote.choices_json)
    if (vote.user_id === user.id) mine = choices
    if (results) for (const index of choices) {
      results[index].count++
      results[index].voterIds?.push(vote.user_id)
    }
  }
  return {options, mine, results, participants:votes.length, anonymous:Boolean(poll.anonymous), multiple:Boolean(poll.multiple),
    resultsAfterClose:Boolean(poll.results_after_close), closesAt:poll.closes_at, closed}
}

export function updatePoll(db, message, user, operation, input, requireThat) {
  const poll = db.prepare('SELECT * FROM polls WHERE message_id=?').get(message.id)
  requireThat(poll, '투표를 찾을 수 없습니다.',404)
  if (operation === 'close-poll') {
    requireThat(message.author_id === user.id,'투표를 올린 사람만 마감할 수 있습니다.',403)
    db.prepare('UPDATE polls SET closed=1 WHERE message_id=?').run(message.id)
  } else {
    requireThat(!poll.closed && (!poll.closes_at || Date.parse(poll.closes_at) > Date.now()),'마감된 투표입니다.',409)
    const choices = input.choices, count = JSON.parse(poll.options_json).length
    requireThat(Array.isArray(choices) && choices.length >= 1 && choices.length <= (poll.multiple ? count : 1)
      && new Set(choices).size === choices.length && choices.every(i => Number.isInteger(i) && i >= 0 && i < count), '선택 항목을 확인해 주세요.')
    db.prepare('INSERT INTO poll_votes VALUES (?,?,?) ON CONFLICT(message_id,user_id) DO UPDATE SET choices_json=excluded.choices_json')
      .run(message.id,user.id,JSON.stringify(choices))
  }
}

// Put timed closures into the same incremental feed as votes and manual closures.
export function publishDuePolls(db, channelId, transaction) {
  const due = db.prepare(`SELECT p.message_id FROM polls p JOIN channel_messages m ON m.id=p.message_id
    WHERE p.closed=0 AND p.closes_at<=? AND m.channel_id=? AND m.deleted=0`).all(new Date().toISOString(),channelId)
  if (due.length) transaction(() => {
    for (const {message_id} of due) {
      db.prepare('UPDATE polls SET closed=1 WHERE message_id=?').run(message_id)
      db.prepare('INSERT INTO message_changes(channel_id,message_id) VALUES (?,?)').run(channelId,message_id)
    }
  })
}
