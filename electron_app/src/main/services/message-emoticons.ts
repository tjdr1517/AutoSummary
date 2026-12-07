import { app } from 'electron'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { MAX_RECENT_EMOTICONS } from '../../shared/message-rich'
import type { MessageComposeAsset, MessageEmoticon, MessageEmoticonPack } from '../../shared/types'
import { registerMessageImage } from './message-compose-assets'

const packPattern = /^(emoticon|sticker)[A-Z]$/
const itemPattern = /^((?:emoticon|sticker)[A-Z])_(\d{3})$/
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const packLabel = (id: string): string => `${id.startsWith('emoticon') ? '이모티콘' : '스티커'} ${id.slice(-1)}`
const itemLabel = (pack: string, number: string): string => `${packLabel(pack)} · ${Number(number)}`

async function directoryEntries(dir: string) {
  try { return await readdir(dir, { withFileTypes: true }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
}
async function packRoot(officeId?: string): Promise<string | undefined> {
  const root = join(app.getPath('documents'), 'CoolMessenger Files', 'Stickers')
  const users = (await directoryEntries(root)).filter(entry => entry.isDirectory())
  const user = users.find(entry => entry.name.toLowerCase() === officeId?.toLowerCase()) ?? (users.length === 1 ? users[0] : undefined)
  return user && join(root, user.name)
}
async function imageFolder(root: string, pack: string): Promise<string | undefined> {
  if (!packPattern.test(pack)) return
  const dir = join(root, pack)
  if (!(await lstat(dir).catch(() => undefined))?.isDirectory()) return
  const images = join(dir, 'image_pack')
  if ((await lstat(images).catch(() => undefined))?.isDirectory()) return images
}
async function readPng(file: string): Promise<Buffer | undefined> {
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile() || info.size < 24 || info.size > 256 * 1024) return
  const data = await readFile(file).catch(() => undefined)
  if (!data || data.length < 24 || !data.subarray(0, 8).equals(pngSignature)) return
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20)
  if (width > 0 && height > 0 && width <= 512 && height <= 512) return data
}
const dataUrl = (png: Buffer): string => `data:image/png;base64,${png.toString('base64')}`

export async function listMessageEmoticonPacks(officeId?: string): Promise<MessageEmoticonPack[]> {
  const root = await packRoot(officeId)
  if (!root) return []
  const packs = (await directoryEntries(root)).filter(entry => entry.isDirectory() && packPattern.test(entry.name)).map(entry => entry.name).sort()
  const results = await Promise.all(packs.map(async id => {
    const dir = await imageFolder(root, id)
    if (!dir) return
    const files = (await directoryEntries(dir)).filter(entry => entry.isFile()).map(entry => entry.name)
    const first = files.find(file => file.endsWith('.png') && itemPattern.exec(file.slice(0,-4))?.[1] === id)
    if (!first) return
    const coverName = files.find(file => file.toLowerCase() === 'tab_on.png') ?? first
    const cover = await readPng(join(dir, coverName))
    return { id, label: packLabel(id), cover: cover ? dataUrl(cover) : '' }
  }))
  return results.filter((pack): pack is MessageEmoticonPack => !!pack)
}
export async function getMessageEmoticons(officeId: string | undefined, pack: string): Promise<MessageEmoticon[]> {
  const root = await packRoot(officeId)
  const dir = root && await imageFolder(root, pack)
  if (!dir) return []
  const files = (await directoryEntries(dir)).filter(entry => entry.isFile()).map(entry => entry.name).sort()
  const results = await Promise.all(files.map(async file => {
    const id = file.endsWith('.png') ? file.slice(0, -4) : ''
    const match = itemPattern.exec(id)
    if (!match || match[1] !== pack) return
    const png = await readPng(join(dir, file))
    if (png) return { id, label: itemLabel(pack, match[2]), dataUrl: dataUrl(png) }
  }))
  return results.filter((item): item is MessageEmoticon => !!item)
}
// Gentoo stores recent picks as numbered image URLs. Resolve only IDs from the local catalog.
async function nativeRecentIds(root: string): Promise<string[]> {
  const file = join(root, 'Sticker.ini')
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile() || info.size > 128 * 1024) return []
  const bytes = await readFile(file).catch(() => undefined)
  if (!bytes) return []
  const lines = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8').split(/\r?\n/)
  const section = lines.findIndex(line => line.trim() === '[STICKER_LATELY]')
  if (section < 0) return []
  const entries: Array<{ index: number; id: string }> = []
  for (const line of lines.slice(section + 1)) {
    if (line.trim().startsWith('[')) break
    const match = /^(\d+)\s*=.*\/((?:emoticon|sticker)[A-Z]_\d{3})\.png\s*$/i.exec(line.trim())
    if (match && itemPattern.test(match[2])) entries.push({ index: Number(match[1]), id: match[2] })
  }
  return entries.sort((a, b) => a.index - b.index).slice(0, MAX_RECENT_EMOTICONS).map(entry => entry.id)
}

export async function getRecentMessageEmoticons(officeId: string | undefined, localIds: string[]): Promise<MessageEmoticon[]> {
  const root = await packRoot(officeId)
  if (!root) return []
  const sameUser = !officeId || basename(root).toLowerCase() === officeId.toLowerCase()
  const nativeIds = sameUser ? await nativeRecentIds(root) : []
  const ids = new Set([...(Array.isArray(localIds) ? localIds.slice(0, MAX_RECENT_EMOTICONS) : []), ...nativeIds])
  const results = await Promise.all([...ids].map(async id => {
    const match = typeof id === 'string' && itemPattern.exec(id)
    if (!match) return
    const dir = await imageFolder(root, match[1])
    const png = dir && await readPng(join(dir, `${id}.png`))
    if (png) return { id, label: itemLabel(match[1], match[2]), dataUrl: dataUrl(png) }
  }))
  return results.filter((item): item is MessageEmoticon => !!item).slice(0, MAX_RECENT_EMOTICONS)
}
export async function prepareMessageEmoticon(officeId: string | undefined, id: string): Promise<MessageComposeAsset> {
  const match = itemPattern.exec(id)
  if (!match) throw new Error('올바른 이모티콘을 선택해 주세요.')
  const root = await packRoot(officeId)
  const dir = root && await imageFolder(root, match[1])
  const png = dir && await readPng(join(dir, `${id}.png`))
  if (!png) throw new Error('이모티콘을 찾을 수 없습니다. 목록을 다시 열어 주세요.')
  return registerMessageImage(itemLabel(match[1], match[2]), png)
}
