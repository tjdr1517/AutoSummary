import Database from 'better-sqlite3'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { sharedInboxPath } from './shared-inbox'
import { hasMemoIdentity, saveIncomingMemos, applyOutgoingReceipt, setLocallyRead, setOutgoingMemoId } from './messenger-db'
import { appendEvents } from './messenger-diagnostics'
import { writeSentCopies, type CopyChange } from './sent-copies'
import type { DeliveryEvent, DeliveryStage } from '../../shared/types'
import type { IncomingMemo, IncomingReceipt, ReceiptRow } from './messenger-db'

// The log must be committed before attempting either mailbox. Replay is local:
// no send or read receipt may be transmitted twice on account of a DB lock.
type IncomingJob = { kind: 'incoming' | 'mirror'; memo: IncomingMemo; managed: boolean }
type Job = IncomingJob
  | { kind: 'ack'; key: number; memoId: number; token?: string; owner?: string }
  | { kind: 'copies'; owner: string; changes: CopyChange[] }
  | { kind: 'receipt'; receipt: IncomingReceipt; owner?: string; at?: number; resolvedMemoId?: number }
  | { kind: 'read'; row: ReceiptRow }
type Entry = { id: number; job: Job }

// Once a job is durable, yield quickly so a busy official mailbox cannot
// prevent the worker from journalling subsequent packets and confirmations.
const writeTimeout = 150

function trace(job: Job, stage: DeliveryStage): DeliveryEvent {
  const at = Date.now()
  if (job.kind === 'copies') return { at, stage: 'copyError' }
  if (job.kind === 'ack') return { at, stage, key: job.key, memoId: job.memoId }
  if (job.kind === 'receipt') return { at, stage, memoId: job.receipt.memoId ?? job.resolvedMemoId, member: job.receipt.memberKey, key: job.receipt.localKey }
  if (job.kind === 'read') return { at, stage, memoId: job.row.MemoID, key: job.row.MessageKey }
  return { at, stage, memoId: job.memo.memoId, member: job.memo.senderKey }
}

function apply(path: string, job: Job): DeliveryStage {
  if (job.kind === 'incoming' || job.kind === 'mirror') {
    saveIncomingMemos(path, [job.memo], job.managed, job.kind === 'mirror', writeTimeout)
    return job.kind === 'mirror' ? 'official' : 'local'
  }
  if (job.kind === 'read') {
    setLocallyRead(path, job.row, writeTimeout)
    return 'read'
  }
  if (job.kind === 'ack') {
    if (!setOutgoingMemoId(path, job.key, job.memoId, writeTimeout)) throw new Error('발송 기록 번호가 서버 승인과 일치하지 않습니다.')
    return 'sent'
  }
  if (job.kind !== 'receipt') throw new Error('알 수 없는 쪽지 저장 작업입니다.')
  const result = applyOutgoingReceipt(path, job.receipt, writeTimeout)
  if (result.stage === 'early' && job.at && Date.now() - job.at > 86400000) return 'unmatched'
  job.resolvedMemoId = result.memoId
  return result.stage
}

function deliveryJobs(operation: string, args: unknown[], owner?: string): Job[] {
  if (operation === 'saveIncomingMemos') {
    const managed = Boolean(args[1])
    const memos = (args[0] as IncomingMemo[]).filter(hasMemoIdentity)
    const jobs: Job[] = memos.map(memo => ({ kind: 'incoming', memo, managed }))
    // Without a token the native operation may only enrich an existing
    // file list. The first complete packet still owns the native insert.
    if (!managed) for (const memo of memos) {
      if (!memo.missingReceipt || memo.filePath || memo.fileSessionId) jobs.push({ kind: 'mirror', memo, managed })
    }
    return jobs
  }
  if (operation === 'setOutgoingMemoId') return [{ kind: 'ack', owner, token: args[2] as string | undefined, key: Number(args[0]), memoId: Number(args[1]) }]
  if (operation === 'saveOutgoingReceipt') {
    // Journal every report from a login packet before trying the first write.
    const receipts: IncomingReceipt[] = Array.isArray(args[0]) ? args[0] : [args[0] as IncomingReceipt]
    const at = Date.now()
    return receipts.map(receipt => ({ kind: 'receipt', receipt, at, owner }))
  }
  if (operation === 'setLocallyRead') return [{ kind: 'read', row: args[0] as ReceiptRow }]
  return []
}

// A busy backup must not block normal delivery. Keep its retries in the
// existing local queue, FIFO and independent of any network transmission.
export function persistCopies(path: string, owner: string, changes: CopyChange[], queue?: Database.Database): void {
  if (!changes.length || !owner) return
  const file = sharedInboxPath(path) + '.delivery.sqlite'
  if (!queue) mkdirSync(dirname(file), { recursive: true })
  const db = queue ?? new Database(file, { timeout: 150 })
  try {
    if (!queue) ensureJobs(db)
    if (!db.prepare("SELECT 1 FROM jobs WHERE error='sent-copy' LIMIT 1").get()) {
      try { writeSentCopies(owner, changes); return } catch { /* enqueue below */ }
    }
    const job: Job = { kind: 'copies', owner, changes }
    db.prepare("INSERT INTO jobs(data,due,error) VALUES (?,?,'sent-copy')").run(JSON.stringify(job), Date.now() + 1000)
    try { appendEvents(db, [{ stage: 'copyError', at: Date.now() }]) } catch { /* queue is durable */ }
  } finally { if (!queue) db.close() }
}

function ensureJobs(db: Database.Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, error TEXT, due INTEGER DEFAULT 0)')
  if (!(db.pragma('table_info(jobs)') as { name: string }[]).some(c => c.name === 'due')) db.exec('ALTER TABLE jobs ADD COLUMN due INTEGER DEFAULT 0')
  db.exec("CREATE INDEX IF NOT EXISTS waiting_copies ON jobs(id) WHERE error='sent-copy'")
}

// Pending copies retain insertion order even when the oldest record has
// backed off. They have their own limit so a locked history file cannot
// crowd receipts or native inbox mirrors out of the normal replay batch.
function replayCopies(db: Database.Database, closing: boolean): boolean {
  const rows = db.prepare("SELECT id,due FROM jobs WHERE error='sent-copy' ORDER BY id LIMIT 64")
    .all() as { id: number; due: number }[]
  if (!rows.length || rows[0].due > Date.now() + (closing ? 1000 : 0)) return false
  const fetch = db.prepare('SELECT data FROM jobs WHERE id=?').pluck()
  const changes: CopyChange[] = []
  let owner = ''
  let bytes = 0
  let last = 0
  for (const row of rows) {
    const raw = fetch.get(row.id) as string
    let job: Job
    try {
      job = JSON.parse(raw) as Job
      if (job?.kind !== 'copies' || !Array.isArray(job.changes) || !/^[a-f0-9]{64}$/.test(job.owner)) throw new Error()
    } catch {
      if (last) break
      db.prepare("UPDATE jobs SET error='invalid-copy',due=? WHERE id=?").run(Number.MAX_SAFE_INTEGER, row.id)
      return true
    }
    if (owner && job.owner !== owner) break
    owner = job.owner
    changes.push(...job.changes)
    last = row.id
    bytes += Buffer.byteLength(raw)
    if (bytes >= 4 * 1024 * 1024) break
  }
  try {
    writeSentCopies(owner, changes)
    db.prepare("DELETE FROM jobs WHERE error='sent-copy' AND id<=?").run(last)
    return true
  } catch {
    db.prepare('UPDATE jobs SET due=? WHERE id=?').run(Date.now() + 3000, rows[0].id)
    return false
  }
}

export function processDelivery(path: string, operation: string, args: unknown[], owner?: string): boolean {
  const file = sharedInboxPath(path) + '.delivery.sqlite'
  const closing = operation === 'flushDelivery'
  const replay = closing || operation === 'replayDelivery'
  if (replay && !existsSync(file)) return false
  mkdirSync(dirname(file), { recursive: true })
  const db = new Database(file, { timeout: closing ? writeTimeout : 5000 })
  try {
    ensureJobs(db)
    const add = db.prepare('INSERT INTO jobs(data,due) VALUES (?,?)')
    const jobs = deliveryJobs(operation, args, owner)
    const changes = new Map<string, CopyChange[]>()
    const copy = (account: string | undefined, change: CopyChange) => {
      if (!account) return
      if (!changes.has(account)) changes.set(account, [])
      changes.get(account)!.push(change)
    }
    const entries: Entry[] = []
    const events: DeliveryEvent[] = []
    const recordApplied = (job: Job, stage: DeliveryStage): void => {
      // A file-only update can be a no-op. It is not proof of delivery.
      if (job.kind === 'mirror' && job.memo.missingReceipt) return
      events.push(trace(job, stage))
    }
    let failure: unknown
    if (operation === 'saveIncomingMemos' && jobs.filter(job => job.kind === 'incoming').length !== (args[0] as IncomingMemo[]).length) {
      failure = new Error('수신 쪽지의 식별자가 올바르지 않습니다.')
    }
    if (!replay) {
      db.transaction(() => {
        for (const job of jobs) {
          const due = job.kind === 'mirror' ? Date.now() + 2000 : 0
          const id = Number(add.run(JSON.stringify(job), due).lastInsertRowid)
          if (!due) {
            entries.push({ id, job })
            events.push(trace(job, job.kind === 'incoming' ? 'received' : job.kind === 'ack' ? 'accepted' : job.kind === 'read' ? 'readWritten' : 'receipt'))
          }
        }
      })()
    } else {
      // At orderly logout process the two-second grace window as well.
      // Leave failed writes on their normal backoff and never revive a bad record.
      const now = Date.now()
      const rows = db.prepare(`SELECT id,data FROM jobs WHERE error IS NOT 'sent-copy' AND (due <= ?
        ${closing ? 'OR (error IS NULL AND due <= ?)' : ''}
        ) ORDER BY due,id LIMIT 64`).all(...(closing ? [now, now + 2000] : [now])) as { id: number; data: string }[]
      for (const row of rows) {
        try {
          const job = JSON.parse(row.data) as Job
          if (!job || ((job.kind === 'incoming' || job.kind === 'mirror') && !hasMemoIdentity(job.memo))) {
            throw new Error('수신 쪽지의 식별자가 올바르지 않습니다.')
          }
          entries.push({ id: row.id, job })
        } catch (error) {
          // Preserve a damaged legacy record for inspection, outside the retry window.
          db.prepare('UPDATE jobs SET error=?, due=? WHERE id=?').run(String(error), Number.MAX_SAFE_INTEGER, row.id)
          failure = error
        }
      }
    }

    const done: number[] = []
    const retry = db.prepare('UPDATE jobs SET error=?, due=? WHERE id=?')
    const postpone = (batch: Entry[], error: unknown): void => {
      const busy = /locked|busy/i.test(String(error))
      if (!busy) failure = error
      for (const entry of batch) events.push(trace(entry.job, busy ? 'wait' : 'error'))
      db.transaction(() => {
        for (const entry of batch) retry.run(String(error), Date.now() + (busy ? 1000 : 30000), entry.id)
      })()
    }
    let receiptLock: unknown
    const applyOne = (entry: Entry): void => {
      try {
        const job = entry.job
        if (job.kind === 'copies') throw new Error('잘못된 발신 기록 작업입니다.')
        if (job.kind === 'ack' && job.token) copy(job.owner, { kind: 'accept', token: job.token, memoId: job.memoId })
        const stage = apply(path, job)
        if (stage !== 'early') done.push(entry.id)
        else retry.run(null, Date.now() + (replay ? 5000 : 1000), entry.id)
        if (stage !== 'early' || !replay) recordApplied(entry.job, stage)
      } catch (error) {
        if (entry.job.kind === 'receipt' && /locked|busy/i.test(String(error))) receiptLock = error
        postpone([entry], error)
      }
    }

    for (let i = 0; i < entries.length;) {
      const first = entries[i]
      const job = first.job
      // One lock wait per run of receipts. Repeating the timeout for every
      // recipient would hold up newer packets on the same worker.
      if (receiptLock && job.kind === 'receipt') {
        const start = i
        while (i < entries.length && entries[i].job.kind === 'receipt') i++
        postpone(entries.slice(start, i), receiptLock)
        receiptLock = undefined
        continue
      }
      receiptLock = undefined
      if (job.kind !== 'incoming' && job.kind !== 'mirror') {
        applyOne(first)
        i++
        continue
      }
      const batch: Entry[] = []
      const memos: IncomingMemo[] = []
      while (i < entries.length && memos.length < 64) {
        const next = entries[i].job
        if (next.kind !== job.kind || next.managed !== job.managed) break
        memos.push(next.memo)
        batch.push(entries[i++])
      }
      try {
        saveIncomingMemos(path, memos, job.managed, job.kind === 'mirror', writeTimeout)
        for (const entry of batch) {
          done.push(entry.id)
          recordApplied(entry.job, job.kind === 'mirror' ? 'official' : 'local')
        }
      } catch (error) {
        // Rollback is atomic. Isolate malformed records so valid siblings survive.
        if (batch.length > 1 && !/locked|busy/i.test(String(error))) batch.forEach(applyOne)
        else postpone(batch, error)
      }
    }
    // Live reports identify a server memo even while the official file is
    // locked. An offline queue number must never be used as the original ID.
    // Resolve confirmations first when a retry includes both kinds of event.
    for (const { job } of entries) {
      if (job.kind !== 'receipt') continue
      const { memberKey, receivedAt } = job.receipt
      const memoId = job.receipt.queueId === undefined ? job.receipt.memoId : job.resolvedMemoId
      if (memoId && Number.isSafeInteger(memoId) && memoId > 0 && Number.isSafeInteger(memberKey) && memberKey > 0) {
        copy(job.owner, { kind: 'read', memoId, member: memberKey, at: receivedAt })
      }
    }
    for (const [account, batch] of changes) persistCopies(path, account, batch, db)
    if (done.length) {
      const remove = db.prepare('DELETE FROM jobs WHERE id=?')
      db.transaction(() => { for (const id of done) remove.run(id) })()
    }
    // Diagnostic writes must never change a delivery result or cause a resend.
    try { appendEvents(db, events) } catch { console.warn('쪽지 진단 이력을 저장하지 못했습니다.') }
    if (failure) throw failure
    const resumed = replay && replayCopies(db, closing)
    return resumed || operation === 'setOutgoingMemoId' || done.length > 0
  } finally { db.close() }
}
