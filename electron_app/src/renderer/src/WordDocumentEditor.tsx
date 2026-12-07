import { useEffect, useRef } from 'react'
import type { DocumentEditorProps } from './DocumentEditor'

type WordFrame = Window & {
  mountWord?: (props: DocumentEditorProps) => void
  setWordReadOnly?: (readOnly: boolean) => void
}

export default function WordDocumentEditor(props: DocumentEditorProps): React.JSX.Element {
  const iframe=useRef<HTMLIFrameElement>(null)
  useEffect(()=>{
    const frame=iframe.current?.contentWindow as WordFrame | null
    frame?.setWordReadOnly?.(props.readOnly)
  },[props.readOnly])
  return <iframe ref={iframe} title={props.readOnly ? 'Word 문서 보기' : 'Word 문서 편집'}
    className="word-document-frame" src="./word-editor/index.html" onLoad={event => {
      const frame = event.currentTarget.contentWindow as WordFrame | null
      if (frame?.mountWord) frame.mountWord(props)
      else props.fail('Word 편집 화면을 불러오지 못했습니다. 창을 닫고 다시 열어 주세요.')
    }}/>
}
