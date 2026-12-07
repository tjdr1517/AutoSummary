import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { DocxEditor } from '@docx-editor.dev/react'
import '@docx-editor.dev/core/styles/editor.css'
import type { DocumentEditorProps } from './src/DocumentEditor'

const korean = {
  loading: { label: 'Word 문서를 여는 중' },
  common: { cancel: '취소', apply: '적용', close: '닫기' },
  toolbar: { ariaLabel: '문서 서식', insert: '삽입', table: '표', insertTable: '표 삽입', image: '그림', pageBreak: '쪽 나누기',
    undo: '실행 취소', redo: '다시 실행', bold: '굵게', boldShortcut: '굵게 (Ctrl+B)', italic: '기울임', italicShortcut: '기울임 (Ctrl+I)', underline: '밑줄', underlineShortcut: '밑줄 (Ctrl+U)', strikethrough: '취소선', fontColor: '글자 색', highlightColor: '형광펜', clearFormatting: '서식 지우기' },
  editingMode: { label: '문서 모드', editing: '편집', editingHint: '문서를 직접 수정합니다.', suggesting: '수정 제안', suggestingHint: '변경 사항을 제안으로 기록합니다.', viewing: '보기', viewingHint: '문서를 읽습니다.' },
  styles: { selectAriaLabel: '문단 스타일', normalText: '본문', normal: '표준', title: '제목', subtitle: '부제목', heading1: '제목 1', heading2: '제목 2', heading3: '제목 3', noSpacing: '간격 없음', quote: '인용', intenseQuote: '강조 인용', listParagraph: '목록 문단' },
  lists: { ariaLabel: '목록', typeAriaLabel: '목록 유형', indentationAriaLabel: '들여쓰기', bulletList: '글머리 기호', numberedList: '번호 매기기', decreaseIndent: '내어쓰기', increaseIndent: '들여쓰기' },
  alignment: { alignLeft: '왼쪽 정렬', center: '가운데 정렬', alignRight: '오른쪽 정렬', justify: '양쪽 정렬' },
  font: { selectAriaLabel: '글꼴', documentFonts: '문서 글꼴', search: '글꼴 검색' },
  fontSize: { label: '글자 크기', listLabel: '글자 크기 목록', decrease: '글자 작게', increase: '글자 크게' }
}

class WordError extends Component<{ children: ReactNode; fail: (reason: string) => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error: Error) { this.props.fail('Word 문서를 표시하지 못했습니다. ' + error.message) }
  render() { return this.state.failed ? null : this.props.children }
}

const wordFonts = { supportedFamilies: ['맑은 고딕', '바탕', '돋움', '굴림', '궁서', '함초롬바탕', '함초롬돋움'] }

function mountWord({ bytes, name, readOnly, ready, changed, fail }: DocumentEditorProps) {
  const root = createRoot(document.getElementById('word')!)
  const source = bytes ? new Uint8Array(bytes) : 'blank'
  const setWordReadOnly = (view: boolean) => root.render(<WordError fail={fail}><DocxEditor document={source} title={name} locale="ko-KR" i18n={korean}
    mode={view ? 'view' : 'edit'} menu={false} navigation={false} rulers={!view} fontNotice={false}
    fonts={wordFonts} renderTitleBarLeft={() => <span hidden className="word-title-row-marker"/>}
    onReady={editor => {
      const check = () => {
        const status = editor.snapshot()
        if (status.openFailure || status.parseError) {
          fail('이 Word 파일을 열 수 없습니다. 암호가 설정되어 있거나 문서가 손상되었는지 확인해 주세요.')
        }
      }
      editor.on('error', check)
      ready(async unchanged => {
        const status = editor.snapshot()
        if (status.openFailure || status.parseError || status.isOpening) throw new Error('Word 문서를 여는 중이거나 읽을 수 없습니다.')
        if (unchanged && bytes) return bytes
        return new Uint8Array(await editor.save())
      })
      check()
    }} onChange={event => { if (!event.source) changed() }}/>
  </WordError>)
  Object.assign(window, { setWordReadOnly })
  setWordReadOnly(readOnly)
}
Object.assign(window, { mountWord })
