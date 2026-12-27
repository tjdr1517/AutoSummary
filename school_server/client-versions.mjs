import { releaseVersionPattern } from './release-signing.mjs'

// A profile survives app updates and new login sessions. Never use a machine
// name, IP, access token or username supplied by the client as its identity.
export function installClientVersions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS client_versions (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile TEXT NOT NULL, version TEXT NOT NULL, development INTEGER NOT NULL,
    seen_at INTEGER NOT NULL, PRIMARY KEY(user_id,profile)
  )`)
}

export function clientReporter(db) {
  const save = db.prepare(`INSERT INTO client_versions(user_id,profile,version,development,seen_at)
    VALUES(?,?,?,?,?) ON CONFLICT(user_id,profile) DO UPDATE SET
      version=excluded.version,development=excluded.development,seen_at=excluded.seen_at
    WHERE version<>excluded.version OR development<>excluded.development OR seen_at<=excluded.seen_at-300000`)
  // Bound the number of old installations kept after reinstalls.
  const trim = db.prepare(`DELETE FROM client_versions WHERE rowid IN
    (SELECT rowid FROM client_versions WHERE user_id=? ORDER BY seen_at DESC,rowid DESC LIMIT -1 OFFSET 10)`)
  return (userId, headers) => {
    const profile = headers['x-gyomu-profile']
    const raw = headers['x-gyomu-version']
    if (typeof profile !== 'string' || !/^[a-f0-9]{64}$/.test(profile) || typeof raw !== 'string') return
    const development = raw.endsWith('-dev')
    const version = development ? raw.slice(0,-4) : raw
    if (!releaseVersionPattern.test(version)) return
    let next = 0
    const report = () => {
      const time = Date.now()
      if (time < next) return
      next = time + 300000
      try {
        if (save.run(userId,profile,version,Number(development),time).changes) trim.run(userId)
      } catch (error) { console.warn('교무.zip 버전 기록 실패', error.message) }
    }
    report()
    return report
  }
}

// Shared by the local read-only server console and the authenticated admin overview.
export function clientVersions(db) {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
  const published = hasTable.get('app_releases')
    ? db.prepare('SELECT version FROM app_releases WHERE published IS NOT NULL ORDER BY rowid DESC LIMIT 1').get()?.version : undefined
  const supported = !!hasTable.get('client_versions')
  const rows = supported ? db.prepare(`SELECT user_id AS userId,version,development,seen_at AS seenAt
    FROM client_versions ORDER BY seen_at DESC,rowid DESC`).all() : []
  return { published, supported, reports: rows.map(({userId,version,development,seenAt}) => {
    const status = development ? 'development' : !published ? 'unpublished' : version === published ? 'current'
      : version.localeCompare(published,'en',{numeric:true}) < 0 ? 'outdated' : 'newer'
    return { userId, version, status, seenAt }
  }) }
}
