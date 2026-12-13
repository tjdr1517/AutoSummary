// Run from electron_app with node scripts/qa-sent-copies.cjs.
// No network, credentials or real mailboxes. Use Electron's SQLite ABI.
const { buildSync } = require('esbuild')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const root = join(__dirname, '..')
const { outputFiles } = buildSync({
  stdin: { contents: '(' + exercise.toString() + ')()', resolveDir: root },
  platform: 'node', format: 'cjs', bundle: true, write: false, external: ['better-sqlite3']
})
const result = spawnSync(require('electron'), ['-', ...process.argv.slice(2)], {
  cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  input: outputFiles[0].contents, stdio: ['pipe', 'inherit', 'inherit']
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1

function exercise() {
  const assert = require('node:assert/strict')
  const Database = require('better-sqlite3')
  const { mkdtempSync, rmSync, statSync, readFileSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const { randomUUID } = require('node:crypto')
  const { deflateSync } = require('node:zlib')
  const { configureSharedInboxes, sharedInboxPath, sentCopyPath } = require('./src/main/services/shared-inbox')
  const { initializeMessengerMailbox, reserveOutgoingMessage, deleteReservedOutgoingMessage } = require('./src/main/services/messenger-db')
  const { closeSentCopies, sentReservation, sentCopies, writeSentCopies } = require('./src/main/services/sent-copies')
  const { processDelivery, persistCopies } = require('./src/main/services/messenger-delivery')
  const dir = mkdtempSync(join(tmpdir(), 'sent-copies-'))
  configureSharedInboxes(dir)
  const now = Date.now
  let offset = 0
  Date.now = () => now() + offset
  const owner = 'a'.repeat(64), other = 'b'.repeat(64)
  const file = join(dir,'test.udb')
  const queue = sharedInboxPath(file) + '.delivery.sqlite'
  const text = '안녕하세요. 문서 전달과 답장 시험입니다. 📨\n둘째 줄입니다.'
  const html = '<p><b>' + text + '</b></p>'
  const compressed = deflateSync(Buffer.from(html, 'utf16le')).toString('base64')
  const recipients = [71,72].map(key => ({K_MemberID:key,MemberName:'선생님 ' + key,MemberID:'u' + key}))
  const at = '2026/12/12 09:10:13'
  const files = '|2|131077;32768;98309|private_folder|답장.txt|119|private_folder|표 (둘째).csv|119|'
  function reserve(path=file,account=owner,title='전달',schedule='') {
    const token = randomUUID()
    const args = [path, recipients, title, text, compressed, '2026/12/12 09:10:11',
      {sessionId:'qa',filePath:files,copyToken:token},schedule]
    const key = reserveOutgoingMessage(...args)
    const change = sentReservation(token,key,args)
    if (account) persistCopies(path,account,[change])
    return change
  }
  const ack = (entry,id) => processDelivery(file,'setOutgoingMemoId',[entry.key,id,entry.token],owner)
  const read = (...data) => processDelivery(file,'saveOutgoingReceipt',[data],owner)
  const live = (memoId,memberKey=71) => ({memoId,memberKey,receivedAt:at})
  const list = (query={}) => sentCopies(owner,{action:'list',...query})
  const detail = id => sentCopies(owner,{action:'open',id}).detail
  const byMemo = memoId => list({memoId}).items[0]
  const query = (path,sql) => {
    const db = new Database(path)
    try { return db.prepare(sql).pluck().get() } finally { db.close() }
  }
  function locked(path,fn) {
    const db = new Database(path)
    try { db.exec('BEGIN IMMEDIATE'); fn(db) } finally { db.exec('ROLLBACK'); db.close() }
  }
  const replay = () => { offset+=6000; return processDelivery(file,'replayDelivery',[]) }
  try {
    initializeMessengerMailbox(file)
    assert.deepEqual(list().items,[])
    assert.throws(() => sentCopies('../',{action:'list'}))
    const first = reserve(file,owner,'답장','2026/12/15 12:00:00')
    writeSentCopies(owner,[first])
    assert.equal(list().items.length,1)
    assert.equal(list().items[0].memoId,null)
    read(live(901))
    assert.equal(list().items[0].read,0)
    ack(first,901)
    replay()
    assert.equal(byMemo(901).read,1)
    read({...live(901),receivedAt:'2026/12/12 09:30:00'},live(901,73),
      {localKey:first.key,queueId:901,memberKey:72,receivedAt:at})
    assert.equal(byMemo(901).read,1)
    read({localKey:first.key,queueId:950,memberKey:72,receivedAt:at})
    const item = detail(byMemo(901).id)
    assert.equal(item.body,text)
    assert.equal(item.rich.html,html)
    assert.deepEqual(item.members.map(m=>m.readAt),[at,at])
    assert.equal(item.scheduledFor,'2026/12/15 12:00:00')
    assert.deepEqual(item.files,[{name:'답장.txt',size:32768},{name:'표 (둘째).csv',size:98309}])
    closeSentCopies()
    assert.ok(!readFileSync(sentCopyPath(owner)).includes('private_folder'))
    assert.ok(!JSON.stringify(list()).includes('안녕하세요'))
    assert.deepEqual(sentCopies(other,{action:'list'}).items,[])
    assert.throws(()=>list({before:-1}))
    console.log('PASS: cross-account isolation, pending, rich body, attachment metadata, schedules, early, duplicate and offline reads')
    const db = new Database(file)
    try { db.exec('DELETE FROM tbl_send') } finally { db.close() }
    replay()
    assert.equal(detail(item.id).body,text)
    assert.equal(query(file,'SELECT count(*) FROM tbl_send'),0)
    const rejected = reserve()
    assert.equal(rejected.key,first.key)
    persistCopies(file,owner,[{kind:'reject',token:rejected.token}])
    deleteReservedOutgoingMessage(file,rejected.key)
    assert.equal(list().items.length,1)
    const next = reserve()
    ack(next,902)
    read(live(902))
    persistCopies(file,owner,[{kind:'recall',memoId:902}])
    assert.equal(byMemo(902).recalled,true)
    assert.equal(byMemo(901).recalled,false)
    const removed = byMemo(902).id
    sentCopies(owner,{action:'remove',id:removed})
    read(live(902,72))
    assert.throws(()=>detail(removed))
    assert.equal(query(file,'SELECT count(*) FROM tbl_send WHERE MemoID=902'),1)
    assert.equal(query(sentCopyPath(owner),'SELECT count(*) FROM readers'),2)
    console.log('PASS: native deletion, key reuse, rejection, recall, explicit local removal and no resurrection')
    const pending = reserve()
    locked(file,()=>{
      ack(pending,903)
      assert.equal(byMemo(903).read,0)
      read(live(903))
      assert.equal(byMemo(903).read,1)
    })
    replay()
    assert.equal(byMemo(903).read,1)
    const more = []
    locked(sentCopyPath(owner),()=>{
      for (let i=0;i<80;i++) {
        const entry = reserve(file,owner,'묶음 ' + i)
        more.push(entry)
        ack(entry,1000+i)
      }
      read(...more.map((_,i)=>live(1000+i)))
      assert.equal(query(file,"SELECT count(*) FROM tbl_send WHERE MemoID>=1000 AND AnswerBack!=''"),80)
      replay()
      assert.ok(query(queue,'SELECT count(*) FROM jobs')>64)
      assert.ok(!byMemo(1000))
    })
    for (let i=0;i<6;i++) replay()
    assert.equal(query(queue,'SELECT count(*) FROM jobs'),0)
    let page = list(), ids=[]
    for (;;) {
      ids.push(...page.items.map(i=>i.id))
      if (!page.more) break
      assert.equal(page.items.length,30)
      page=list({before:ids.at(-1)})
    }
    assert.equal(new Set(ids).size,82)
    for(let i=0;i<80;i++) assert.equal(byMemo(1000+i).read,1)
    console.log('PASS: independent locks, 161 queued updates, bounded replay, cursor pagination and exact lookup')
    const external = reserve()
    ack(external,1200)
    function externalRead(id,answer) {
      const db = new Database(file)
      try { db.prepare("UPDATE tbl_send SET AnswerBack=? WHERE MemoID=?").run(answer,id) } finally { db.close() }
    }
    externalRead(1200, '|1|71|' + at + '|')
    assert.equal(byMemo(1200).read,0)
    assert.equal(sentCopies(owner,{action:'list',memoId:1200},file).items[0].read,1)
    externalRead(1200, '|2|71|' + at + '|72|' + at + '|')
    assert.equal(sentCopies(owner,{action:'open',id:byMemo(1200).id},file).detail.read,2)
    closeSentCopies()
    externalRead(1200, '')
    assert.equal(byMemo(1200).read,2)
    const reused = reserve()
    ack(reused,1201)
    const another = reserve()
    ack(another,1201)
    read(live(1201))
    assert.deepEqual(list({memoId:1201}).items.map(i=>i.read),[0,0])
    const after = reserve()
    ack(after,1202)
    assert.ok(byMemo(1202))
    assert.equal(query(queue,"SELECT count(*) FROM jobs WHERE error='sent-copy'"),0)
    console.log('PASS: native-only reads synchronized on view, retained across restart, ambiguous server number ignored')
    const deleted = new Database(file)
    try { deleted.exec('DELETE FROM tbl_send WHERE MemoID=1202') } finally { deleted.close() }
    read(live(1202,72))
    assert.equal(byMemo(1202).read,1)
    assert.equal(query(file,'SELECT count(*) FROM tbl_send WHERE MemoID=1202'),0)

    const many = Array.from({length:250},(_,i)=>({ K_MemberID:400+i,MemberName:'수신자 '+i,MemberID:'account'+i }))
    const inline = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const rich = html + '<img src="' + inline + '"><img src="https://example.invalid/image">'
    const token = randomUUID()
    const args = [file, many, '단체 발신', text, deflateSync(Buffer.from(rich, 'utf16le')).toString('base64'),
      '2026/12/12 09:10:11',{sessionId:'large',filePath:'|1|1073741824;1073741824|private_folder|큰 파일.bin|119|',copyToken:token}]
    const group = sentReservation(token,reserveOutgoingMessage(...args),args)
    persistCopies(file,owner,[group])
    ack(group,1203)
    const reports = many.filter((_,i)=>i%2===0).reverse().map(member=>live(1203,member.K_MemberID))
    read(...reports,...reports,live(1203,999))
    const shown = detail(byMemo(1203).id)
    assert.equal(shown.total,250)
    assert.equal(shown.read,125)
    assert.deepEqual(shown.members.map(m=>m.readAt),many.map((_,i)=>i%2===0?at:null))
    assert.deepEqual(shown.rich.images,[inline])
    assert.ok(!shown.rich.html.includes('example.invalid'))
    assert.equal(shown.files[0].size,1073741824)
    closeSentCopies()
    assert.ok(statSync(sentCopyPath(owner)).size<1024*1024)
    console.log('PASS: live read after native deletion, 250 recipients, 125 unique reads, inline picture and 1 GiB attachment metadata')

    const count = process.argv.includes('--stress') ? 1000 : 50
    const times = [[],[]]
    const reservationTimes = [[],[]]
    const bench = 'c'.repeat(64)
    const paths = ['baseline.udb','extra.udb'].map(n=>join(dir,n))
    paths.forEach(initializeMessengerMailbox)
    for (let i=0;i<count;i++) {
      for (const side of (i%2 ? [1,0] : [0,1])) {
        const path=paths[side], account=side?bench:null, id=2000+i
        const start=performance.now()
        const row = reserve(path,account,'측정 ' + i)
        const reserved = performance.now() - start
        processDelivery(path,'setOutgoingMemoId',[row.key,id,side?row.token:undefined],account)
        processDelivery(path,'saveOutgoingReceipt',[[live(id),live(id,72)]],account)
        times[side].push(performance.now()-start)
        reservationTimes[side].push(reserved)
      }
    }
    closeSentCopies()
    for (const path of paths) assert.equal(query(path,"SELECT count(*) FROM tbl_send WHERE AnswerBack LIKE '|2|%'"),count)
    assert.equal(query(sentCopyPath(bench),'SELECT count(*) FROM copies WHERE memoId>0'),count)
    assert.equal(query(sentCopyPath(bench),'SELECT count(*) FROM readers WHERE readAt IS NOT NULL'),2*count)
    const stats=times.map((data, side)=>{
      const pre = reservationTimes[side].sort((a,b)=>a-b)
      data.sort((a,b)=>a-b)
      return {reservationMedianMs:+pre[Math.floor(count*.5)].toFixed(2),medianMs:+data[Math.floor(count*.5)].toFixed(2),p95Ms:+data[Math.floor(count*.95)].toFixed(2)}
    })
    console.log('PASS: synthetic DB-only, two recipients, one acceptance and two receipts per message',JSON.stringify({
      count,baseline:stats[0],withCopy:stats[1],extraFileBytes:statSync(sentCopyPath(bench)).size
    }))
  } finally {
    closeSentCopies()
    Date.now=now
    rmSync(dir,{recursive:true,force:true})
  }
}

