import { randomUUID, createHash } from 'node:crypto'

export function installSchoolNotes(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS school_notes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, sender TEXT NOT NULL REFERENCES users(id),
    sender_name TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, sent_at TEXT NOT NULL, signature TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS school_notes_sender ON school_notes(sender,seq);
  CREATE TABLE IF NOT EXISTS note_recipients (
    note TEXT NOT NULL REFERENCES school_notes(id), recipient TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, read_at TEXT, PRIMARY KEY(note,recipient)
  );
  CREATE INDEX IF NOT EXISTS note_inbox ON note_recipients(recipient,read_at);
  CREATE TABLE IF NOT EXISTS note_files (
    id TEXT PRIMARY KEY, note TEXT NOT NULL REFERENCES school_notes(id), name TEXT NOT NULL, data BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS note_files_note ON note_files(note);`)
  if (!db.prepare('PRAGMA table_info(note_recipients)').all().some(col => col.name === 'cc')) {
    db.exec('ALTER TABLE note_recipients ADD COLUMN cc INTEGER NOT NULL DEFAULT 0')
  }
}

export function noteCounts(db, id) {
  return db.prepare(`SELECT
    (SELECT COUNT(*) FROM note_recipients WHERE recipient=? AND read_at IS NULL) AS unread,
    (SELECT COUNT(*) FROM note_recipients WHERE recipient=?) AS inbox,
    (SELECT COUNT(*) FROM school_notes WHERE sender=?) AS sent`).get(id,id,id)
}

export function schoolNoteRoutes({db,requireThat,body,actor,text,uuid,now,send,transaction,settings}) {
  const allowed = '(n.sender=? OR EXISTS (SELECT 1 FROM note_recipients r WHERE r.note=n.id AND r.recipient=?))'
  function compose(input, user) {
    requireThat(settings().noteMode === 'school','학교 쪽지 발송이 꺼져 있습니다.',409)
    const id = uuid(input.id), title = text(input.title,'제목',200), message = text(input.message,'본문',30000)
    requireThat(Array.isArray(input.recipients) && input.recipients.length && input.recipients.length <= 500, '받는 사람을 1~500명 선택해 주세요.')
    const recipients = [...new Set(input.recipients.map(uuid))].sort()
    const copies = input.ccRecipients ?? []
    requireThat(Array.isArray(copies) && copies.length <= 500, '참조 대상을 확인해 주세요.')
    const cc = [...new Set(copies.map(uuid))].sort()
    requireThat(!cc.some(id => recipients.includes(id)), '받는 사람과 참조에 같은 사람이 있습니다.')
    requireThat(recipients.length + cc.length <= 500, '받는 사람과 참조는 합계 500명까지 가능합니다.')
    requireThat(!cc.includes(user.id) && !recipients.includes(user.id), '본인은 수신자에서 제외해 주세요.')
    requireThat(Array.isArray(input.files) && input.files.length <= 5,'첨부파일은 최대 5개입니다.')
    let total = 0
    const files = input.files.map(f => {
      const name = text(f?.name,'파일명',255)
      requireThat(!/[\\/<>:"|?*\x00-\x1f]/.test(name) && name !== '.' && name !== '..' && typeof f.data === 'string','첨부파일 이름과 내용을 확인해 주세요.')
      const data = Buffer.from(f.data,'base64')
      total += data.length
      requireThat(data.length && data.toString('base64') === f.data && total <= 20*1024*1024,'첨부파일을 확인해 주세요. 합계 20 MB까지 가능합니다.')
      return { name, data }
    })
    const signature = createHash('sha256').update(JSON.stringify([title,message,recipients,input.files,...(cc.length ? [cc] : [])])).digest('hex')
    const prev = db.prepare('SELECT sender,signature FROM school_notes WHERE id=?').get(id)
    if (prev) {
      requireThat(prev.sender === user.id && prev.signature === signature,'이미 접수한 쪽지입니다. 보낸 쪽지를 확인해 주세요.',409)
      return { id }
    }
    const person = db.prepare('SELECT name FROM users WHERE id=? AND active=1')
    db.prepare('INSERT INTO school_notes(id,sender,sender_name,title,message,sent_at,signature) VALUES(?,?,?,?,?,?,?)')
      .run(id,user.id,user.name,title,message,now(),signature)
    const put = db.prepare('INSERT INTO note_recipients(note,recipient,name,cc) VALUES (?,?,?,?)')
    for (const recipient of [...recipients, ...cc]) {
      const u = person.get(recipient)
      requireThat(u, '사용할 수 없는 계정이 포함되어 있습니다.')
      put.run(id,recipient,u.name,Number(cc.includes(recipient)))
    }
    for (const f of files) db.prepare('INSERT INTO note_files VALUES (?,?,?,?)').run(randomUUID(),id,f.name,f.data)
    return { id }
  }

  return async function route(req,res,path,user) {
    if (path === '/api/notes' && req.method === 'POST') {
      const input = await body(req,29*1024*1024)
      user = actor(req)
      send(res,transaction(() => compose(input,user)))
      return true
    }
    if (path === '/api/notes' && req.method === 'GET') {
      const p = new URL(req.url,'http://localhost').searchParams
      const sent = p.get('box') === 'sent', q = text(p.get('q') || '', '검색어',100,true).toLowerCase()
      const before = Number(p.get('before') || Number.MAX_SAFE_INTEGER)
      requireThat(Number.isSafeInteger(before) && before>0,'조회 위치를 확인해 주세요.')
      const rows = db.prepare(`SELECT n.id,n.seq,n.title,n.sent_at AS sentAt,
        ${sent ? "(SELECT group_concat(name,', ') FROM note_recipients WHERE note=n.id)" : 'n.sender_name'} AS peer,
        ${sent ? 'NULL' : 'r.read_at'} AS readAt,
        (SELECT COUNT(*) FROM note_files WHERE note=n.id) AS files
        FROM school_notes n ${sent ? '' : 'JOIN note_recipients r ON r.note=n.id'}
        WHERE ${sent ? 'n.sender=?' : 'r.recipient=?'} AND n.seq<?
        AND (?='' OR instr(lower(n.title||char(10)||n.message||char(10)||peer),?)>0)
        ORDER BY n.seq DESC LIMIT 51`).all(user.id,before,q,q)
      send(res,{rows:rows.slice(0,50),more:rows.length>50})
      return true
    }
    const match = path.match(/^\/api\/notes\/([a-f0-9-]{36})(\/read|\/file)?$/i)
    if (!match) return false
    const [, id, action] = match
    if (action === '/file' && req.method === 'GET') {
      const file = db.prepare(`SELECT f.data FROM note_files f JOIN school_notes n ON n.id=f.note WHERE f.id=? AND ${allowed}`).get(id,user.id,user.id)
      requireThat(file,'첨부파일을 찾을 수 없습니다.',404)
      res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'})
      res.end(file.data)
      return true
    }
    if (action === '/read' && req.method === 'POST') {
      const row = db.prepare('UPDATE note_recipients SET read_at=COALESCE(read_at,?) WHERE note=? AND recipient=?').run(now(),id,user.id)
      requireThat(row.changes,'받은 쪽지를 찾을 수 없습니다.',404)
      send(res,{ok:true})
      return true
    }
    if (req.method !== 'GET' || action) return false
    const note = db.prepare(`SELECT n.id,n.sender,n.sender_name AS senderName,n.title,n.message,n.sent_at AS sentAt
      FROM school_notes n WHERE n.id=? AND ${allowed}`).get(id,user.id,user.id)
    requireThat(note,'쪽지를 찾을 수 없습니다.',404)
    const recipients = db.prepare('SELECT recipient AS id,name,cc,read_at AS readAt FROM note_recipients WHERE note=? AND (? OR recipient=?)').all(id,Number(note.sender===user.id),user.id)
    const files = db.prepare('SELECT id,name,length(data) AS size FROM note_files WHERE note=?').all(id)
    // Keep read receipts private. Only notes sent with CC publish the two address lists.
    const addresses = db.prepare('SELECT name,cc FROM note_recipients WHERE note=? ORDER BY cc,name').all(id)
    send(res,{...note,recipients,files,addresses: addresses.some(r => r.cc) ? addresses : undefined})
    return true
  }
}
