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
  const { initializeMessengerMailbox, reserveOutgoingMessage, readReceiptRow, deferRead, deferredReads } = require('./src/main/services/messenger-db')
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
  const partial = (item,extra={}) => parseIncomingDelivery(frame(62,Buffer.from(JSON.stringify({msg:[{
    msgIdentity:item.id,senderIdentity:item.from,title:'동일한 제목',recipient:{re:[{k:71}]},message:'',...extra
  }]}))),71)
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
    for (const managed of [false,true]) {
      const mailbox = name => {
        const f=managed ? join(dir,name+'-managed.udb') : base(name)
        if(managed)initializeMessengerMailbox(f)
        const put=(m,extra)=>delivery(f,'saveIncomingMemos',partial(m,{sendDate:date,isRead:m.token,...extra}).memos,managed)
        return {f,put}
      }
      examine('offline opens persist once, scoped to their owner, managed='+managed,()=>{
        const {f,put}=mailbox('offline-opens')
        const m=sample(9201,1)
        if(managed)put(m)
        else nativeInsert(f,[m])
        const row=readReceiptRow(f,page(f)[0].key)
        for(const who of ['owner','owner','other'])assert.equal(deferRead(f,row,who,managed),who==='owner')
        assert.equal(page(f)[0].unread,false)
        assert.equal(page(f,'unread').length,0)
        assert.deepEqual(deferredReads(f,'other'),[])
        assert.deepEqual(deferredReads(f,'owner'),[row])
        if(managed)delivery(f,'setLocallyRead',row)
        else nativeRead(f,m.id)
        assert.deepEqual(deferredReads(f,'owner'),[])
        assert.equal(deferRead(f,row,'owner',managed),false)
      })
      examine('explicit read supersedes earlier token and cancels pending receipt, managed='+managed,()=>{
        for(const [i,tokens] of [[508,'0',508],[0,508,undefined],[undefined,508,0,508],[508,0,'bad']].entries()){
          const {f,put}=mailbox('zero-'+i)
          const m=sample(9202,1)
          put({...m,from:93})
          for(const isRead of tokens) {
            put(m,{isRead})
            if(!managed && i%2===0)sync(f)
            if(i===3 && isRead===508)deferRead(f,readReceiptRow(f,page(f).find(r=>r.senderKey===m.from).key),'owner',managed)
          }
          if(!managed)sync(f)
          assert.deepEqual(page(f,'unread').map(r=>r.senderKey),[93])
          assert.deepEqual(deferredReads(f,'owner'),[])
          assert.deepEqual(db(f,c=>c.prepare('select IsUnRead from tbl_recv order by SenderKey').pluck().all()),[0,m.token])
        }
      })
      examine('attachment enrichment keeps one coherent session across stale replays, managed='+managed,()=>{
        const A={name:'동명.txt',size:15}, B={name:'한글 ②.csv',size:21}
        for (const [i,start] of [[A],[],[A,A]].entries()) {
          const {f,put}=mailbox('growing-'+i)
          const m=sample(9203,1)
          const full=[...start,B]
          put(m,{fileSessionId:start.length?'good':'stale',filePath:start})
          if(!managed)sync(f)
          put(m,{fileSessionId:'good',filePath:full})
          const check=()=>{
            const rows=page(f)
            assert.equal(rows.length,1)
            assert.equal(rows[0].fileSessionId,'good')
            assert.deepEqual(rows[0].attachments.map(({name,size})=>({name,size})),full)
          }
          check()
          put(m,{fileSessionId:'good',filePath:start})
          put(m,{fileSessionId:'other',filePath:[...full,A]})
          put(m,{fileSessionId:'good',filePath:[A,A,A,A]})
          if(!managed)sync(f)
          check()
          const stored=db(f,c=>c.prepare('SELECT FilePath,CoolFile2SessionID FROM tbl_recv').get())
          assert.equal(stored.CoolFile2SessionID,'good')
          assert.equal(stored.FilePath,partial(m,{filePath:full}).memos[0].filePath)
        }
      })
    }
    examine('attachment-only packets with absent or null body, mixed routes and invalid files',()=>{
      const files=[{name:'한글.txt',size:0}]
      for(const cmd of [8,9,10,62])for(const encoding of ['utf8','utf16le'])for(const zipped of [true,false]){
        const items=[{}, {message:null},{message:''},{message:42},{filePath:[]},{filePath:[{name:'|'}]},
          {recipient:{re:[{k:90}]}},{filePath:null},{filePath:[{name:'  '}]},{message:'본문',filePath:[]}].map((v,i)=>({
            msgIdentity:i+1,senderIdentity:92,recipient:{re:[{k:71}]},filePath:files,fileSessionId:'s',...v
          }))
        const buf=Buffer.from(JSON.stringify({msg:items}),encoding)
        const result=parseIncomingDelivery(frame(cmd,zipped?deflateSync(buf):buf),71)
        assert.deepEqual(result.memos.map(m=>m.memoId),[1,2,3,10])
        assert.ok(result.memos.slice(0,3).every(m=>m.richBody==='' && m.filePath.includes('한글.txt')))
      }
    })
    examine('later file metadata without a token repairs existing native copies only',()=>{
      const f=base('no-token-files')
      const A={name:'A.txt',size:15}, B={name:'B.csv',size:21}
      const fileMemo=(id,files,isRead)=>partial(sample(id,1),{fileSessionId:'s'+id,filePath:files,isRead,message:null})
      for(const id of [9301,9302])commit(f,fileMemo(id,[A],id===9301?501:0))
      sync(f)
      for(const id of [9301,9302,9303])commit(f,fileMemo(id,[A,B]))
      sync(f)
      assert.deepEqual(page(f).map(m=>m.attachments.length),[2,2,2])
      const expected=fileMemo(9301,[A,B]).memos[0].filePath
      assert.deepEqual(db(f,c=>c.prepare('SELECT MemoID,IsUnRead,FilePath FROM tbl_recv ORDER BY MemoID').raw().all()),
        [[9301,501,expected],[9302,0,expected]])
      commit(f,fileMemo(9303,[A],507))
      sync(f)
      assert.deepEqual(db(f,c=>c.prepare('SELECT IsUnRead,FilePath FROM tbl_recv WHERE MemoID=9303').raw().get()),[507,expected])
    })
    examine('missing receipt is not read, complete replay repairs both stores without reviving reads',()=>{
      for(const beforeMirror of [true,false]) for(const state of ['missing','invalid','badString','null','dateOnly','explicitRead','locallyRead','nativeRead']){
        const f=base('incomplete-'+state+beforeMirror)
        const m=sample(9101,1)
        const states={invalid:-1,badString:'invalid',null:null,dateOnly:m.token,explicitRead:0,locallyRead:m.token,nativeRead:m.token}
        const unknown=['missing','invalid','badString','null'].includes(state)
        const init=partial(m,{isRead:states[state],message:unknown?compressed('미리보기'):''})
        commit(f,init)
        const key=page(f)[0].key
        assert.equal(page(f)[0].unread,state!=='explicitRead',state)
        if(state==='locallyRead') delivery(f,'setLocallyRead',readReceiptRow(f,key))
        if(!beforeMirror || state==='nativeRead')sync(f)
        if(state==='nativeRead')nativeRead(f,m.id)
        const full=parseIncomingDelivery(queued([memoRow(m)]),71)
        commit(f,full)
        sync(f)
        const read=['explicitRead','locallyRead','nativeRead'].includes(state)
        for(const b of [init,full,full,init])commit(f,b)
        sync(f)
        const results=page(f)
        assert.equal(results.length,1)
        assert.deepEqual([results[0].key,results[0].unread,results[0].whenText,results[0].body],[key,!read,date,m.text],state)
        assert.equal(readReceiptRow(f,key).IsUnRead,read?0:m.token)
        assert.equal(page(f,'unread').length,read?0:1)
        assert.deepEqual(db(f,c=>c.prepare('SELECT IsUnRead,ReceiveDate,MessageText FROM tbl_recv').raw().all()),[[read?0:m.token,date,m.text]],state)
      }
    })
    examine('metadata-only replay keeps the original attachment and body when mirroring',()=>{
      const f=base('late-token-only'), m=sample(9149,1)
      commit(f,partial(m,{message:compressed(m.text),sendDate:date,fileSessionId:'first-attachment',
        filePath:[{name:'first.txt',size:12}],linkURL:'https://example.test/qa'}))
      sync(f)
      assert.equal(page(f)[0].attachments.length,1)
      commit(f,partial(m,{isRead:'502'}))
      sync(f)
      assert.deepEqual(db(f,c=>c.prepare('SELECT IsUnRead,ReceiveDate,MessageText,CoolFile2SessionID,LinkURL FROM tbl_recv').raw().all()),
        [[502,date,m.text,'first-attachment','https://example.test/qa']])
      assert.equal(page(f)[0].attachments.length,1)
    })
    examine('early opens survive restart, same memo number from another sender and native reads',()=>{
      for (const managed of [false,true]) {
        const f=managed ? join(dir,'private-inbox.udb') : base('shared-partial')
        if(managed)initializeMessengerMailbox(f)
        const a=sample(9150,1), b=sample(9150,2)
        const put=rows=>delivery(f,'saveIncomingMemos',rows,managed)
        const pending=[...partial(a).memos,...partial(b).memos]
        const full=parseIncomingDelivery(queued([memoRow(a),memoRow(b)]),71).memos
        put(pending);sync(f)
        if(!managed)assert.equal(db(f,c=>c.prepare('select count(*) from tbl_recv').pluck().get()),0)
        const old=page(f).find(m=>m.senderKey===a.from)
        const row=readReceiptRow(f,old.key)
        assert.equal(row.IsUnRead,-1)
        assert.equal(deferRead(f,row,'first'),true)
        assert.equal(deferRead(f,row,'other'),false)
        const assertRead=()=>{
          assert.deepEqual(page(f,'read').map(m=>m.senderKey),[a.from])
          assert.deepEqual(page(f,'unread').map(m=>m.senderKey),[b.from])
          assert.deepEqual(readMessageCounts(f),{read:1,unread:1,sent:0})
          assert.deepEqual(deferredReads(f,'other'),[])
        }
        assertRead()
        assert.equal(deferredReads(f,'first')[0].IsUnRead,-1)
        put([...pending,...full.reverse(),...pending])
        assertRead()
        sync(f)
        assertRead()
        const ready=deferredReads(f,'first')
        assert.equal(ready.length,1)
        assert.equal(ready[0].IsUnRead,a.token)
        assert.equal(ready[0].SenderKey,'|1|'+a.from+'|')
        if(managed)delivery(f,'setLocallyRead',ready[0])
        else db(f,c=>c.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE SenderKey=?').run(ready[0].SenderKey))
        assert.deepEqual(deferredReads(f,'first'),[])
        put([...pending,...full]);sync(f)
        assertRead()
        assert.equal(readReceiptRow(f,old.key).IsUnRead,0)
        if (!managed) assert.ok(!db(f,c=>c.pragma('table_info(tbl_recv)')).some(c=>c.name==='DeferredRead'||c.name==='FallbackDate'))
      }
    })
    examine('mixed missing tokens, explicit read, replay and partial date repair in bulk',()=>{
      const n=process.argv.includes('--stress')?1000:100
      const f=base('bulk-recovery')
      const rows=Array.from({length:n},(_,i)=>sample(51000+i,i))
      const bad=[undefined,null,'','0','-4','bad',false,4.2,2147483648,0]
      const batch=rows.map((m,i)=>partial(m,{isRead:bad[i%10]}).memos[0])
      const full=parseIncomingDelivery(queued(rows.map(memoRow)),71).memos
      delivery(f,'saveIncomingMemos',batch,false)
      const drain=()=>{for(let i=0;i<Math.ceil(n/64)+2;i++)sync(f)}
      drain()
      const inspect=()=>{
        assert.deepEqual(readMessageCounts(f),{unread:n*8/10,read:n*2/10,sent:0})
        const all=db(f,c=>c.prepare('SELECT MemoID,IsUnRead,ReceiveDate FROM tbl_recv ORDER BY MemoID').all())
        assert.equal(all.length,n)
        for(const [i,r] of all.entries()){
          assert.equal(r.MemoID,rows[i].id)
          assert.equal(r.IsUnRead,[3,9].includes(i%10)?0:rows[i].token)
          assert.equal(r.ReceiveDate,date)
        }
      }
      assert.equal(readMessageCounts(f).unread,n*8/10)
      delivery(f,'saveIncomingMemos',full.slice().reverse(),false);drain();inspect()
      delivery(f,'saveIncomingMemos',[...batch,...full],false);drain();inspect()
      console.log('Verified incomplete recovery',n,'rows, preserved reads',n*2/10)
    })
    examine('idle WAL churn, nonempty WAL and restored middle rows during an open session',()=>{
      const { readMailboxUpdate }=require('./src/main/services/messages')
      const f=base('watcher')
      nativeInsert(f,Array.from({length:4},(_,i)=>sample(9100+i,i)))
      let view=readMailboxUpdate(f,{})
      const initial=view.messages.map(m=>[m.key,m.memoId])
      assert.equal(view.counts.unread,4)
      view=readMailboxUpdate(f,{token:view.token,force:true})
      const wal=sharedInboxPath(f)+'-wal'
      fs.writeFileSync(wal,'',{flag:'wx'})
      assert.equal(readMailboxUpdate(f,{token:view.token}),undefined)
      fs.unlinkSync(wal)
      assert.equal(readMailboxUpdate(f,{token:view.token}),undefined)
      db(f,c=>{
        c.pragma('journal_mode = WAL')
        view=readMailboxUpdate(f,{token:view.token,force:true})
        c.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE MessageKey=2').run()
        assert.ok(fs.statSync(f+'-wal').size>0)
        view=readMailboxUpdate(f,{token:view.token})
        assert.equal(view.counts.unread,3)
      })
      db(f,c=>c.exec('UPDATE tbl_recv SET MessageKey=-MessageKey WHERE MessageKey IN (2,3);UPDATE tbl_recv SET MessageKey=5+MessageKey WHERE MessageKey<0'))
      view=readMailboxUpdate(f,{token:view.token})
      assert.deepEqual(view.removed,[])
      assert.equal(view.counts.unread,3)
      assert.deepEqual(page(f).map(m=>[m.key,m.memoId]).sort(),initial.sort())
      assert.equal(checkDelivery(f,false,true).nativeOnly,0)
    })
    examine('incremental refresh: mixed burst, replay, delayed files, old read, deletion and idle',()=>{
      const {readMailboxUpdate}=require('./src/main/services/messages')
      const n=process.argv.includes('--stress')?1000:125
      const file=base('large-refresh')
      const rows=Array.from({length:n},(_,i)=>sample(20000+i,i))
      db(file,c=>{
        const insert=c.prepare("INSERT INTO tbl_send(MessageKey,MemoID,ReceiverKey,Receiver,Title,SendDate,AnswerBack) VALUES (?,?,'|2|92|93|','A;B','QA','2026/12/12 12:00:00','')")
        c.transaction(()=>rows.forEach((_,i)=>insert.run(1+i,10000+i)))()
      })
      let token,afterKey=0
      function update(force=false){
        const result=readMailboxUpdate(file,{token,afterKey,autoSaveAfter:afterKey,force})
        if(result){ token=result.token;afterKey=result.highKey }
        return result
      }
      assert.equal(update().counts.sent,n)
      const mix=rows.flatMap((m,i)=>[memoRow(m),receipt(i+1,30000+i,m.from)])
      const batch=parseIncomingDelivery(queued(mix),71)
      assert.deepEqual([batch.memos.length,batch.receipts.length,batch.invalidReceipts],[n,n,0])
      commit(file,batch)
      const first=update()
      assert.equal(first.messages.filter(m=>m.unread).length,n)
      assert.equal(first.attachments.length,rows.filter(m=>m.files).length)
      for(const m of first.messages.filter(m=>m.direction==='send')){
        assert.deepEqual(m.receipts.filter(r=>r.received).map(r=>r.memberKey),[rows[m.key-1].from])
      }
      assert.equal(first.messages.filter(m=>m.direction==='send').length,n)
      const drain=()=>{
        for(let i=0;i<Math.ceil(n/64)+2;i++)sync(file)
        update()
        const audit=checkDelivery(file,false,true)
        assert.deepEqual([audit.pending,audit.stalled,audit.nativeOnly,audit.localOnly],[0,0,0,0])
        assert.equal(db(file,c=>c.prepare('select count(*) from tbl_recv').pluck().get()),n)
        assert.equal(db(sharedInboxPath(file),c=>c.prepare('select count(*) from tbl_recv').pluck().get()),n)
        const exact=db(file,c=>c.prepare('select MessageKey,AnswerBack from tbl_send order by MessageKey').all())
        exact.forEach((s,i)=>assert.equal(s.AnswerBack,'|1|'+rows[i].from+'|'+date+'|'))
      }
      drain()
      commit(file,parseIncomingDelivery(queued([...mix].reverse()),71))
      drain()
      assert.equal(update(true).messages.length,0)
      assert.equal(update(),undefined)
      nativeRead(file,rows[0].id)
      const late={...batch.memos[0],filePath:rows[1].files,fileSessionId:'late'}
      const otherReader=rows[0].from===93?92:93
      commit(file,{memos:[late],receipts:[{memberKey:otherReader,memoId:10000,receivedAt:date}]})
      const ignored=readMailboxUpdate(file,{token,afterKey,autoSaveAfter:afterKey})
      assert.equal(ignored.attachments.length,1)
      const delta=update()
      assert.equal(delta.messages.length,2)
      assert.equal(delta.messages.find(m=>m.direction==='recv').unread,false)
      assert.deepEqual(delta.attachments,[1])
      assert.deepEqual(delta.messages.find(m=>m.direction==='send').receipts.filter(r=>r.received).map(r=>r.memberKey).sort(),[92,93])
      sync(file);update()
      db(file,c=>c.prepare('DELETE FROM tbl_recv WHERE MemoID=?').run(rows[0].id))
      assert.deepEqual(update().removed,['recv:1'])
      console.log('Verified mixed burst and reversed duplicate',n,'memos +',n,'read receipts')
    })
    examine('time order and stable pages for delayed imports and mixed dates, reads and filters',()=>{
      const file = base('date-pages')
      const { inboxCheckpoint } = require('./src/main/services/messenger-diagnostics')
      const { compareMailRows } = require('./src/shared/message-order')
      const rows = Array.from({length: 641}, (_,i) => sample(340000+i,i))
      const first = ['2026/12/14 13:15:07 (월)','2026/12/14 13:22:37 (월)','2026/12/14 12:41:48 (월)']
      // Native rows are appended in insertion order, including identical timestamps.
      nativeInsert(file,rows)
      const expected = db(file,conn=>{
        const update = conn.prepare('UPDATE tbl_recv SET ReceiveDate=?, IsUnRead=? WHERE MemoID=?')
        return conn.transaction(()=>rows.map((m,i)=>{
          const value = new Date(Date.UTC(2026,11,10,23,59,0) + (i*97%277)*60000).toISOString().slice(0,19)
          const whenText = first[i] ?? (i%2 ? value : value.replaceAll('-','/').replace('T',' ')+' (금)')
          update.run(whenText, i%4 ? 0 : m.token, m.id)
          return {whenText, key:i+1, direction:'recv', memoId:m.id, unread:i%4===0, files:!!m.files}
        }))()
      }).sort(compareMailRows)
      assert.deepEqual(expected.slice(0,3).map(m=>m.key),[2,1,3])
      const walk=(readFilter,messageFilter,limit,withTime,keys)=>{
        const all=[]
        let beforeKey,beforeWhen
        for(let step=0;step<100;step++){
          const page=readMessagePage(file,{readFilter,messageFilter,query:'동일한',limit,beforeKey,beforeWhen},keys)
          all.push(...page.messages.map(m=>m.memoId))
          if (!page.hasMore) return all
          beforeKey=page.nextBeforeKey
          beforeWhen=withTime?page.messages.at(-1).whenText:undefined
        }
        throw Error('paging did not finish')
      }
      for (const withTime of [true,false]) {
        for (const [readFilter,filter] of [['inbox','all'], ['unread','all'], ['read','attachment']]) {
          const filtered = expected.filter(row => (readFilter==='inbox' || row.unread===(readFilter==='unread')) && (filter!=='attachment'||row.files))
          assert.deepEqual(walk(readFilter,filter,37,withTime),filtered.map(row=>row.memoId))
        }
      }
      const keys=expected.map(row=>row.key).filter(key=>key%10).reverse()
      assert.deepEqual(walk('inbox','all',53,true,keys),expected.filter(row=>row.key%10).map(row=>row.memoId))
      const before = readMessagePage(file,{readFilter:'inbox',messageFilter:'all',query:'',limit:2})
      const boundary = before.messages.at(-1)
      db(file,c=>c.prepare('DELETE FROM tbl_recv WHERE MemoID=?').run(boundary.memoId))
      const after = readMessagePage(file,{readFilter:'inbox',messageFilter:'all',query:'',limit:1,beforeKey:before.nextBeforeKey,beforeWhen:boundary.whenText})
      assert.equal(after.messages[0].memoId,340002)
      assert.equal(inboxCheckpoint(file,'one'),undefined)
      inboxCheckpoint(file,'one',now)
      assert.equal(inboxCheckpoint(file,'two'),undefined)
      assert.equal(inboxCheckpoint(file,'one'),now)
    })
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
        assert.equal(c.pragma('user_version',{simple:true}),4)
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
