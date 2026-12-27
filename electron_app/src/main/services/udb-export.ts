import Database from 'better-sqlite3'
import { dialog } from 'electron'
import { createHash } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { SchoolNote } from '../../shared/school-notes'
import { initializeMessengerMailbox } from './messenger-db'
import { copyDetachedMailbox } from './udb-copy'

type Box = 'inbox'|'sent'
type LocalFile = {path:string; size:number}
type Cell = string | number
const table = (box:Box) => box === 'inbox' ? 'tbl_recv' : 'tbl_send'
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export async function chooseReturnTemplate(username:string) {
  const decision = await dialog.showMessageBox({
    type:'question',message:'쿨메신저 복귀용 파일을 새 폴더에 만들까요?',
    detail:['학교 계정 · '+username, '본인의 받은 쪽지와 보낸 쪽지, 첨부파일, 열람용 HTML을 내보냅니다.',
      '기존 기록을 포함하려면 같은 학교·계정의 쪽지함 백업 사본을 선택하세요. 새 UDB는 기본 쪽지함 형식만 포함합니다.',
      '시범 변환본입니다. 젠투에서의 호환은 검증 전입니다. 사용 중인 쪽지함에 덮어쓰지 마세요.',
      '계정 연결과 서버 수신 확인은 이식하지 않습니다. 암호화되지 않은 결과는 개인 폴더에 보관하세요.'].join('\n\n'),
    buttons:['기존 백업 사본 선택','새 UDB 생성','취소'],defaultId:2,cancelId:2
  })
  if (decision.response===1) return {source:''}
  if (decision.response!==0) return null
  const selected = await dialog.showOpenDialog({ title:'같은 학교와 계정의 .udb 백업 사본 선택', properties:['openFile'],filters:[{name:'쪽지함 백업',extensions:['udb']}] })
  return selected.canceled || !selected.filePaths[0] ? null : {source:selected.filePaths[0]}
}

function localDate(value:string) {
  const d = new Date(Date.parse(value)+9*3600_000)
  return d.toISOString().slice(0,19).replaceAll('-','/').replace('T',' ')+' ('+'일월화수목금토'[d.getUTCDay()]+')'
}

function makeRow(box:Box,note:SchoolNote,files:LocalFile[]):Record<string,Cell> {
  const html = '<div>'+note.message.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/\r?\n/g,'<br>')+'</div>'
  const sizes = files.map(f=>f.size)
  const filePath = files.length ? '|'+files.length+'|'+sizes.reduce((a,b)=>a+b,0)+';'+sizes.join(';')+'|'+
    files.map(f=>dirname(f.path)+'|'+basename(f.path)+'|119|').join('') : ''
  // These are archive rows. Never assign a live server receipt number, recipient key or file session.
  const common = {
    Title:note.title, MessageText:note.message, MessageBody:'{COMP}'+deflateSync(Buffer.from(html,'utf16le')).toString('base64'),
    MemoID:0, FilePath:filePath, CoolFile2SessionID:'', MessageCategory:0, IsChecked:0, LinkURL:'', ReferenceList:'|0|', CCList:'|0|'
  }
  return box==='inbox' ? {...common, Sender:note.senderName, SenderKey:'', MessageType:0, ReceiveDate:localDate(note.sentAt), IsUnRead:0}
    : {...common, Receiver:note.recipients.map(r=>(r.cc?'참조 · ':'')+r.name+';').join(' '), ReceiverKey:'|0|', MessageType:5, SendDate:localDate(note.sentAt),
      AnswerBack:'', ScheduledDate:'', FileHost:'', IsMoved:0}
}

function prepareTable(db:Database.Database,box:Box) {
  const name = table(box)
  const columns = new Set((db.pragma('table_info('+name+')') as {name:string}[]).map(row=>row.name))
  const required = ['MessageKey','MessageText','MessageBody','Title','FilePath','MemoID','LinkURL',...(box==='inbox'
    ? ['Sender','SenderKey','ReceiveDate','CoolFile2SessionID','IsUnRead'] : ['Receiver','ReceiverKey','SendDate','AnswerBack'])]
  if (!required.every(c=>columns.has(c))) throw new Error('이 백업의 쪽지함 형식은 아직 지원하지 않습니다.')
  const count = db.prepare('SELECT count(*) FROM '+name).pluck()
  const before = Number(count.get())
  let last = Math.max(0, Number(db.prepare('SELECT COALESCE(MAX(MessageKey),0) FROM '+name).pluck().get()))
  const check = db.prepare('SELECT * FROM '+name+' WHERE MessageKey=?')
  let insert: Database.Statement | undefined
  let added = 0, skipped = 0
  return {
    write(row:Record<string,Cell>,priorKey?:number) {
      const fields = Object.keys(row).filter(c=>columns.has(c))
      const key = priorKey ?? ++last
      if (!Number.isSafeInteger(key)) throw new Error('쪽지 번호의 범위를 확인해 주세요.')
      if (priorKey!==undefined) {
        const previous = check.get(key) as Record<string,Cell> | undefined
        if (!previous || fields.some(c=>c!=='FilePath' && previous[c]!==row[c])) throw new Error('이전에 변환한 기록이 변경되었습니다. 최초 백업 사본을 선택해 주세요.')
        db.prepare('UPDATE '+name+' SET FilePath=? WHERE MessageKey=?').run(row.FilePath,key)
        skipped++
      } else {
        insert ??= db.prepare('INSERT INTO '+name+' (MessageKey,'+fields.join(',')+') VALUES (?,'+fields.map(()=>'?').join(',')+')')
        insert.run(key,...fields.map(c=>row[c]))
        added++
      }
      const stored = check.get(key) as Record<string,Cell> | undefined
      if (!stored || fields.some(c=>stored[c]!==row[c])) throw new Error('변환한 쪽지의 내용이 일치하지 않습니다.')
      return key
    },
    verify() {
      const after = Number(count.get())
      if (after!==before+added) throw new Error('이전 전후의 쪽지 수가 일치하지 않습니다.')
      return {before,added,skipped,after}
    }
  }
}

export async function startReturnCopy(root:string, source:string, owner:string) {
  const temp = join(root,'변환중.sqlite')
  const output = join(root,'교무zip-열람용.udb')
  let db: Database.Database|undefined
  const abort = async () => {
    if (db?.open) db.close()
    // Only the private staging file inside the new export directory is disposable.
    await rm(temp,{force:true})
  }
  try {
    if (source) await copyDetachedMailbox(source,temp)
    else initializeMessengerMailbox(temp)
    db = new Database(temp,{fileMustExist:true})
    db.pragma('trusted_schema=OFF')
    if (db.pragma('quick_check',{simple:true})!=='ok' ||
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' OR upper(sql) LIKE 'CREATE VIRTUAL TABLE%'").get() ||
        db.prepare("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('tbl_recv','tbl_send','tbl_member')").pluck().get()!==3) {
      throw new Error('이 쪽지함의 구조를 안전하게 변환할 수 없습니다.')
    }
    const store = db
    store.pragma('journal_mode=DELETE')
    store.exec('BEGIN IMMEDIATE')
    store.exec('CREATE TABLE IF NOT EXISTS school_note_exports (owner TEXT NOT NULL, token TEXT PRIMARY KEY, box TEXT NOT NULL, local_key INTEGER NOT NULL, UNIQUE(box,local_key))')
    const ownerHash = digest(owner)
    if (store.prepare('SELECT 1 FROM school_note_exports WHERE owner<>?').get(ownerHash)) throw new Error('다른 학교 계정에서 생성한 변환본입니다.')
    const prior = store.prepare('SELECT local_key FROM school_note_exports WHERE token=? AND box=?').pluck()
    const record = store.prepare('INSERT INTO school_note_exports VALUES(?,?,?,?)')
    const tables = { inbox:prepareTable(store,'inbox'), sent:prepareTable(store,'sent') }
    return {
      abort,
      write(box:Box,note:SchoolNote,files:LocalFile[]) {
        const token=digest([owner,box,note.id])
        const key=prior.get(token,box) as number|undefined
        const localKey=tables[box].write(makeRow(box,note,files),key)
        if (key===undefined) record.run(ownerHash,token,box,localKey)
      },
      async finish() {
        const counts = { inbox:tables.inbox.verify(),sent:tables.sent.verify() }
        store.exec('COMMIT')
        if (store.pragma('integrity_check',{simple:true})!=='ok') throw new Error('변환 파일의 무결성 검사를 통과하지 못했습니다.')
        store.close()
        const report = ['교무.zip 쪽지 변환 결과',source ? '기준 사본 · '+basename(source) : '새 쪽지함',...(['inbox','sent'] as const).map(box=>{
          const c=counts[box]
          return (box==='inbox'?'받은 쪽지':'보낸 쪽지')+' · 기존 '+c.before+'건 / 추가 '+c.added+'건 / 중복 '+c.skipped+'건 / 합계 '+c.after+'건'
        }),'SQLite 무결성 검사 통과','','젠투 호환성은 실환경 검증 전입니다. 기존 쪽지함을 덮어쓰지 마세요.',
        '학교 쪽지는 열람용으로 저장했습니다. 실제 쿨메신저 발송 번호나 수신자 키는 부여하지 않았습니다.',
        '학교 쪽지의 읽음 기록은 쪽지.html에서 확인하세요. 첨부 경로가 바뀌면 폴더와 함께 이동한 HTML로 열 수 있습니다.']
        await writeFile(join(root,'변환결과.txt'),report.join('\r\n'),{flag:'wx'})
        await rename(temp,output)
        return counts
      }
    }
  } catch(e) { await abort(); throw e }
}
