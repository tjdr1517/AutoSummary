// Run from electron_app with node scripts/qa-messenger-transitions.cjs.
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
  const { initializeMessengerMailbox, readReceiptRow } = require('./src/main/services/messenger-db')
  const { processDelivery } = require('./src/main/services/messenger-delivery')
  const { checkDelivery } = require('./src/main/services/messenger-diagnostics')
  const { readMessagePage, readInboxHighKey, readMessageCounts } = require('./src/main/services/messages')
  const dir = mkdtempSync(join(tmpdir(), 'mail-transitions-'))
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
    // Each round uses fresh identities, with an intentionally identical body.
    // Assert against the raw UDB *before* any app reads can repair a stale flag.
    const raw = id => native(db => db.prepare('SELECT IsUnRead FROM tbl_recv WHERE MemoID=? ORDER BY MessageKey').pluck().all(id))
    const officialRead = id => native(db => db.prepare('UPDATE tbl_recv SET IsUnRead=0 WHERE MemoID=?').run(id))
    const appRead = id => {
      const row = readReceiptRow(file, find(id).key)
      if (row.IsUnRead) processDelivery(file, 'setLocallyRead', [row])
    }
    const logout = () => processDelivery(file, 'flushDelivery', [])
    const mistakes = new Map()
    const check = (condition, name) => {
      if (!condition) mistakes.set(name, (mistakes.get(name) || 0) + 1)
    }
    readInboxHighKey(file, true)
    const rounds = process.argv.includes('--stress') ? 24 : 2
    for (let round = 0; round < rounds; round++) {
      const ids = Array.from({length: 8}, (_,i) => 8000 + round * 10 + i)
      const [only, first, app, overlap, both, locked, second, rejoin] = ids
      // Official only, or native delivery and read followed by a late packet.
      insert(only)
      insert(first)
      officialRead(first)
      receive([app, overlap, both, first, second, rejoin])
      const key = find(app).key
      appRead(app)
      appRead(overlap)
      // Native starts just after the app read, before delayed mirror.
      insert(overlap)
      if (round % 2) logout()
      else tick()
      check(raw(app).join() === '0', 'app read lost at delayed mirror or logout')
      check(raw(overlap).join() === '0', 'native joined during app read, stale receipt')
      check(raw(rejoin).join() === '77', 'normal logout before mirror left official empty')
      tick()
      assert.equal(find(app).key, key)
      assert.equal(find(first).unread, false)
      assert.equal(find(only).unread, true)
      officialRead(only)
      // The open view is stale while the official client reads.
      assert.equal(find(both).unread, true)
      officialRead(both)
      assert.equal(readReceiptRow(file, find(both).key).IsUnRead, 0)
      appRead(second)
      // The other client is still saving the duplicate after our first copy.
      insert(second)
      assert.equal(find(second).unread, false)
      assert.deepEqual(raw(second), [0,0])
      native(db => {
        db.exec('BEGIN EXCLUSIVE')
        try { receive([locked]); logout() } finally { db.exec('ROLLBACK') }
      })
      assert.ok(pending() > 0)
      tick()
      assert.equal(raw(locked).join(), '77')
      appRead(locked)
      // Relogin delivers earlier packets again, in reverse order.
      receive(ids.slice(1).reverse())
      tick()
      assert.equal(pending(), 0)
      const accepted = page().messages.filter(m => ids.includes(m.memoId))
      assert.equal(accepted.length, ids.length)
      assert.deepEqual(accepted.filter(m => m.unread).map(m => m.memoId), [rejoin])
      assert.ok(accepted.every(m => m.inOfficialInbox))
      for (const id of ids) assert.deepEqual(raw(id), id === rejoin ? [77] : id === second ? [0,0] : [0])
      officialRead(rejoin)
      profile('other')
      readInboxHighKey(file, true)
      assert.equal(readMessageCounts(file).unread, 0)
      profile('one')
    }
    console.log('Login/read transition rounds:', rounds, 'identities:', rounds*8, 'failures:', Object.fromEntries(mistakes))
    assert.equal(mistakes.size, 0)

    // A restored/replaced official mailbox can keep its count, last key
    // and last sender. The login baseline still has to validate the middle.
    insert(9001)
    insert(9002)
    const oldKey = find(9001).key
    const keepKey = find(9002).key
    native(db => db.exec('UPDATE tbl_recv SET MemoID=9003 WHERE MemoID=9001'))
    readInboxHighKey(file, true)
    assert.equal(find(9001), undefined)
    assert.ok(find(9003)?.unread, 'new native identity hidden under unchanged tail at login')
    assert.notEqual(find(9003).key, oldKey)
    assert.equal(find(9002).key, keepKey)
    assert.equal(checkDelivery(file,false,true).nativeOnly, 0)
    native(db => db.exec("UPDATE tbl_recv SET SenderKey='|1|93|' WHERE MemoID=9003"))
    readInboxHighKey(file, true)
    assert.equal(find(9003).senderKey, 93)
    assert.equal(checkDelivery(file,false,true).nativeOnly, 0)
    console.log('PASS login after middle row replacement, unchanged count and last key, changed sender')

    // Burst of outgoing confirmations interleaved with delayed, duplicate and
    // unrelated receipts. Every fourth sent message legitimately stays unread.
    const size = process.argv.includes('--stress') ? 128 : 8
    const keys = Array.from({length:size}, (_,i)=>i+1)
    native(db => {
      const add = db.prepare("INSERT INTO tbl_send(MessageKey,MemoID,ReceiverKey,AnswerBack) VALUES (?,0,'|1|92|','')")
      db.transaction(() => { for (const key of keys) add.run(key) })()
    })
    const confirm = (key, memberKey=92) => processDelivery(file, 'saveOutgoingReceipt', [{
      localKey:key, memoId:10000+key, memberKey, memberId:'fixture', memberName:'QA', receivedAt:'2026/12/12 09:01:00'
    }])
    for (const key of keys) if (key % 2 === 1) confirm(key)
    assert.equal(pending(), size/2)
    for (const key of [...keys].reverse()) {
      processDelivery(file, 'setOutgoingMemoId', [key,10000+key])
      if (key % 4 === 2) confirm(key)
      if (key % 4 === 0) confirm(key,93)
    }
    tick()
    for (const key of keys) if (key % 4 !== 0) confirm(key)
    assert.equal(pending(), 0)
    const sent = page('sent').messages
    assert.equal(sent.length, size)
    for (const row of sent) {
      assert.equal(row.memoId,10000+row.key)
      assert.equal(row.receipts.length,1)
      assert.equal(row.receipts[0].received, row.key%4 !== 0)
    }
    assert.equal(checkDelivery(file,false,true).unconfirmed, 0)
    console.log('PASS reverse ACKs:',size,'confirmed:',size*3/4,'unread:',size/4,'pending:',pending())

    // Replay offline reports in reverse order, including key reuse, stale
    // times, no ACK and an unrelated reader. A queue ID is not a send ID.
    native(db => {
      db.exec("UPDATE tbl_send SET SendDate='2026/12/12 09:00:00 (토)'")
      db.prepare("INSERT INTO tbl_send(MessageKey,MemoID,ReceiverKey,SendDate,AnswerBack) VALUES (?,0,'|1|92|','2026/12/12 09:00:00','')").run(size+1)
    })
    const queued = (key, override={}) => ({
      queueId:20000+key, localKey:key, memberKey:92, memberId:'', memberName:'',
      receivedAt:'2026/12/12 09:04:00 (Sat)', ...override
    })
    const bad = [queued(4, {memberKey:93}), queued(4,{queueId:10003}),
      queued(4,{receivedAt:'2026/12/12 08:10:00 (Sat)'}), queued(4,{queueId:0}), queued(size+2)]
    processDelivery(file, 'saveOutgoingReceipt', [bad])
    assert.equal(native(db => db.prepare("SELECT COUNT(*) FROM tbl_send WHERE MessageKey IN (4,?) AND AnswerBack<>''").pluck().get(size+1)), 0)
    const burst = [...keys].reverse().map(k => queued(k, k%8 === 0 ? {memberKey:93} : {}))
    processDelivery(file, 'saveOutgoingReceipt', [burst])
    processDelivery(file, 'saveOutgoingReceipt', [burst])
    const answers = native(db => db.prepare('SELECT MessageKey,MemoID,AnswerBack FROM tbl_send ORDER BY MessageKey').all())
    for (const { MessageKey:k, MemoID:id, AnswerBack:answer } of answers) {
      assert.equal(id, k > size ? 0 : 10000+k)
      assert.equal(answer, k > size || k%8 === 0 ? '' : k%4 === 0 ?
        '|1|92|2026/12/12 09:04:00 (Sat)|' : '|1|92|2026/12/12 09:01:00|')
    }
    assert.equal(pending(), 0)
    assert.equal(checkDelivery(file,false,true).unconfirmed, 1)
    console.log('PASS offline repeated receipts:',2*size,'total confirmed:',size*7/8,'unread:',size/8,'uncertain: 1, pending:',pending())

    // The server ACK can be sitting in the local write journal when a new
    // session receives the read report. Never let that report set MemoID.
    const lateKey = size + 2
    native(db => db.prepare("INSERT INTO tbl_send(MessageKey,MemoID,ReceiverKey,SendDate,AnswerBack) VALUES (?,0,'|1|92|','2026/12/12 09:00:00','')").run(lateKey))
    const late = () => native(db => db.prepare('SELECT MemoID,AnswerBack FROM tbl_send WHERE MessageKey=?').get(lateKey))
    processDelivery(file, 'saveOutgoingReceipt', [[queued(lateKey), queued(lateKey)]])
    assert.deepEqual(late(), {MemoID:0, AnswerBack:''})
    assert.equal(pending(), 2, 'wait for outstanding ACK before applying offline receipts')
    processDelivery(file, 'setOutgoingMemoId', [lateKey, 10000+lateKey])
    tick()
    assert.deepEqual(late(), {MemoID:10000+lateKey, AnswerBack:'|1|92|2026/12/12 09:04:00 (Sat)|'})
    assert.equal(pending(), 0)
    assert.equal(checkDelivery(file,false,true).unconfirmed, 1)
    console.log('PASS duplicate offline receipts before delayed ACK persisted once, separate uncertain message unchanged')
    const started = performance.now()
    native(db => {
      db.exec('BEGIN EXCLUSIVE')
      try {
        processDelivery(file, 'saveOutgoingReceipt', [burst])
        assert.equal(pending(), size)
      } finally { db.exec('ROLLBACK') }
    })
    const lockedMs = Math.round(performance.now() - started)
    for (let i=0; i<Math.ceil(size/64)+1 && pending(); i++) tick()
    assert.equal(pending(), 0)
    assert.deepEqual(native(db => db.prepare('SELECT MessageKey,MemoID,AnswerBack FROM tbl_send WHERE MessageKey<=? ORDER BY MessageKey').all(size+1)), answers)
    console.log('PASS offline batch under exclusive lock:', size, 'queued in ms:', lockedMs, 'pending:',pending())
  } finally {
    Date.now = clock
    rmSync(dir, {recursive:true, force:true})
  }
}
