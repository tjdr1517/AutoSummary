import { processDelivery, persistCopies } from './services/messenger-delivery'
import { closeSentCopies, sentReservation, sentCopies } from './services/sent-copies'
import { parentPort, workerData } from 'node:worker_threads'
import * as queries from './services/messenger-db'
import { checkDelivery, inboxCheckpoint, logDelivery } from './services/messenger-diagnostics'

const owner = workerData?.owner as string | undefined
const deliveryPaths = new Set<string>()
parentPort?.on('message', ({ id, operation, args }) => {
  if (operation === 'close') {
    // FIFO: all previously posted packets have been journalled. Drain local
    // copies without a socket. A lock or a large backlog can wait for restart.
    const until = performance.now() + 2500
    for (const path of deliveryPaths) {
      try {
        while (performance.now() < until && processDelivery(path, 'flushDelivery', [])) {
          // Batches are capped at 64 jobs.
        }
      } catch { console.warn('남은 쪽지 저장은 다음 로그인 때 다시 시도합니다.') }
    }
    closeSentCopies()
    parentPort?.close()
    return
  }
  try {
    if (operation === 'sentCopies') {
      if (!owner) throw new Error('쪽지함에 먼저 로그인해 주세요.')
      parentPort?.postMessage({ id, result: sentCopies(owner, args[0], args[1]) })
      return
    }
    if (owner && operation === 'reserveOutgoingMessage') {
      const reservation = args as Parameters<typeof queries.reserveOutgoingMessage>
      const key = queries.reserveOutgoingMessage(...reservation)
      deliveryPaths.add(args[0])
      const token = reservation[6]?.copyToken
      if (token) {
        try { persistCopies(args[0], owner, [sentReservation(token, key, reservation)]) }
        catch {
          // Neither the backup nor the local retry log was writable. This
          // reservation has not left this PC. Never submit an untracked send.
          queries.deleteReservedOutgoingMessage(args[0], key)
          throw new Error('이 PC에 발신 기록을 저장하지 못해 쪽지를 보내지 않았습니다. 저장 공간을 확인해 주세요.')
        }
      }
      parentPort?.postMessage({ id, result: key })
      return
    }
    if (owner && operation === 'deleteReservedOutgoingMessage' && args[2]) {
      try {
        persistCopies(args[0], owner, [{ kind: 'reject', token: args[2] }])
      } catch {
        // A full disk must not prevent cleanup of a definitely rejected send.
        console.warn('거절된 쪽지의 발신 기록을 정리하지 못했습니다.')
      }
    }
    if (owner && operation === 'recallCopy') {
      persistCopies(args[0], owner, [{ kind: 'recall', memoId: args[1] }])
      parentPort?.postMessage({ id })
      return
    }
    if (operation === 'inboxCheckpoint') {
      if (!owner || !args[0]) throw new Error('쪽지함에 먼저 로그인해 주세요.')
      const result = inboxCheckpoint(args[0], owner, args[1])
      parentPort?.postMessage({ id, result })
      return
    }
    if (operation === 'checkDelivery' || operation === 'logDelivery') {
      const result = operation === 'checkDelivery' ? checkDelivery(args[0], args[1], args[2]) : logDelivery(args[0], args[1])
      parentPort?.postMessage({ id, result })
      return
    }
    if (workerData?.durable && ['replayDelivery','saveIncomingMemos','saveOutgoingReceipt','setOutgoingMemoId','setLocallyRead'].includes(operation)) {
      if (args[0]) deliveryPaths.add(args[0])
      const result = processDelivery(args[0], operation, args.slice(1), owner)
      parentPort?.postMessage({ id, result })
      return
    }
    const query = queries[operation as keyof typeof queries] as (...values: unknown[]) => unknown
    if (typeof query !== 'function' || !Object.hasOwn(queries, operation)) throw new Error('지원하지 않는 메시지 DB 작업입니다.')
    parentPort?.postMessage({ id, result: query(...args) })
  } catch (error) {
    parentPort?.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  }
})
