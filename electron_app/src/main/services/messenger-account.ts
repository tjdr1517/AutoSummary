import { app, safeStorage } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import type { MessengerAccount, MessengerLoginInput } from '../../shared/types'
import { dataPath } from './config'

export interface MessengerAccountSettings {
  account: MessengerAccount
  autoLogin?: boolean
  encryptedPassword?: string
}

export function validateMessengerLogin(input: MessengerLoginInput): MessengerLoginInput {
  const host = typeof input?.host === 'string' ? input.host.trim().toLowerCase() : ''
  const officeId = typeof input?.officeId === 'string' ? input.officeId.trim() : ''
  const password = typeof input?.password === 'string' ? input.password : ''
  if (host.length > 253 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) {
    throw new Error('쿨메신저 서버의 호스트 이름 또는 IPv4 주소를 입력해 주세요.')
  }
  if (!officeId || officeId.length > 128 || !password || password.length > 256 || /[\u0000-\u001f]/.test(officeId + password)) {
    throw new Error('쿨메신저 아이디와 비밀번호를 확인해 주세요.')
  }
  return { host, officeId, password, remember: input.remember === true, rememberPassword: input.rememberPassword === true }
}

export function loadMessengerAccount(): MessengerAccountSettings | undefined {
  try {
    const raw = JSON.parse(readFileSync(dataPath('messenger-account.json'), 'utf8')) as MessengerAccountSettings
    if (typeof raw.account?.host !== 'string' || typeof raw.account.officeId !== 'string') throw new Error('Invalid account')
    const { host, officeId } = raw.account
    return { account: { host, officeId }, autoLogin: raw.autoLogin !== false, encryptedPassword: typeof raw.encryptedPassword === 'string' ? raw.encryptedPassword : undefined }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return { account: { host: '', officeId: '' } }
  }
}

export function saveMessengerAccount(settings: MessengerAccountSettings): void {
  saveAccountFile(dataPath('messenger-account.json'), settings)
}

function saveAccountFile(path: string, settings: unknown): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(settings), { encoding: 'utf8', flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

// Numeric member IDs are local to each CoolMessenger server. Keep names and
// sent-message history out of this file and resolve IDs against the live roster.
export function recipientScope(account: MessengerAccount): string {
  return createHash('sha256').update(JSON.stringify([account.host.trim().toLowerCase(), account.officeId.trim()])).digest('hex')
}

export function loadRecipientFavorites(scope: string): number[] {
  try {
    const saved: unknown = JSON.parse(readFileSync(dataPath('recipient-favorites', scope + '.json'), 'utf8'))
    if (Array.isArray(saved)) return [...new Set(saved.filter(key => Number.isSafeInteger(key) && key > 0))]
  } catch { /* First use or an unreadable preference must not prevent login. */ }
  return []
}

export function saveRecipientFavorites(scope: string, keys: number[]): void {
  mkdirSync(dataPath('recipient-favorites'), { recursive: true })
  saveAccountFile(dataPath('recipient-favorites', scope + '.json'), keys)
}

export function protectMessengerPassword(password: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 보안 저장소를 사용할 수 없습니다. 로그인 상태 유지를 해제하고 다시 시도해 주세요.')
  return safeStorage.encryptString(password).toString('base64')
}

export function readMessengerPassword(settings: MessengerAccountSettings): string {
  if (!settings.encryptedPassword || !safeStorage.isEncryptionAvailable()) return ''
  try {
    return safeStorage.decryptString(Buffer.from(settings.encryptedPassword, 'base64'))
  } catch {
    return ''
  }
}

export function matchesMessengerUdb(path: string, officeId: string): boolean {
  if (extname(path).toLowerCase() !== '.udb' || basename(path, extname(path)).toLowerCase() !== officeId.toLowerCase()) return false
  try {
    const stat = statSync(path)
    return stat.isFile() && stat.size > 0
  } catch {
    return false
  }
}

export function messengerMailbox(account: MessengerAccount, registryHost: string, configuredPath: string, mailboxRoot: string): { path: string; managed: boolean } {
  const host = account.host.toLowerCase()
  const canUseGentooMailbox = !registryHost || host === registryHost.toLowerCase()
  if (canUseGentooMailbox) {
    if (matchesMessengerUdb(configuredPath, account.officeId)) return { path: configuredPath, managed: false }
    if (!/[<>:"/\\|?*]/.test(account.officeId)) {
      const memoDirectory = !app.isPackaged && app.commandLine.hasSwitch('school-ui-test')
        ? dataPath('gentoo-memo')
        : join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'CoolMessenger', 'Memo')
      const path = join(memoDirectory, `${account.officeId}.udb`)
      if (matchesMessengerUdb(path, account.officeId)) return { path, managed: false }
    }
  }
  const key = createHash('sha256').update(JSON.stringify([host, account.officeId.toLowerCase()])).digest('hex')
  const path = join(mailboxRoot, 'messenger-mailboxes', key, 'mail.udb')
  mkdirSync(dirname(path), { recursive: true })
  return { path, managed: true }
}
