import { Worker } from 'node:worker_threads'
import type * as queries from './messages'

export interface MessageQueries {
  update: typeof queries.readMailboxUpdate
  backupPage: typeof queries.backupPage
  backupCounts: typeof queries.backupCounts
  inboxHighKey: typeof queries.readInboxHighKey
  recent: typeof queries.readRecentMessages
  page: typeof queries.readMessagePage
  counts: typeof queries.readMessageCounts
  after: typeof queries.readReceivedMessagesAfter
  rich: typeof queries.readMessageRichContent
  surveys: typeof queries.readSurveyMessages
  attachmentPaths: typeof queries.resolveMessageAttachmentPaths
}

// Run blocking disk reads outside Electron's main process.
export class MessageReader {
  private worker?: Worker
  private sequence = 0
  private disposed = false
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()

  read<K extends keyof MessageQueries>(operation: K, ...args: Parameters<MessageQueries[K]>): Promise<ReturnType<MessageQueries[K]>> {
    if (this.disposed) return Promise.reject(new Error('메시지 조회가 종료되었습니다.'))
    if (!this.worker) {
      const worker = new Worker(new URL('./message-worker.js', import.meta.url))
      this.worker = worker
      worker.on('message', ({id,result,error}: {id:number;result?:unknown;error?:string}) => {
        const request = this.pending.get(id)
        if (!request) return
        this.pending.delete(id)
        if (error) request.reject(new Error(error))
        else request.resolve(result)
      })
      const fail = (error: Error): void => {
        if (this.worker !== worker) return
        this.worker = undefined
        for (const request of this.pending.values()) request.reject(error)
        this.pending.clear()
      }
      worker.on('error', fail)
      worker.on('exit', () => fail(new Error('메시지 조회가 중단되었습니다. 다시 불러와 주세요.')))
      worker.unref()
    }
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as ReturnType<MessageQueries[K]>), reject })
      this.worker!.postMessage({id,operation,args})
    })
  }

  dispose(): void {
    this.disposed = true
    for (const request of this.pending.values()) request.reject(new Error('메시지 조회가 종료되었습니다.'))
    this.pending.clear()
    // A graceful close also cleans up any temporary SQLite snapshot.
    const worker = this.worker
    this.worker = undefined
    worker?.postMessage({operation:'close'})
    if (worker) { const timer = setTimeout(()=>void worker.terminate(), 2000); timer.unref(); worker.once('exit',()=>clearTimeout(timer)) }
  }
}
