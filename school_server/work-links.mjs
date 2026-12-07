const icons = new Set(['link','home','file','tasks','calendar','mail','people','announcement','star','clock'])
const colors = new Set(['purple','blue','teal','green','amber','rose','slate'])
const layouts = new Set(['cards','compact','wide','list'])

export function installWorkLinks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_links (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL,
      url TEXT NOT NULL, description TEXT NOT NULL, icon TEXT NOT NULL, color TEXT NOT NULL,
      position INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS work_links_position ON work_links(position);
    CREATE TABLE IF NOT EXISTS work_link_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), layout TEXT NOT NULL, revision INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO work_link_settings VALUES(1,'cards',0);
  `)
}

export function schoolWorkLinks({db, actor, body, requireThat, send, text, transaction, uuid}) {
  const settings = db.prepare('SELECT layout,revision FROM work_link_settings WHERE id=1')
  const entries = db.prepare(`SELECT l.id,l.owner AS ownerId,u.name AS ownerName,l.title,l.url,l.description,l.icon,l.color,l.version
    FROM work_links l JOIN users u ON u.id=l.owner ORDER BY l.position,l.id`)
  const find = db.prepare('SELECT * FROM work_links WHERE id=?')
  const bump = db.prepare('UPDATE work_link_settings SET revision=revision+1 WHERE id=1')
  const position = db.prepare('UPDATE work_links SET position=? WHERE id=?')

  function authorize(link,user) {
    requireThat(link, '링크를 찾을 수 없습니다.', 404)
    requireThat(link.owner === user.id || user.role === 'admin', '등록자와 관리자만 이 링크를 변경할 수 있습니다.', 403)
  }
  function fields(input) {
    const title = text(input.title,'링크 이름',120)
    const address = text(input.url,'웹 주소',4096)
    const url = URL.parse(address)
    requireThat(/^https?:\/\/[^/\\]/i.test(address) && url && !url.username && !url.password && url.href.length <= 4096, 'http 또는 https 웹 주소를 입력해 주세요.')
    const description = text(input.description ?? '', '설명', 500, true)
    const icon = input.icon ?? 'link', color = input.color ?? 'purple'
    requireThat(icons.has(icon) && colors.has(color),'아이콘과 색상을 확인해 주세요.')
    return [title,url.href,description,icon,color]
  }
  function arrange(user,input) {
    const {layout,revision} = settings.get()
    requireThat(input.revision === revision,'목록이 변경되었습니다. 배치 편집을 닫고 다시 시도해 주세요.',409)
    requireThat(layouts.has(input.layout) && Array.isArray(input.moves),'배치 설정을 확인해 주세요.')
    requireThat(input.layout === layout || user.role === 'admin','학교 전체 보기 방식은 관리자만 변경할 수 있습니다.',403)
    if (!input.moves.length) {
      if (input.layout === layout) return false
      db.prepare('UPDATE work_link_settings SET layout=? WHERE id=1').run(input.layout)
      return true
    }
    const ordered = db.prepare('SELECT id,owner,position FROM work_links ORDER BY position,id').all()
    const byId = new Map(ordered.map(row => [row.id,row]))
    for (const move of input.moves) {
      requireThat(move && typeof move === 'object','이동할 링크를 확인해 주세요.')
      const link = byId.get(move.id)
      authorize(link,user)
      requireThat(move.before === null || (move.before !== move.id && byId.has(move.before)),'이동할 위치를 확인해 주세요.')
      ordered.splice(ordered.indexOf(link),1)
      const at = move.before === null ? ordered.length : ordered.indexOf(byId.get(move.before))
      ordered.splice(at,0,link)
    }
    ordered.forEach((link,index) => { if (link.position !== index) position.run(index,link.id) })
    db.prepare('UPDATE work_link_settings SET layout=? WHERE id=1').run(input.layout)
    return true
  }
  function mutate(user,input) {
    if (input.action === 'arrange') {
      if (!arrange(user,input)) return
    } else if (input.action === 'create') {
      const id = uuid(input.requestId)
      const values = fields(input)
      const existing = find.get(id)
      if (existing) {
        requireThat(existing.owner === user.id && ['title','url','description','icon','color'].every((field,i) => existing[field] === values[i]),'이미 처리된 등록 요청입니다.',409)
        return
      }
      db.prepare(`INSERT INTO work_links(id,owner,title,url,description,icon,color,position)
        VALUES(?,?,?,?,?,?,?,(SELECT COALESCE(MIN(position),0)-1 FROM work_links))`).run(id,user.id,...values)
    } else {
      requireThat(input.action === 'edit' || input.action === 'remove','링크 요청을 확인해 주세요.')
      const id = uuid(input.id), link = find.get(id)
      authorize(link,user)
      requireThat(link.version === input.version,'링크가 변경되었습니다. 최신 내용을 확인하고 다시 시도해 주세요.',409)
      if (input.action === 'remove') db.prepare('DELETE FROM work_links WHERE id=?').run(id)
      else db.prepare('UPDATE work_links SET title=?,url=?,description=?,icon=?,color=?,version=version+1 WHERE id=?').run(...fields(input),id)
    }
    bump.run()
  }
  return {
    revision: () => settings.get().revision,
    async handle(req,res) {
      requireThat(['GET','POST'].includes(req.method),'지원하지 않는 요청입니다.',405)
      const input = req.method === 'POST' ? await body(req,1024*1024) : undefined
      const user = actor(req)
      if (req.headers['x-school-user']) requireThat(req.headers['x-school-user'] === user.id,'학교 계정이 변경되었습니다.',409)
      if (input) transaction(() => mutate(user,input))
      send(res,{...settings.get(),links:entries.all()})
    }
  }
}
