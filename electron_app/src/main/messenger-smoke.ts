import assert from 'node:assert/strict'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { MessengerDatabase } from './services/messenger-database'
import { CoolMessengerSession, parseIncomingDelivery, parseIncomingMemos } from './services/coolmessenger-protocol'
import { initializeMessengerMailbox } from './services/messenger-db'
import { readMessageCounts, readMessagePage, readReceivedMessagesAfter, readRecentMessages } from './services/messages'
import { deflateSync } from 'node:zlib'

export async function runMessengerSmoke(directory: string): Promise<string[]> {
  const path = join(directory, 'messenger-lock-fixture.sqlite')
  const fixture = new Database(path)
  fixture.exec(`
    CREATE TABLE tbl_recv (MessageKey INTEGER PRIMARY KEY AUTOINCREMENT, SenderKey TEXT,
      IsUnRead INTEGER, MemoID INTEGER, MessageBody TEXT, Title TEXT, Sender TEXT,
      MessageType INTEGER, ReceiveDate TEXT, FilePath TEXT, CoolFile2SessionID TEXT,
      MessageText TEXT, IsChecked INTEGER, MessageCategory INTEGER);
    INSERT INTO tbl_recv (MessageKey, SenderKey, IsUnRead, MemoID) VALUES (1, '71', 1, 10), (2, '71', 0, 20);
    CREATE TABLE tbl_member (K_MemberID INTEGER, MemberID TEXT, MemberName TEXT);
    INSERT INTO tbl_member VALUES (71, 'fixture', '검증용 사용자');
    CREATE TABLE tbl_send (
      MessageKey INTEGER PRIMARY KEY, MessageBody TEXT, Title TEXT, Receiver TEXT,
      ReceiverKey TEXT, ReferenceList TEXT, CCList TEXT, MessageType INTEGER, SendDate TEXT,
      FilePath TEXT, FileHost TEXT, AnswerBack TEXT, CoolFile2SessionID TEXT, ScheduledDate TEXT,
      MessageText TEXT, MemoID INTEGER, IsChecked INTEGER, IsMoved INTEGER, LinkURL TEXT,
      MessageCategory INTEGER, DeletedDate TEXT
    );
  `)
  const db = new MessengerDatabase()
  const session = new CoolMessengerSession(path, () => {}, () => {})
  const checks: string[] = []
  const timings: Array<{ operation: string; elapsedMs: number; maxMainLoopGapMs: number; ticks: number }> = []
  const responsive = async (operation: string, run: () => Promise<unknown>): Promise<void> => {
    let ticks = 0, maxGap = 0, last = performance.now()
    const started = last
    const heartbeat = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks++ }, 10)
    try {
      await run()
      assert.ok(ticks >= 5, `${operation}: main loop was blocked`)
      timings.push({ operation, elapsedMs: Math.round(performance.now() - started), maxMainLoopGapMs: Math.round(maxGap), ticks })
    } finally { clearInterval(heartbeat) }
  }
  const releaseAfter = (): NodeJS.Timeout => setTimeout(() => { if (fixture.inTransaction) fixture.exec('ROLLBACK') }, 350)
  try {
    await assert.rejects(db.run('readReceiptRow', path, 999))
    const row = await db.run('readReceiptRow', path, 1)
    assert.equal(row.MemoID, 10)
    const member = await db.run('readMember', path, 71)
    assert.equal(member.MemberID, 'fixture')
    assert.equal((await session.markMessageRead(2)).alreadyRead, true)

    fixture.exec('BEGIN EXCLUSIVE')
    let release = releaseAfter()
    try {
      await responsive('read-receipt-under-lock', async () => {
        const first = session.markMessageRead(2)
        assert.equal(session.markMessageRead(2), first, 'duplicate clicks must share a request')
        assert.equal((await first).alreadyRead, true)
      })
    } finally { clearTimeout(release); if (fixture.inTransaction) fixture.exec('ROLLBACK') }
    checks.push('messenger-read-lock-responsive-and-click-deduplication')

    fixture.exec('BEGIN IMMEDIATE')
    release = releaseAfter()
    try {
      await responsive('write-receipt-under-lock', () => db.run('setLocallyRead', path, row))
    } finally { clearTimeout(release); if (fixture.inTransaction) fixture.exec('ROLLBACK') }
    assert.equal((await db.run('readReceiptRow', path, 1)).IsUnRead, 0)
    // A stale row must not mark a different message that reused the same key.
    fixture.exec('UPDATE tbl_recv SET MemoID = 11, IsUnRead = 1 WHERE MessageKey = 1')
    await db.run('setLocallyRead', path, row)
    assert.equal((await db.run('readReceiptRow', path, 1)).IsUnRead, 1)
    checks.push('messenger-write-lock-responsive-and-stale-row-protection')

    fixture.exec('BEGIN IMMEDIATE')
    try {
      await responsive('write-lock-timeout', () => assert.rejects(db.run('setLocallyRead', path, row), /locked|busy/i))
    } finally { fixture.exec('ROLLBACK') }
    await db.run('setLocallyRead', path, await db.run('readReceiptRow', path, 1))
    assert.equal((await db.run('readReceiptRow', path, 1)).IsUnRead, 0)
    checks.push('messenger-lock-timeout-and-retry')

    fixture.exec('BEGIN EXCLUSIVE')
    release = releaseAfter()
    try {
      const pending = session.markMessageRead(2)
      session.updateDbPath(join(directory, 'different-account.sqlite'))
      await assert.rejects(pending, /변경/)
    } finally { clearTimeout(release); if (fixture.inTransaction) fixture.exec('ROLLBACK') }
    checks.push('messenger-db-switch-cancels-stale-read')

    const keys = await Promise.all([1, 2].map(() => db.run('reserveOutgoingMessage', path, [member], '테스트', '본문', 'compressed', '2030/01/01 10:00:00')))
    assert.notEqual(keys[0], keys[1])
    assert.equal(await db.run('setOutgoingMemoId', path, keys[0], 100), true)
    assert.equal(await db.run('setOutgoingMemoId', path, keys[0], 100), true)
    assert.equal(await db.run('setOutgoingMemoId', path, keys[0], 200), false)
    assert.deepEqual((await db.run('readOutgoingRow', path, keys[0])).receiverKeys, [71])
    assert.equal(await db.run('deleteReservedOutgoingMessage', path, keys[0]), false)
    assert.equal(await db.run('deleteReservedOutgoingMessage', path, keys[1]), true)
    const receipt = { memberKey: 71, memberId: 'fixture', memberName: '검증용 사용자', memoId: 100, receivedAt: '2030/01/01 10:01:00' }
    assert.equal(await db.run('saveOutgoingReceipt', path, { ...receipt, memberKey: 72 }), false)
    assert.equal(await db.run('saveOutgoingReceipt', path, receipt), true)
    assert.equal(await db.run('saveOutgoingReceipt', path, receipt), false)
    await assert.rejects(db.run('readOutgoingRow', path, keys[0]), /이미 수신/)
    checks.push('messenger-send-reservation-ack-and-receipt-integrity')

    const number = (value: number): Buffer => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes }
    const wide = (value: string): Buffer => Buffer.from(value + '\0', 'utf16le')
    const compressed = deflateSync(Buffer.from('<div>새 쪽지</div>', 'utf16le')).toString('base64')
    const frame = Buffer.concat([number(8), number(0), number(1), number(0), number(72), number(71),
      wide('fixture'), wide('검증용 사용자'), Buffer.alloc(8), Buffer.from(compressed + '\0'),
      wide('수신 테스트'), wide(''), wide(''), number(54), Buffer.alloc(12), number(31)])
    const [memo] = parseIncomingMemos(frame, 72)
    assert.deepEqual(memo.recipientKeys, [72])
    assert.deepEqual(memo.ccKeys, [])
    assert.deepEqual(parseIncomingMemos(frame, 71), [])
    assert.deepEqual(parseIncomingMemos(Buffer.concat([number(8), Buffer.alloc(12), number(72)]), 72), [])
    assert.throws(() => parseIncomingMemos(frame.subarray(0, -1), 72))
    assert.equal(memo.unread, 54)
    const visible = () => readMessagePage(path, { readFilter: 'inbox', messageFilter: 'all', query: '' }).messages
    await db.run('saveIncomingMemos', path, [{ ...memo, memoId: 20 }])
    assert.equal(visible().filter(message => message.memoId === 20).length, 1)
    assert.equal(await db.run('saveIncomingMemos', path, [memo]), true)
    assert.equal(fixture.prepare('SELECT COUNT(*) FROM tbl_recv WHERE MemoID = 31').pluck().get(), 0)
    const incoming = visible().find(message => message.memoId === 31)!
    assert.equal(incoming.title, memo.title)
    assert.equal(incoming.body, '새 쪽지')
    assert.equal(incoming.inOfficialInbox, false)
    const before = readMessageCounts(path)
    fixture.prepare('INSERT INTO tbl_recv (SenderKey, IsUnRead, MemoID) VALUES (?, ?, ?)').run('1|71|', memo.unread, memo.memoId)
    const matched = visible().filter(message => message.memoId === 31)
    assert.equal(matched.length, 1)
    assert.equal(matched[0].key, incoming.key)
    assert.equal(matched[0].inOfficialInbox, true)
    assert.deepEqual(readMessageCounts(path), before)
    await db.run('setLocallyRead', path, await db.run('readReceiptRow', path, incoming.key))
    assert.equal(fixture.prepare('SELECT IsUnRead FROM tbl_recv WHERE MemoID = 31').pluck().get(), 0)
    await db.run('saveIncomingMemos', path, [{ ...memo, senderKey: 88 }])
    assert.equal(visible().filter(message => message.memoId === 31).length, 2)
    const local = visible().find(message => message.senderKey === 88)!
    await db.run('setLocallyRead', path, await db.run('readReceiptRow', path, local.key))
    fixture.prepare('INSERT INTO tbl_recv (SenderKey, IsUnRead, MemoID) VALUES (?, ?, ?)').run('88', memo.unread, memo.memoId)
    assert.equal(visible().find(message => message.key === local.key)?.unread, false)
    assert.equal(fixture.prepare("SELECT IsUnRead FROM tbl_recv WHERE SenderKey = '88'").pluck().get(), 0)
    checks.push('shared-inbox-both-delivery-orders-stable-key-and-read-count')
    const queueRow = (id: number, recipients = '72;', ccCount = 0): Buffer => Buffer.concat([number(71), wide(''), wide(''), wide('2030/01/01 10:02:00 (Tue)'),
      Buffer.from('{COMP}' + compressed + '\0'), wide('수신 테스트'), Buffer.from([133]), number(54),
      wide(recipients), number(ccCount), number(id), number(0)])
    // Offline receipts are UTF-16 keys with a separate queue ID. They may
    // surround ordinary compressed memos in one login frame.
    const offline = (key: number, id: number, to = '72;', at = '2030/01/01 10:04:00 (Tue)') => Buffer.concat([
      number(71), wide(''), wide(''), wide(at), wide(String(key)), wide(''), Buffer.from([0xe4]),
      number(0), wide(to), number(0), number(id), number(0)
    ])
    const waiting = (...rows: Buffer[]) => Buffer.concat([number(10), Buffer.alloc(12), number(72), number(rows.length), number(1), ...rows])
    const one = waiting(offline(1234, 300))
    assert.deepEqual(parseIncomingMemos(one, 72), [])
    assert.equal(parseIncomingDelivery(one, 72).receipts[0].localKey, 1234)
    assert.equal(parseIncomingDelivery(one, 73).receipts.length, 0)
    assert.throws(() => parseIncomingDelivery(one.subarray(0, -1), 72))
    const mixed = parseIncomingDelivery(waiting(offline(2, 301), queueRow(302), offline(1, 303),
      offline(1, 304, '73;'), offline(0, 305), offline(1, 306, '72;', 'bad'), queueRow(307)), 72)
    assert.deepEqual(mixed.memos.map(m => m.memoId), [302, 307])
    assert.deepEqual(mixed.receipts.map(r => [r.localKey, r.queueId, r.memoId]), [[2, 301, undefined], [1, 303, undefined]])
    assert.equal(mixed.invalidReceipts, 3)
    const burst = parseIncomingDelivery(waiting(...Array.from({ length: 256 }, (_, i) => offline(i + 1, 1000 + i))), 72)
    assert.equal(burst.receipts.length, 256)
    assert.equal(burst.memos.length, 0)
    checks.push('messenger-offline-receipts-mixed-queue-and-burst')

    const queue = Buffer.concat([number(10), Buffer.alloc(12), number(72), number(2), number(1), queueRow(31), queueRow(32)])
    const pending = parseIncomingMemos(queue, 72)
    assert.equal(pending.length, 2)
    fixture.exec('BEGIN EXCLUSIVE')
    try {
      assert.equal(await db.run('saveIncomingMemos', path, pending), true)
    } finally { fixture.exec('ROLLBACK') }
    assert.equal(await db.run('saveIncomingMemos', path, pending), false)
    assert.equal((await db.run('readReceiptRow', path, incoming.key)).IsUnRead, 0)
    checks.push('messenger-incoming-persist-and-deduplicate')

    const managedPath = join(directory, 'managed-recipient-migration.udb')
    const legacy = new Database(managedPath)
    legacy.exec(fixture.prepare("SELECT sql FROM sqlite_master WHERE name = 'tbl_recv'").pluck().get() as string)
    legacy.exec("ALTER TABLE tbl_recv ADD COLUMN LinkURL TEXT")
    legacy.exec("INSERT INTO tbl_recv (MemoID, SenderKey, IsUnRead, MessageText) VALUES (31, '|1|71|', 0, '기존 쪽지')")
    legacy.close()
    initializeMessengerMailbox(managedPath)
    initializeMessengerMailbox(managedPath)
    const queuedGroup = Buffer.concat([number(10), Buffer.alloc(12), number(72), number(2), number(1),
      queueRow(31, '72;73;74;', 1), queueRow(32, '', 0)])
    const groupMemos = parseIncomingMemos(queuedGroup, 72)
    assert.deepEqual(groupMemos[0].recipientKeys, [72, 73])
    assert.deepEqual(groupMemos[0].ccKeys, [74])
    assert.deepEqual(groupMemos[1].recipientKeys, [])
    assert.equal(await db.run('saveIncomingMemos', managedPath, groupMemos, true), true)
    const liveGroup = Buffer.concat([number(9), frame.subarray(4, 16), number(2), number(72), number(73),
      number(1), number(74), frame.subarray(20, -4), number(33)])
    assert.deepEqual(parseIncomingMemos(liveGroup, 74), parseIncomingMemos(liveGroup, 72))
    assert.deepEqual(parseIncomingMemos(liveGroup, 75), [])
    assert.throws(() => parseIncomingMemos(liveGroup.subarray(0, -1), 72))
    assert.equal(await db.run('saveIncomingMemos', managedPath, parseIncomingMemos(liveGroup, 74), true), true)
    assert.equal(await db.run('saveIncomingMemos', managedPath, [memo, ...groupMemos], true), false)
    const page = readMessagePage(managedPath, { readFilter: 'inbox', messageFilter: 'all', query: '' })
    for (const messages of [page.messages, readRecentMessages(managedPath), readReceivedMessagesAfter(managedPath, 0)]) {
      assert.equal(messages.length, 3)
      for (const id of [31, 33]) {
        const record = messages.find(message => message.memoId === id)!
        assert.deepEqual(record.recipients?.map(person => person.memberKey), [72, 73])
        assert.deepEqual(record.ccRecipients?.map(person => person.memberKey), [74])
      }
      assert.deepEqual(messages.find(message => message.memoId === 32)!.recipients, [])
      const original = messages.find(message => message.memoId === 31)!
      assert.equal(original.unread, false)
      assert.equal(original.body, '기존 쪽지')
    }
    checks.push('messenger-recipient-lists-live-queued-legacy-and-replay')

    db.dispose()
    await assert.rejects(db.run('readReceiptRow', path, 2), /종료/)
    checks.push('messenger-worker-disposal')
    console.log('[messenger responsiveness]', JSON.stringify(timings))
    return checks
  } finally {
    if (fixture.inTransaction) fixture.exec('ROLLBACK')
    fixture.close()
    db.dispose()
    session.dispose()
  }
}
