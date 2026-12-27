import { parentPort } from 'node:worker_threads'
import { readMailboxUpdate } from './services/messages'
import { backupPage, backupCounts, readInboxHighKey, readMessageCounts, readMessagePage, readRecentMessages, readReceivedMessagesAfter, readMessageRichContent, readSurveyMessages, resolveMessageAttachmentPaths } from './services/messages'

const queries = { update: readMailboxUpdate, backupPage, backupCounts, inboxHighKey: readInboxHighKey, recent: readRecentMessages, page: readMessagePage, counts: readMessageCounts, after: readReceivedMessagesAfter, rich: readMessageRichContent, surveys: readSurveyMessages, attachmentPaths: resolveMessageAttachmentPaths }
parentPort?.on('message', ({id,operation,args}) => {
  if (operation === 'close') { process.exit(0); return }
  try {
    const query = queries[operation as keyof typeof queries] as (...values: unknown[]) => unknown
    if (!query) throw new Error('지원하지 않는 메시지 조회입니다.')
    parentPort?.postMessage({id,result:query(...args)})
  } catch (error) {
    parentPort?.postMessage({id,error:error instanceof Error ? error.message : String(error)})
  }
})
