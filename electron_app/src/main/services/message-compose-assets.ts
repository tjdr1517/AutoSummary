import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { stat, readFile, mkdir, copyFile, writeFile, utimes } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { uniqueMessageFilenames, validMessageFilename } from '../../shared/message-filename'
import type { MessageComposeAsset } from '../../shared/types'

interface Asset extends MessageComposeAsset { sourcePath?: string; originalPath?: string; path: string; modified: number; created: number; kind: 'image' | 'file' }
const assets = new Map<string, Asset>()
function pruneExpiredAssets(): void {
  for (const [id, asset] of assets) if (Date.now() - asset.created > 24 * 60 * 60 * 1000) assets.delete(id)
}
export function registerMessageImage(name: string, png: Buffer): MessageComposeAsset {
  pruneExpiredAssets()
  const item = { id: randomUUID(), name, size: png.length, dataUrl: `data:image/png;base64,${png.toString('base64')}` }
  assets.set(item.id, { ...item, kind: 'image', path: '', modified: 0, created: Date.now() })
  return item
}
export function messageImagePreview(source: string, maxWidth = 1200, maxHeight = 900): Electron.NativeImage | undefined {
  if (!source.startsWith('data:image/')) return undefined
  let image = nativeImage.createFromDataURL(source)
  if (image.isEmpty()) return undefined
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0 || width > 12_000 || height > 12_000 || width * height > 40_000_000) return undefined
  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  if (scale < 1) image = image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' })
  return image
}

export async function registerForwardedFile(path: string, name: string): Promise<MessageComposeAsset> {
  if (!name || name !== basename(name) || /[|\x00-\x1f]/.test(name)) throw new Error('첨부파일 이름이 올바르지 않습니다.')
  const info = await stat(path)
  if (!info.isFile()) throw new Error('첨부파일의 원본을 찾을 수 없습니다.')
  const item = { id: randomUUID(), name, size: info.size }
  assets.set(item.id, { ...item, path, modified: info.mtimeMs, created: Date.now(), kind: 'file' })
  return item
}
export async function chooseMessageAssets(window: BrowserWindow, kind: 'image' | 'file', paths?: (string | Uint8Array)[]): Promise<MessageComposeAsset[]> {
  if (kind !== 'image' && kind !== 'file') throw new Error('지원하지 않는 첨부 형식입니다.')
  const result = paths ? { filePaths: paths, canceled: false } : await dialog.showOpenDialog(window, { title: kind === 'image' ? '본문에 넣을 사진' : '쪽지에 첨부할 파일', properties: ['openFile', 'multiSelections'], ...(kind === 'image' ? { filters: [{ name: '사진', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] } : {}) })
  if (result.canceled) return []
  pruneExpiredAssets()
  const selected: Asset[] = []
  for (const source of result.filePaths) {
    const path = typeof source === 'string' ? source : ''
    const info = path ? await stat(path) : null
    if (info && !info.isFile()) throw new Error('첨부할 파일을 선택해 주세요.')
    if (!info && (kind !== 'image' || !(source instanceof Uint8Array) || !source.length || source.length > 20 * 1024 * 1024)) {
      throw new Error('20 MB 이하의 이미지를 붙여넣어 주세요.')
    }
    const name = path ? basename(path) : '붙여넣은 이미지.png'
    if (/[|\r\n]/.test(path)) throw new Error('파일 이름이나 경로에 | 또는 줄바꿈을 사용할 수 없습니다.')
    let dataUrl: string | undefined
    if (kind === 'image') {
      const bytes = typeof source === 'string' ? await readFile(path) : Buffer.from(source)
      let image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) throw new Error('사진을 읽을 수 없습니다.')
      const size = image.getSize()
      if (Math.max(size.width, size.height) > 1600) image = image.resize(size.width >= size.height ? { width: 1600 } : { height: 1600 })
      // JPEG drops alpha and turns transparent artwork black. Keep PNG transparency.
      dataUrl = `data:image/png;base64,${image.toPNG().toString('base64')}`
    }
    selected.push({ id: randomUUID(), name, size: info?.size ?? source.length, path, modified: info?.mtimeMs ?? 0, created: Date.now(), kind, ...(dataUrl ? { dataUrl } : {}) })
  }
  selected.forEach(asset => assets.set(asset.id, asset))
  return selected.map(({ id, name, size, dataUrl }) => ({ id, name, size, ...(dataUrl ? { dataUrl } : {}) }))
}
export function discardMessageAssets(ids: string[]): void {
  if (!Array.isArray(ids)) return
  for (const id of ids) assets.delete(id)
}
export function messageImage(id: string): string {
  const asset = assets.get(id)
  if (!asset || asset.kind !== 'image' || !asset.dataUrl) throw new Error('본문 사진이 만료되었습니다. 사진을 다시 넣어 주세요.')
  return asset.dataUrl
}
export async function messageAttachments(ids: string[] = [], names: Record<string, string> = {}): Promise<Asset[]> {
  if (!Array.isArray(ids)) throw new Error('첨부파일 목록이 올바르지 않습니다.')
  const result: Asset[] = []
  for (const id of new Set(ids)) {
    const asset = assets.get(id)
    if (!asset || asset.kind !== 'file') throw new Error('첨부파일이 만료되었습니다. 다시 선택해 주세요.')
    const info = await stat(asset.path)
    if (!info.isFile() || info.size !== asset.size || info.mtimeMs !== asset.modified) throw new Error(`${asset.name}: 선택 이후 파일이 변경되었습니다. 다시 선택해 주세요.`)
    const name = Object.hasOwn(names, id) ? names[id] : asset.name
    if (!validMessageFilename(name)) throw new Error('첨부파일 이름을 확인해 주세요.')
    result.push({ ...asset, name })
  }
  const unique = uniqueMessageFilenames(result.map(file => file.name))
  return result.map((file, index) => {
    const originalPath = file.sourcePath || file.path
    const name = unique[index]
    return { ...file, name, originalPath, sourcePath: join(dirname(originalPath), name) }
  })
}

// Draft paths are generated by the main process. The renderer only handles opaque IDs.
export async function stageDraftAsset(folder: string, item: MessageComposeAsset): Promise<void> {
  const asset = assets.get(item.id)
  if (!asset) throw new Error('첨부파일을 다시 선택해 주세요.')
  const dir = join(folder, item.id)
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'content')
  if (asset.kind === 'file') {
    const before = await stat(asset.path)
    await copyFile(asset.path, path)
    const after = await stat(asset.path)
    if (before.size !== asset.size || before.mtimeMs !== asset.modified || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error(asset.name + ' 파일이 복사 중 변경되었습니다. 다시 선택해 주세요.')
    }
    await utimes(path, before.atime, before.mtime)
    asset.sourcePath = asset.path
    asset.path = path
    asset.modified = (await stat(path)).mtimeMs
  } else {
    await writeFile(path, Buffer.from(asset.dataUrl!.split(',')[1], 'base64'))
  }
  asset.created = Infinity
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ name: asset.name, size: asset.size, kind: asset.kind, sourcePath: asset.sourcePath }))
}

export async function restoreDraftAsset(folder: string, id: string): Promise<MessageComposeAsset> {
  if (!/^[\da-f-]{36}$/i.test(id)) throw new Error('첨부 식별자가 올바르지 않습니다.')
  const dir = join(folder, id), path = join(dir, 'content')
  const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as Pick<Asset, 'name' | 'size' | 'kind' | 'sourcePath'>
  const info = await stat(path)
  if (!info.isFile() || (meta.kind === 'file' && info.size !== meta.size)) throw new Error(meta.name + ' 파일을 복구할 수 없습니다.')
  const item = { id, name: meta.name, size: meta.size, ...(meta.kind === 'image' && { dataUrl: 'data:image/png;base64,' + (await readFile(path)).toString('base64') }) }
  assets.set(id, { ...meta, ...item, created: Infinity, path, modified: info.mtimeMs })
  return item
}
