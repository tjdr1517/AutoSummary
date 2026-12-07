import { validateRichNotice, richNoticeText } from './rich-notice.mjs'
export { richNoticeText as richTaskText }
export const MAX_RICH_TASK_BYTES = 9 * 1024 * 1024
export function validateRichTask(value) {
  if (value == null) return null
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_RICH_TASK_BYTES) throw new Error('본문 사진은 합계 6MB 이내로 넣어 주세요.')
  const images = new Map(); let bytes = 0, count = 0
  function extract(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 12 || ++count > 1500) throw new Error('본문 구조를 확인해 주세요.')
    if (node.type === 'image') {
      const src = node.attrs?.src
      if (typeof src !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) throw new Error('사진을 다시 넣어 주세요.')
      const data = Buffer.from(src.slice(22), 'base64'); bytes += data.length
      if (images.size >= 5 || data.length > 2 * 1024 * 1024 || bytes > 6 * 1024 * 1024) throw new Error('본문 사진은 장당 2MB, 합계 6MB, 최대 5개입니다.')
      if (data.length < 45 || data.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' || data.toString('ascii',12,16) !== 'IHDR' || !data.readUInt32BE(16) || !data.readUInt32BE(20) || data.readUInt32BE(16) > 1600 || data.readUInt32BE(20) > 1600 || data.toString('ascii',data.length-8,data.length-4) !== 'IEND') throw new Error('지원하지 않는 사진 형식입니다.')
      const fileId = `task-photo-${images.size}`; images.set(fileId,src)
      return {type:'image',attrs:{fileId,alt:node.attrs?.alt}}
    }
    if (node.content !== undefined && !Array.isArray(node.content)) throw new Error('본문 구조를 확인해 주세요.')
    return {...node,...(node.content ? {content:node.content.map(child=>extract(child,depth+1))} : {})}
  }
  const clean = validateRichNotice(extract(value), [...images.keys()], {maxText:20000})
  function restore(node) { return node.type === 'image' ? {type:'image',attrs:{src:images.get(node.attrs.fileId),alt:node.attrs.alt}} : {...node,...(node.content ? {content:node.content.map(restore)} : {})} }
  return restore(clean)
}
