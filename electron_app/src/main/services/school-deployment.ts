import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { normalizeSchoolUrl } from '../../../../school_server/school-address.mjs'

let profile: { url: string; ca?: string } | undefined

export function bundledSchoolUrl(): string {
  if (profile) return profile.url
  try {
    const file = app.isPackaged ? join(process.resourcesPath, 'school-deployment', 'school-deployment.json')
      : process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE || join(__dirname, '../../build/generated-school/school-deployment.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const url = new URL(raw.serverUrl)
    profile = { url: normalizeSchoolUrl(url.href, url.hostname), ca: raw.certificateAuthority }
  } catch { /* A dev checkout may not have a generated deployment yet. */ }
  return profile?.url || ''
}

export function schoolClientCA(): string | undefined {
  bundledSchoolUrl()
  if (profile?.ca || app.isPackaged || process.env.COOLCALENDAR_DEV_SCHOOL_PROFILE) return profile?.ca
  try {
    const file = resolve(__dirname, '../../../school_server/server.json')
    const config = JSON.parse(readFileSync(file, 'utf8'))
    if (config.tls?.certFile) return config.tls.caFile ? readFileSync(resolve(dirname(file), config.tls.caFile), 'utf8') : undefined
    return readFileSync(join(dirname(resolve(dirname(file), config.database || 'data/school.sqlite')), 'school-tls/ca.pem'), 'utf8')
  } catch { return undefined }
}

export function schoolHostname(): string | undefined {
  const url = bundledSchoolUrl()
  return url ? new URL(url).hostname : undefined
}
