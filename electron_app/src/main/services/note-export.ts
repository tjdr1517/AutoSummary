import type { Message, MessageArchiveFolder, MessageRichContent } from '../../shared/types'
import { createHash } from 'node:crypto'
import { dialog } from 'electron'
import { realpath, mkdtemp, mkdir, writeFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startReturnCopy } from './udb-export'
import type { NotePage, SchoolNote } from '../../shared/school-notes'

const escape = (s:string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')

type Get = <T>(path:string,binary?:boolean) => Promise<T>

// Each export goes into a fresh directory. Attachments are never opened by the exporter.
async function createExport(title:string) {
  const picked = await dialog.showOpenDialog({ title:title+'와 첨부파일을 저장할 개인 폴더 선택', properties:['openDirectory','createDirectory'] })
  if (picked.canceled || !picked.filePaths[0]) return null
  const parent = await realpath(picked.filePaths[0])
  if (parent.split(/[\\/]/).some(part=>part.toLowerCase()==='memo')) throw new Error('Memo 폴더 밖에 저장해 주세요.')
  const root = await mkdtemp(join(parent,'교무zip-쪽지-'))
  const index = join(root,'쪽지.html')
  await mkdir(join(root,'files'))
  await writeFile(index,`<!doctype html><html lang="ko"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>교무.zip ${escape(title)}</title>
    <style>body{max-width:900px;margin:50px auto;padding:0 18px;font:16px/1.7 sans-serif;color:#23343d;overflow-wrap:anywhere}h2{color:#186252}article{border-top:1px solid #ccd9df;padding:12px 0}p{white-space:pre-wrap}small{color:#48616a}</style>
    <h1>교무.zip ${escape(title)}</h1><p>마지막 줄에 내보내기 완료 표시가 있는지 확인하세요.</p>`,{flag:'wx'})
  return {root,index}
}

function safeName(value:string) {
  const name = value.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(-100).replace(/[. ]+$/,'') || '첨부'
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ? '_'+name : name
}

export async function exportSchoolNotes(get:Get, compatibility?:{source:string;owner:string}) {
  const output = await createExport('학교 쪽지')
  if (!output) return null
  const {root,index} = output
  const writer = compatibility && await startReturnCopy(root,compatibility.source,compatibility.owner)
  let count = 0
  try {
    for (const box of ['inbox','sent'] as const) {
      await appendFile(index,box==='inbox'?'<h2>받은 쪽지</h2>':'<h2>보낸 쪽지</h2>')
      let before = ''
      for (;;) {
        const page: NotePage = await get('/api/notes?box='+box+'&before='+before)
        for (const row of page.rows) {
          if (!/^[a-f0-9-]{36}$/i.test(row.id)) throw new Error('잘못된 쪽지 번호입니다.')
          const note = await get<SchoolNote>('/api/notes/'+row.id)
          if (note.id!==row.id) throw new Error('쪽지 번호가 일치하지 않습니다.')
          const localFiles = []
          const files = []
          for (const file of note.files) {
            if (!/^[a-f0-9-]{36}$/i.test(file.id)) throw new Error('잘못된 첨부 번호입니다.')
            const data = await get<Buffer>('/api/notes/'+file.id+'/file',true)
            if (data.length !== file.size) throw new Error('첨부파일 크기가 다릅니다.')
            let name = safeName(file.name)
            const subdir = writer ? file.id+'/' : ''
            if (writer) await mkdir(join(root,'files',file.id),{recursive:true})
            else name = file.id+'-'+name
            const path = join(root,'files',subdir,name)
            await writeFile(path,data,{flag:'wx'})
            localFiles.push({path,size:data.length})
            files.push('<a download href="files/'+subdir+encodeURIComponent(name)+'">'+escape(file.name)+'</a>')
          }
          writer?.write(box,note,localFiles)
          const people = note.recipients.map(r => (r.cc ? '참조 · ' : '') + r.name + (r.readAt ? ' (읽음 ' + new Date(r.readAt).toLocaleString('ko-KR') + ')' : ' (미확인)')).join(', ')
          await appendFile(index,'<article><small>'+escape(new Date(note.sentAt).toLocaleString('ko-KR'))+' · '+escape(note.senderName)+' → '+escape(people)+'</small><h3>'+escape(note.title)+'</h3><p>'+escape(note.message)+'</p>'+files.join(' · ')+'</article>')
          count++
        }
        if (!page.more) break
        const next = page.rows.at(-1)?.seq
        if (!next || !Number.isSafeInteger(next) || (before && next>=Number(before))) throw new Error('쪽지 목록 순서를 확인해 주세요.')
        before = String(next)
      }
    }
    await appendFile(index,'<footer>내보내기 완료 · '+count+'건</footer></html>')
    const conversion = await writer?.finish()
    return {count,root,conversion}
  } catch (error) {
    await writer?.abort()
    const reason = error instanceof Error ? error.message : ''
    throw new Error('내보내기가 중단되었습니다. '+reason+' '+root+'에 저장된 '+count+'건을 확인해 주세요.')
  }
}

export async function exportArchive(get:Get, mailbox:string) {
  if (!/^[a-f0-9]{64}$/.test(mailbox)) throw new Error('쪽지 계정을 다시 선택해 주세요.')
  const base = '/api/mail-archives/'+mailbox
  const folders = await get<MessageArchiveFolder[]>(base)
  const expected = new Map<string,string[]>()
  for (const folder of folders) {
    if (!/^(important|[a-f0-9-]{36})$/.test(folder.id)) throw new Error('보관함 번호를 확인해 주세요.')
    for (const item of folder.items) {
      if (!item.ref) throw new Error('보관한 쪽지를 확인해 주세요.')
      expected.set(item.ref,[...expected.get(item.ref) ?? [],folder.name])
    }
  }
  if (!expected.size) throw new Error('선택한 계정에 보관한 쪽지가 없습니다.')
  const output = await createExport('개인 보관 쪽지')
  if (!output) return null
  const {root,index} = output
  let count=0, saved=0, missing=0
  try {
    for (const folder of folders) {
      if (!folder.items.length) continue
      let before = Number.MAX_SAFE_INTEGER
      for (;;) {
        const page = await get<{messages:Message[];hasMore:boolean;nextBeforeKey?:number}>(base+'/folders/'+folder.id+'?limit=50&before='+before)
        for (const m of page.messages) {
          const ref=m.archiveRef
          if (!ref || !/^[a-f0-9]{64}$/.test(ref) || !Number.isSafeInteger(m.key) || m.key>=0) throw new Error('보관한 쪽지 번호를 확인해 주세요.')
          const labels=expected.get(ref)
          if (!labels) continue
          const links=[]
          for (const [position,file] of m.attachments.entries()) {
            if (!file.backup) { missing++; links.push(escape(file.name)+' (원본 미보관)'); continue }
            const bytes=await get<Buffer>(base+'/backup-files/'+ref+'/'+position,true)
            if (bytes.length!==file.backup.size || createHash('sha256').update(bytes).digest('hex')!==file.backup.digest) throw new Error('첨부파일 무결성 검사에 실패했습니다.')
            const name=(-m.key)+'-'+position+'-'+safeName(file.name)
            await writeFile(join(root,'files',name),bytes,{flag:'wx'})
            links.push('<a download href="files/'+encodeURIComponent(name)+'">'+escape(file.name)+'</a>')
            saved++
          }
          const rich=await get<MessageRichContent>(base+'/content/'+(-m.key))
          // Do not replay external HTML, remote images, or active content from archived messages.
          const images=rich.images.filter(s=>/^data:image\/(?:png|jpe?g|gif|bmp|webp);base64,[a-z0-9+/=]+$/i.test(s))
            .map(s=>'<img style="max-width:100%" alt="본문 이미지" src="'+s+'">').join('')
          const meta=[labels.join(', '),m.direction==='recv'?'받은 쪽지':'보낸 쪽지',m.whenText,m.peer,m.recalled?'회수됨':''].filter(Boolean).join(' · ')
          const receipts=m.receipts.map(r=>(r.cc?'참조 · ':'')+r.recipient+' ('+(r.received?r.receivedAt||'읽음':'미확인')+')').join(', ')
          await appendFile(index,'<article><small>'+escape(meta)+'</small><h3>'+escape(m.title)+'</h3><p>'+escape(m.body)+'</p>'+images+
            '<p>'+escape(m.linkUrl)+'</p><p>'+escape(receipts)+'</p>'+links.join(' · ')+'</article>')
          expected.delete(ref)
          count++
        }
        if (!page.hasMore) break
        const next = page.nextBeforeKey
        if (!next || !Number.isSafeInteger(next) || next>=before) throw new Error('보관함 순서를 확인해 주세요.')
        before=next
      }
    }
    if (expected.size) throw new Error('보관함이 변경되었습니다. 다시 내보내세요.')
    await appendFile(index,'<footer>내보내기 완료 · '+count+'건 · 첨부 '+saved+'개 · 원본 미보관 '+missing+'개</footer></html>')
    return {root,count,saved,missing}
  } catch (e) {
    throw new Error('보관함 내보내기 중단 · '+(e instanceof Error ? e.message : '')+' '+root+'에 저장된 '+count+'건을 확인해 주세요.')
  }
}
