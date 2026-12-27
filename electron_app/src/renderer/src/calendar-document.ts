import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

export type PdfRun = {start:number;end:number;x:number;y:number;width:number;height:number}
export type SourcePage = {text:string;runs:PdfRun[];ratio?:number}
export type PlanSource = {text:string;pages:SourcePage[];pdf?:File}

async function pdfText(bytes: Uint8Array) {
  const pdf = await import('pdfjs-dist')
  pdf.GlobalWorkerOptions.workerSrc = workerUrl
  const loading = pdf.getDocument({data:bytes})
  try {
    const document = await loading.promise
    if (document.numPages > 80) throw new Error('PDF를 80쪽 이하로 나눠 주세요.')
    const pages:SourcePage[] = []
    for (let i=1;i<=document.numPages;i++) {
      const page = await document.getPage(i)
      const content = await page.getTextContent()
      const runs:PdfRun[]=[]
      const viewport=page.getViewport({scale:1})
      let text='', y=NaN, right=NaN
      for (const item of content.items) {
        if (!('str' in item)) continue
        const [x,top] = item.transform.slice(4)
        if (Math.abs(top-y)>3 || x<right-15) text+='\n'
        else if (x>right+3) text+=' '
        const [left,baseline]=viewport.convertToViewportPoint(x,top)
        const height=Math.abs(item.height || item.transform[3]) || 10
        if(item.str.trim()) runs.push({start:text.length,end:text.length+item.str.length,
          x:left/viewport.width,y:(baseline-height)/viewport.height,width:item.width/viewport.width,height:height*1.3/viewport.height})
        text+=item.str
        y=top
        right=x+item.width
      }
      pages.push({text,runs,ratio:viewport.width/viewport.height})
      page.cleanup()
    }
    return pages
  } finally { await loading.destroy() }
}

async function xmlText(bytes:Uint8Array,word:boolean) {
  const {default:Zip}=await import('jszip')
  const zip=await Zip.loadAsync(bytes)
  const parts=zip.file(word ? /^word\/document\.xml$/ : /^Contents\/section\d+\.xml$/i)
    .sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true}))
  let result='', total=0
  for (const part of parts) {
    const size=(part as unknown as {_data?:{uncompressedSize?:number}})._data?.uncompressedSize
    if (size===undefined || (total+=size)>16000000) throw new Error('문서 내용을 나눠 주세요.')
    const doc=new DOMParser().parseFromString(await part.async('string'),'application/xml')
    if (doc.querySelector('parsererror')) throw new Error('문서 형식을 확인하세요.')
    const walker=doc.createTreeWalker(doc,NodeFilter.SHOW_ELEMENT)
    for(let node=walker.nextNode();node;node=walker.nextNode()) {
      const element=node as Element
      if (['p','br','lineBreak','tr'].includes(element.localName)) result+='\n'
      if (element.localName==='tab') result+=' '
      if (element.localName==='t') result+=element.textContent
    }
  }
  return result.replace(/\n{3,}/g,'\n\n')
}

export async function readCalendarDocument(file:File):Promise<PlanSource> {
  if (!file.size || file.size>20*1024*1024) throw new Error('20 MB 이하 문서를 선택하세요.')
  const ext=file.name.split('.').pop()?.toLowerCase()
  const bytes=new Uint8Array(await file.arrayBuffer())
  let text=''
  let pages:SourcePage[]=[]
  if (ext==='pdf') {
    pages=await pdfText(bytes)
    text=pages.map(page=>page.text).join('\n\n')
  }
  else if (ext==='docx'||ext==='hwpx') text=await xmlText(bytes,ext==='docx')
  else if (ext==='hwp') {
    const {default:init,HwpDocument}=await import('@rhwp/core')
    await init({module_or_path:new URL('../../../node_modules/@rhwp/core/rhwp_bg.wasm',import.meta.url)})
    const doc=new HwpDocument(bytes)
    try {
      if (doc.pageCount()>80) throw new Error('한글 문서를 80쪽 이하로 나눠 주세요.')
      text=Array.from({length:doc.pageCount()},(_,i)=>JSON.parse(doc.getPageText(i)) as string).join('\n')
    } finally { doc.free() }
  } else throw new Error('PDF, HWP, HWPX, DOCX 파일을 선택하세요.')
  if (!text.trim()) throw new Error('텍스트를 찾지 못했습니다. 스캔본은 문자 인식 후 올리거나 본문을 붙여 넣으세요.')
  return {text:text.trim(),pages,pdf:ext==='pdf'?file:undefined}
}
