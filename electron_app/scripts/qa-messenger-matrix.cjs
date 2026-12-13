// Run with node scripts/qa-messenger-matrix.cjs [--stress] in electron_app.
// Real parser, delivery journal, SQLite and inbox queries. All inputs and
// mailboxes are disposable. No real logins, sockets or address books.
const { buildSync } = require('esbuild')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const root = join(__dirname, '..')
const { outputFiles } = buildSync({
  stdin: { contents: '(' + exercise.toString() + ')()', resolveDir: root },
  platform: 'node', format: 'cjs', bundle: true, write: false,
  define: { 'import.meta.url': '""' }, external: ['better-sqlite3','electron']
})
const result = spawnSync(require('electron'), ['-', ...process.argv.slice(2)], {
  cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  input: outputFiles[0].contents, stdio: ['pipe', 'inherit', 'inherit']
})
if (result.error) throw result.error
process.exitCode = result.status ?? 1

function exercise() {
  const assert = require('node:assert/strict')
  const fs = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const { deflateSync } = require('node:zlib')
  const Database = require('better-sqlite3')
  const dir = fs.mkdtempSync(join(tmpdir(), 'mail-matrix-'))
  require('node:os').homedir = () => dir // isolate legacy download folder discovery
  const { configureSharedInboxes, sharedInboxPath, openSharedInbox } = require('./src/main/services/shared-inbox')
  const { initializeMessengerMailbox, reserveOutgoingMessage, readReceiptRow } = require('./src/main/services/messenger-db')
  const { processDelivery } = require('./src/main/services/messenger-delivery')
  const { checkDelivery } = require('./src/main/services/messenger-diagnostics')
  const { parseIncomingDelivery } = require('./src/main/services/coolmessenger-protocol')
  const { readMessagePage, readInboxHighKey, readMessageCounts, readReceivedMessagesAfter, resolveMessageAttachmentPaths } = require('./src/main/services/messages')
  const clock = Date.now
  let now = clock()
  Date.now = () => now
  const stats = { scenarios:0, memos:0, offlineReports:0, attachments:0, appReads:0, officialReads:0, replayed:0 }
  const u = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes }
  const wide = v => Buffer.from(v + '\0', 'utf16le')
  const date = '2026/12/12 12:34:56 (Sat)'
  const receipt = (key, id, reader=92, target='71;') => Buffer.concat([u(reader),wide(''),wide(''),wide(date),wide(key),wide(''),
    Buffer.from([0xe4]),u(0),wide(target),u(0),u(id),u(0)])
  const frame = (cmd, data) => Buffer.concat([u(cmd),Buffer.alloc(12),data])
  const queued = rows => frame(10, Buffer.concat([u(71),u(rows.length),u(1),...rows]))
  const compressed = text => '{COMP}'+deflateSync(Buffer.from('<div>'+text+'</div>','utf16le')).toString('base64')
  const memoRow = m => Buffer.concat([u(m.from), wide(m.session), wide(m.files), wide(date), Buffer.from(compressed(m.text)+'\0'),
    wide('동일한 제목'), Buffer.from([133]),u(m.token),wide('71;81;91;'),u(1),u(m.id),u(0)])
  const db = (path, fn) => {
    const handle = new Database(path,{fileMustExist:true})
    try {return fn(handle)} finally {handle.close()}
  }
  const page = (file,readFilter='inbox',messageFilter='all',query='') =>
    readMessagePage(file,{readFilter,messageFilter,query,limit:500}).messages
  const delivery = (file, op, ...args) => processDelivery(file,op,args)
  const sync = file => { now+=6000; delivery(file,'replayDelivery') }
  const examine = (label,fn) => {
    try { fn(); console.log('PASS',label) }
    catch (error) { console.error('FAIL',label, String(error).slice(0,380),error.stack?.match(/at .+\[stdin\].+/)?.[0]); process.exitCode=1 }
  }
  const base = name => {
    const file=join(dir,name+'.udb')
    initializeMessengerMailbox(file)
    configureSharedInboxes(join(dir,'profile-1'))
    readInboxHighKey(file,true)
    return file
  }
  function sample(id,index) {
    const hasFiles = index%3 !== 0
    return {
      id, from: index%2 ? 92 : 93, token:501+index,
      text:index<2 ? '같은 내용 한글' : '확인 '+id+' 가나다 ①② 100%_완료',
      files:hasFiles?'|2|36;15;21|Z:\\fixture|같은 이름.txt|0|Z:\\fixture|묶음 자료.csv|0|':'',
      session:hasFiles?'session-'+id:''
    }
  }
  const commit = (file,batch) => {
    if(batch.memos.length) delivery(file,'saveIncomingMemos',batch.memos,false)
    if(batch.receipts.length) delivery(file,'saveOutgoingReceipt',batch.receipts)
  }
  function reserve(file,index) {
    const person = n => ({ K_MemberID:n, MemberID:'member'+n, MemberName:'test'+n })
    const key=reserveOutgoingMessage(file,[person(92),person(93)],'동일한 제목','같은 본문','x','2026/12/12 12:00:00')
    delivery(file,'setOutgoingMemoId',key,200+index)
    return key
  }
  const nativeInsert = (file,rows) => db(file,conn=>{
    const add=conn.prepare("INSERT INTO tbl_recv(MemoID,SenderKey,Sender,Title,MessageText,MessageBody,IsUnRead,FilePath,CoolFile2SessionID,ReferenceList,CCList,ReceiveDate) VALUES (?,?,?,'동일한 제목',?,?,?,?,?,'|2|71|81|','|1|91|',?)")
    conn.transaction(()=>{for(const m of rows) add.run(m.id,'|1|'+m.from+'|','fixture',m.text,compressed(m.text),m.token,m.files,m.session,date)})()
  })
  const nativeRead = (file,id) => db(file,conn=>conn.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE MemoID=?').run(id))
  function scenario(start,after,round) {
    const file=base([start,after,round].join('-'))
    const rows=Array.from({length:8},(_,i)=>sample(9000+i,i))
    const keys=rows.slice(0,4).map((_,i)=>reserve(file,i))
    // Offline read reports precede, split and follow two senders' memos.
    const mix = rows.map(memoRow)
    mix.unshift(receipt(keys[1],11000))
    mix.splice(3,0,receipt(keys[0],11001),receipt(keys[0],11002,93),receipt(keys[1],11003))
    mix.push(receipt(keys[2],11004,99),receipt(keys[3],11005,92,'77;'))
    const batch=parseIncomingDelivery(queued(mix),71)
    assert.equal(batch.invalidReceipts,1)
    assert.equal(batch.receipts.length,5)
    assert.equal(batch.memos.length,rows.length)
    const hasOfficial = state => state==='official'||state==='both'
    const hasApp = state => state==='app'||state==='both'
    const at = start==='offline' ? after==='offline' ? 'app' : after : start
    if(start==='offline'){
      assert.equal(page(file).length,0)
      assert.equal(page(file,'sent').flatMap(m=>m.receipts).filter(r=>r.received).length,0)
      now+=3600000 // simulated hour in the queue
    }
    if(hasOfficial(at) && (!hasApp(at)||round%2===0)) nativeInsert(file,rows)
    if(hasApp(at)){
      commit(file,batch)
      if(at==='both' && round%2!==0) nativeInsert(file,rows)
    }
    const rawCount = () => db(file,c=>c.prepare('SELECT COUNT(*) FROM tbl_recv').pluck().get())
    if(!hasApp(at)){
      assert.equal(db(sharedInboxPath(file),c=>c.prepare('SELECT COUNT(*) FROM tbl_recv').pluck().get()),0)
      assert.equal(rawCount(),rows.length)
      nativeRead(file,rows[0].id)
    }
    if(at==='app')assert.equal(rawCount(),0)
    if(after==='offline') delivery(file,'flushDelivery')
    const first = page(file)
    assert.equal(first.length,rows.length)
    const identities=new Map(first.map(m=>[m.memoId,m.key]))
    if(after==='official')sync(file)
    if(!hasApp(at)) commit(file,batch)
    // Read only half of the identical subjects, in reverse order.
    for(const i of [6,4,2,0]){
      const id=rows[i].id
      if(after==='official'||(after==='both'&&i%4===2)){
        sync(file)
        nativeRead(file,id)
        stats.officialReads++
      }else{
        const row=readReceiptRow(file,identities.get(id))
        if(row.IsUnRead) {
          assert.equal(row.IsUnRead,rows[i].token)
          delivery(file,'setLocallyRead',row)
          stats.appReads++
        }
      }
    }
    sync(file)
    const again=parseIncomingDelivery(queued([...mix].reverse()),71)
    commit(file,again)
    sync(file)
    assert.equal(rawCount(),8)
    readInboxHighKey(file,true)
    const visible=page(file)
    assert.equal(visible.length,8)
    assert.equal(readMessageCounts(file).unread,4)
    assert.equal(page(file,'unread').length,4)
    assert.equal(page(file,'inbox','attachment').length,5)
    assert.equal(page(file,'inbox','all','100%_').length,6)
    assert.equal(readReceivedMessagesAfter(file,0).length,8)
    for(const m of visible) {
      const x=rows[m.memoId-9000]
      assert.equal(m.key,identities.get(x.id))
      assert.equal(m.unread,Boolean(x.id%2))
      assert.equal(m.inOfficialInbox,true)
      assert.equal(m.body.trim(),x.text)
      assert.equal(m.fileSessionId,x.session)
      assert.deepEqual(m.attachments.map(f=>[f.name,f.size]),x.files?[['같은 이름.txt',15],['묶음 자료.csv',21]]:[])
      assert.deepEqual(m.recipients.map(p=>p.memberKey),[71,81])
      assert.deepEqual(m.ccRecipients.map(p=>p.memberKey),[91])
      stats.attachments+=m.attachments.length
    }
    const sent=page(file,'sent').sort((a,b)=>a.key-b.key)
    assert.deepEqual(sent.map(s=>s.receipts.filter(r=>r.received).map(r=>r.memberKey)),[[92,93],[92],[],[]])
    const audit=checkDelivery(file,false,true)
    assert.deepEqual([audit.localOnly,audit.nativeOnly,audit.pending,audit.stalled,audit.unconfirmed],[0,0,0,0,0])
    configureSharedInboxes(join(dir,'fresh-profile'))
    readInboxHighKey(file,true)
    assert.deepEqual(page(file,'unread').map(m=>m.memoId).sort(),[9001,9003,9005,9007])
    stats.scenarios++
    stats.memos+=rows.length
    stats.offlineReports+=batch.receipts.length
    stats.replayed+=again.memos.length+again.receipts.length
  }
  try {
    if (!process.argv.includes('--probes')) {
      const states = ['both','app','official','offline']
      const rounds=process.argv.includes('--stress')?3:1
      for (const start of states) for (const after of states) for(let r=0;r<rounds;r++){
        scenario(start,after,r)
      }
      console.log('PASS transition matrix',JSON.stringify(stats))
    }
    examine('queued receipts, numeric bodies, attachments and invalid routes in varied order',()=>{
      // Reproducible permutations. Keep an independent ordered oracle for each
      // record type so a parser cannot pass by skipping both a memo and its report.
      let seed=1212
      const random=()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)
      let frames=0, records=0
      for(const length of [1,2,3,7,16,31,64,129,257]) {
        const items=Array.from({length},(_,i)=>{
          const m=sample(20000+i,i)
          const numeric=Buffer.concat([u(m.from),wide(''),wide(''),wide(date),Buffer.from(String(i+1)+'\0'),
            wide(''),Buffer.from([133]),u(m.token),wide('81;71;'),u(1),u(m.id),u(0)])
          return {id:m.id,memo:i%4 ? memoRow(m) : numeric,ack:receipt(1+i,30000+i),invalid:receipt(1+i,40000+i,92,'81;')}
        })
        for(let round=0;round<12;round++) {
          const mix=items.map(item=>{
            const kind=round===0 ? 'memo' : round===1 ? 'ack' : ['memo','memo','ack','invalid','ack'][random()%5]
            return {kind,bytes:item[kind],id:item.id}
          })
          for(let i=mix.length-1;i>0;--i) {
            const j=random()%(i+1)
            const swap=mix[j]
            mix[j]=mix[i]
            mix[i]=swap
          }
          const encoded=queued(mix.map(r=>r.bytes))
          const result=parseIncomingDelivery(encoded,71)
          assert.deepEqual(result.memos.map(r=>r.memoId),mix.filter(r=>r.kind==='memo').map(r=>r.id))
          assert.deepEqual(result.receipts.map(r=>[r.queueId,r.localKey]),mix.filter(r=>r.kind==='ack').map(r=>[r.id+10000,r.id-19999]))
          assert.equal(result.invalidReceipts,mix.filter(r=>r.kind==='invalid').length)
          for(const m of result.memos){
            const i=m.memoId-20000
            assert.equal(m.unread,501+i)
            assert.deepEqual(m.ccKeys,i%4 ? [91] : [71])
            if(i%4===0) assert.equal(m.richBody,String(i+1))
            else assert.equal(m.fileSessionId,sample(m.memoId,i).session)
          }
          frames++
          records+=mix.length
        }
      }
      console.log('Parsed',frames,'batches with',records,'records')
    })
    examine('file-only quoted reply, reopened mailboxes and reordered attachment identities',()=>{
      const { createHash } = require('node:crypto')
      const { messageDocumentHtml } = require('./src/shared/message-rich')
      const { readMessageRichContent } = require('./src/main/services/messages')
      const { uniqueMessageFilenames } = require('./src/shared/message-filename')
      const outgoing = base('reply-sent'), incoming = base('reply-inbox')
      const names = uniqueMessageFilenames(['같은 이름.txt','같은 이름.txt'])
      const sources = names.map((name,i)=>{
        const data = Buffer.alloc(120, i+1), path = join(dir, 'original-'+i+'.txt')
        fs.writeFileSync(path,data)
        fs.writeFileSync(join(dir,name),Buffer.alloc(120,9))
        return { name,path,sha256:createHash('sha256').update(data).digest('hex') }
      })
      const body = '[첨부파일]', title = 'Re: 원문 포함'
      const html = messageDocumentHtml({type:'doc',content:[{type:'paragraph'},
        {type:'paragraph',content:[{type:'text',text:body}]},
        {type:'replyQuote',text:'원문 쪽지\n보낸 사람: 테스트\n가나다 & <표시>'}]},()=>'',body)
      const payload = deflateSync(Buffer.from(html, 'utf16le')).toString('base64')
      for (let i=0;i<6;i++) {
        const files = i%2 ? [...sources].reverse() : sources
        const sessionId = 'reply-session-'+i, memoId = 17001+i
        const filePath = '|2|240;120;120|'+files.map(f=>dir+'|'+f.name+'|119|').join('')
        const key=reserveOutgoingMessage(outgoing,[{K_MemberID:71,MemberID:'test',MemberName:'테스트'}],
          title,body,payload,date,{sessionId,filePath,sources:files})
        delivery(outgoing,'setOutgoingMemoId',key,memoId)
        const row={memoId,senderKey:92,senderName:'테스트',senderId:'source',title,text:body,
          receivedAt:date,unread:key,richBody:'{COMP}'+payload,recipientKeys:[71],ccKeys:[],filePath,fileSessionId:sessionId}
        delivery(incoming,'saveIncomingMemos',[row],false)
        sync(incoming)
        const received=page(incoming).find(m=>m.memoId===memoId)
        assert.ok(received.unread)
        if(i%2) nativeRead(incoming,memoId)
        else delivery(incoming,'setLocallyRead',readReceiptRow(incoming,received.key))
        delivery(incoming,'saveIncomingMemos',[row,row],false)
        sync(incoming)
        readInboxHighKey(incoming,true)
        const sent=page(outgoing,'sent').find(m=>m.memoId===memoId)
        assert.equal(sent.fileSessionId,sessionId)
        const paths=resolveMessageAttachmentPaths(sent.attachments,'send',[],[],{dbPath:outgoing,session:sent.fileSessionId,verify:true})
        assert.deepEqual(paths,files.map(f=>f.path))
        assert.deepEqual(received.attachments.map(f=>f.name),files.map(f=>f.name))
        assert.equal(readMessageRichContent(incoming,received.key).html,html)
        assert.equal(page(incoming).length,i+1)
        assert.equal(page(incoming,'unread').length,0)
        assert.equal(page(outgoing,'sent').length,i+1)
        assert.equal(db(incoming,c=>c.prepare('SELECT count(*) FROM tbl_recv').pluck().get()),i+1)
      }
    })
    examine('attachment identity independent of sender filesystem',()=>{
      const file=join(dir,'sender-only.txt')
      fs.writeFileSync(file,'fake')
      const a={name:'sender-only.txt',sourcePath:file,size:4,localPath:'',kind:'file'}
      assert.deepEqual(resolveMessageAttachmentPaths([a],'send',[],[]),[file])
      assert.deepEqual(resolveMessageAttachmentPaths([a],'recv',[],[]),[''])
      assert.deepEqual(resolveMessageAttachmentPaths([a],'recv',[{path:file,size:4}],[]),[file])
    })
    examine('legacy download roots, ambiguous matches and incomplete metadata',()=>{
      const name='legacy-동일.txt'
      const roots=['left','right'].map(r=>join(dir,r))
      for (const root of roots) fs.mkdirSync(root)
      const a={name,sourcePath:join(dir,name),size:4,kind:'file',localPath:''}
      fs.writeFileSync(a.sourcePath,'fake')
      const [one,two]=roots.map(r=>join(r,name))
      fs.writeFileSync(one,'data')
      fs.writeFileSync(two,'diff')
      const find=(f,d,saved=[])=>resolveMessageAttachmentPaths([f],'recv',saved,d)[0]
      assert.equal(find(a,[roots[0]]),one)
      assert.equal(find(a,roots),'')
      assert.equal(find(a,undefined),'')
      assert.equal(find(a,roots,[{path:two,size:4}]),two)
      assert.equal(find({...a,name:'../'+name},[roots[0]]),'')
      assert.equal(find({...a,size:0},[roots[0]]),'')
      assert.equal(find({...a,size:8},[roots[0]]),'')
    })
    examine('read survived native duplicate replacing previously read row',()=>{
      const file=base('duplicate')
      const rows=[sample(14010,1)]
      commit(file,parseIncomingDelivery(queued(rows.map(memoRow)),71))
      sync(file)
      const key=page(file)[0].key
      nativeRead(file,14010)
      assert.equal(page(file)[0].unread,false)
      nativeInsert(file,rows)
      db(file,c=>c.prepare('DELETE FROM tbl_recv WHERE MemoID=? AND IsUnRead=0').run(14010))
      readInboxHighKey(file,true)
      assert.equal(page(file)[0].key,key)
      assert.equal(page(file)[0].unread,false)
      assert.equal(readReceiptRow(file,key).IsUnRead,0)
    })
    examine('native-only import, v2 migration, stale snapshot and reused sender key',()=>{
      const file=base('migrate')
      const m=sample(14011,1)
      nativeInsert(file,[m])
      const key=page(file)[0].key
      const stale=join(dir,'stale.udb')
      fs.copyFileSync(file,stale)
      db(sharedInboxPath(file),c=>c.exec('DROP INDEX IF EXISTS inbox_unobserved_reads; PRAGMA user_version=2'))
      nativeRead(file,m.id)
      assert.equal(page(file)[0].unread,false)
      db(sharedInboxPath(file),c=>{
        assert.equal(c.pragma('user_version',{simple:true}),3)
        assert.deepEqual(c.prepare('SELECT IsUnRead, PendingRead FROM tbl_recv WHERE MessageKey=?').get(key),{IsUnRead:0,PendingRead:0})
      })
      const snapshot=openSharedInbox(file,{snapshot:stale,view:true})
      try { assert.equal(snapshot.prepare('SELECT IsUnRead FROM temp.tbl_recv').pluck().get(),0) }
      finally { snapshot.close() }
      db(stale,c=>assert.equal(c.prepare('SELECT IsUnRead FROM tbl_recv').pluck().get(),m.token))
      db(file,c=>c.prepare("UPDATE tbl_recv SET SenderKey='|1|93|',IsUnRead=625 WHERE MemoID=?").run(m.id))
      readInboxHighKey(file,true)
      const replacement=page(file)[0]
      assert.notEqual(replacement.key,key)
      assert.equal(replacement.unread,true)
      assert.equal(replacement.senderKey,93)
      nativeInsert(file,[m])
      readInboxHighKey(file,true)
      assert.deepEqual(page(file).map(r=>[r.senderKey,r.unread]).sort(),[[92,false],[93,true]])
      assert.equal(page(file).find(r=>r.senderKey===92).key,key)
    })
    examine('short live memo and complete copy after replay',()=>{
      const file=base('short')
      const m=sample(14001,1)
      const live={msgIdentity:m.id,senderIdentity:m.from,isRead:m.token,senderId:'fixture',title:'',message:'',recipient:{re:[{k:71}]}}
      const parse=(code,data)=>parseIncomingDelivery(frame(code,data),71)
      commit(file,parse(8,Buffer.from(JSON.stringify(live))))
      const key=page(file)[0].key
      delivery(file,'setLocallyRead',readReceiptRow(file,key))
      const rich={...live,title:'동일한 제목',message:compressed(m.text),fileSessionId:m.session,filePath:[{name:'같은 이름.txt',size:15},{name:'묶음 자료.csv',size:21}],recipient:{re:[{k:71},{k:81}],cc:[{k:91}]}}
      const data=Buffer.from('\ufeff'+JSON.stringify({msg:[rich,live,{...live,msgIdentity:14111,recipient:{re:[{k:999}]}}]})+'\0','utf16le')
      const queuedBatch=parse(62,deflateSync(data))
      assert.equal(queuedBatch.memos.length,2)
      commit(file,queuedBatch)
      sync(file)
      const [item]=page(file)
      assert.equal(page(file).length,1)
      assert.equal(item.key,key)
      assert.equal(item.unread,false)
      assert.equal(item.body,m.text)
      assert.equal(item.attachments.length,2)
      assert.equal(item.attachments[1].name,'묶음 자료.csv')
      assert.equal(item.fileSessionId,m.session)
    })
  } finally {
    Date.now=clock
    fs.rmSync(dir,{recursive:true,force:true})
  }
}
