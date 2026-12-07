export type SheetCell = { row: number; col: number }
export function columnLetter(index: number): string {
  let result = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result
  return result
}
export function sheetRange(a: SheetCell, b: SheetCell) {
  return { top: Math.min(a.row,b.row), bottom: Math.max(a.row,b.row), left: Math.min(a.col,b.col), right: Math.max(a.col,b.col) }
}
// Excel quotes cells containing tabs, newlines or double quotes when copying.
export function parseSheetClipboard(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false
  const source = text.replace(/\r\n?/g,'\n')
  for (let i=0;i<source.length;i++) {
    const c=source[i]
    if(c==='"' && (quoted || cell==='')) {
      if(quoted && source[i+1]==='"') {cell+='"';i++} else quoted=!quoted
    } else if(!quoted && (c==='\t'||c==='\n')) {
      row.push(cell);cell=''
      if(c==='\n') {rows.push(row);row=[]}
    } else cell+=c
  }
  if(cell || row.length || !source.endsWith('\n')) {row.push(cell);rows.push(row)}
  return rows.length?rows:[['']]
}
export function sheetClipboard(rows: string[][]): string {
  return rows.map(row=>row.map(v=>/[\t\n\r"]/.test(v)?`"${v.replaceAll('"','""')}"`:v).join('\t')).join('\r\n')
}
export function pasteSheet(rows: string[][], cells: string[][], at: SheetCell, width: number, maxRows=100, maxLength=500): string[][] {
  if(at.row+cells.length>maxRows || cells.some(row=>at.col+row.length>width || row.some(v=>v.length>maxLength))) throw new Error(`표의 열 개수 또는 ${maxRows}행·셀당 ${maxLength}자 제한을 초과합니다.`)
  const next=rows.map(row=>[...row])
  while(next.length<at.row+cells.length)next.push(Array(width).fill(''))
  cells.forEach((row,r)=>row.forEach((v,c)=>{next[at.row+r][at.col+c]=v}))
  return next
}
export function filledSheetRows(rows: string[][]): string[][] { return rows.filter(row=>row.some(value=>value.trim())) }
