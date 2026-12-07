import type { HwpDocument } from '@rhwp/core'

interface Cell { controlIndex: number; cellIndex: number; cellParaIndex: number }
export interface Point { section: number; paragraph: number; offset: number; parent?: number; cells?: Cell[] }
export interface TextRange { anchor: Point; focus: Point }
export interface PageRect { pageIndex: number; x: number; y: number; width: number; height: number }
export interface LetterStyle { fontName?: string; fontSize?: number; bold?: boolean; italic?: boolean; underline?: boolean; textColor?: string }
export const start: Point = { section: 0, paragraph: 0, offset: 0 }
export const collapsed = (point: Point): TextRange => ({ anchor: point, focus: point })
export const compare = (a: Point, b: Point) => a.paragraph - b.paragraph || a.offset - b.offset
export const ordered = ({ anchor, focus }: TextRange): [Point, Point] => compare(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor]

function path(point: Point): string {
  return JSON.stringify(point.cells?.map((cell, index, cells) => index === cells.length - 1 ? { ...cell, cellParaIndex: point.paragraph } : cell))
}
export function sameStory(a: Point, b: Point): boolean {
  return a.section === b.section && a.parent === b.parent && path({ ...a, paragraph: 0 }) === path({ ...b, paragraph: 0 })
}
export function hit(doc: HwpDocument, page: number, x: number, y: number): Point | undefined {
  const value = JSON.parse(doc.hitTest(page, x, y))
  // Header/footer and floating text boxes use separate engine stories.
  if (!Number.isInteger(value.charOffset) || !Number.isInteger(value.paragraphIndex) ||
      value.isHeaderFooter || value.inHeaderFooter || value.isFootnote || value.isShapeText ||
      (value.parentParaIndex != null && !value.cellPath?.length)) return
  return { section: value.sectionIndex, paragraph: value.cellPath?.at(-1)?.cellParaIndex ?? value.paragraphIndex,
    offset: value.charOffset, parent: value.parentParaIndex, cells: value.cellPath }
}
export function length(doc: HwpDocument, p: Point) {
  return p.cells ? doc.getCellParagraphLengthByPath(p.section, p.parent!, path(p)) : doc.getParagraphLength(p.section, p.paragraph)
}
export function paragraphs(doc: HwpDocument, p: Point) {
  return p.cells ? doc.getCellParagraphCountByPath(p.section, p.parent!, path(p)) : doc.getParagraphCount(p.section)
}
export function step(doc: HwpDocument, p: Point, distance: -1 | 1): Point {
  const offset = p.offset + distance
  if (offset < 0 && p.paragraph > 0) {
    const prev = { ...p, paragraph: p.paragraph - 1 }
    return { ...prev, offset: length(doc, prev) }
  }
  if (offset > length(doc, p) && p.paragraph + 1 < paragraphs(doc, p)) return { ...p, paragraph: p.paragraph + 1, offset: 0 }
  return { ...p, offset: Math.min(length(doc, p), Math.max(0, offset)) }
}
export function caretRect(doc: HwpDocument, p: Point): PageRect {
  return JSON.parse(p.cells ? doc.getCursorRectByPath(p.section, p.parent!, path(p), p.offset) : doc.getCursorRect(p.section, p.paragraph, p.offset))
}
export function selectionRects(doc: HwpDocument, range: TextRange): PageRect[] {
  const [a, b] = ordered(range)
  if (!compare(a, b)) return []
  return JSON.parse(a.cells ? doc.getSelectionRectsInCellByPath(a.section, a.parent!, path(a), a.paragraph, a.offset, b.paragraph, b.offset)
    : doc.getSelectionRects(a.section, a.paragraph, a.offset, b.paragraph, b.offset))
}
function segments(doc: HwpDocument, range: TextRange, visit: (p: Point, from: number, to: number) => void) {
  const [a, b] = ordered(range)
  for (let paragraph = a.paragraph; paragraph <= b.paragraph; paragraph++) {
    const p = { ...a, paragraph }
    visit(p, paragraph === a.paragraph ? a.offset : 0, paragraph === b.paragraph ? b.offset : length(doc, p))
  }
}
export function selectedText(doc: HwpDocument, range: TextRange): string {
  const parts: string[] = []
  segments(doc, range, (p, from, to) => parts.push(p.cells ? doc.getTextInCellByPath(p.section, p.parent!, path(p), from, to - from)
    : doc.getTextRange(p.section, p.paragraph, from, to - from)))
  return parts.join('\n')
}
export function styleAt(doc: HwpDocument, p: Point): LetterStyle {
  const properties = JSON.parse(p.cells ? doc.getCellCharPropertiesAtByPath(p.section, p.parent!, path(p), p.offset)
    : doc.getCharPropertiesAt(p.section, p.paragraph, p.offset))
  return { ...properties, fontName: properties.fontFamily }
}
export function format(doc: HwpDocument, range: TextRange, style: LetterStyle) {
  const json = JSON.stringify(style)
  segments(doc, range, (p, from, to) => {
    if (p.cells) doc.applyCharFormatInCellByPath(p.section, p.parent!, path(p), from, to, json)
    else doc.applyCharFormat(p.section, p.paragraph, from, to, json)
  })
}
export function align(doc: HwpDocument, range: TextRange, alignment: string) {
  const json = JSON.stringify({ alignment })
  segments(doc, range, p => {
    if (p.cells) doc.applyParaFormatInCellByPath(p.section, p.parent!, path(p), json)
    else doc.applyParaFormat(p.section, p.paragraph, json)
  })
}
export function replace(doc: HwpDocument, range: TextRange, value: string, style: LetterStyle): Point {
  let [p, end] = ordered(range)
  if (compare(p, end)) {
    if (p.cells) doc.deleteRangeInCellByPath(p.section, p.parent!, path(p), p.paragraph, p.offset, end.paragraph, end.offset)
    else doc.deleteRange(p.section, p.paragraph, p.offset, end.paragraph, end.offset)
  }
  const lines = value.replace(/\r\n?/g, '\n').split('\n')
  for (const [index, text] of lines.entries()) {
    if (index) {
      if (p.cells) doc.splitParagraphInCellByPath(p.section, p.parent!, path(p), p.offset)
      else doc.splitParagraph(p.section, p.paragraph, p.offset)
      p = { ...p, paragraph: p.paragraph + 1, offset: 0 }
    }
    if (!text) continue
    if (p.cells) doc.insertTextInCellByPath(p.section, p.parent!, path(p), p.offset, text)
    else doc.insertText(p.section, p.paragraph, p.offset, text)
    const next = { ...p, offset: p.offset + Array.from(text).length }
    if (Object.keys(style).length) format(doc, { anchor: p, focus: next }, style)
    p = next
  }
  return p
}
