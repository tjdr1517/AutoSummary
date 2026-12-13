// Run from electron_app with node scripts/qa-inbox-continuity.cjs.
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
  const { mkdtempSync, rmSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const Database = require('better-sqlite3')
  const { configureSharedInboxes, sharedInboxPath } = require('./src/main/services/shared-inbox')
  const { initializeMessengerMailbox, readReceiptRow, setLocallyRead } = require('./src/main/services/messenger-db')
  const { processDelivery } = require('./src/main/services/messenger-delivery')
  const { checkDelivery, appendEvents } = require('./src/main/services/messenger-diagnostics')
  const { readMessagePage, readInboxHighKey, readMessageCounts } = require('./src/main/services/messages')
  const dir = mkdtempSync(join(tmpdir(), 'inbox-continuity-'))
  const file = join(dir, 'fixture.udb')
  const profile = name => configureSharedInboxes(join(dir, name))
  const page = (readFilter = 'inbox', limit = 500, beforeKey) =>
    readMessagePage(file, { readFilter, messageFilter: 'all', query: '', limit, beforeKey })
  const find = id => page().messages.find(row => row.memoId === id)
  const packet = memoId => ({
    memoId, senderId: 'fixture', senderName: 'QA', senderKey: 92, recipientKeys: [71], ccKeys: [],
    title: 'Same title', text: 'Same content', richBody: '', filePath: '', fileSessionId: '',
    receivedAt: '2026/12/12 09:00:00', unread: 77
  })
  const receive = ids => processDelivery(file, 'saveIncomingMemos', [ids.map(packet), false])
  const sql = (path, fn) => {
    const db = new Database(path, { fileMustExist: true })
    try { return fn(db) } finally { db.close() }
  }
  const native = fn => sql(file, fn)
  const insert = id => native(db => db.prepare(
    "INSERT INTO tbl_recv (MemoID, SenderKey, IsUnRead, Title, MessageText) VALUES (?, '|1|92|', 77, 'Same title', 'Same content')"
  ).run(id).lastInsertRowid)
  const queue = () => sharedInboxPath(file) + '.delivery.sqlite'
  const pending = () => sql(queue(), db => db.prepare('SELECT count(*) FROM jobs').pluck().get())
  const clock = Date.now
  let now = clock()
  Date.now = () => now
  const tick = () => { now += 5000; processDelivery(file, 'replayDelivery', []) }
  try {
    profile('one')
    initializeMessengerMailbox(file)
    readInboxHighKey(file, true)
    const ids = Array.from({ length: 128 }, (_, i) => 1000 + i)
    for (const id of ids.slice(0, 32)) insert(id)
    assert.equal(page().messages.length, 32)
    receive(ids)
    receive([...ids].reverse())
    for (const id of ids.slice(32, 64)) insert(id)
    assert.equal(readMessageCounts(file).unread, 128)
    const before = find(1127)
    assert.equal(before.inOfficialInbox, false)
    setLocallyRead(file, readReceiptRow(file, before.key))
    assert.equal(page('unread').messages.length, 127)
    assert.equal(page('read').messages[0].memoId, 1127)
    profile('two')
    readInboxHighKey(file, true)
    assert.equal(page().messages.length, 64)
    profile('one')
    assert.equal(page().messages.length, 128)
    assert.equal(pending(), 256)
    for (let i = 0; i < 4; i++) tick()
    assert.equal(pending(), 0)
    const after = find(1127)
    assert.equal(after.key, before.key)
    assert.equal(after.inOfficialInbox, true)
    assert.equal(after.unread, false)
    const readIds = []
    let cursor
    do {
      const slice = page('inbox', 13, cursor)
      readIds.push(...slice.messages.map(row => row.memoId))
      cursor = slice.nextBeforeKey
    } while (cursor)
    assert.deepEqual(readIds.sort((a,b) => a-b), ids)
    assert.equal(native(db => db.prepare('SELECT count(*) FROM tbl_recv').pluck().get()), 128)
    profile('two')
    assert.equal(page().messages.length, 128)
    profile('one')
    console.log('PASS 128 unique, 256 deliveries, 10 pages, read before mirror, two profiles, 4 replay cycles')

    // A second client can write after the mirror delay. Check whether a real
    // remaining copy can still be read when the originally linked row changes.
    receive([2000, 2001])
    tick()
    const key = find(2000).key
    const linked = readReceiptRow(file, key)
    setLocallyRead(file, linked)
    const late = insert(2000)
    assert.equal(page().messages.filter(row => row.memoId === 2000).length, 1)
    const copies = () => native(db => db.prepare(
      'SELECT MessageKey, IsUnRead FROM tbl_recv WHERE MemoID=2000 ORDER BY MessageKey'
    ).all())
    const splitRead = copies().some(row => row.IsUnRead > 0) && !find(2000).unread
    console.log('PROBE late native copy', copies(), 'visible unread', find(2000).unread)
    native(db => db.prepare('DELETE FROM tbl_recv WHERE MemoID=2000 AND MessageKey<>?').run(late))
    assert.equal(copies().length, 1)
    const missing = !find(2000)
    insert(2002)
    const stillHidden = !find(2000)
    console.log('PROBE surviving native copy: hidden after original removed', missing,
      'hidden after new arrival', stillHidden)
    // No duplicates required for a different failure: a new key for the
    // same identity below an unchanged cursor.
    assert.ok(find(2001))
    native(db => db.prepare('DELETE FROM tbl_recv WHERE MemoID=2001').run())
    insert(2001)
    assert.equal(native(db => db.prepare('SELECT count(*) FROM tbl_recv WHERE MemoID=2001').pluck().get()), 1)
    const rekeyHidden = !find(2001)
    console.log('PROBE reinserted non-tail message visible in app', !rekeyHidden)
    profile('fresh')
    readInboxHighKey(file, true)
    assert.ok(find(2000) && find(2001))
    profile('one')
    const failures = [
      splitRead && 'conflicting unread flags',
      (missing || stillHidden) && 'surviving copy invisible',
      rekeyHidden && 'reinserted row invisible'
    ].filter(Boolean)
    console.log('Continuity anomalies:', failures.length, failures)
    assert.deepEqual(failures, [])
    assert.equal(find(2000).key, key)
    assert.equal(find(2000).unread, false)
    // Deleting the last genuine copy must not expose its stale local body.
    native(db => db.prepare('DELETE FROM tbl_recv WHERE MemoID=2000').run())
    assert.equal(find(2000), undefined)

    // Same memo number, different sender. Read only copies of the intended identity.
    native(db => {
      const add = db.prepare('INSERT INTO tbl_recv (MemoID,SenderKey,IsUnRead) VALUES (3000,?,?)')
      add.run('92', 44)
      add.run('1|92|', 55)
      add.run('|1|93|', 66)
    })
    const pair = page().messages.filter(row => row.memoId === 3000)
    assert.equal(pair.length, 2)
    const first = pair.find(row => row.senderKey === 92)
    setLocallyRead(file, readReceiptRow(file, first.key))
    assert.deepEqual(native(db => db.prepare('SELECT IsUnRead FROM tbl_recv WHERE MemoID=3000 ORDER BY MessageKey').pluck().all()), [0,0,66])
    receive([3000])
    tick()
    assert.equal(page().messages.find(row => row.key === first.key).body, 'Same content')
    assert.equal(native(db => db.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID=3000').pluck().get()), 3)
    console.log('PASS sender isolation, duplicate read, blank body repaired, explicit removal respected')

    // All of these operations must survive an unavailable native mailbox.
    const read = readReceiptRow(file, find(2001).key)
    const receipt = { memberKey: 92, memoId: 7000, receivedAt: '2026/12/12 09:10:11' }
    native(db => {
      db.exec("INSERT INTO tbl_send (MessageKey, MemoID, ReceiverKey, AnswerBack) VALUES (5,0,'|1|92|','')")
      db.exec('BEGIN EXCLUSIVE')
      try {
        processDelivery(file, 'setLocallyRead', [read])
        processDelivery(file, 'saveOutgoingReceipt', [receipt])
        processDelivery(file, 'setOutgoingMemoId', [5,7000])
        receive([4000,4001,4002])
        assert.equal(pending(), 6)
        tick()
        assert.equal(pending(), 6)
      } finally { db.exec('ROLLBACK') }
    })
    tick()
    tick()
    processDelivery(file, 'saveOutgoingReceipt', [receipt])
    assert.equal(pending(), 0)
    assert.equal(find(2001).unread, false)
    assert.ok([4000,4001,4002].every(id => find(id).inOfficialInbox))
    const sent = native(db => db.prepare('SELECT MemoID,AnswerBack FROM tbl_send WHERE MessageKey=5').get())
    assert.deepEqual(sent, { MemoID: 7000, AnswerBack: '|1|92|2026/12/12 09:10:11|' })
    console.log('PASS locked inbox, pending local read, ACK and early/duplicate receipt replay')

    // A bad entry must not poison a batch or indefinitely block newer arrivals.
    assert.throws(() => receive([5000, -1, 5001]), /식별자/)
    tick()
    assert.ok(find(5000).inOfficialInbox && find(5001).inOfficialInbox)
    assert.equal(pending(), 0)
    receive([5002])
    tick()
    assert.ok(find(5002).inOfficialInbox)
    console.log('PASS malformed memo isolated, valid siblings delivered')

    const audit = () => checkDelivery(file, false, true)
    const baseline = audit()
    assert.equal(baseline.pending, 0)
    assert.equal(baseline.localOnly + baseline.nativeOnly, 0)
    assert.ok(['received','local','official'].every(stage => baseline.events.some(e => e.memoId===4000 && e.stage===stage)))
    assert.ok(['accepted','sent','wait','confirmed','duplicate'].every(stage => baseline.events.some(e => e.memoId===7000 && e.stage===stage)))
    assert.ok(!JSON.stringify(baseline).includes('Same content'))
    receive([6000])
    insert(6001)
    const delta = audit()
    assert.equal(delta.localOnly, 1)
    assert.equal(delta.nativeOnly, 1)
    assert.equal(delta.pending, 1)
    assert.deepEqual(delta.discrepancies.map(d => d.memoId).sort(), [6000,6001])
    assert.equal(native(db => db.prepare('SELECT count(*) FROM tbl_recv WHERE MemoID=6000').pluck().get()), 0)
    tick()
    assert.ok(find(6000).inOfficialInbox && find(6001).inOfficialInbox)
    assert.equal(audit().discrepancies.length, 0)
    console.log('PASS two-way differences detected without mutating source rows, matched on refresh')

    native(db => db.exec(`
      INSERT INTO tbl_send(MessageKey,MemoID,ReceiverKey,CCList,AnswerBack) VALUES
        (6,0,'|2|92|93|','|2|93|94|',''),(7,0,'|1|95|',NULL,'');
    `))
    const confirm = (memberKey, localKey=6, memoId=8000) =>
      processDelivery(file, 'saveOutgoingReceipt', [{...receipt,memberKey,localKey,memoId}])
    confirm(94)
    assert.equal(audit().unconfirmed, 2)
    assert.equal(pending(), 1)
    processDelivery(file, 'setOutgoingMemoId', [7,8001])
    tick()
    assert.equal(pending(), 1)
    processDelivery(file, 'setOutgoingMemoId', [6,8000])
    tick()
    confirm(94)
    confirm(95)
    confirm(92)
    confirm(93,7,8001)
    assert.equal(pending(), 0)
    const group = page('sent').messages.find(r=>r.memoId===8000)
    assert.deepEqual(group.receipts.map(r=>[r.memberKey,!!r.cc,r.received]), [[92,false,true],[93,false,false],[94,true,true]])
    assert.equal(page('sent').messages.find(r=>r.memoId===8001).receipts[0].received,false)
    const history = audit()
    assert.equal(history.unconfirmed,0)
    assert.ok(['early','unmatched','duplicate','confirmed'].every(stage => history.events.some(e=>e.memoId===8000 && e.stage===stage)))
    console.log('PASS reverse ACK order, early CC, partial group, unrelated member, duplicate receipt and unconfirmed status')

    sql(queue(), db => appendEvents(db, Array.from({length:5010},(_,i)=>({stage:'local',at:now,memoId:100+i}))))
    assert.equal(audit().events.length,5000)
    now += 31*86400000
    sql(queue(), db => {
      appendEvents(db, [{stage:'local',at:now,memoId:6009}])
      assert.deepEqual(db.prepare('SELECT memoId FROM delivery_events').pluck().all(), [6009])
    })
    assert.ok(audit().events.every(event => event.stage==='audit' || event.memoId===6009))
    console.log('PASS bounded history and 30-day expiry without an automatic audit')

    // A page reader may stay open for the entire arrival, particularly when
    // starting the app with thousands of old messages.
    sql(sharedInboxPath(file), reader => {
      reader.exec('BEGIN')
      try {
        const before = reader.prepare('SELECT count(*) FROM tbl_recv').pluck().get()
        receive([6010])
        assert.equal(pending(), 1, 'only the delayed official copy should wait while reading')
        assert.equal(reader.prepare('SELECT count(*) FROM tbl_recv').pluck().get(), before)
      } finally { reader.exec('ROLLBACK') }
    })
    assert.ok(find(6010))
    tick()
    assert.equal(pending(), 0)
    console.log('PASS active reader did not delay a new local arrival')

    // A reconnect can leave both live and offline rows in the official inbox.
    // Other replies can share the title, timestamp, body and file names.
    const { deflateSync } = require('node:zlib')
    const { readMessageRichContent } = require('./src/main/services/messages')
    const html = '<p>[첨부파일]</p><hr><blockquote>원문 쪽지</blockquote>'
    const compressed = '{COMP}' + deflateSync(Buffer.from(html, 'utf16le')).toString('base64')
    const files = '|2|131077;32768;98309|qa|답장.txt|119|qa|표 (둘째).csv|119|'
    const addReply = (id, type, unread) => native(db => db.prepare(`
      INSERT INTO tbl_recv (MemoID, SenderKey, IsUnRead, MessageType, Title, ReceiveDate,
        MessageText, MessageBody, FilePath, CoolFile2SessionID)
      VALUES (?, '|1|92|', ?, ?, 'Re: 같은 제목', '2026/12/12 09:10:12',
        '[첨부파일]', ?, ?, ?)`).run(id, unread, type, compressed, files, 'session-' + id))
    addReply(9100, 5, 0)
    const firstReplyKey = find(9100).key
    addReply(9101, 5, 81)
    addReply(9100, 0, 80)
    addReply(9102, 5, 82)
    const replyIds = [9100, 9101, 9102]
    const replies = filter => page(filter).messages.filter(row => replyIds.includes(row.memoId))
    const checkReplies = unread => {
      const rows = replies('inbox')
      assert.deepEqual(rows.map(row => row.memoId).sort(), replyIds)
      assert.deepEqual(replies('unread').map(row => row.memoId).sort(), unread)
      for (const row of rows) {
        assert.equal(row.fileSessionId, 'session-' + row.memoId)
        assert.deepEqual(row.attachments.map(f => [f.name, f.size]), [['답장.txt', 32768], ['표 (둘째).csv', 98309]])
        assert.equal(readMessageRichContent(file, row.key).html, html)
      }
    }
    checkReplies([9101, 9102])
    assert.equal(find(9100).key, firstReplyKey)
    setLocallyRead(file, readReceiptRow(file, find(9102).key))
    checkReplies([9101])
    native(db => db.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE MemoID=9101').run())
    for (const name of ['one', 'two', 'fresh', 'one']) {
      profile(name)
      readInboxHighKey(file, true)
      checkReplies([])
    }
    assert.equal(native(db => db.prepare('SELECT count(*) FROM tbl_recv WHERE MemoID BETWEEN 9100 AND 9102').pluck().get()), 4)
    console.log('PASS live and offline copies, separate same-title replies, per-message reads and attachment sessions')

    if (process.argv.includes('--stress')) {
      const burst = Array.from({ length: 1024 }, (_, i) => 10000 + i)
      // Interleave a download, the same live deliveries in another order,
      // and a third pass with only partial overlap.
      receive(burst)
      receive(burst.map((_, i) => burst[(i * 317) % burst.length]))
      receive(burst.filter(id => id % 2 === 0).reverse())
      assert.equal(pending(), 2560)
      for (let i = 0; i < 40; i++) tick()
      assert.equal(pending(), 0)
      for (const name of ['one', 'two', 'after-restart']) {
        profile(name)
        readInboxHighKey(file, true)
        const visible = []
        let next
        do {
          const result = page('inbox', 37, next)
          for (const row of result.messages) {
            if (row.memoId < 10000) continue
            assert.ok(row.inOfficialInbox && row.unread)
            visible.push(row.memoId)
          }
          next = result.nextBeforeKey
        } while (next)
        assert.deepEqual(visible.sort((a,b) => a-b), burst)
      }
      assert.equal(native(db => db.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID>=10000').pluck().get()), 1024)
      console.log('PASS 2560 burst deliveries, 1024 distinct memos in each of three profiles, no leftover jobs')
    }
  } finally {
    Date.now = clock
    rmSync(dir, { recursive: true, force: true })
  }
}
