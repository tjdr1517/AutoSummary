import { dialog } from 'electron'
import { createHash } from 'node:crypto'
import { copyDetachedMailbox } from './udb-copy'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { MessageReader, type MessageQueries } from './message-reader'
import { indexBackupFiles, matchingBackupFile } from './backup-files'
import { portableCopy } from './message-archives'
import type { schoolArchiveSession } from './school'

const hash = (s:string) => createHash('sha256').update(s).digest('hex')
let active: AbortController | undefined
export function cancelBackupImport(): void { active?.abort() }

export async function importMailBackup(session: NonNullable<ReturnType<typeof schoolArchiveSession>>, includeFiles:boolean) {
  if (active) throw new Error('이미 쪽지 백업을 가져오는 중입니다.')
  const controller = new AbortController()
  active = controller
  const reader = new MessageReader()
  let directory = '', checked = 0, added = 0
  const files = { added:0, duplicate:0, skipped:0, conflict:0 }
  try {
    const selected = await dialog.showOpenDialog({ title:'본인의 쿨메신저 쪽지함 백업 사본 선택', properties:['openFile'], filters:[{name:'쿨메신저 백업',extensions:['udb']}] })
    if (selected.canceled || !selected.filePaths[0]) return null
    const original = selected.filePaths[0]
    directory = await mkdtemp(join(tmpdir(),'school-mail-copy-'))
    const path = join(directory,'backup.sqlite')
    await copyDetachedMailbox(original,path)
    const {received,sent} = await reader.read('backupCounts',path)
    if (!received && !sent) throw new Error('쪽지함에 가져올 쪽지가 없습니다.')
    const label = basename(original).slice(0,-4)
    const box = hash('udb-backup/' + label.toLowerCase().normalize('NFC'))
    const mailboxLabel = '이전 쪽지 · ' + label.slice(0,230)
    const {username,serverUrl} = session.connection
    if (controller.signal.aborted) return null
    const result = await dialog.showMessageBox({
      type:'question', message:'내 학교 계정의 개인 보관함에 복사할까요?',
      detail:[basename(original), '받은 쪽지 ' + received + '건 · 보낸 쪽지 ' + sent + '건',
        '대상 계정 ' + username + ' · ' + serverUrl, '',
        '본인의 백업인지 확인해 주세요. 같은 파일명은 같은 보관함에 합칩니다.',
        includeFiles ? '첨부 폴더를 선택하면 이름과 크기가 모두 맞는 파일이 한 개일 때만 원본도 전송합니다. 파일당 20 MB까지 지원합니다.' : '본문과 서식, 본문 사진 및 첨부파일 이름·크기를 저장합니다.',
        '원본 파일을 수정하거나 상대방에게 다시 보내지 않습니다.'].join('\n'),
      buttons:includeFiles ? ['쪽지만 가져오기','취소','첨부 폴더도 선택'] : ['가져오기','취소'],defaultId:1,cancelId:1
    })
    if (result.response === 1) return null
    let index: Awaited<ReturnType<typeof indexBackupFiles>> | undefined
    if (includeFiles && result.response === 2) {
      const selected = await dialog.showOpenDialog({title:'본인의 첨부 백업 폴더 선택 · 하위 폴더 포함',properties:['openDirectory']})
      if (selected.canceled || !selected.filePaths[0]) return null
      index = await indexBackupFiles(selected.filePaths[0],controller.signal)
    }
    for (const direction of ['recv','send'] as const) {
      let cursor: number | null = null
      while (!controller.signal.aborted) {
        const rows: ReturnType<MessageQueries['backupPage']> = await reader.read('backupPage',path,direction,cursor)
        if (!rows.length || controller.signal.aborted) break
        const items = rows.map(({message,rich}) => {
          const item = portableCopy(message,rich)
          return { ...item, ref:hash(JSON.stringify([item.ref,message.key,message.whenText,rich])) }
        })
        const batch = await session.request<{added:number}>(box,'/backup-import',{mailboxLabel,items})
        checked += items.length
        added += batch.added
        if (index) for (const item of items) {
          if (controller.signal.aborted) break
          for (const [position,file] of item.message.attachments.entries()) {
            if (controller.signal.aborted) break
            const data = await matchingBackupFile(index,file.name,file.size)
            if (!data) { files.skipped++; continue }
            try {
              if (await session.storeFile(box,item.ref,position,data)) files.added++
              else files.duplicate++
            } catch (reason) {
              if (reason instanceof Error && reason.message.includes('이미 다른 내용의 원본')) files.conflict++
              else throw reason
            }
          }
        }
        cursor = rows[rows.length-1].message.key
      }
    }
    if (!controller.signal.aborted && checked !== received + sent) throw new Error('이전 전후의 건수가 일치하지 않습니다.')
    return {box, checked, added, files:index ? files : null, cancelled:controller.signal.aborted}
  } catch (reason) {
    const failure = reason instanceof Error ? reason.message : '백업을 읽을 수 없습니다.'
    throw new Error((checked ? checked + '건 확인 후 중단했습니다. 같은 파일로 재시도할 수 있습니다. ' : '') + failure)
  } finally {
    active = undefined
    reader.dispose()
    if (directory) await rm(directory,{recursive:true,force:true,maxRetries:3})
  }
}
