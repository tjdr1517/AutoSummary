import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { maxReleaseBytes, readReleasePublicKey, releaseFilename, releaseVersionPattern, verifyRelease } from './release-signing.mjs'

function newer(version, previous) {
  const before = previous.split('.').map(Number)
  for (const [index, part] of version.split('.').map(Number).entries()) {
    if (part !== before[index]) return part > before[index]
  }
  return false
}

export function releaseRoutes({ db, directory, publicKey, authorize, requireThat, body, send, transaction, published }) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_releases (
    id TEXT PRIMARY KEY, version TEXT NOT NULL, sha512 TEXT NOT NULL, size INTEGER NOT NULL,
    notes TEXT NOT NULL, published TEXT, signature TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS app_release_versions ON app_releases(version) WHERE published IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS app_release_candidate ON app_releases((1)) WHERE published IS NULL;`)
  if (!db.prepare('PRAGMA table_info(app_releases)').all().some(column => column.name === 'signature')) {
    db.exec('ALTER TABLE app_releases ADD COLUMN signature TEXT')
  }
  let uploading = false
  const candidate = () => db.prepare('SELECT * FROM app_releases WHERE published IS NULL').get()
  const current = () => db.prepare('SELECT * FROM app_releases WHERE published IS NOT NULL ORDER BY rowid DESC LIMIT 1').get()
  const status = () => ({ current: current() || null, candidate: candidate() || null })
  function checkVersion(version) {
    requireThat(releaseVersionPattern.test(version), '정식 버전 번호를 확인해 주세요.')
    requireThat(newer(version, current()?.version || '0.0.0'), '현재 정식 버전보다 높은 버전이 필요합니다.', 409)
  }
  function requireSigned(release) {
    try {
      publicKey ??= readReleasePublicKey(readFileSync(new URL('./release-signing-public.pem', import.meta.url)))
    } catch {
      requireThat(false, '서버에 교무.zip 배포 공개키를 배치해 주세요.', 503)
    }
    try { return verifyRelease(release, publicKey) } catch {
      requireThat(false, '배포 서명을 확인할 수 없습니다. 같은 배포 키로 만든 파일을 선택하세요.')
    }
  }
  async function upload(req, res) {
    const version = String(req.headers['x-release-version'] || '')
    checkVersion(version)
    const expected = req.headers['x-release-sha512']
    let notes
    try { notes = decodeURIComponent(req.headers['x-release-notes'] || '') } catch { requireThat(false, '변경 내용의 인코딩을 확인해 주세요.') }
    requireThat(notes.length <= 500, '변경 내용은 500자 이내로 입력해 주세요.')
    const size = Number(req.headers['content-length'])
    requireThat(Number.isSafeInteger(size) && size > 2 && size <= maxReleaseBytes, '설치 파일은 512 MB 이내여야 합니다.', 413)
    const { signature } = requireSigned({ version, sha512: expected, size, signature: req.headers['x-release-signature'] })
    requireThat(!uploading, '다른 설치 파일을 등록하고 있습니다.', 409)
    mkdirSync(directory, { recursive: true })
    const id = randomUUID(), file = join(directory, id), temp = file + '.part'
    const digest = createHash('sha512')
    let received = 0, magic = '', committed = false
    uploading = true
    try {
      const meter = new Transform({ transform(chunk, _, callback) {
        if (magic.length < 2) magic += chunk.subarray(0, 2 - magic.length).toString('latin1')
        received += chunk.length
        digest.update(chunk)
        callback(null, chunk)
      } })
      await pipeline(req, meter, createWriteStream(temp, { flags: 'wx' }))
      requireThat(received === size && magic === 'MZ' && digest.digest('base64') === expected, '배포 파일의 설치 내용이 서명 정보와 맞지 않습니다.')
      authorize(req)
      checkVersion(version)
      await rename(temp, file)
      const old = transaction(() => {
        checkVersion(version)
        const old = candidate()
        db.prepare('DELETE FROM app_releases WHERE published IS NULL').run()
        db.prepare('INSERT INTO app_releases (id,version,sha512,size,notes,signature) VALUES (?,?,?,?,?,?)').run(id, version, expected, size, notes, signature)
        return old
      })
      committed = true
      if (old) await rm(join(directory, old.id), { force: true }).catch(() => {})
      send(res, status(), 201)
    } finally {
      uploading = false
      await rm(temp, { force: true }).catch(() => {})
      if (!committed) await rm(file, { force: true }).catch(() => {})
    }
  }
  async function download(req, res, row) {
    requireThat(row, '설치 파일을 찾을 수 없습니다.', 404)
    const handle = await open(join(directory, row.id), 'r')
    try {
      requireThat((await handle.stat()).size === row.size, '서버의 설치 파일을 확인해 주세요.', 503)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': row.size,
        'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${releaseFilename(row.version)}"; filename*=UTF-8''${encodeURIComponent(`교무.zip-${row.version}-Setup.exe`)}` })
      if (req.method === 'HEAD') res.end()
      else await pipeline(handle.createReadStream(), res)
    } finally { await handle.close() }
  }
  return async function route(req, res, path) {
    if (req.method === 'GET' && ['/admin/releases', '/admin/releases.js', '/admin/releases.css', '/admin/releases.png'].includes(path)) {
      const extension = path.split('.').pop()
      const [asset, mime] = extension === 'png' ? ['png', 'image/png'] : extension === 'js' ? ['js', 'text/javascript'] : extension === 'css' ? ['css', 'text/css'] : ['html', 'text/html']
      const bytes = readFileSync(new URL(`./release-admin.${asset}`, import.meta.url))
      res.writeHead(200, { 'Content-Type': asset === 'png' ? mime : mime + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" })
      return res.end(bytes)
    }
    if (path === '/updates/latest-signed.json' && req.method === 'GET') {
      const row = current()
      requireThat(row?.signature, '아직 서명된 정식 버전이 없습니다.', 404)
      const { version, sha512, size, signature } = row
      return send(res, { version, sha512, size, signature })
    }
    if (path === '/updates/latest.yml' && req.method === 'GET') {
      const row = current()
      requireThat(row, '아직 정식 배포한 버전이 없습니다.', 404)
      const name = releaseFilename(row.version)
      // JSON is valid YAML. Only server-generated paths and verified hashes enter the feed.
      return send(res, { version: row.version, files: [{ url: name, sha512: row.sha512, size: row.size }],
        path: name, sha512: row.sha512, releaseNotes: row.notes, releaseDate: row.published })
    }
    const artifact = /^\/updates\/CoolCalendar-([\d.]+)-Setup\.exe$/.exec(path)
    if (artifact && ['GET', 'HEAD'].includes(req.method)) {
      return download(req, res, db.prepare('SELECT * FROM app_releases WHERE version=? AND published IS NOT NULL').get(artifact[1]))
    }
    authorize(req)
    if (path === '/api/releases' && req.method === 'GET') return send(res, status())
    if (path === '/api/releases/candidate' && req.method === 'PUT') return upload(req, res)
    if (path === '/api/releases/candidate' && req.method === 'GET') {
      const row = candidate()
      requireThat(row && row.id === new URL(req.url, 'http://localhost').searchParams.get('id'), '후보가 변경되었습니다. 화면을 새로고침하세요.', 409)
      return download(req, res, row)
    }
    if (path === '/api/releases/publish' && req.method === 'POST') {
      const { id } = await body(req)
      authorize(req)
      const row = candidate()
      if (id && current()?.id === id) return send(res, status())
      requireThat(row && row.id === id, '후보가 변경되었습니다. 화면을 새로고침하세요.', 409)
      checkVersion(row.version)
      requireSigned(row)
      db.prepare('UPDATE app_releases SET published=? WHERE id=?').run(new Date().toISOString(), row.id)
      published(row.version)
      return send(res, status())
    }
    requireThat(false, '지원하지 않는 요청입니다.', 404)
  }
}

