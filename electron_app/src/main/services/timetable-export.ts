import ExcelJS from 'exceljs'
import type { TeacherTimetable } from '../../shared/school'

export async function teacherWorkbook(rows: TeacherTimetable[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('교사', {
    views: [{ state: 'frozen', xSplit: 2, ySplit: 2, topLeftCell: 'F3' }],
    properties: { defaultRowHeight: 34 }
  })
  sheet.getCell('A1').value = '교사 시간표'
  sheet.mergeCells('A1:B1')
  sheet.getCell('A2').value = '번호'
  sheet.getCell('B2').value = '이름'
  sheet.getCell('A2').note = '3행부터 교사 한 명당 한 줄씩 입력하세요. 번호는 중복되지 않는 양의 정수입니다.'
  sheet.getCell('F2').note = '수업을 입력하고 과목과 학급은 Alt+Enter로 줄을 나누세요. 공강은 빈칸으로 둡니다.'
  sheet.getColumn(1).width = 7
  sheet.getColumn(2).width = 14
  // Reserve the original workbook's C–E columns so periods still start at F.
  for (let col = 3; col <= 5; col++) sheet.getColumn(col).hidden = true
  for (const [day, label] of Array.from('월화수목금').entries()) {
    const first = 6 + day * 7
    sheet.mergeCells(1, first, 1, first + 6)
    sheet.getCell(1, first).value = label
    for (let period = 0; period < 7; period++) {
      const col = first + period
      sheet.getCell(2, col).value = period + 1
      sheet.getColumn(col).width = 13
      sheet.getColumn(col).alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    }
  }
  for (const [index, teacher] of rows.entries()) {
    const row = sheet.getRow(index + 3)
    row.getCell(1).value = teacher.number
    row.getCell(2).value = teacher.name
    teacher.slots.forEach((value, slot) => { if (value) row.getCell(6 + slot).value = value })
  }
  for (const index of [1, 2]) {
    const row = sheet.getRow(index)
    row.height = 24
    row.eachCell(cell => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: index === 1 ? 'FF364961' : 'FF516981' } }
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
    })
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}
