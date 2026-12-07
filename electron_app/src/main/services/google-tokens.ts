import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

type Tokens = Record<string, unknown>
const format = 'coolcalendar-google-token-v1'

function requireEncryption(): void {
  if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
    throw new Error('Google 인증 정보를 안전하게 저장할 수 없습니다. 운영체제의 보안 저장소를 확인해 주세요.')
  }
}

export function writeGoogleTokens(path: string, tokens: Tokens): void {
  requireEncryption()
  const ciphertext = safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ format, ciphertext }), { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function readGoogleTokens(path: string): Tokens {
  if (!path || !existsSync(path)) return {}
  requireEncryption()
  try {
    const stored = JSON.parse(readFileSync(path, 'utf8'))
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid token file')
    if (stored.format === format) {
      const tokens = JSON.parse(safeStorage.decryptString(Buffer.from(stored.ciphertext, 'base64')))
      if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) throw new Error('Invalid tokens')
      return tokens
    }
    // Migrate recognized legacy credentials atomically; never interpret damaged
    // ciphertext as an empty token and overwrite the only refresh credential.
    if (stored.format || stored.ciphertext || !['access_token', 'token', 'refresh_token'].some(key => typeof stored[key] === 'string')) {
      throw new Error('Unrecognized token file')
    }
    writeGoogleTokens(path, stored)
    return stored
  } catch {
    throw new Error('Google 인증 정보를 읽을 수 없습니다. 원본 파일은 유지했습니다. 이 Windows 계정에서 다시 연결해 주세요.')
  }
}
