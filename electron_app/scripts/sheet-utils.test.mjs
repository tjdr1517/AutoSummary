import test from 'node:test'
import assert from 'node:assert/strict'
import {columnLetter,parseSheetClipboard,sheetClipboard,pasteSheet,filledSheetRows,sheetRange} from '../src/renderer/src/sheet-utils.ts'

test('Excel clipboard preserves quoted multiline cells, tabs, quotes and Korean',()=>{
 const cells=[['학급','내용'],['1-1','첫 줄\n둘째 줄'],['2-1','탭\t구분과 "인용"']]
 assert.deepEqual(parseSheetClipboard(sheetClipboard(cells)),cells)
 assert.deepEqual(parseSheetClipboard('색연필\t25\r\n도화지\t100\r\n'),[['색연필','25'],['도화지','100']])
 assert.deepEqual(parseSheetClipboard('값\t'),[['값','']])
})
test('Sheet paste expands rows without changing other cells and rejects overflow atomically',()=>{
 const original=[['기존','1','유지']]
 assert.deepEqual(pasteSheet(original,[['새값','2'],['다음','3']],{row:0,col:0},3),[['새값','2','유지'],['다음','3','']])
 assert.deepEqual(original,[['기존','1','유지']])
 assert.throws(()=>pasteSheet(original,[['a','b']],{row:0,col:2},3))
 assert.throws(()=>pasteSheet(original,[['a'],['b']],{row:99,col:0},3))
 assert.throws(()=>pasteSheet(original,[['x'.repeat(501)]],{row:0,col:0},3))
})
test('Empty visual rows are excluded from submission, numeric zero is retained',()=>{
 assert.deepEqual(filledSheetRows([['',''],['물품','0'],['  ',''],['다른 물품','']]),[['물품','0'],['다른 물품','']])
 assert.equal(columnLetter(0),'A');assert.equal(columnLetter(25),'Z');assert.equal(columnLetter(26),'AA')
 assert.deepEqual(sheetRange({row:4,col:3},{row:1,col:0}),{top:1,bottom:4,left:0,right:3})
})
