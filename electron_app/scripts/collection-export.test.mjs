import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { collectionWorkbook } from '../src/main/services/collection-export.ts'

test('취합 xlsx를 다시 열면 한글·숫자·미제출자·수식처럼 보이는 문자열이 보존된다',async()=>{
  const data={title:'준비물',columns:[{label:'물품',type:'text',example:'예시만 있는 값'},{label:'수량',type:'number'}],members:[{userId:'a',name:'김교사',status:'review'},{userId:'b',name:'이교사',status:'todo'}],responses:[{userId:'a',rows:[['=HYPERLINK("https://example.com")','25'],['색연필','0']],version:1,updatedAt:'2026-11-09T01:00:00Z'}]}
  const bytes=await collectionWorkbook(data)
  assert.equal(bytes.subarray(0,2).toString(),'PK')
  const book=new ExcelJS.Workbook();await book.xlsx.load(bytes)
  const sheet=book.getWorksheet('취합 자료')
  assert.equal(sheet.rowCount,4)
  assert.equal(sheet.getCell('C2').value,data.responses[0].rows[0][0]);assert.equal(sheet.getCell('C2').type,ExcelJS.ValueType.String)
  assert.equal(sheet.getCell('D2').value,25);assert.equal(sheet.getCell('D3').value,0)
  assert.equal(sheet.getCell('C4').value,'');assert.ok(!JSON.stringify(sheet.getSheetValues()).includes('예시만 있는 값'));
  assert.equal(sheet.getCell('A4').value,'이교사');assert.equal(sheet.getCell('B4').value,'미제출')
  assert.equal(sheet.getCell('E2').value,'2026-11-09 10:00:00')
  assert.equal(sheet.views[0].ySplit,1);assert.ok(sheet.autoFilter)
})
