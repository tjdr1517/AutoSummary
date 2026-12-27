import test from 'node:test'
import assert from 'node:assert/strict'
import { escapeMessageText, messageDocumentHtml, messageImageIds } from '../src/shared/message-rich.ts'
const text = (value, marks = []) => ({ type: 'text', text: value, marks })
const doc = (...content) => ({ type: 'doc', content })
test('Gentoo receives literal apostrophes in new messages, replies, forwards and fallback text', () => {
  const line = `제목: 희망교실 '정산 안내`
  const message = `'안녕하세요' O'Neil '' "확인" & <자료>`
  const escaped = `'안녕하세요' O'Neil '' &quot;확인&quot; &amp; &lt;자료&gt;`
  assert.equal(escapeMessageText(message), escaped)
  assert.equal(escapeMessageText('&#39; &apos;'), '&amp;#39; &amp;apos;')
  const paragraph = value => ({ type: 'paragraph', content: [text(value)] })
  const html = messageDocumentHtml(doc(paragraph(message), { type: 'horizontalRule' }, paragraph(line),
    { type: 'replyQuote', text: line + '\n' + message }), () => '')
  assert.ok(html.includes(escaped + '</p>'))
  assert.ok(html.includes(line + '</p>'))
  assert.ok(html.includes(line + '<br>' + escaped + '</blockquote>'))
  assert.ok(!html.includes('&#39;'))
  assert.ok(messageDocumentHtml(doc(), () => '', message).includes(escaped))
})

test('a quoted image description cannot close the double-quoted attribute', () => {
  const html = messageDocumentHtml(doc({ type: 'image', attrs: { fileId: 'id', alt: `학생's "사진" <예시>` } }),
    () => 'data:image/png;base64,AAAA')
  assert.ok(html.includes(`alt="학생's &quot;사진&quot; &lt;예시&gt;"`))
})
test('table sizes, cell text and row height survive message serialization', () => {
  const cell = { type: 'tableCell', attrs: { colwidth: [144, 96], colspan: 2 }, content: [{ type: 'paragraph', content: [text('자료 & 일정')] }] }
  const html = messageDocumentHtml(doc({ type: 'table', content: [{ type: 'tableRow', attrs: {height: 64}, content: [cell] }] }), () => '')
  assert.match(html, /<tr height="64"><td colspan="2" rowspan="1" width="240" colwidth="144,96"/)
  assert.match(html, /자료 &amp; 일정/)
})
test('rich message preserves font, size, color, emphasis and a trusted inline photo', () => {
 const body = doc({type:'paragraph',content:[text('사진 & 안내',[{type:'bold'},{type:'textStyle',attrs:{fontFamily:'바탕',fontSize:'24px',color:'#2563b0'}}])]}, {type:'image',attrs:{fileId:'photo1',src:'https://ignored.invalid',alt:'"사진"'}})
 assert.deepEqual(messageImageIds(body), ['photo1'])
 const html = messageDocumentHtml(body, id => { assert.equal(id,'photo1');return 'data:image/jpeg;base64,AAAA' })
 assert.match(html, /font-family:바탕/);assert.match(html,/font-size:24px/);assert.match(html,/color:#2563b0/)
 assert.match(html,/<b>사진 &amp; 안내<\/b>/);assert.match(html,/data:image\/jpeg;base64,AAAA/)
 assert.ok(!html.includes('ignored.invalid'));assert.match(html,/alt="&quot;사진&quot;"/)
})
test('rich message cannot inject HTML, styles or unapproved image sources', () => {
 const html = messageDocumentHtml(doc({type:'paragraph',content:[text('<script>alert(1)</script>',[{type:'textStyle',attrs:{color:'red;position:fixed',fontFamily:'evil',fontSize:'99999px'}}])]}),()=> '')
 assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('<script>'));assert.ok(!html.includes('position:fixed'))
 assert.throws(()=>messageDocumentHtml(doc({type:'image',attrs:{fileId:'x'}}),()=> 'https://external.invalid'),/사진 형식/)
 assert.throws(()=>messageDocumentHtml(doc({type:'iframe'}),()=> ''),/지원하지 않는/)
 let nested=text('deep');for(let i=0;i<35;i++)nested={type:'paragraph',content:[nested]}
 assert.throws(()=>messageDocumentHtml(doc(nested),()=> ''),/복잡/)
})
test('lists and line breaks survive serialization', () => {
 const html=messageDocumentHtml(doc({type:'bulletList',content:[{type:'listItem',content:[{type:'paragraph',content:[text('첫째'),{type:'hardBreak'},text('둘째')]}]}]}),()=> '')
 assert.match(html,/<ul><li><p[^>]*>첫째<br>둘째<\/p><\/li><\/ul>/)
})
test('an emoticon stays between words and only its prepared image is embedded', () => {
  const emoticon = { type: 'emoticon', attrs: { fileId: 'prepared', src: 'file:///ignored.png' } }
  const body = doc({ type: 'paragraph', content: [text('안녕'), emoticon, text('하세요')] })
  assert.deepEqual(messageImageIds(body), ['prepared'])
  const html = messageDocumentHtml(body, id => {
    assert.equal(id, 'prepared')
    return 'data:image/png;base64,AAAA'
  })
  assert.match(html, /안녕<img src="data:image\/png;base64,AAAA" data-cool-emoticon="1"[^>]*>하세요/)
  assert.ok(!html.includes('ignored.png'))
})
