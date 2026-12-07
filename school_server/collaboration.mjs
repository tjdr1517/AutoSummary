import { updatePoll, publishDuePolls } from './polls.mjs'

// Collaboration routes share the server's authentication and access checks.
export function installCollaboration(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS direct_conversations (channel_id TEXT PRIMARY KEY REFERENCES channels(id), member_key TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS hidden_direct_conversations (
      channel_id TEXT NOT NULL REFERENCES direct_conversations(channel_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY(channel_id,user_id)
    );
    CREATE TRIGGER IF NOT EXISTS show_direct_on_incoming_message AFTER INSERT ON channel_messages
    BEGIN
      DELETE FROM hidden_direct_conversations WHERE channel_id=NEW.channel_id AND user_id<>NEW.author_id;
    END;
    CREATE TABLE IF NOT EXISTS mentions (message_id TEXT REFERENCES channel_messages(id), user_id TEXT REFERENCES users(id), read INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(message_id,user_id));
    CREATE TABLE IF NOT EXISTS reactions (message_id TEXT REFERENCES channel_messages(id), user_id TEXT REFERENCES users(id), emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id,emoji));
    CREATE TABLE IF NOT EXISTS message_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, channel_id TEXT REFERENCES channels(id), message_id TEXT REFERENCES channel_messages(id));
    CREATE INDEX IF NOT EXISTS changes_channel ON message_changes(channel_id,seq);`)
  for (const [table, columns] of [['channel_messages', [['edited_at', "TEXT NOT NULL DEFAULT ''"], ['deleted', 'INTEGER NOT NULL DEFAULT 0'], ['pinned', 'INTEGER NOT NULL DEFAULT 0'], ['version', 'INTEGER NOT NULL DEFAULT 1']]], ['tasks', [['archived', 'INTEGER NOT NULL DEFAULT 0'], ['approval_required', 'INTEGER NOT NULL DEFAULT 1']]]]) {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
    for (const [name, definition] of columns) if (!existing.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
  }
  db.exec('PRAGMA user_version=6')
}

export function collaborationRoutes(ctx) {
  const {db, requireThat, uuid, text, body, actor, getChannel, requireJoined, requireWritable, getTask, taskView, messageView, channelView, announcements, transaction, now, randomUUID, send} = ctx
  const access = `((c.visibility='school' AND NOT EXISTS(SELECT 1 FROM channel_passwords cp WHERE cp.channel_id=c.id)) OR EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=c.id AND cm.user_id=?))`
  return async (req,res,path,currentUser) => {
    let user=currentUser
    if (path==='/api/direct' && req.method==='POST') {
      const input=await body(req); user=actor(req)
      requireThat(Array.isArray(input.userIds) && input.userIds.length>0 && input.userIds.length<=129,'대화할 교직원을 선택하세요.')
      const ids=[...new Set([user.id,...input.userIds.map(uuid)])].sort()
      requireThat(ids.length>1,'다른 교직원을 한 명 이상 선택하세요.')
      for(const id of ids) requireThat(db.prepare('SELECT 1 FROM users WHERE id=? AND active=1').get(id),'사용할 수 없는 계정입니다.')
      const key=ids.join(',')
      const result=transaction(()=>{
        const existing=db.prepare('SELECT channel_id AS id FROM direct_conversations WHERE member_key=?').get(key)
        if(existing) {
          db.prepare('DELETE FROM hidden_direct_conversations WHERE channel_id=? AND user_id=?').run(existing.id,user.id)
          return existing
        }
        const id=randomUUID()
        db.prepare('INSERT INTO channels VALUES (?,?,?,?,?,?)').run(id,user.id,'개인 대화','이 대화에 참여한 교직원만 볼 수 있습니다.','private',now())
        db.prepare('INSERT INTO direct_conversations VALUES (?,?)').run(id,key)
        for(const member of ids) db.prepare('INSERT INTO channel_members VALUES (?,?)').run(id,member)
        return {id}
      })
      send(res,result); return true
    }
    if(path==='/api/mentions/read' && req.method==='POST') {
      const input=await body(req); user=actor(req)
      const messageId=uuid(input.messageId)
      db.prepare('UPDATE mentions SET read=1 WHERE message_id=? AND user_id=?').run(messageId,user.id)
      send(res,{ok:true});return true
    }
    const updates=path.match(/^\/api\/channels\/([a-f0-9-]{36})\/updates$/i)
    if(updates && req.method==='GET') {
      getChannel(updates[1],user)
      publishDuePolls(db,updates[1],transaction)
      const after=Number(new URL(req.url,'http://localhost').searchParams.get('after')||0)
      requireThat(Number.isSafeInteger(after)&&after>=0,'조회 위치를 확인하세요.')
      const rows=db.prepare('SELECT seq,message_id FROM message_changes WHERE channel_id=? AND seq>? ORDER BY seq LIMIT 100').all(updates[1],after)
      const messages=[...new Set(rows.map(r=>r.message_id))].filter(id=>announcements.canReadMessage(id,user)).map(id=>messageView(db.prepare('SELECT seq,id,author_id AS authorId,body,created_at AS createdAt,parent_id AS parentId FROM channel_messages WHERE id=?').get(id)))
      send(res,{messages,nextAfter:rows.at(-1)?.seq ?? after});return true
    }
    const edit=path.match(/^\/api\/messages\/([a-f0-9-]{36})\/(edit|delete|react|pin|vote|close-poll)$/i)
    if(edit && req.method==='POST') {
      const input=await body(req);user=actor(req)
      const m=db.prepare('SELECT * FROM channel_messages WHERE id=?').get(edit[1])
      requireThat(m,'대화를 찾을 수 없습니다.',404);requireWritable(m.channel_id,user)
      announcements.requireMessage(m.id,user)
      requireThat(!m.deleted,'삭제된 메시지입니다.',409)
      const op=edit[2]
      if(op==='edit') requireThat(!db.prepare('SELECT 1 FROM polls WHERE message_id=?').get(m.id),'게시한 투표 질문은 수정할 수 없습니다.',409)
      if(op==='edit'||op==='delete') requireThat(!db.prepare('SELECT 1 FROM announcements WHERE id=?').get(m.id),'게시된 공지는 수정·삭제할 수 없습니다. 공지를 종료하고 새 공지를 등록하세요.',409)
      if(op==='edit'||op==='delete') {requireThat(m.author_id===user.id,'본인 메시지만 수정·삭제할 수 있습니다.',403);requireThat(input.version===m.version,'메시지가 변경되었습니다. 다시 확인하세요.',409)}
      transaction(()=>{
        if(op==='vote'||op==='close-poll') updatePoll(db,m,user,op,input,requireThat)
        if(op==='edit') {const value=text(input.body,'메시지',5000);db.prepare('UPDATE channel_messages SET body=?,edited_at=?,version=version+1 WHERE id=?').run(value,now(),m.id)}
        if(op==='delete') {db.prepare('DELETE FROM polls WHERE message_id=?').run(m.id);db.prepare("UPDATE channel_messages SET body='',deleted=1,pinned=0,version=version+1 WHERE id=?").run(m.id);db.prepare('DELETE FROM mentions WHERE message_id=?').run(m.id);db.prepare('DELETE FROM reactions WHERE message_id=?').run(m.id);db.prepare('DELETE FROM channel_files WHERE message_id=?').run(m.id)}
        if(op==='pin') {requireThat(typeof input.pinned==='boolean','고정 상태를 확인하세요.');db.prepare('UPDATE channel_messages SET pinned=?,version=version+1 WHERE id=?').run(Number(input.pinned),m.id)}
        if(op==='react') {requireThat(['👍','✅','👀','넵!'].includes(input.emoji)&&typeof input.active==='boolean','반응을 확인하세요.');if(input.active)db.prepare('INSERT OR IGNORE INTO reactions VALUES (?,?,?)').run(m.id,user.id,input.emoji);else db.prepare('DELETE FROM reactions WHERE message_id=? AND user_id=? AND emoji=?').run(m.id,user.id,input.emoji)}
        db.prepare('INSERT INTO message_changes(channel_id,message_id) VALUES (?,?)').run(m.channel_id,m.id)
      })
      send(res,{ok:true});return true
    }
    if(path==='/api/search' && req.method==='GET') {
      const p=new URL(req.url,'http://localhost').searchParams
      const q=text(p.get('q')??'','검색어',100,true), kind=p.get('kind')||'messages', channel=p.get('channel')||'', author=p.get('author')||'', from=p.get('from')||'', to=p.get('to')||''
      requireThat(['messages','files','tasks','pinned'].includes(kind),'검색 종류를 확인하세요.')
      if(channel)getChannel(uuid(channel),user)
      if(author)uuid(author)
      for(const date of [from,to])requireThat(!date||/^\d{4}-\d{2}-\d{2}$/.test(date),'검색 날짜를 확인하세요.')
      const offset=Number(p.get('offset')||0);requireThat(Number.isSafeInteger(offset)&&offset>=0&&offset<=100000,'검색 위치를 확인하세요.')
      const pattern='%'+q.replace(/[\\%_]/g,c=>'\\'+c)+'%'
      let rows
      if(kind==='tasks') {
        // Apply access and submission privacy BEFORE pagination and result counts.
        rows=db.prepare(`SELECT DISTINCT t.id,t.title AS body,t.creator_id AS authorId,t.updated_at AS createdAt FROM tasks t WHERE
          (t.creator_id=? OR EXISTS(SELECT 1 FROM members m WHERE m.task_id=t.id AND m.user_id=?) OR (t.kind='shared' AND (t.shared_channel_id='00000000-0000-4000-8000-000000000001' OR EXISTS(SELECT 1 FROM channel_members cm WHERE cm.channel_id=t.shared_channel_id AND cm.user_id=?))))
          AND (t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\') AND (?='' OR t.shared_channel_id=?) AND (?='' OR t.creator_id=?) AND (?='' OR date(t.updated_at,'+9 hours')>=?) AND (?='' OR date(t.updated_at,'+9 hours')<=?) ORDER BY t.updated_at DESC,t.id LIMIT 51 OFFSET ?`).all(user.id,user.id,user.id,pattern,pattern,channel,channel,author,author,from,from,to,to,offset).map(r=>({...r,taskId:r.id,kind:'task'}))
      } else {
        const files=kind==='files'
        rows=db.prepare(`SELECT ${files?'f.id,f.name AS body,f.size,':'m.id,substr(m.body,1,500) AS body,'} m.id AS messageId,COALESCE(m.parent_id,m.id) AS rootId,m.channel_id AS channelId,c.name AS channelName,m.author_id AS authorId,m.created_at AS createdAt
          FROM channel_messages m JOIN channels c ON c.id=m.channel_id ${files?'JOIN channel_files f ON f.message_id=m.id':''}
          WHERE ${access} AND ${announcements.visibleSql('COALESCE(m.parent_id,m.id)',user)} AND m.deleted=0 AND ${kind==='pinned'?'m.pinned=1 AND ':''}${files?'f.name':'m.body'} LIKE ? ESCAPE '\\' AND (?='' OR c.id=?) AND (?='' OR m.author_id=?) AND (?='' OR date(m.created_at,'+9 hours')>=?) AND (?='' OR date(m.created_at,'+9 hours')<=?)
          ORDER BY m.seq DESC,${files?'f.id':'m.id'} LIMIT 51 OFFSET ?`).all(user.id,pattern,channel,channel,author,author,from,from,to,to,offset).map(r=>({...r,kind:files?'file':'message',channelName:channelView(getChannel(r.channelId,user),user).name}))
      }
      send(res,{results:rows.slice(0,50),hasMore:rows.length>50});return true
    }
    const archive=path.match(/^\/api\/tasks\/([a-f0-9-]{36})\/archive$/i)
    if(archive && req.method==='POST') {
      const input=await body(req);user=actor(req);const task=getTask(archive[1],user)
      requireThat(task.creator_id===user.id,'등록자만 업무를 보관하거나 복원할 수 있습니다.',403)
      requireThat(input.version===task.version,'업무가 변경되었습니다. 다시 확인하세요.',409)
      requireThat(typeof input.archived==='boolean','보관 상태를 확인하세요.')
      db.prepare('UPDATE tasks SET archived=?,version=version+1,updated_at=? WHERE id=?').run(Number(input.archived),now(),task.id)
      send(res,{ok:true});return true
    }
    return false
  }
}
