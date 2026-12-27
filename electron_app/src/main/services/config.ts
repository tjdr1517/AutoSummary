import { app, safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppConfig, ConfigSecret, RendererConfig, WindowBounds } from '../../shared/types'
import { normalizeNotificationStyle } from '../../shared/notification-style'

const CONFIG_NAME = 'config.json'
const secretKeys = ['openaiApiKey', 'googleOauthClientSecret'] as const
type StoredSecrets = Partial<Record<ConfigSecret, { value: string; encoded: string }>>
let storedSecrets: StoredSecrets = {}
let storedSecretsPath = ''
const rendererConfigs = new WeakMap<AppConfig, RendererConfig>()

export function rendererConfig(config: AppConfig): RendererConfig {
  const existing = rendererConfigs.get(config)
  if (existing) return existing
  const projected: RendererConfig = {
    ...config, openaiApiKey: '', googleOauthClientSecret: '',
    hasOpenaiApiKey: Boolean(config.openaiApiKey),
    hasGoogleOauthClientSecret: Boolean(config.googleOauthClientSecret)
  }
  rendererConfigs.set(config, projected)
  return projected
}

export function dataPath(...parts: string[]): string {
  return join(app.getPath('userData'), ...parts)
}

export function configPath(): string {
  return dataPath(CONFIG_NAME)
}

function defaultConfig(): AppConfig {
  return {
    dbPath: '',
    eventDir: dataPath('events'),
    refreshSeconds: 15,
    autoSaveAttachments: false,
    attachmentSaveDir: join(app.getPath('downloads'), '교무.zip'),
    attachmentAutoSaveLastMessageKey: 0,
    messageStateDbId: '',
    recallProtocolVersion: 3,
    recalledMemoIds: [],
    uiTheme: 'light',
    uiFontFamily: 'coolcalendar',
    uiFontScale: 110,
    messageDensity: 'comfortable',
    mailWindowMode: 'integrated',
    popupReaderMode: 'window',
    memoNotifications: true,
    memoReminderMinutes: 5,
    ...normalizeNotificationStyle(),
    overlayEnabled: false,
    messageAnalysisEnabled: false,
    overlayTheme: 'black',
    overlayOpacity: 72,
    overlayFontScale: 100,
    openaiApiKey: '',
    openaiModel: 'gpt-5.4-mini',
    aiAutoEnabled: false,
    aiEventSuggestionPopup: false,
    aiLastProcessedMessageKey: 0,
    aiProcessingCursors: {},
    googleCalendarEnabled: false,
    googleCalendarId: 'primary',
    googleCredentialsPath: dataPath('google_credentials.json'),
    googleOauthClientId: '',
    googleOauthClientSecret: '',
    googleTokenPath: dataPath('google_token.json'),
    googleTimezone: 'Asia/Seoul',
    launchAtLogin: process.platform === 'win32'
  }
}

function asBounds(value: unknown, minWidth = 480): WindowBounds | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Partial<WindowBounds>
  if (!Number.isFinite(item.width) || !Number.isFinite(item.height)) return undefined
  return {
    x: Number.isFinite(item.x) ? Number(item.x) : undefined,
    y: Number.isFinite(item.y) ? Number(item.y) : undefined,
    width: Math.max(minWidth, Number(item.width)),
    height: Math.max(320, Number(item.height))
  }
}

function clampNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Math.min(maximum, Math.max(minimum, numeric)) : fallback
}

function processingCursors(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<string, number> = {}
  for (const [sourceId, rawCursor] of Object.entries(value)) {
    const cursor = Number(rawCursor)
    if (/^[0-9a-f]{16}$/.test(sourceId) && Number.isInteger(cursor) && cursor >= 0) result[sourceId] = cursor
  }
  return result
}

function normalize(raw: Partial<AppConfig>): AppConfig {
  const defaults = defaultConfig()
  const legacy = raw as Partial<AppConfig> & { aiAutoCreateEvents?: boolean; recentLimit?: unknown; notificationTheme?: unknown; workLinksPosition?: unknown }
  const { aiAutoCreateEvents: legacyAutoCreate, recentLimit: _legacyRecentLimit, notificationTheme: _legacyTheme, workLinksPosition: _oldLinksPosition, ...clean } = legacy
  const requestedDbPath = String(clean.dbPath || '')
  return {
    ...defaults,
    ...clean,
    dbPath: requestedDbPath && existsSync(requestedDbPath) ? requestedDbPath : defaults.dbPath,
    mainBounds: asBounds(clean.mainBounds),
    inboxBounds: asBounds(clean.inboxBounds, 360),
    readerBounds: asBounds(clean.readerBounds, 420),
    mailWindowMode: clean.mailWindowMode === 'popup' ? 'popup' : 'integrated',
    popupReaderMode: clean.popupReaderMode === 'right' ? 'right' : 'window',
    overlayBounds: asBounds(clean.overlayBounds),
    uiTheme: clean.uiTheme === 'dark' ? 'dark' : 'light',
    uiFontFamily: ['coolcalendar', 'malgun', 'system'].includes(String(clean.uiFontFamily))
      ? clean.uiFontFamily as AppConfig['uiFontFamily']
      : defaults.uiFontFamily,
    uiFontScale: clampNumber(clean.uiFontScale, defaults.uiFontScale, 90, 135),
    messageDensity: clean.messageDensity === 'compact' ? 'compact' : 'comfortable',
    memoReminderMinutes: [0, 5, 15, 30].includes(Number(clean.memoReminderMinutes)) ? Number(clean.memoReminderMinutes) : defaults.memoReminderMinutes,
    memoNotifications: clean.memoNotifications !== false,
    ...normalizeNotificationStyle(legacy),
    refreshSeconds: clampNumber(clean.refreshSeconds, defaults.refreshSeconds, 3, 3600),
    attachmentSaveDir: String(clean.attachmentSaveDir || defaults.attachmentSaveDir),
    attachmentAutoSaveLastMessageKey: Math.max(0, Number(clean.attachmentAutoSaveLastMessageKey || 0) || 0),
    messageStateDbId: String(clean.messageStateDbId || ''),
    recallProtocolVersion: 3,
    recalledMemoIds: [...new Set((clean.recallProtocolVersion === 3 && Array.isArray(clean.recalledMemoIds) ? clean.recalledMemoIds : [])
      .map(Number).filter((value) => Number.isInteger(value) && value > 0))].slice(-500),
    aiEventSuggestionPopup: typeof clean.aiEventSuggestionPopup === 'boolean'
      ? clean.aiEventSuggestionPopup
      : Boolean(legacyAutoCreate),
    aiProcessingCursors: processingCursors(clean.aiProcessingCursors),
    overlayOpacity: clampNumber(clean.overlayOpacity, defaults.overlayOpacity, 20, 100),
    overlayFontScale: clampNumber(clean.overlayFontScale, defaults.overlayFontScale, 75, 150),
    overlayEnabled: clean.overlayEnabled === true,
    messageAnalysisEnabled: clean.messageAnalysisEnabled === true,
    googleCalendarEnabled: clean.googleCalendarEnabled === true
  }
}

function decryptSecret(value: unknown): string {
  const text = String(value || '')
  if (!text.startsWith('enc:')) return text
  try {
    return safeStorage.decryptString(Buffer.from(text.slice(4), 'base64'))
  } catch {
    return ''
  }
}

function secureStorageAvailable(): boolean {
  return safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text'
}

function encryptSecret(value: string): string {
  if (!secureStorageAvailable()) throw new Error('보안 저장소를 사용할 수 없어 새 비밀값을 저장하지 못했습니다.')
  return `enc:${safeStorage.encryptString(value).toString('base64')}`
}

function deserializeConfig(raw: Partial<AppConfig>): Partial<AppConfig> {
  const config = Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith('morningBriefing')))
  for (const key of secretKeys) {
    const encoded = String(raw[key] || '')
    const value = decryptSecret(encoded)
    storedSecrets[key] = { value, encoded }
    config[key] = value
  }
  return config
}

function serializeSecret(key: ConfigSecret, value: string, prior: StoredSecrets, changes: Partial<AppConfig>): string {
  if (typeof value !== 'string') throw new Error('비밀값은 문자로 입력해 주세요.')
  const previous = prior[key]
  const edited = Object.hasOwn(changes, key)
  if (previous?.value === value && previous.encoded.startsWith('enc:') && (value || !edited)) {
    return previous.encoded
  }
  if (!value) return ''
  try {
    return encryptSecret(value)
  } catch (error) {
    // Preserve existing legacy values when migration is temporarily unavailable.
    if (!edited && previous?.value === value) return previous.encoded
    throw error
  }
}

export function loadConfig(): AppConfig {
  mkdirSync(app.getPath('userData'), { recursive: true })
  storedSecretsPath = configPath()
  storedSecrets = {}
  if (existsSync(configPath())) {
    let loaded: AppConfig | undefined
    try {
      loaded = normalize(deserializeConfig(JSON.parse(readFileSync(configPath(), 'utf8')) as Partial<AppConfig>))
    } catch {
      // A malformed local config should not prevent the app from starting.
    }
    if (loaded) return saveConfig(loaded)
    storedSecrets = {}
  }
  const config = defaultConfig()
  saveConfig(config)
  return config
}

export function saveConfig(config: AppConfig, changes: Partial<AppConfig> = {}): AppConfig {
  const normalized = normalize(config)
  mkdirSync(dirname(configPath()), { recursive: true })
  const destination = configPath()
  const temp = `${destination}.${randomUUID()}.tmp`
  const prior = storedSecretsPath === destination ? storedSecrets : {}
  const nextSecrets: StoredSecrets = {}
  const serialized = { ...normalized }
  for (const key of secretKeys) {
    const value = normalized[key]
    const encoded = serializeSecret(key, value, prior, changes)
    nextSecrets[key] = { value, encoded }
    serialized[key] = encoded
  }
  try {
    writeFileSync(temp, JSON.stringify(serialized, null, 2), 'utf8')
    renameSync(temp, destination)
    storedSecrets = nextSecrets
    storedSecretsPath = destination
  } finally {
    if (existsSync(temp)) rmSync(temp)
  }
  return normalized
}
