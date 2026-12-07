export const maxDocumentBytes = 8 * 1024 * 1024
const hwpSignature = new TextEncoder().encode('HWP Document File')
const compoundFileSignature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

function checkHwpHeader(bytes) {
  if (bytes.length >= 128 && hwpSignature.every((byte, index) => bytes[index] === byte)) return
  if (bytes.length < 512 || !compoundFileSignature.every((byte, index) => bytes[index] === byte)) {
    throw new Error('한글 파일 형식을 확인해 주세요.')
  }
  let offset = bytes.indexOf(hwpSignature[0])
  while (offset >= 0 && !hwpSignature.every((byte, index) => bytes[offset + index] === byte)) {
    offset = bytes.indexOf(hwpSignature[0], offset + 1)
  }
  if (offset < 0 || offset + 40 > bytes.length) throw new Error('한글 파일의 문서 헤더를 찾을 수 없습니다.')
  if (bytes[offset + 36] & 6) throw new Error('암호 또는 배포용 보호가 적용된 한글 문서입니다.')
}

// Inspect the ZIP directory before handing a school document to a renderer.
export function checkDocument(name, bytes) {
  const ext = typeof name === 'string' && name.match(/^([^\\/:*?"<>|\x00-\x1f]{1,150})\.(hwp|hwpx|docx)$/i)?.[2].toLowerCase()
  if (!ext) throw new Error('한글(HWP·HWPX) 또는 Word(DOCX) 파일을 선택해 주세요.')
  if (!bytes.length || bytes.length > maxDocumentBytes) throw new Error('문서는 8 MB 이내로 올려 주세요.')
  if (ext === 'hwp') return checkHwpHeader(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = offset => view.getUint16(offset, true)
  const u32 = offset => view.getUint32(offset, true)
  const earliestEnd = Math.max(0, bytes.length - 65557)
  let end = bytes.length - 22
  for (; end >= earliestEnd; end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break
  }
  if (end < earliestEnd || u16(end + 4) || u16(end + 6)) throw new Error('손상되었거나 암호로 보호된 문서입니다.')
  const count = u16(end + 10)
  const decoder = new TextDecoder()
  let offset = u32(end + 16)
  let total = 0
  let found = false
  if (count > 10000) throw new Error('문서에 포함된 항목이 너무 많습니다.')
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50 || (u16(offset + 8) & 1)) throw new Error('손상되었거나 암호로 보호된 문서입니다.')
    const length = u16(offset + 28), start = offset + 46
    const path = decoder.decode(bytes.subarray(start, start + length))
    total += u32(offset + 24)
    if (total > 64 * 1024 * 1024 || /(?:^|\/)vbaProject\.bin$/i.test(path)) throw new Error('매크로 문서 또는 압축 해제 후 64 MB가 넘는 문서는 열 수 없습니다.')
    found ||= path === (ext === 'docx' ? 'word/document.xml' : 'Contents/section0.xml')
    offset = start + length + u16(offset + 30) + u16(offset + 32)
  }
  if (!found || offset !== end) throw new Error('파일 확장자와 문서 내용이 맞지 않습니다.')
}
