import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { IMPORTANT_ARCHIVE, type MessageArchiveFolder, type Message, type MessageRichContent } from '../../shared/types'
import { dataPath } from './config'

function archiveFile(scope: string): string {
  if (!/^[a-f0-9]{16}$/.test(scope)) throw new Error('쪽지함을 다시 열어 주세요.')
  return dataPath(`message-archives-${scope}.json`)
}

export function loadMessageArchives(scope: string): MessageArchiveFolder[] {
  const path = archiveFile(scope)
  try {
    const folders: MessageArchiveFolder[] = JSON.parse(readFileSync(path, 'utf8'))
    if (!Array.isArray(folders) || !folders.some(folder => folder.id === IMPORTANT_ARCHIVE) ||
        !folders.every(folder => typeof folder.name === 'string' && typeof folder.id === 'string' && Array.isArray(folder.items) &&
          folder.items.every(item => Number.isSafeInteger(item.key) && Number.isSafeInteger(item.sequence) && ['recv', 'send'].includes(item.direction)))) {
      throw new Error()
    }
    return folders
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [{ id: IMPORTANT_ARCHIVE, name: '중요', items: [] }]
    throw new Error('쪽지 보관함을 불러오지 못했습니다.')
  }
}

export function hasLegacyArchives(dbId: string): boolean {
  return existsSync(archiveFile(dbId))
}

export function messageFingerprint(message: Message): string {
  const identity = [message.direction, message.memoId, message.senderKey || message.peer,
    message.memoId ? '' : message.whenText, message.title, message.body.replace(/\r\n/g,'\n'),
    message.attachments.map(file => [file.name,file.size])]
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

export function portableCopy(message: Message, rich: MessageRichContent) {
  const { direction,memoId,peer,senderKey,title,whenText,body,recalled,linkUrl,receipts } = message
  return { ref: message.archiveRef || messageFingerprint(message), rich, message: {
    originalKey:message.key,direction,memoId,peer,senderKey,title,whenText,body,recalled,linkUrl,receipts,
    recipients:message.recipients ?? [], ccRecipients:message.ccRecipients ?? [],
    attachments:message.attachments.map(({name,size,kind}) => ({name,size,kind}))
  } }
}

// Only the first authenticated destination can import this local mailbox. The original JSON
// is retained as a backup once all its entries have a server copy.
export function legacyArchiveImport(dbId: string, owner: string) {
  const path = archiveFile(dbId)
  if (!existsSync(path)) return
  const claimFile = path + '.migration'
  if (!existsSync(claimFile)) {
    try { writeFileSync(claimFile, JSON.stringify({owner,id:randomUUID()}), {flag:'wx', mode:0o600}) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  }
  const claim = JSON.parse(readFileSync(claimFile,'utf8'))
  if (claim.owner !== owner) return
  return { folders:loadMessageArchives(dbId),
    operation(folder: string, key = 0, direction = '') {
      return createHash('sha256').update(JSON.stringify([claim.id,folder,key,direction])).digest('hex')
    },
    finish() { renameSync(path,path+'.migrated') }
  }
}
