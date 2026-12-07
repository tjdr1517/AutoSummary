import ExcelJS from 'exceljs'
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
