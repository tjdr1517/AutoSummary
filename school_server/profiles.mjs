import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

export function installProfiles(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id), extension TEXT NOT NULL DEFAULT '',
    assignment TEXT NOT NULL DEFAULT 'unset', grade INTEGER, classroom INTEGER,
    job_title TEXT NOT NULL DEFAULT '', avatar BLOB, avatar_version TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1
  ); PRAGMA user_version=10`)
}

export function profileSummary(row) {
  return { extension: row.extension || '', assignment: row.assignment || 'unset', grade: row.grade ?? null,
    classroom: row.classroom ?? null, jobTitle: row.job_title || '', avatarVersion: row.avatar_version || '', version: row.profile_version || 0 }
}

// Only small, non-interlaced RGB/RGBA PNGs are served. Decode the bounded pixel
// stream, verify chunk checksums, and discard metadata supplied by the client.
function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function photo(value, requireThat) {
  if (value === null) return null
  requireThat(typeof value === 'string' && value.startsWith('data:image/png;base64,') && value.length <= 270_000, '프로필 사진은 192KB 이하의 PNG로 저장해 주세요.')
  const encoded = value.slice(22)
  requireThat(/^[A-Za-z0-9+/]+={0,2}$/.test(encoded), '프로필 사진 형식이 올바르지 않습니다.')
  const bytes = Buffer.from(encoded, 'base64')
  requireThat(bytes.length <= 192 * 1024 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'PNG 사진이 필요합니다.')
  const kept = [bytes.subarray(0, 8)], data = []
  let width, height, channels, ended = false, seenHeader = false
  for (let offset = 8; offset < bytes.length;) {
    requireThat(offset + 12 <= bytes.length, '사진 데이터가 손상되었습니다.')
    const length = bytes.readUInt32BE(offset), end = offset + length + 12
    requireThat(end <= bytes.length && length <= 192 * 1024, '사진 데이터가 손상되었습니다.')
    const type = bytes.toString('ascii', offset + 4, offset + 8), chunk = bytes.subarray(offset, end)
    requireThat(crc32(bytes.subarray(offset + 4, end - 4)) === bytes.readUInt32BE(end - 4), '사진 데이터가 손상되었습니다.')
    if (!seenHeader) requireThat(type === 'IHDR', '사진 헤더가 없습니다.')
    if (type === 'IHDR') {
      requireThat(!seenHeader && length === 13, '사진 헤더가 올바르지 않습니다.')
      width = bytes.readUInt32BE(offset + 8); height = bytes.readUInt32BE(offset + 12)
      requireThat(width > 0 && height > 0 && width <= 256 && height <= 256 && bytes[offset + 16] === 8 && [2, 6].includes(bytes[offset + 17]) && bytes[offset + 18] === 0 && bytes[offset + 19] === 0 && bytes[offset + 20] === 0, '사진을 256×256 이하로 변환해 주세요.')
      channels = bytes[offset + 17] === 6 ? 4 : 3; seenHeader = true; kept.push(chunk)
    } else if (type === 'IDAT') { data.push(bytes.subarray(offset + 8, end - 4)); kept.push(chunk) }
    else if (type === 'IEND') {
      requireThat(length === 0 && end === bytes.length && data.length > 0, '사진 데이터가 손상되었습니다.')
      kept.push(chunk); ended = true
    } else requireThat(/^[a-z]/.test(type), '지원하지 않는 PNG 사진입니다.')
    offset = end
  }
  requireThat(ended, '사진 데이터가 손상되었습니다.')
  const stride = width * channels + 1, expected = stride * height
  let pixels
  try { pixels = inflateSync(Buffer.concat(data), { maxOutputLength: expected }) } catch { requireThat(false, '사진 데이터가 손상되었거나 너무 큽니다.') }
  requireThat(pixels.length === expected, '사진 크기가 올바르지 않습니다.')
  for (let row = 0; row < height; row++) requireThat(pixels[row * stride] <= 4, '사진 필터가 올바르지 않습니다.')
  return Buffer.concat(kept)
}

export function profileService({ db, requireThat, text }) {
  const columns = 'u.*,p.extension,p.assignment,p.grade,p.classroom,p.job_title,p.avatar_version,p.version AS profile_version'
  const get = db.prepare(`SELECT ${columns} FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?`)
  const list = db.prepare(`SELECT ${columns} FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id ORDER BY u.department,u.name`)
  function prepare(input, userId, requireVersion = true) {
    requireThat(input && typeof input === 'object' && !Array.isArray(input), '프로필 정보를 확인해 주세요.')
    requireThat(Object.keys(input).every(key => ['extension', 'assignment', 'grade', 'classroom', 'jobTitle', 'avatar', 'version'].includes(key)), '변경할 수 없는 프로필 항목입니다.')
    const old = get.get(userId), current = profileSummary(old || {})
    if (requireVersion) requireThat(Number.isInteger(input.version) && input.version === current.version, '다른 곳에서 프로필을 수정했습니다. 창을 닫고 다시 열어 주세요.', 409)
    const extension = text(input.extension ?? current.extension, '내선번호', 20, true)
    requireThat(/^[0-9+#*() -]*$/.test(extension), '내선번호는 숫자와 전화번호 기호만 입력해 주세요.')
    const assignment = input.assignment ?? current.assignment
    requireThat(['unset', 'homeroom', 'assistant', 'none'].includes(assignment), '담임 구분을 확인해 주세요.')
    let grade = null, classroom = null
    if (['homeroom', 'assistant'].includes(assignment)) {
      grade = input.grade === undefined ? current.grade : input.grade
      classroom = input.classroom === undefined ? current.classroom : input.classroom
      requireThat(Number.isInteger(grade) && grade >= 1 && grade <= 6 && Number.isInteger(classroom) && classroom >= 1 && classroom <= 99, '담임·부담임은 학년(1~6)과 반(1~99)을 입력해 주세요.')
    }
    const jobTitle = text(input.jobTitle ?? current.jobTitle, '담당 업무', 80, true)
    const avatar = input.avatar === undefined ? undefined : photo(input.avatar, requireThat)
    return { extension, assignment, grade, classroom, jobTitle, avatar, version: current.version }
  }
  function save(userId, value) {
    const current = profileSummary(get.get(userId) || {})
    requireThat(current.version === value.version, '프로필이 변경되었습니다. 다시 불러와 주세요.', 409)
    db.prepare(`INSERT INTO user_profiles(user_id,extension,assignment,grade,classroom,job_title) VALUES(?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET extension=excluded.extension,assignment=excluded.assignment,grade=excluded.grade,classroom=excluded.classroom,job_title=excluded.job_title,version=user_profiles.version+1`)
      .run(userId, value.extension, value.assignment, value.grade, value.classroom, value.jobTitle)
    if (value.avatar !== undefined) db.prepare('UPDATE user_profiles SET avatar=?,avatar_version=? WHERE user_id=?').run(value.avatar, value.avatar ? createHash('sha256').update(value.avatar).digest('hex') : '', userId)
  }
  function avatar(userId, user) {
    const row = db.prepare('SELECT u.active,p.avatar FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?').get(userId)
    requireThat(row && (row.active || user.role === 'admin'), '프로필 사진을 찾을 수 없습니다.', 404)
    return { dataUrl: row.avatar ? `data:image/png;base64,${Buffer.from(row.avatar).toString('base64')}` : '' }
  }
  return { get: id => get.get(id), list: () => list.all(), prepare, save, avatar }
}
