import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function installedProfilePath(root: string, resources: string): string {
  let id: string
  try { id = readFileSync(join(resources, 'install-profile.txt'), 'utf8').trim() }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return join(root, 'profiles', 'unpacked')
    throw error
  }
  if (id === 'legacy') return root // First automatic update from a release without an install ID.
  if (!/^\d{1,20}$/.test(id)) throw new Error('설치 프로필을 확인할 수 없습니다.')
  return join(root, 'profiles', id)
}
