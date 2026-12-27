import { createHash, randomUUID } from 'node:crypto'

export function installMessageArchives(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mail_folders (
      owner TEXT NOT NULL REFERENCES users(id), mailbox TEXT NOT NULL, id TEXT NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY(owner,mailbox,id), UNIQUE(owner,mailbox,name)
    );
    CREATE TABLE IF NOT EXISTS mail_folder_settings (
      owner TEXT NOT NULL, mailbox TEXT NOT NULL, id TEXT NOT NULL, position INTEGER, icon TEXT, color TEXT,
      PRIMARY KEY(owner,mailbox,id)
    );
    CREATE TABLE IF NOT EXISTS mail_copies (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL REFERENCES users(id), mailbox TEXT NOT NULL,
      ref TEXT NOT NULL, direction TEXT NOT NULL, message TEXT NOT NULL, rich TEXT NOT NULL,
      search_text TEXT NOT NULL, has_files INTEGER NOT NULL, UNIQUE(owner,mailbox,ref)
    );
    CREATE TABLE IF NOT EXISTS mail_backup_files (
      copy_id INTEGER NOT NULL REFERENCES mail_copies(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, digest TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(copy_id,position)
    );
    CREATE TABLE IF NOT EXISTS mail_filings (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, copy_id INTEGER NOT NULL REFERENCES mail_copies(id) ON DELETE CASCADE,
      folder TEXT NOT NULL, UNIQUE(copy_id,folder)
    );
    CREATE INDEX IF NOT EXISTS mail_filings_page ON mail_filings(folder,seq);
    CREATE TABLE IF NOT EXISTS mail_accounts (
      owner TEXT NOT NULL REFERENCES users(id), mailbox TEXT NOT NULL, label TEXT NOT NULL,
      PRIMARY KEY(owner,mailbox)
    );
    CREATE TABLE IF NOT EXISTS mail_archive_imports (
      owner TEXT NOT NULL REFERENCES users(id), mailbox TEXT NOT NULL, operation TEXT NOT NULL,
      PRIMARY KEY(owner,mailbox,operation)
    );
  `)
}

const important = 'important'
const folderId = /^(?:important|[a-f0-9-]{36})$/
const digest = /^[a-f0-9]{64}$/

export function messageArchiveRoutes({ db, requireThat, actor, body, transaction, send }) {
  function folders(owner, box) {
    const rows = db.prepare('SELECT id,name FROM mail_folders WHERE owner=? AND mailbox=? ORDER BY rowid').all(owner,box)
    const settings = new Map(db.prepare('SELECT id,position,icon,color FROM mail_folder_settings WHERE owner=? AND mailbox=?').all(owner,box).map(s => [s.id,s]))
    const all = [rows.find(f => f.id === important) ?? { id: important, name: '중요' }, ...rows.filter(f => f.id !== important)]
    return all.sort((a,b) => (settings.get(a.id)?.position ?? Infinity) - (settings.get(b.id)?.position ?? Infinity)).map(folder => {
      const style = settings.get(folder.id)
      return style?.icon ? {...folder,icon:style.icon,color:style.color} : folder
    })
  }
  function catalog(owner, box) {
    const all = folders(owner, box).map(f => ({...f, items: []}))
    const byId = new Map(all.map(f => [f.id, f]))
    for (const {folder,...item} of db.prepare(`SELECT f.folder,-c.id AS key,c.ref,c.direction,f.seq AS sequence FROM mail_copies c
      JOIN mail_filings f ON f.copy_id=c.id WHERE c.owner=? AND c.mailbox=? ORDER BY f.seq`).iterate(owner,box)) {
      byId.get(folder).items.push(item)
    }
    return all
  }
  function folderName(name) {
    requireThat(typeof name === 'string' && name.trim() && name.trim().length <= 40, '보관함 이름을 1~40자로 입력해 주세요.')
    return name.trim().normalize('NFC')
  }
  function createFolder(owner, box, name, importing) {
    name = folderName(name)
    const existing = folders(owner, box).find(f => f.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      requireThat(importing, '같은 이름의 보관함이 있습니다.', 409)
      return existing.id
    }
    const id = randomUUID()
    db.prepare('INSERT INTO mail_folders VALUES (?,?,?,?)').run(owner,box,id,name)
    return id
  }
  function copyId(owner, box, input) {
    requireThat(typeof input.ref === 'string' && digest.test(input.ref), '쪽지 식별 정보를 확인해 주세요.')
    const old = db.prepare('SELECT id FROM mail_copies WHERE owner=? AND mailbox=? AND ref=?').get(owner,box,input.ref)
    if (old) return old.id
    const m = input.message, rich = input.rich
    requireThat(m || !input.previous?.length, '다른 PC에서 보관이 해제되었습니다. 보관함을 새로고침해 주세요.', 409)
    requireThat(m && ['send','recv'].includes(m.direction) && ['title','body','whenText','peer','linkUrl'].every(k => typeof m[k] === 'string')
      && Number.isSafeInteger(m.memoId) && Array.isArray(m.attachments) && m.attachments.every(a => a && typeof a.name === 'string' && Number.isSafeInteger(a.size))
      && Array.isArray(m.receipts) && m.receipts.every(r => r && typeof r.recipient === 'string' && typeof r.receivedAt === 'string' && Number.isSafeInteger(r.memberKey))
      && [m.recipients,m.ccRecipients].every(list => Array.isArray(list) && list.every(r => r && typeof r.name === 'string'))
      && rich && typeof rich.html === 'string' && Array.isArray(rich.images) && rich.images.length <= 16
      && rich.images.every(image => typeof image === 'string' && (!image || /^data:image\/[a-z0-9.+-]+;base64,/i.test(image))), '보관할 쪽지 내용을 확인해 주세요.')
    const people = list => list.map(r => ({name:r.name, memberKey:Number.isSafeInteger(r.memberKey) ? r.memberKey : undefined}))
    const message = { originalKey:Number.isSafeInteger(m.originalKey) && m.originalKey > 0 ? m.originalKey : undefined,
      direction:m.direction, memoId:m.memoId, title:m.title, body:m.body, whenText:m.whenText, peer:m.peer,
      senderKey:Number.isSafeInteger(m.senderKey) ? m.senderKey : undefined, unread:false, recalled:m.recalled === true,
      linkUrl:/^(https?:\/\/|mailto:)/i.test(m.linkUrl) ? m.linkUrl : '', filePath:'', fileSessionId:'',
      attachments:m.attachments.map(a => ({name:a.name.split(/[\\/]/).pop(),size:a.size,kind:a.kind === 'image'?'image':'file',sourcePath:'',localPath:''})),
      recipients:people(m.recipients), ccRecipients:people(m.ccRecipients), receipts:m.receipts.map(r => ({
        memberKey:r.memberKey, recipient:r.recipient, received:r.received === true, receivedAt:r.receivedAt
      })) }
    const searchable = [m.title,m.body,m.peer,...message.receipts.map(r => r.recipient),...message.attachments.map(a => a.name)].join('\n').toLowerCase()
    return Number(db.prepare('INSERT INTO mail_copies(owner,mailbox,ref,direction,message,rich,search_text,has_files) VALUES(?,?,?,?,?,?,?,?)')
      .run(owner,box,input.ref,m.direction,JSON.stringify(message),JSON.stringify({html:rich.html,images:rich.images}),searchable,Number(message.attachments.length > 0)).lastInsertRowid)
  }
  return async function route(req,res,path,user) {
    if (req.method === 'GET' && path === '/api/mail-archives') {
      send(res,db.prepare('SELECT mailbox AS id,label FROM mail_accounts WHERE owner=? ORDER BY label,mailbox').all(user.id))
      return true
    }
    const match = /^\/api\/mail-archives\/([0-9a-f]{64})(?:\/(.*))?$/.exec(path)
    if (!match) return false
    const [,box,part=''] = match, owner = user.id
    if (req.method === 'GET' && !part) send(res,catalog(owner,box))
    else if (req.method === 'GET' && part.startsWith('folders/')) {
      const id = part.slice(8), params = new URL(req.url,'http://localhost').searchParams
      requireThat(folders(owner,box).some(f => f.id === id),'보관함을 찾을 수 없습니다.',404)
      const limit = Math.min(200,Math.max(1,Number(params.get('limit')) || 100))
      const before = Number(params.get('before')) || Number.MAX_SAFE_INTEGER
      requireThat(Number.isSafeInteger(limit) && Number.isSafeInteger(before),'쪽지 페이지가 올바르지 않습니다.')
      const rows = db.prepare(`SELECT -c.id AS key,c.ref,c.message,f.seq FROM mail_copies c JOIN mail_filings f ON c.id=f.copy_id
        WHERE c.owner=? AND c.mailbox=? AND f.folder=? AND f.seq<? AND c.has_files>=? AND instr(c.search_text,?)>0 ORDER BY f.seq DESC LIMIT ?`)
        .iterate(owner,box,id,before,Number(params.get('files')==='1'),(params.get('q')||'').toLowerCase(),limit+1)
      const fileInfo = db.prepare('SELECT position,digest,length(data) AS size FROM mail_backup_files WHERE copy_id=?')
      const messages = []
      let size = 0, cursor, hasMore = false
      for (const row of rows) {
        if (messages.length === limit || (messages.length && size+Buffer.byteLength(row.message)>8*1024*1024)) { hasMore=true; break }
        const message = JSON.parse(row.message)
        if (message.attachments.length) {
          for (const file of fileInfo.all(-row.key)) {
            const attachment = message.attachments[file.position]
            if (attachment) attachment.backup = { mailbox:box, digest:file.digest, size:file.size }
          }
        }
        messages.push({...message,key:row.key,archiveRef:row.ref,archiveMailbox:box})
        cursor=row.seq
        size+=Buffer.byteLength(row.message)
      }
      send(res,{messages,hasMore,nextBeforeKey:hasMore?cursor:undefined})
    } else if (req.method === 'GET' && /^content\/\d+$/.test(part)) {
      const row = db.prepare('SELECT rich FROM mail_copies WHERE owner=? AND mailbox=? AND id=?').get(owner,box,Number(part.slice(8)))
      requireThat(row,'보관한 쪽지를 찾을 수 없습니다.',404)
      send(res,JSON.parse(row.rich))
    } else if (req.method === 'POST' && ['create-folder','order-folders','rename-folder','delete-folder'].includes(part)) {
      const input = await body(req)
      requireThat(actor(req).id === owner && input && typeof input === 'object','보관함을 다시 선택해 주세요.')
      transaction(() => {
        const all = folders(owner,box)
        if (part === 'order-folders') {
          const current = all.map(f => f.id)
          requireThat(JSON.stringify(current) === JSON.stringify(input.previous),'보관함 순서가 변경되었습니다. 다시 시도해 주세요.',409)
          requireThat(Array.isArray(input.ids) && input.ids.length === current.length && new Set(input.ids).size === current.length && input.ids.every(id => current.includes(id)),'보관함 순서를 확인해 주세요.')
          const put = db.prepare('INSERT INTO mail_folder_settings(owner,mailbox,id,position) VALUES(?,?,?,?) ON CONFLICT(owner,mailbox,id) DO UPDATE SET position=excluded.position')
          input.ids.forEach((id,i) => put.run(owner,box,id,i))
          return
        }
        function saveStyle(id) {
          requireThat(['star','archive','bookmark','calendar','tasks','mail'].includes(input.icon) && ['blue','purple','green','orange','red','gray'].includes(input.color),'아이콘과 색상을 다시 선택해 주세요.')
          db.prepare('INSERT INTO mail_folder_settings(owner,mailbox,id,icon,color) VALUES(?,?,?,?,?) ON CONFLICT(owner,mailbox,id) DO UPDATE SET icon=excluded.icon,color=excluded.color').run(owner,box,id,input.icon,input.color)
        }
        if (part === 'create-folder') {
          saveStyle(createFolder(owner,box,input.name,false))
          if (typeof input.mailboxLabel === 'string' && input.mailboxLabel.trim()) db.prepare('INSERT OR IGNORE INTO mail_accounts VALUES(?,?,?)').run(owner,box,input.mailboxLabel.trim().slice(0,255))
          return
        }
        requireThat(typeof input.id === 'string','보관함을 다시 선택해 주세요.')
        const folder = all.find(f => f.id === input.id)
        requireThat(folder,'보관함을 찾을 수 없습니다.',404)
        requireThat(folder.name === input.previousName,'다른 PC에서 보관함 이름이 변경되었습니다.',409)
        if (part === 'rename-folder') {
          if (input.icon !== undefined || input.color !== undefined) {
            requireThat((folder.icon ?? null) === input.previousIcon && (folder.color ?? null) === input.previousColor,'다른 PC에서 보관함 모양이 변경되었습니다.',409)
            saveStyle(folder.id)
          }
          const name = folderName(input.name)
          requireThat(!all.some(f => f.id !== folder.id && f.name.toLowerCase() === name.toLowerCase()),'같은 이름의 보관함이 있습니다.',409)
          db.prepare('INSERT INTO mail_folders VALUES(?,?,?,?) ON CONFLICT(owner,mailbox,id) DO UPDATE SET name=excluded.name').run(owner,box,folder.id,name)
        } else {
          requireThat(folder.id !== important,'기본 보관함은 유지해야 합니다.')
          db.prepare('DELETE FROM mail_filings WHERE folder=? AND copy_id IN (SELECT id FROM mail_copies WHERE owner=? AND mailbox=?)').run(folder.id,owner,box)
          db.prepare('DELETE FROM mail_copies WHERE owner=? AND mailbox=? AND NOT EXISTS (SELECT 1 FROM mail_filings WHERE copy_id=mail_copies.id)').run(owner,box)
          db.prepare('DELETE FROM mail_folder_settings WHERE owner=? AND mailbox=? AND id=?').run(owner,box,folder.id)
          db.prepare('DELETE FROM mail_folders WHERE owner=? AND mailbox=? AND id=?').run(owner,box,folder.id)
        }
      })
      send(res,catalog(owner,box))
    } else if (['GET','POST'].includes(req.method) && /^backup-files\/[0-9a-f]{64}\/\d{1,6}$/.test(part)) {
      const [,ref,index] = part.split('/'), position = Number(index)
      const data = req.method === 'POST' ? await body(req,20*1024*1024,true) : undefined
      requireThat(actor(req).id === owner,'학교 계정이 변경되었습니다.',403)
      const record = db.prepare('SELECT id,message FROM mail_copies WHERE owner=? AND mailbox=? AND ref=?').get(owner,box,ref)
      const attachment = record && JSON.parse(record.message).attachments[position]
      requireThat(attachment,'첨부파일을 찾을 수 없습니다.',404)
      if (data) {
        requireThat(data.length && (!attachment.size || attachment.size === data.length),'첨부파일 크기가 다릅니다.')
        const checksum = createHash('sha256').update(data).digest('hex')
        requireThat(checksum === req.headers['x-content-sha256'],'첨부파일 전송 결과가 일치하지 않습니다.')
        const old = db.prepare('SELECT digest FROM mail_backup_files WHERE copy_id=? AND position=?').get(record.id,position)
        requireThat(!old || old.digest === checksum,'이미 다른 내용의 원본이 보관되어 있습니다.',409)
        if (!old) db.prepare('INSERT INTO mail_backup_files VALUES(?,?,?,?)').run(record.id,position,checksum,data)
        send(res,{added:!old,digest:checksum})
      } else {
        const file = db.prepare('SELECT data FROM mail_backup_files WHERE copy_id=? AND position=?').get(record.id,position)
        requireThat(file,'보관한 첨부 원본을 찾을 수 없습니다.',404)
        res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'})
        res.end(file.data)
      }
    } else if (req.method === 'POST' && part === 'backup-import') {
      const input = await body(req,32*1024*1024)
      requireThat(actor(req).id === owner && Array.isArray(input?.items) && input.items.length > 0 && input.items.length <= 50 &&
        typeof input.mailboxLabel === 'string' && input.mailboxLabel.length <= 255, '가져올 백업 내용을 확인해 주세요.')
      const added = transaction(() => {
        db.prepare('INSERT OR IGNORE INTO mail_accounts VALUES(?,?,?)').run(owner, box, input.mailboxLabel)
        const file = db.prepare('INSERT OR IGNORE INTO mail_filings(copy_id,folder) VALUES(?,?)')
        const destinations = new Map()
        let count = 0
        for (const item of input.items) {
          requireThat(item?.message && ['recv','send'].includes(item.message.direction), '쪽지 방향을 확인해 주세요.')
          const name = item.message.direction === 'recv' ? '가져온 받은 쪽지' : '가져온 보낸 쪽지'
          if (!destinations.has(name)) destinations.set(name, createFolder(owner,box,name,true))
          count += Number(file.run(copyId(owner,box,item),destinations.get(name)).changes)
        }
        return count
      })
      send(res,{ added })
    } else if (req.method === 'POST' && ['save','import'].includes(part)) {
      const input = await body(req,32*1024*1024)
      requireThat(actor(req).id === owner && input && typeof input === 'object','계정을 다시 확인해 주세요.')
      transaction(() => {
        if (typeof input.mailboxLabel === 'string' && input.mailboxLabel.trim()) {
          db.prepare('INSERT OR IGNORE INTO mail_accounts VALUES(?,?,?)').run(owner,box,input.mailboxLabel.trim().slice(0,255))
        }
        if (part === 'import') {
          requireThat(digest.test(input.operation),'이전할 보관 기록이 올바르지 않습니다.')
          if (!db.prepare('INSERT OR IGNORE INTO mail_archive_imports VALUES(?,?,?)').run(owner,box,input.operation).changes) return
          const folder = input.defaultFolder ? important : createFolder(owner,box,input.folderName,true)
          if (input.ref) db.prepare('INSERT OR IGNORE INTO mail_filings(copy_id,folder) VALUES(?,?)').run(copyId(owner,box,input),folder)
          return
        }
        const chosen = input.folderIds
        const allowed = new Set(folders(owner,box).map(f => f.id))
        requireThat(Array.isArray(chosen) && chosen.every(id => folderId.test(id) && allowed.has(id)), '보관함을 다시 선택해 주세요.')
        const id = copyId(owner,box,input)
        const previous = db.prepare('SELECT folder FROM mail_filings WHERE copy_id=?').all(id).map(r=>r.folder).sort()
        requireThat(Array.isArray(input.previous) && JSON.stringify(previous) === JSON.stringify([...new Set(input.previous)].sort()), '다른 PC에서 보관함이 변경되었습니다. 보관함을 새로고침해 주세요.',409)
        const selected = new Set(chosen)
        if (input.newFolderName !== undefined) selected.add(createFolder(owner,box,input.newFolderName,false))
        for (const old of previous) if (!selected.has(old)) db.prepare('DELETE FROM mail_filings WHERE copy_id=? AND folder=?').run(id,old)
        for (const f of selected) db.prepare('INSERT OR IGNORE INTO mail_filings(copy_id,folder) VALUES(?,?)').run(id,f)
        if (!selected.size) db.prepare('DELETE FROM mail_copies WHERE id=?').run(id)
      })
      send(res,part === 'import' ? {ok:true} : catalog(owner,box))
    } else requireThat(false,'보관함 요청을 확인해 주세요.',404)
    return true
  }
}
