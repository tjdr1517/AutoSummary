import { dialog } from 'electron'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join, relative, isAbsolute } from 'node:path'

const limit = 20 * 1024 * 1024
const blocked = (name:string) => /\.udb(?:-(?:wal|shm|journal))?$/i.test(name)
const identity = (name:string,size:number) => size + ':' + name.normalize('NFC').toLowerCase()
type Candidate = {path:string; size:number; modified:number; root:string}
type FileIndex = Map<string,Candidate|null>

function inside(root:string,path:string): boolean {
  const diff = relative(root,path)
  return Boolean(diff) && !isAbsolute(diff) && !diff.startsWith('..')
}

// Only traverse the directory selected in the native picker. No path from the UDB is followed.
export async function indexBackupFiles(selected:string, signal:AbortSignal): Promise<FileIndex> {
  const root = await realpath(selected)
  if (root.split(/[\\/]/).some(part=>part.toLowerCase()==='memo')) throw new Error('Memo 폴더 밖의 첨부 백업 폴더를 선택해 주세요.')
  const files:FileIndex = new Map()
  const dirs = [root]
  while (dirs.length && !signal.aborted) {
    const dir = dirs.pop()!
    if (dir!==root && !inside(root,await realpath(dir))) continue
    for (const entry of await readdir(dir,{withFileTypes:true})) {
      if (signal.aborted) break
      if (entry.isSymbolicLink() || blocked(entry.name)) continue
      const path = join(dir,entry.name)
      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() !== 'memo') dirs.push(path)
        continue
      }
      if (!entry.isFile()) continue
      const info = await lstat(path)
      if (!info.isFile() || info.size < 1 || info.size > limit) continue
      const id = identity(entry.name,info.size)
      files.set(id,files.has(id) ? null : {path,root,size:info.size,modified:info.mtimeMs})
    }
  }
  return files
}

async function readCandidate(file:Candidate): Promise<Buffer> {
  const path = await realpath(file.path)
  if (!inside(file.root,path) || blocked(path) || (await lstat(file.path)).isSymbolicLink()) throw new Error('첨부 경로를 확인해 주세요.')
  const handle = await open(path,'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size!==file.size || info.mtimeMs!==file.modified) throw new Error('선택한 파일이 변경되었습니다.')
    const data = await handle.readFile()
    if (data.length!==file.size || (await handle.stat()).mtimeMs!==file.modified) throw new Error('파일이 변경되었습니다.')
    return data
  } finally { await handle.close() }
}

export async function matchingBackupFile(files:FileIndex,name:string,size:number) {
  const candidate = size>0 && !blocked(name) ? files.get(identity(name,size)) : undefined
  if (!candidate) return null
  try { return await readCandidate(candidate) } catch { return null }
}

export async function chooseBackupFile(name:string,size:number) {
  const selected = await dialog.showOpenDialog({title:'보관할 원본 선택 · '+name, properties:['openFile']})
  if (selected.canceled || !selected.filePaths[0]) return null
  const path = selected.filePaths[0], info=await lstat(path)
  if (!info.isFile() || blocked(path) || !info.size || info.size>limit || (size>0 && size!==info.size)) {
    throw new Error('쪽지에 표시된 크기와 일치하는 20 MB 이하의 원본을 선택해 주세요.')
  }
  const answer = await dialog.showMessageBox({ type:'question',message:'선택한 파일을 내 학교 보관함에 저장할까요?',
    detail:'쪽지 첨부 · '+name+'\n선택한 파일 · '+basename(path)+' ('+info.size+'바이트)\n원본과 같은 파일인지 확인해 주세요.',
    buttons:['저장','취소'],defaultId:1,cancelId:1 })
  if (answer.response!==0) return null
  return readCandidate({path,root:await realpath(join(path,'..')),size:info.size,modified:info.mtimeMs})
}
