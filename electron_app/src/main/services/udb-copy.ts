import { constants, existsSync } from 'node:fs'
import { copyFile, lstat, realpath } from 'node:fs/promises'
import { dirname, extname, sep } from 'node:path'

// Never open a selected UDB in SQLite. All queries and writes use a separate, private copy.
export async function copyDetachedMailbox(source:string, target:string) {
  const path = await realpath(source)
  const busy = () => ['-wal','-journal','-shm'].some(suffix => existsSync(path + suffix))
  if (extname(path).toLowerCase()!=='.udb' || dirname(path).split(sep).some(part=>part.toLowerCase()==='memo') ||
      (await lstat(source)).isSymbolicLink() || busy()) {
    throw new Error('젠투를 종료한 뒤 Memo 폴더 밖에 복사해 둔 본인의 .udb 백업 파일을 선택해 주세요.')
  }
  const before = await lstat(path)
  if (!before.isFile() || !before.size) throw new Error('비어 있지 않은 백업 파일을 선택해 주세요.')
  await copyFile(path,target,constants.COPYFILE_EXCL)
  const after = await lstat(path)
  if (busy() || before.ino!==after.ino || before.mtimeMs!==after.mtimeMs || before.size!==after.size) {
    throw new Error('복사하는 동안 백업이 변경되었습니다. 사용 중이 아닌 사본으로 다시 시도하세요.')
  }
}
