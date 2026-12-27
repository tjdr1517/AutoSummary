import ExcelJS from 'exceljs'
import type { CoolRoster } from '../../shared/cool-directory'

export async function directoryWorkbook(roster: CoolRoster): Promise<Buffer> {
  const book = new ExcelJS.Workbook()
  const links = book.addWorksheet('계정 연결')
  const groups = book.addWorksheet('그룹 구성')
  const users = new Map(roster.users.map(u => [u.id,u]))
  const members = new Map(roster.contacts.map(c => [c.key,c]))
  const taken = new Set(roster.contacts.map(c => c.userId))
  links.addRow(['쿨메신저 서버','구성원 번호','표시 이름','연결 상태','교무.zip 아이디','이름','부서','계정 상태','교무.zip 고유 번호'])
  for (const c of roster.contacts) {
    const u = c.userId && users.get(c.userId)
    links.addRow([roster.source, String(c.key), c.displayName || c.name, c.missing ? '명단에서 빠짐' : c.excluded ? '연동 제외' : u ? '연결' : '미연결',
      ...(u ? [u.username,u.name,u.department,u.active ? '활성' : '사용 중지',u.id] : [])])
  }
  for (const u of roster.users) if (!taken.has(u.id)) links.addRow(['','','','교무.zip 미연결',u.username,u.name,u.department,u.active ? '활성' : '사용 중지',u.id])
  groups.addRow(['그룹 번호','그룹 이름','학교 조직도 공개','구성원 번호','이름','교무.zip 아이디'])
  for (const g of roster.groups) {
    const cells = [String(g.key),g.name,g.published ? '예' : '아니요']
    if (!g.memberKeys.length) groups.addRow(cells)
    for (const key of g.memberKeys) {
      const c = members.get(key)
      groups.addRow([...cells,String(key),c?.name,c?.userId ? users.get(c.userId)?.username : ''])
    }
  }
  for (const sheet of [links,groups]) {
    sheet.views = [{ state:'frozen', ySplit:1 }]
    sheet.autoFilter = { from: 'A1', to: { row:1, column:sheet.columnCount } }
    sheet.columns.forEach((column,i) => { column.width = i === 8 ? 42 : 22 })
    sheet.getRow(1).font = { bold:true, color:{argb:'FFFFFFFF'} }
    sheet.getRow(1).fill = { type:'pattern', pattern:'solid', fgColor:{argb:'FF245E52'} }
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}
import { stat } from 'node:fs/promises'

const headers = ['아이디', '이름', '부서', '임시 비밀번호']

export async function writeAccountTemplate(path: string): Promise<void> {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('교직원')
  sheet.columns = headers.map(header => ({ header, width: 24, style: { numFmt: '@' } }))
  sheet.getRow(1).font = { bold: true }
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  await book.xlsx.writeFile(path)
}

export async function readAccountWorkbook(path: string) {
  if ((await stat(path)).size > 5 * 1024 * 1024) throw new Error('5 MB 이하의 엑셀 파일을 선택해 주세요.')
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(path)
  const sheet = book.getWorksheet('교직원') ?? book.worksheets[0]
  if (!sheet || headers.some((header, i) => sheet.getCell(1, i + 1).value !== header)) {
    throw new Error('첫 행에 아이디, 이름, 부서, 임시 비밀번호를 순서대로 입력해 주세요.')
  }
  const rows: { line: number; username: string; name: string; department: string; password: string }[] = []
  sheet.eachRow((row, line) => {
    if (line === 1) return
    const values = headers.map((header, i) => {
      const value = row.getCell(i + 1).value
      if (value == null) return ''
      if (typeof value !== 'string') throw new Error(line + '행의 ' + header + ' 셀은 텍스트로 입력해 주세요.')
      return value
    })
    if (values.every(value => !value.trim())) return
    const [username, name, department, password] = values
    rows.push({ line, username, name, department, password })
  })
  if (!rows.length || rows.length > 200) throw new Error('한 파일에 교직원 1~200명을 입력해 주세요.')
  return rows
}
