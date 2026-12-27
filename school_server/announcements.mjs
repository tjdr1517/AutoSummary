import { validateRichNotice, richNoticeText, richNoticeImages } from './rich-notice.mjs'
export const announcementChannelId = '00000000-0000-4000-8000-000000000002'
const categories = ['academic', 'event', 'admin', 'safety', 'other']

export function installAnnouncements(db, now) {
  db.exec(`CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY REFERENCES channel_messages(id), author_id TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL, body TEXT NOT NULL, end_date TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, signature TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS announcement_recipients (
    announcement_id TEXT NOT NULL REFERENCES announcements(id), user_id TEXT NOT NULL REFERENCES users(id),
    acknowledged_at TEXT, PRIMARY KEY(announcement_id,user_id)
  );
  CREATE INDEX IF NOT EXISTS announcement_pending ON announcement_recipients(user_id,acknowledged_at);
  CREATE TABLE IF NOT EXISTS announcement_audience (
    announcement_id TEXT NOT NULL REFERENCES announcements(id), user_id TEXT NOT NULL REFERENCES users(id),
    PRIMARY KEY(announcement_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS announcement_reads (
    announcement_id TEXT NOT NULL REFERENCES announcements(id), user_id TEXT NOT NULL REFERENCES users(id),
    PRIMARY KEY(announcement_id,user_id)
  );`)
  const columns = db.prepare('PRAGMA table_info(announcements)').all().map(c => c.name)
  for (const [name, definition] of [['rich_body', 'TEXT'], ['category', "TEXT NOT NULL DEFAULT 'other'"], ['requires_ack', 'INTEGER NOT NULL DEFAULT 1'], ['audience_mode', "TEXT NOT NULL DEFAULT 'all'"], ['audience_label', "TEXT NOT NULL DEFAULT '전 교직원'"], ['audience_count', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE announcements ADD COLUMN ${name} ${definition}`)
  }
  if (!columns.includes('audience_count')) db.exec('UPDATE announcements SET audience_count=(SELECT COUNT(*) FROM announcement_recipients r WHERE r.announcement_id=announcements.id)')
  db.exec('PRAGMA user_version=8')
  db.prepare('INSERT OR IGNORE INTO channels VALUES (?,?,?,?,?,?)').run(announcementChannelId, null, '학교공지', '전 교직원 공지와 확인이 필요한 안내를 모읍니다.', 'school', now())
  db.prepare('INSERT OR IGNORE INTO channel_members SELECT ?,id FROM users').run(announcementChannelId)
}

export function announcementService(ctx) {
  const { db, now, requireThat, body, actor, text, uuid, transaction, send } = ctx
  const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(now()))
  const closed = a => Boolean(a.archived || (a.end_date && a.end_date < today()))
  // Only internal SQL expressions are accepted; the authenticated user id is quoted as a literal.
  function visibleSql(rootExpression, user) {
    if (user.role === 'admin') return '1=1'
    const viewer = "'" + user.id.replaceAll("'", "''") + "'"
    return `NOT EXISTS(SELECT 1 FROM announcements av WHERE av.id=${rootExpression} AND av.audience_mode='selected' AND av.author_id<>${viewer} AND NOT EXISTS(SELECT 1 FROM announcement_audience aa WHERE aa.announcement_id=av.id AND aa.user_id=${viewer}))`
  }
  function canReadMessage(id, user) {
    return Boolean(db.prepare(`SELECT 1 FROM channel_messages m WHERE m.id=? AND ${visibleSql('COALESCE(m.parent_id,m.id)',user)}`).get(id))
  }
  function requireMessage(id, user) { requireThat(canReadMessage(id,user), '이 공지의 게시 대상이 아닙니다.', 403) }
  // Shared by summaries, notifications and filtering so their read states cannot disagree.
  function unreadSql(user) {
    const viewer = "'" + user.id.replaceAll("'", "''") + "'"
    return `a.author_id<>${viewer}
      AND NOT EXISTS(SELECT 1 FROM announcement_reads ar WHERE ar.announcement_id=a.id AND ar.user_id=${viewer})
      AND NOT EXISTS(SELECT 1 FROM announcement_recipients ar WHERE ar.announcement_id=a.id AND ar.user_id=${viewer} AND ar.acknowledged_at IS NOT NULL)
      AND (SELECT seq FROM channel_messages WHERE id=a.id)>COALESCE((SELECT last_seq FROM channel_reads WHERE channel_id='${announcementChannelId}' AND user_id=${viewer}),0)`
  }
  function summary(a, user) {
    const recipient = db.prepare('SELECT acknowledged_at FROM announcement_recipients WHERE announcement_id=? AND user_id=?').get(a.id,user.id)
    const totals = db.prepare('SELECT COUNT(*) AS targetCount,COUNT(acknowledged_at) AS acknowledgedCount FROM announcement_recipients WHERE announcement_id=?').get(a.id)
    return { id:a.id, channelId:announcementChannelId, authorId:a.author_id, title:a.title, endDate:a.end_date, createdAt:a.created_at,
      isRead:!db.prepare(`SELECT 1 FROM announcements a WHERE a.id=? AND ${unreadSql(user)}`).get(a.id),
      category:a.category, requiresAcknowledgment:Boolean(a.requires_ack), audienceMode:a.audience_mode, audienceLabel:a.audience_label, audienceCount:a.audience_count,
      replyCount:db.prepare('SELECT COUNT(*) AS n FROM channel_messages WHERE parent_id=?').get(a.id).n, archived:closed(a), eligible:Boolean(recipient), acknowledgedAt:recipient?.acknowledged_at || null, ...totals }
  }
  function pending(user) {
    return db.prepare(`SELECT a.* FROM announcements a JOIN announcement_recipients r ON r.announcement_id=a.id
      WHERE r.user_id=? AND r.acknowledged_at IS NULL AND a.requires_ack=1 AND a.archived=0 AND (a.end_date='' OR a.end_date>=?) ORDER BY a.created_at DESC,a.id DESC`).all(user.id,today()).map(a=>summary(a,user))
  }
  function unread(user) {
    return db.prepare(`SELECT a.* FROM announcements a JOIN channel_messages m ON m.id=a.id WHERE a.archived=0 AND (a.end_date='' OR a.end_date>=?) AND ${visibleSql('a.id',user)} AND ${unreadSql(user)} ORDER BY m.seq DESC`).all(today()).map(a=>summary(a,user))
  }
  function detail(a,user) {
    const canManage = a.author_id===user.id || user.role==='admin'
    return { ...summary(a,user), body:a.body, richBody:a.rich_body ? JSON.parse(a.rich_body) : null, canManage, files:db.prepare('SELECT id,name,size,created_at AS createdAt FROM channel_files WHERE message_id=? ORDER BY created_at,id').all(a.id),
      ...(canManage ? { recipients:db.prepare('SELECT r.user_id AS userId,r.acknowledged_at AS acknowledgedAt FROM announcement_recipients r JOIN users u ON u.id=r.user_id WHERE r.announcement_id=? ORDER BY r.acknowledged_at IS NOT NULL,u.department,u.name').all(a.id) } : {}) }
  }
  async function route(req,res,path,currentUser) {
    if(path==='/api/announcements' && req.method==='GET') {
      const p=new URL(req.url,'http://localhost').searchParams, filter=p.get('filter') || 'active', q=text(p.get('q') || '', '검색어',100,true), offset=Number(p.get('offset') || 0), category=p.get('category') || '', pendingOnly=filter==='pending' || p.get('pendingOnly')==='true'
      requireThat(['pending','active','archived'].includes(filter),'공지 보기 종류를 확인하세요.')
      requireThat(!category || categories.includes(category),'공지 분류를 확인하세요.')
      requireThat(Number.isSafeInteger(offset)&&offset>=0&&offset<=100000,'조회 위치를 확인하세요.')
      const mineOnly=p.get('mineOnly')==='true', unreadOnly=p.get('unreadOnly')==='true'
      const pattern='%'+q.replace(/[\\%_]/g,c=>'\\'+c)+'%'
      const predicate=filter==='archived' ? "(a.archived=1 OR (a.end_date<>'' AND a.end_date<?))" : "a.archived=0 AND (a.end_date='' OR a.end_date>=?)"
      const rows=db.prepare(`SELECT a.* FROM announcements a WHERE ${predicate} AND ${visibleSql('a.id',currentUser)} AND (?='' OR a.category=?) AND (a.title LIKE ? ESCAPE '\\' OR a.body LIKE ? ESCAPE '\\')
        ${pendingOnly ? 'AND a.requires_ack=1 AND EXISTS(SELECT 1 FROM announcement_recipients r WHERE r.announcement_id=a.id AND r.user_id=? AND r.acknowledged_at IS NULL)' : ''}
        ${mineOnly ? 'AND a.author_id=?' : ''}
        ${unreadOnly ? `AND ${unreadSql(currentUser)}` : ''}
        ORDER BY a.created_at DESC,a.id DESC LIMIT 51 OFFSET ?`).all(today(),category,category,pattern,pattern,...(pendingOnly?[currentUser.id]:[]),...(mineOnly?[currentUser.id]:[]),offset)
      send(res,{announcements:rows.slice(0,50).map(a=>summary(a,currentUser)),hasMore:rows.length>50});return true
    }
    if(path==='/api/announcements' && req.method==='POST') {
      const input=await body(req,250000), user=actor(req), id=uuid(input.id), title=text(input.title,'공지 제목',120), endDate=text(input.endDate || '','종료일',10,true)
      requireThat(!db.prepare('SELECT archived FROM channel_settings WHERE channel_id=?').get(announcementChannelId)?.archived, '보관된 공지 채널입니다. 복원한 뒤 게시해 주세요.', 409)
      if(endDate) requireThat(/^\d{4}-\d{2}-\d{2}$/.test(endDate)&&Number.isFinite(Date.parse(endDate+'T00:00:00Z'))&&new Date(endDate+'T00:00:00Z').toISOString().slice(0,10)===endDate,'종료일을 확인하세요.')
      const files=input.fileIds || []; requireThat(Array.isArray(files)&&files.length<=5&&new Set(files).size===files.length,'첨부파일은 최대 5개입니다.');files.forEach(uuid)
      let richBody
      try { richBody=validateRichNotice(input.richBody,files) } catch(error) { requireThat(false,error.message) }
      const content=text(richBody ? richNoticeText(richBody) : input.body,'공지 내용',5100)
      if(!richBody) requireThat(content.length<=5000,'본문은 5,000자 이하여야 합니다.')
      const category=input.category === undefined ? 'other' : input.category, requiresAck=input.requiresAcknowledgment === undefined ? true : input.requiresAcknowledgment, audienceMode=input.audienceMode === undefined ? 'all' : input.audienceMode
      requireThat(categories.includes(category),'공지 분류를 선택해 주세요.')
      requireThat(typeof requiresAck==='boolean','확인 요청 여부를 확인해 주세요.')
      requireThat(['all','selected'].includes(audienceMode),'게시 대상을 선택해 주세요.')
      requireThat(input.departmentNames===undefined || (Array.isArray(input.departmentNames) && input.departmentNames.length<=100),'대상 소속을 확인해 주세요.')
      requireThat(input.recipientIds===undefined || (Array.isArray(input.recipientIds) && input.recipientIds.length<=500),'대상 교직원을 확인해 주세요.')
      const departments=[...new Set((input.departmentNames || []).map(d=>text(d,'소속',100)))].sort(), selected=[...new Set((input.recipientIds || []).map(uuid))].sort()
      requireThat(audienceMode!=='all' || (!departments.length&&!selected.length),'전 교직원 공지에는 별도 대상을 지정하지 마세요.')
      const baseSignature={...(input.calendarEvent !== undefined ? {calendarEvent:input.calendarEvent} : {}),title,body:content,endDate,fileIds:files,...(richBody?{richBody}:{})}
      const extended=['category','requiresAcknowledgment','audienceMode','departmentNames','recipientIds'].some(k=>input[k]!==undefined)
      const signature=JSON.stringify({...baseSignature,...(extended?{category,requiresAcknowledgment:requiresAck,audienceMode,departmentNames:departments,recipientIds:selected}:{})})
      const existing=db.prepare('SELECT * FROM announcements WHERE id=?').get(id)
      if(existing) { requireThat(existing.author_id===user.id&&existing.signature===signature,'요청 번호가 이미 사용 중입니다.',409);send(res,detail(existing,user));return true }
      const active=db.prepare('SELECT id,department FROM users WHERE active=1').all()
      for(const department of departments) requireThat(active.some(u=>u.department===department),'선택한 소속에 활성 교직원이 없습니다.')
      for(const target of selected) requireThat(active.some(u=>u.id===target),'선택한 교직원 계정을 확인해 주세요.')
      const recipients=active.filter(u=>u.id!==user.id && (audienceMode==='all' || selected.includes(u.id) || departments.includes(u.department)))
      requireThat(audienceMode==='all' || recipients.length>0,'게시할 소속이나 교직원을 한 명 이상 선택해 주세요.')
      const audienceLabel=audienceMode==='all' ? '전 교직원' : [...departments,...(selected.length?[`개별 선택 ${selected.length}명`]:[])].join(' · ')
      requireThat(!db.prepare('SELECT 1 FROM channel_messages WHERE id=?').get(id),'요청 번호가 이미 사용 중입니다.',409)
      transaction(()=>{
        for(const fileId of files) { const f=db.prepare('SELECT * FROM channel_files WHERE id=?').get(fileId);requireThat(f&&f.channel_id===announcementChannelId&&f.author_id===user.id&&!f.message_id,'첨부파일이 만료되었거나 사용할 수 없습니다. 다시 첨부해 주세요.',409) }
        for(const fileId of richNoticeImages(richBody)) {
          const bytes=Buffer.from(db.prepare('SELECT content FROM channel_files WHERE id=?').get(fileId).content)
          requireThat(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'본문 사진은 PNG 형식이어야 합니다.')
        }
        const timestamp=now()
        const message=db.prepare('INSERT INTO channel_messages(id,channel_id,author_id,body,created_at,parent_id) VALUES (?,?,?,?,?,NULL)').run(id,announcementChannelId,user.id,`📢 ${title}\n\n${content}`,timestamp)
        db.prepare('INSERT INTO announcements(id,author_id,title,body,end_date,created_at,signature,category,requires_ack,audience_mode,audience_label,audience_count) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,user.id,title,content,endDate,timestamp,signature,category,Number(requiresAck),audienceMode,audienceLabel,recipients.length)
        if(richBody) db.prepare('UPDATE announcements SET rich_body=? WHERE id=?').run(JSON.stringify(richBody),id)
        for(const recipient of recipients) {
          if(audienceMode==='selected') db.prepare('INSERT INTO announcement_audience VALUES (?,?)').run(id,recipient.id)
          if(requiresAck) db.prepare('INSERT INTO announcement_recipients(announcement_id,user_id) VALUES (?,?)').run(id,recipient.id)
        }
        if (input.calendarEvent !== undefined) ctx.addCalendarEvent(user,id,title,audienceMode==='selected',input.calendarEvent)
        db.prepare('INSERT INTO thread_subscriptions(message_id,user_id,last_seq,followed) VALUES (?,?,?,1)').run(id,user.id,Number(message.lastInsertRowid))
        for(const fileId of files) db.prepare('UPDATE channel_files SET message_id=? WHERE id=?').run(id,fileId)
      })
      send(res,detail(db.prepare('SELECT * FROM announcements WHERE id=?').get(id),user),201);return true
    }
    const match=path.match(/^\/api\/announcements\/([a-f0-9-]{36})(?:\/(acknowledge|archive|read))?$/i)
    if(!match)return false
    let user=currentUser, input
    if(req.method==='POST'){input=await body(req);user=actor(req)}
    const a=db.prepare('SELECT * FROM announcements WHERE id=?').get(match[1]);requireThat(a,'공지를 찾을 수 없습니다.',404)
    requireMessage(a.id,user)
    if(req.method==='GET'&&!match[2]){send(res,detail(a,user));return true}
    if(req.method==='POST'&&match[2]==='read') {
      db.prepare('INSERT OR IGNORE INTO announcement_reads VALUES (?,?)').run(a.id,user.id)
      send(res,{ok:true});return true
    }
    if(req.method==='POST'&&match[2]==='acknowledge') {
      requireThat(!closed(a),'이미 종료된 공지입니다.',409)
      requireThat(a.requires_ack,'확인 요청이 없는 일반 안내입니다.',400)
      requireThat(db.prepare('SELECT 1 FROM announcement_recipients WHERE announcement_id=? AND user_id=?').get(a.id,user.id),'이 공지의 확인 대상이 아닙니다.',403)
      transaction(()=>{
        db.prepare('INSERT OR IGNORE INTO announcement_reads VALUES (?,?)').run(a.id,user.id)
        const changed=db.prepare('UPDATE announcement_recipients SET acknowledged_at=? WHERE announcement_id=? AND user_id=? AND acknowledged_at IS NULL').run(now(),a.id,user.id)
        if(changed.changes)db.prepare('INSERT INTO message_changes(channel_id,message_id) VALUES (?,?)').run(announcementChannelId,a.id)
      })
      send(res,detail(a,user));return true
    }
    if(req.method==='POST'&&match[2]==='archive') {
      requireThat(a.author_id===user.id||user.role==='admin','게시자 또는 관리자만 공지를 종료할 수 있습니다.',403)
      requireThat(input.archived===true,'공지 종료 여부를 확인하세요.')
      transaction(()=>{
        db.prepare('UPDATE announcements SET archived=1,admin_version=admin_version+1 WHERE id=?').run(a.id)
        if(!a.archived)db.prepare('INSERT INTO message_changes(channel_id,message_id) VALUES (?,?)').run(announcementChannelId,a.id)
      })
      send(res,detail({...a,archived:1},user));return true
    }
    return false
  }
  function count(user) { return db.prepare("SELECT COUNT(*) AS n FROM announcements a JOIN announcement_recipients r ON r.announcement_id=a.id WHERE r.user_id=? AND r.acknowledged_at IS NULL AND a.requires_ack=1 AND a.archived=0 AND (a.end_date='' OR a.end_date>=?)").get(user.id,today()).n }
  function forMessage(id,user) { const a=db.prepare('SELECT * FROM announcements WHERE id=?').get(id);return a && user ? summary(a,user) : undefined }
  return { pending, unread, count, route, forMessage, visibleSql, canReadMessage, requireMessage }
}
