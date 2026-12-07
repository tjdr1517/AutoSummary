import { parentPort } from 'node:worker_threads'
import * as queries from './services/messenger-db'
import type { MessengerQueries } from './services/messenger-database'

parentPort?.on('message', ({ id, operation, args }) => {
  if (operation === 'close') { parentPort?.close(); return }
  try {
    const query = queries[operation as keyof MessengerQueries] as (...values: unknown[]) => unknown
    if (typeof query !== 'function' || !Object.hasOwn(queries, operation)) throw new Error('지원하지 않는 메시지 DB 작업입니다.')
    parentPort?.postMessage({ id, result: query(...args) })
  } catch (error) {
    parentPort?.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
})
