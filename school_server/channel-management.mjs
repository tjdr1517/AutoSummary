export function installChannelManagement(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS channel_settings (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id),
    archived INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS channel_protection (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE, protected INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS school_default_channels (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE, lock_leave INTEGER NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS join_school_defaults AFTER INSERT ON users WHEN NEW.active=1 BEGIN
    INSERT OR IGNORE INTO channel_members SELECT channel_id,NEW.id FROM school_default_channels;
  END;
  CREATE TRIGGER IF NOT EXISTS rejoin_school_defaults AFTER UPDATE OF active ON users WHEN OLD.active=0 AND NEW.active=1 BEGIN
    INSERT OR IGNORE INTO channel_members SELECT channel_id,NEW.id FROM school_default_channels;
  END;
  CREATE TABLE IF NOT EXISTS channel_passwords (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id), password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS channel_managers (
    channel_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(channel_id,user_id),
    FOREIGN KEY(channel_id,user_id) REFERENCES channel_members(channel_id,user_id) ON DELETE CASCADE
  ); PRAGMA user_version=9`)
}

// The caller owns the transaction for both the policy and membership change.
export function setDefaultChannel(db, channel, enabled, lockLeave, check) {
  check(typeof enabled === 'boolean' && typeof lockLeave === 'boolean' && (enabled || !lockLeave), '기본 채널 설정을 확인해 주세요.')
  if (!enabled) {
    db.prepare('DELETE FROM school_default_channels WHERE channel_id=?').run(channel.id)
    return
  }
  check(channel.visibility === 'school' && !db.prepare('SELECT 1 FROM channel_passwords WHERE channel_id=?').get(channel.id), '참여 비밀번호가 없는 공개 채널만 학교 기본 채널로 지정할 수 있습니다.')
  const previous = db.prepare('SELECT lock_leave FROM school_default_channels WHERE channel_id=?').get(channel.id)
  db.prepare('INSERT OR REPLACE INTO school_default_channels VALUES (?,?)').run(channel.id, Number(lockLeave))
  if (!previous || (lockLeave && !previous.lock_leave)) {
    db.prepare('INSERT OR IGNORE INTO channel_members SELECT ?,id FROM users WHERE active=1').run(channel.id)
  }
}

export function channelManagement({db, requireThat, body, actor, text, uuid, getChannel, requireJoined, transaction, send, channelView, passwordHash}) {
  function state(id) { return db.prepare('SELECT archived,version FROM channel_settings WHERE channel_id=?').get(id) || {archived:0,version:1} }
  function canManage(channel,user) {
    if (user.role !== 'admin' && db.prepare('SELECT 1 FROM channel_protection WHERE channel_id=? AND protected=1').get(channel.id)) return false
    return Boolean(channel.creator_id && !db.prepare('SELECT 1 FROM direct_conversations WHERE channel_id=?').get(channel.id)
      && (channel.creator_id===user.id || user.role==='admin' || db.prepare('SELECT 1 FROM channel_managers WHERE channel_id=? AND user_id=?').get(channel.id,user.id)))
  }
  function requireWritable(id,user) {
    requireJoined(id,user)
    requireThat(!state(id).archived,'보관된 채널입니다. 복원한 뒤 이용해 주세요.',409)
  }
  async function route(req,res,path) {
    const match=path.match(/^\/api\/channels\/([a-f0-9-]{36})\/(settings|archive|remove-member|manager)$/i)
    if(!match || req.method!=='POST') return false
    const input=await body(req), user=actor(req), channel=getChannel(match[1],user), operation=match[2]
    requireJoined(channel.id,user)
    requireThat(canManage(channel,user),'채널을 만든 사람, 담당자 또는 학교 관리자만 변경할 수 있습니다.',403)
    const newHash = operation==='settings' && input.password !== undefined && input.password !== '' ? await passwordHash(input.password) : null
    transaction(()=>{
      const currentUser=actor(req)
      requireJoined(channel.id,currentUser)
      requireThat(canManage(channel,currentUser),'채널 관리 권한이 필요합니다.',403)
      const current=state(channel.id)
      requireThat(input.version===current.version,'채널 정보가 변경되었습니다. 최신 정보를 확인한 뒤 다시 시도해 주세요.',409)
      const policy = db.prepare('SELECT lock_leave FROM school_default_channels WHERE channel_id=?').get(channel.id)
      if(operation==='archive') {
        requireThat(!input.archived || !db.prepare('SELECT 1 FROM channel_protection WHERE channel_id=? AND protected=1').get(channel.id), '학교 관리 센터에서 채널 보호를 해제한 뒤 보관해 주세요.')
        requireThat(!policy, '학교 관리 센터에서 기본 채널 지정을 해제한 뒤 보관해 주세요.')
        requireThat(typeof input.archived==='boolean','보관 상태를 확인해 주세요.')
        db.prepare('INSERT INTO channel_settings VALUES (?,?,?) ON CONFLICT(channel_id) DO UPDATE SET archived=excluded.archived,version=excluded.version').run(channel.id,Number(input.archived),current.version+1)
      } else {
        requireWritable(channel.id,user)
        if(operation==='settings') {
          const name=text(input.name,'채널 이름',60), description=text(input.description ?? '','채널 설명',500,true)
          const visibility=input.visibility ?? channel.visibility
          requireThat(['school','private'].includes(visibility),'채널 공개 범위를 선택해 주세요.')
          requireThat(!policy || (visibility==='school' && !newHash), '기본 채널은 비밀번호 없는 공개 채널로 유지해야 합니다.')
          requireThat(!newHash || visibility==='school','비공개 채널은 초대로만 참여할 수 있습니다.')
          if(visibility==='private' || input.password==='') db.prepare('DELETE FROM channel_passwords WHERE channel_id=?').run(channel.id)
          else if(newHash) db.prepare('INSERT OR REPLACE INTO channel_passwords VALUES (?,?)').run(channel.id,newHash)
          db.prepare('UPDATE channels SET name=?,description=?,visibility=? WHERE id=?').run(name,description,visibility,channel.id)
        } else if(operation==='manager') {
          requireThat(currentUser.id===channel.creator_id || currentUser.role==='admin','담당자 지정은 만든 사람 또는 학교 관리자만 가능합니다.',403)
          const target=uuid(input.userId)
          requireThat(typeof input.enabled==='boolean' && target!==channel.creator_id && db.prepare('SELECT 1 FROM channel_members WHERE channel_id=? AND user_id=?').get(channel.id,target),'채널 참여자를 선택해 주세요.')
          if(input.enabled) db.prepare('INSERT OR IGNORE INTO channel_managers VALUES (?,?)').run(channel.id,target)
          else db.prepare('DELETE FROM channel_managers WHERE channel_id=? AND user_id=?').run(channel.id,target)
        } else {
          const target=uuid(input.userId)
          requireThat(!policy?.lock_leave, '필수 기본 채널에서 참여자를 내보낼 수 없습니다.')
          requireThat(target!==channel.creator_id && target!==user.id,'채널을 만든 사람과 본인은 내보낼 수 없습니다.')
          requireThat(db.prepare('SELECT 1 FROM channel_members WHERE channel_id=? AND user_id=?').get(channel.id,target),'이미 채널을 나간 교직원입니다.',409)
          requireThat(user.id===channel.creator_id || user.role==='admin' || !db.prepare('SELECT 1 FROM channel_managers WHERE channel_id=? AND user_id=?').get(channel.id,target),'담당자는 다른 담당자를 내보낼 수 없습니다.',403)
          db.prepare('DELETE FROM channel_members WHERE channel_id=? AND user_id=?').run(channel.id,target)
          db.prepare('DELETE FROM channel_preferences WHERE channel_id=? AND user_id=?').run(channel.id,target)
          db.prepare('DELETE FROM thread_subscriptions WHERE user_id=? AND message_id IN (SELECT id FROM channel_messages WHERE channel_id=?)').run(target,channel.id)
          db.prepare('DELETE FROM mentions WHERE user_id=? AND message_id IN (SELECT id FROM channel_messages WHERE channel_id=?)').run(target,channel.id)
        }
        db.prepare('INSERT INTO channel_settings VALUES (?,0,?) ON CONFLICT(channel_id) DO UPDATE SET version=excluded.version').run(channel.id,current.version+1)
      }
    })
    send(res,channelView(getChannel(channel.id,user),user));return true
  }
  return {state,canManage,requireWritable,route}
}
