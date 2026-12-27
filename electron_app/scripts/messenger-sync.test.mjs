import assert from 'node:assert/strict'
import test from 'node:test'
import { InboxSync, inboxSince } from '../src/main/services/messenger-sync.ts'
import { compareMailRows } from '../src/shared/message-order.ts'

const at = text => new Date(text).getTime()
const minute = 60000

test('12:41 memo lies inside the first completed poll after 13:12 wake', () => {
  const last = at('2026-12-14T12:40:25')
  const now = at('2026-12-14T13:12:03')
  const memo = at('2026-12-14T12:41:48')
  assert.ok(memo < at('2026-12-14T13:00:00'))
  assert.equal(inboxSince(now, last), last - 2 * minute)
  assert.ok(inboxSince(now, last) < memo)
  assert.ok(inboxSince(now) < memo)
})

test('recovery covers midnight, leap day, year changes, sleep and a corrected clock', () => {
  let checked = 0
  for (const boundary of ['2026-12-14T13:00:00', '2026-12-15T00:00:00', '2027-01-01T00:00:00', '2028-02-29T00:00:00', '2028-03-01T00:00:00']) {
    for (const before of [1, 500, 1000, 59000, minute, 59 * minute, 3 * 86400000, 31 * 86400000]) {
      for (const after of [0, 1, 1000, minute, 21 * minute, 86400000, 7 * 86400000]) {
        const last = at(boundary) - before
        const now = at(boundary) + after
        const poll = new InboxSync(last).start(now)
        assert.ok(poll.from <= last - 2 * minute)
        assert.equal(poll.through, now)
        checked++
      }
    }
  }
  assert.equal(checked, 280)
  const now = at('2027-01-01T00:01:10')
  for (const invalid of [undefined, -1, 0, NaN, Infinity, now + minute]) {
    assert.equal(inboxSince(now, invalid), now - 7 * 86400000)
  }
})

test('only a matched, fully saved queue advances the inbox checkpoint', async () => {
  const last = at('2026-12-14T22:59:00')
  const now = at('2026-12-15T01:00:00')
  const sync = new InboxSync(last)
  const stored = []
  const record = async t => { stored.push(t) }
  assert.equal(sync.take(), undefined)
  const first = sync.start(now)
  for (let i=1; i<=3; i++) {
    if (i > 1) assert.equal(sync.start(now + i * minute).from, first.from)
    sync.status()
    const pending = sync.take()
    assert.equal(sync.take(), undefined)
    assert.equal(sync.start(now + 4 * minute), undefined)
    if (i === 2) await assert.rejects(sync.finish(pending, true, async () => { throw Error('locked') }))
    else await sync.finish(pending, false, record)
  }
  assert.deepEqual(stored, [])
  for (let i=4; i<=10; i++) {
    const request = sync.start(now + i * minute)
    if (i === 4) assert.equal(request.from, first.from)
    else assert.equal(request.from, now)
    sync.status()
    await sync.finish(sync.take(), true, record)
  }
  assert.deepEqual(stored, [now + 4 * minute, now + 9 * minute])
  assert.equal(new InboxSync(stored.at(-1)).start(now + 90 * minute).from, now + 7 * minute)
})

test('late or missing replies never confirm a newer minute while 60-second queries continue', async () => {
  for (const end of ['2026-12-14T13:00:00','2027-01-01T00:00:00','2028-03-01T00:00:00']) {
    for (const delay of [1,2,3,5,15,60,180]) {
      const first = at(end) - 2 * minute
      const stored = []
      const sync = new InboxSync(first - 6 * minute)
      const record = async time => stored.push(time)
      sync.start(first)
      assert.equal(sync.take(), undefined, 'an unsolicited queue cannot consume a poll')
      for (let i=1;i<=delay;i++) {
        const request = sync.start(first + minute*i)
        assert.equal(request.through, first + minute*i)
        assert.ok(request.from < first)
      }
      sync.status()
      const oldest = sync.take()
      assert.equal(oldest.through, first)
      await sync.finish(oldest, true, record)
      assert.deepEqual(stored, [first])
      const next = sync.start(first + minute*(delay+3))
      assert.ok(next.from <= first - 2*minute)
      for (let i=0;i<=delay;i++) {
        sync.status()
        const pending = sync.take()
        assert.ok(pending.through <= first)
        await sync.finish(pending, i !== 0, record)
      }
      assert.deepEqual(stored, [first])
      const clean = sync.start(first + minute*(delay+5))
      sync.status()
      await sync.finish(sync.take(), true, record)
      assert.equal(stored.at(-1),clean.through)
    }
  }
})

test('interleaved status and queue replies, failed writes and stale completions', async () => {
  const first = at('2026-12-14T23:58:00')
  const sync = new InboxSync(first-10*minute)
  const stored = []
  const record = async time => stored.push(time)
  sync.start(first)
  sync.status()
  sync.start(first + 5*minute)
  sync.status()
  const request = sync.take()
  assert.equal(request.through, first)
  assert.equal(sync.take(), undefined)
  await sync.finish(request, false, record)
  const clean = sync.start(first+8*minute)
  assert.ok(clean.from < first)
  sync.status()
  const current = sync.take()
  await sync.finish(request, true, record)
  assert.equal(sync.start(first+9*minute), undefined)
  await sync.finish(current, true, record)
  assert.deepEqual(stored, [clean.through])
})

test('late inbox rows are ordered consistently on merge, with key only breaking ties', () => {
  const messages = ['2026/12/14 13:15:07 (월)', '2026/12/14 13:22:37 (월)', '2026-12-14T12:41:48',
    '2026/12/14 13:15:07 (Mon)', '', '2026/12/15 00:00:00 (화)'].map((whenText, key) => ({ whenText, key, direction: 'recv' }))
  assert.deepEqual(messages.sort(compareMailRows).map(m => m.key), [5, 1, 3, 0, 2, 4])
})
