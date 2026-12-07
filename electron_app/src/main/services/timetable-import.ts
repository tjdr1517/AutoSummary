import ExcelJS from 'exceljs'
import { stat } from 'node:fs/promises'
import type { TeacherTimetable } from '../../shared/school'

function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value
  if (value == null) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim()
  if (typeof value === 'object' && 'richText' in value) return value.richText.map(run => run.text).join('').trim()
  if (typeof value === 'object' && 'result' in value && (typeof value.result === 'string' || typeof value.result === 'number')) return String(value.result).trim()
  throw new Error(`교사 시트의 ${cell.address} 값을 읽을 수 없습니다. 엑셀에서 값을 확인한 후 다시 저장해 주세요.`)
}
export async function readTeacherWorkbook(path: string): Promise<TeacherTimetable[]> {
  if ((await stat(path)).size > 10 * 1024 * 1024) throw new Error('10 MB 이하의 시간표 파일을 선택해 주세요.')
  const book = new ExcelJS.Workbook()
  try { await book.xlsx.readFile(path, { ignoreNodes: ['mergeCells','dataValidations','conditionalFormatting','drawing','extLst'] }) }
  catch { throw new Error('엑셀 파일을 열 수 없습니다. 암호가 없는 .xlsx 또는 .xlsm 파일인지 확인해 주세요.') }
  const sheet = book.getWorksheet('교사')
  if (!sheet) throw new Error('‘교사’ 시트를 찾을 수 없습니다.')
  if (cellText(sheet.getCell('A2')) !== '번호' || cellText(sheet.getCell('B2')) !== '이름') throw new Error('교사 시트의 A2는 번호, B2는 이름이어야 합니다.')
  for (let i = 0; i < 35; i++) {
    if ((i % 7 === 0 && cellText(sheet.getCell(1,6+i)) !== '월화수목금'[Math.floor(i/7)]) || cellText(sheet.getCell(2,6+i)) !== String(i%7+1))
      throw new Error('교사 시트의 F~AN열에 월~금 1~7교시가 순서대로 있어야 합니다.')
  }
  const rows: TeacherTimetable[] = [], seen = new Set<number>()
  sheet.eachRow((row, n) => {
    if (n <= 2) return
    const name = cellText(row.getCell(2)), numberText = cellText(row.getCell(1))
    const slots = Array.from({length:35}, (_,i) => cellText(row.getCell(i+6)).replace(/\r\n?/g,'\n'))
    if (!name && !numberText && slots.every(s => !s)) return
    const number = Number(numberText)
    if (!name || name.length > 100 || !Number.isSafeInteger(number) || number < 1 || seen.has(number) || slots.some(s => s.length > 200))
      throw new Error(`교사 시트 ${n}행의 번호·이름·수업 내용을 확인해 주세요. 교사 번호는 중복될 수 없습니다.`)
    seen.add(number); rows.push({ number, name, slots, userId: null })
  })
  if (!rows.length || rows.length > 1000) throw new Error('교사 시트에 1~1,000명의 시간표가 있어야 합니다.')
  return rows
}
