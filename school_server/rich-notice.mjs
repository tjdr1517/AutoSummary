// Structured content only: no HTML, remote URLs, or arbitrary style attributes.
export function validateRichNotice(value, fileIds, { maxText = 5000 } = {}) {
  if (value == null) return null
  if (Buffer.byteLength(JSON.stringify(value)) > 180000) throw new Error('본문 서식이 너무 많습니다.')
  let count = 0, length = 0
  const containers = {doc:['paragraph','heading','bulletList','orderedList','blockquote','image','horizontalRule'],paragraph:['text','hardBreak'],heading:['text','hardBreak'],bulletList:['listItem'],orderedList:['listItem'],listItem:['paragraph','bulletList','orderedList'],blockquote:['paragraph','heading','bulletList','orderedList']}
  function visit(node, depth=0) {
    if (!node || typeof node !== 'object' || ++count>1500 || depth>12) throw new Error('본문 구조를 확인해 주세요.')
    const out={type:node.type}
    if(node.type==='text') {
      if(typeof node.text!=='string' || !node.text.length) throw new Error('본문 글자를 확인해 주세요.')
      out.text=node.text; length+=node.text.length
      if(node.marks) {
        if(!Array.isArray(node.marks) || node.marks.length>5) throw new Error('본문 서식을 확인해 주세요.')
        out.marks=node.marks.map(mark=>{
          if(['bold','italic','underline','strike'].includes(mark.type)) return {type:mark.type}
          if(mark.type!=='textStyle') throw new Error('지원하지 않는 글자 서식입니다.')
          const attrs={}
          if(mark.attrs?.color) {
            const color=mark.attrs.color
            if(typeof color!=='string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new Error('글자 색상을 확인해 주세요.')
            attrs.color=color
          }
          if(mark.attrs?.fontSize) {
            if(!['12px','14px','16px','18px','24px','32px'].includes(mark.attrs.fontSize)) throw new Error('글자 크기를 확인해 주세요.')
            attrs.fontSize=mark.attrs.fontSize
          }
          if(mark.attrs?.fontFamily) {
            if(!['맑은 고딕','굴림','돋움','바탕','궁서','Arial','Georgia','Verdana'].includes(mark.attrs.fontFamily)) throw new Error('글꼴을 확인해 주세요.')
            attrs.fontFamily=mark.attrs.fontFamily
          }
          return {type:'textStyle',attrs}
        })
      }
    } else if(node.type==='image') {
      if(!fileIds.includes(node.attrs?.fileId)) throw new Error('본문 사진을 다시 첨부해 주세요.')
      out.attrs={fileId:node.attrs.fileId,alt:String(node.attrs?.alt || '본문 사진').slice(0,200)}
    } else if(['hardBreak','horizontalRule'].includes(node.type)) {
      // Leaves carry no attributes.
    } else if(containers[node.type]) {
      if(node.content !== undefined && !Array.isArray(node.content)) throw new Error('본문 구조를 확인해 주세요.')
      if(node.type==='heading') {
        if(![1,2,3].includes(node.attrs?.level)) throw new Error('제목 크기를 확인해 주세요.')
        out.attrs={level:node.attrs.level}
      }
      out.content=(node.content || []).map(child=>{
        if(!containers[node.type].includes(child?.type)) throw new Error('본문 구조를 확인해 주세요.')
        return visit(child,depth+1)
      })
    } else throw new Error('지원하지 않는 본문 형식입니다.')
    return out
  }
  if(value.type!=='doc') throw new Error('본문 형식을 확인해 주세요.')
  const result=visit(value)
  if(length>maxText) throw new Error(`본문은 ${maxText.toLocaleString()}자 이하여야 합니다.`)
  return result
}
export function richNoticeText(node) {
  if(node.type==='text') return node.text
  if(node.type==='image') return '[사진]'
  if(node.type==='hardBreak') return '\n'
  return (node.content || []).map(richNoticeText).join(['doc','bulletList','orderedList','listItem','blockquote'].includes(node.type)?'\n':'')
}
export function richNoticeImages(node) { return node?.type==='image' ? [node.attrs.fileId] : (node?.content || []).flatMap(richNoticeImages) }
