import { Worker } from 'node:worker_threads'
import type * as queries from './messenger-db'
import type { checkDelivery, logDelivery } from './messenger-diagnostics'
import type { SentCopyRequest, SentCopyResult } from '../../shared/types'

export interface MessengerQueries {
  inboxCheckpoint: (path: string, through?: number) => number | undefined
  checkDelivery: typeof checkDelivery
  logDelivery: typeof logDelivery
  replayDelivery: (path: string) => boolean
  readReceiptRow: typeof queries.readReceiptRow
  deferRead: typeof queries.deferRead
  deferredReads: typeof queries.deferredReads
  readMember: typeof queries.readMember
  syncMessengerMembers: typeof queries.syncMessengerMembers
  readOutgoingRow: typeof queries.readOutgoingRow
  saveOutgoingReceipt: typeof queries.saveOutgoingReceipt
  saveIncomingMemos: typeof queries.saveIncomingMemos
  setLocallyRead: (...args: Parameters<typeof queries.setLocallyRead>) => boolean | void
  reserveOutgoingMessage: typeof queries.reserveOutgoingMessage
  deleteReservedOutgoingMessage: (path: string, key: number, token?: string) => boolean
  setOutgoingMemoId: (path: string, key: number, memoId: number, token?: string) => boolean
  sentCopies: (request: SentCopyRequest, dbPath: string) => SentCopyResult
  recallCopy: (path: string, memoId: number) => void
}

// Keep protocol writes separate from list scans so a cold attachment directory
// cannot hold up receipts. SQLite lock waits occur only in this worker.
export class MessengerDatabase {
  constructor(private readonly durable = false, private readonly owner = '') {}
  private worker?: Worker
  private sequence = 0
  private disposed = false
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

  run<K extends keyof MessengerQueries>(operation: K, ...args: Parameters<MessengerQueries[K]>): Promise<ReturnType<MessengerQueries[K]>> {
    if (this.disposed) return Promise.reject(new Error('메시지 DB 작업이 종료되었습니다.'))
    if (!this.worker) {
      const worker = new Worker(new URL('./messenger-db-worker.js', import.meta.url), { workerData: { durable: this.durable, owner: this.owner } })
      this.worker = worker
      worker.on('message', ({ id, result, error }: { id: number; result?: unknown; error?: string }) => {
        if (this.worker !== worker) return
        const request = this.pending.get(id)
        if (!request) return
        this.pending.delete(id)
        if (error) request.reject(new Error(error))
        else request.resolve(result)
        if (!this.pending.size) worker.unref()
      })
      const fail = (error: Error): void => {
        if (this.worker !== worker) return
        this.worker = undefined
        for (const request of this.pending.values()) request.reject(error)
        this.pending.clear()
      }
      worker.on('error', fail)
      worker.on('exit', () => fail(new Error('메시지 DB 작업이 중단되었습니다.')))
    }
    const worker = this.worker
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as ReturnType<MessengerQueries[K]>), reject })
      try {
        worker.ref()
        worker.postMessage({ id, operation, args })
      } catch (error) {
        this.pending.delete(id)
        if (!this.pending.size) worker.unref()
        reject(error)
      }
    })
  }

  dispose(): void {
    this.disposed = true
    for (const request of this.pending.values()) request.reject(new Error('메시지 DB 작업이 종료되었습니다.'))
    this.pending.clear()
    const worker = this.worker
    this.worker = undefined
    if (!worker) return
    // Let already queued writes finish before closing the SQLite worker.
    worker.ref()
    worker.postMessage({ operation: 'close' })
    const timeout = setTimeout(() => void worker.terminate(), 10_000)
    timeout.unref()
    worker.once('exit', () => clearTimeout(timeout))
  }
}
