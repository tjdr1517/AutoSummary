import ExcelJS from 'exceljs'
import type { TaskCollection } from '../../shared/school'

export async function collectionWorkbook(data: TaskCollection): Promise<Buffer> {
  const book = new ExcelJS.Workbook()
  book.creator = '교무.zip'
  const sheet = book.addWorksheet('취합 자료', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] })
  sheet.columns = [
    { header: '제출자', width: 18 }, { header: '상태', width: 16 },
    ...data.columns.map(c => ({ header: c.label, width: 24 })), { header: '제출 시각 (한국)', width: 24 }
  ]
  const labels = { todo: '미제출', doing: '작성 중', review: '제출', done: '확인 완료' }
  for (const member of data.members) {
    const response = data.responses.find(r => r.userId === member.userId)
    for (const values of response?.rows || [data.columns.map(() => '')]) {
      sheet.addRow([member.name, labels[member.status], ...values.map((v,i) => v && data.columns[i].type === 'number' ? Number(v) : v), response ? new Date(response.updatedAt).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) : ''])
    }
  }
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF335C81' } }
  sheet.getRow(1).height = 26
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1,sheet.rowCount), column: sheet.columnCount } }
  sheet.eachRow((row, n) => { if (n > 1) row.alignment = { vertical: 'top', wrapText: true } })
  // Strings remain literal strings, including values starting with '=' or '+'.
  return Buffer.from(await book.xlsx.writeBuffer())
}
