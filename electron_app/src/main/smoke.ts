import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { AppController } from './controller'
import { eventUid } from './services/events'
import { googleEventSupportsBidirectionalSync } from './services/google'
import { readMessagePage, readReceivedMessagesAfter } from './services/messages'
import { MessageReader } from './services/message-reader'
import { runMessengerSmoke } from './messenger-smoke'

export interface SmokeResult {
  ok: boolean
  messageCount: number
  checks: string[]
  error?: string
}

export async function runSmokeTest(controller: AppController): Promise<SmokeResult> {
  const eventDir = mkdtempSync(join(tmpdir(), 'coolcalendar-events-'))
  const originalConfig = controller.getConfig()
  const checks: string[] = []
  try {
    controller.updateConfig({ eventDir, googleCalendarEnabled: false, aiAutoEnabled: false })
    await controller.refresh()
    const messageCount = controller.getSnapshot().messages.length
    checks.push('snapshot')
    checks.push(...await runMessengerSmoke(eventDir))

    const fixturePath = join(eventDir, 'mail-fixture.udb')
    const fixture = new Database(fixturePath)
    fixture.exec(`
      CREATE TABLE tbl_member (K_MemberID INTEGER, MemberName TEXT);
      CREATE TABLE tbl_recv (MessageKey INTEGER, MemoID INTEGER, IsUnRead INTEGER, Sender TEXT, SenderKey TEXT, Title TEXT, ReceiveDate TEXT, MessageText TEXT, FilePath TEXT, CoolFile2SessionID TEXT, LinkURL TEXT, MessageBody TEXT);
      CREATE TABLE tbl_send (MessageKey INTEGER, MemoID INTEGER, Receiver TEXT, ReceiverKey TEXT, Title TEXT, SendDate TEXT, MessageText TEXT, FilePath TEXT, LinkURL TEXT, AnswerBack TEXT, MessageBody TEXT);
      INSERT INTO tbl_recv VALUES (3, 3, 1, '동명이인', '1|71|', '새 쪽지', '', '', '', '', '', '');
      INSERT INTO tbl_recv VALUES (2, 2, 0, '동명이인', '1|72|', '읽은 쪽지', '', '', '', '', '', '');
      INSERT INTO tbl_recv VALUES (1, 1, 0, '이전 동료', '', '보낸 사람 키 없음', '', '', '', '', '', '');
      INSERT INTO tbl_send VALUES (9, 9, '동료', '1|71|', '보낸 쪽지', '', '', '', '', '', '');
    `)
    const savedAttachment = join(eventDir, '받은 첨부.txt')
    writeFileSync(savedAttachment, '첨부 내용', 'utf8')
    const size = Buffer.byteLength('첨부 내용')
    const descriptor = `|1|${size};${size}|${eventDir}|받은 첨부.txt|0|`
    fixture.prepare('UPDATE tbl_recv SET FilePath = ? WHERE MessageKey IN (2, 3)').run(descriptor)
    fixture.prepare("UPDATE tbl_recv SET CoolFile2SessionID = 'different-session' WHERE MessageKey = 2").run()
    fixture.close()
    controller.updateConfig({ dbPath: fixturePath, attachmentSaveDir: eventDir }, true)
    await controller.refresh()
    const inbox = readMessagePage(fixturePath, { readFilter: 'inbox', messageFilter: 'all', query: '', limit: 2 })
    const older = readMessagePage(fixturePath, { readFilter: 'inbox', messageFilter: 'all', query: '', beforeKey: inbox.nextBeforeKey, limit: 2 })
    if (inbox.messages.map((message) => message.key).join(',') !== '3,2' || !inbox.hasMore || older.messages[0]?.key !== 1 || older.hasMore || inbox.messages.some((message) => message.direction !== 'recv')) throw new Error('받은 쪽지 전체·페이지 구분 실패')
    if (inbox.messages[0].senderKey !== 71 || inbox.messages[1].senderKey !== 72 || older.messages[0].senderKey !== undefined) throw new Error('답장 수신자 고유 키 검증 실패')
    checks.push('unified-inbox-pagination-and-reply-identity')

    const [attachment] = inbox.messages[0].attachments
    if (attachment?.name !== '받은 첨부.txt' || attachment.localPath || controller.isKnownAttachmentPath(savedAttachment)) {
      throw new Error('쪽지 목록에서 첨부파일 위치를 지연 확인하는지 검증하지 못했습니다.')
    }
    const [availableAttachment] = await controller.getMessageAttachmentPaths(3, 'recv')
    if (availableAttachment !== savedAttachment || !controller.isKnownAttachmentPath(savedAttachment)) throw new Error('선택한 쪽지의 첨부파일 위치 검증 실패')
    checks.push('deferred-local-attachment-lookup')
    const [otherAttachment] = await controller.getMessageAttachmentPaths(2, 'recv')
    if (otherAttachment) throw new Error('다른 쪽지의 동명 파일을 다운로드한 첨부로 잘못 인식했습니다.')
    checks.push('same-name-same-size-separate-attachment-session')

    const reader = new MessageReader()
    const lock = new Database(fixturePath)
    let ticks = 0
    const heartbeat = setInterval(()=>ticks++,10)
    try {
      let rejected = false
      try { await reader.read('counts', join(eventDir,'missing.udb')) } catch { rejected = true }
      if (!rejected) throw new Error('메시지 작업 스레드 오류 전달 실패')
      lock.exec('BEGIN EXCLUSIVE')
      const counts = await reader.read('counts',fixturePath)
      if (counts.unread !== 1 || counts.read !== 2 || counts.sent !== 1 || ticks < 5) throw new Error('DB 잠금 중 메인 프로세스 응답성 검증 실패')
      checks.push('message-worker-error-recovery-and-responsive-main-loop')
    } finally {
      clearInterval(heartbeat)
      if(lock.inTransaction) lock.exec('ROLLBACK')
      lock.close();reader.dispose()
    }

    if (!googleEventSupportsBidirectionalSync(undefined) || !googleEventSupportsBidirectionalSync('default')) {
      throw new Error('Google 일반 일정 쓰기 허용 검증 실패')
    }
    for (const eventType of ['birthday', 'focusTime', 'fromGmail', 'outOfOffice', 'workingLocation']) {
      if (googleEventSupportsBidirectionalSync(eventType)) throw new Error(`Google 특수 일정 쓰기 차단 검증 실패: ${eventType}`)
    }
    checks.push('google-special-events-read-only')

    const firstPage = await controller.getMessagePage({ readFilter: 'read', messageFilter: 'all', query: '', limit: 100 })
    const readFilter = Object.entries(firstPage.counts).sort((left, right) => right[1] - left[1])[0][0] as 'unread' | 'read' | 'sent'
    const expectedPageTotal = firstPage.counts[readFilter]
    const pagedKeys = new Set<string>()
    let beforeKey: number | undefined
    let hasMore = true
    let pageCount = 0
    while (hasMore && pageCount < 100) {
      const page = await controller.getMessagePage({ readFilter, messageFilter: 'all', query: '', beforeKey, limit: 100 })
      for (const message of page.messages) pagedKeys.add(`${message.direction}:${message.key}`)
      hasMore = page.hasMore
      beforeKey = page.nextBeforeKey
      pageCount += 1
    }
    if (hasMore || pagedKeys.size !== expectedPageTotal) throw new Error('메시지 페이지 연속 조회 검증 실패')
    checks.push('unlimited-message-pagination')

    const latestReceivedKey = Math.max(0, ...controller.getSnapshot().messages.filter((message) => message.direction === 'recv').map((message) => message.key))
    const enabledConfig = controller.updateConfig({ messageAnalysisEnabled: true, aiAutoEnabled: true })
    if (enabledConfig.aiLastProcessedMessageKey !== latestReceivedKey || enabledConfig.aiProcessingCursors[enabledConfig.messageStateDbId] !== latestReceivedKey) {
      throw new Error('자동 정리 시작 기준점 검증 실패')
    }
    controller.updateConfig({ messageAnalysisEnabled: false, aiAutoEnabled: false })
    checks.push('per-source-auto-analysis-baseline')

    const receivedMessages = controller.getSnapshot().messages.filter((message) => message.direction === 'recv').sort((left, right) => left.key - right.key)
    if (receivedMessages.length >= 3) {
      const anchor = receivedMessages.at(-3)!.key
      const expected = receivedMessages.filter((message) => message.key > anchor).slice(0, 2).map((message) => message.key)
      const actual = readReceivedMessagesAfter(enabledConfig.dbPath, anchor, 2).map((message) => message.key)
      if (actual.join(',') !== expected.join(',')) throw new Error('종료 중 수신 메시지 이어 읽기 검증 실패')
    }
    checks.push('offline-message-catch-up-query')

    const invalidEventDir = join(eventDir, 'not-a-directory')
    writeFileSync(invalidEventDir, 'blocked', 'utf8')
    controller.updateConfig({ eventDir: invalidEventDir })
    await controller.refresh()
    if (!controller.getSnapshot().eventError) throw new Error('일정 폴더 오류 복구 검증 실패')
    controller.updateConfig({ eventDir })
    await controller.refresh()
    if (controller.getSnapshot().eventError) throw new Error('일정 폴더 복구 후 새로고침 검증 실패')
    checks.push('event-folder-error-recovery')

    const created = controller.saveCalendarEvent({
      date: '2030-01-02', title: 'Electron smoke event', description: '한글 메모',
      allDay: false, timeText: '09:30', endTimeText: '10:00'
    })
    if (!existsSync(created.filePath) || created.title !== 'Electron smoke event' || created.timeText !== '09:30') throw new Error('일정 생성 검증 실패')
    const createdUid = eventUid(created.filePath)
    if (!createdUid) throw new Error('일정 UID 생성 검증 실패')
    checks.push('create-and-parse-ics')

    const linked = controller.saveCalendarEvent({
      date: '2030-02-01', title: 'Linked message event', description: '원본 메시지 연결',
      allDay: true, timeText: '', messageKey: 424242
    })
    const duplicate = controller.saveCalendarEvent({
      date: '2030-02-02', title: 'Duplicate message event', description: '중복 생성 시도',
      allDay: true, timeText: '', messageKey: 424242
    })
    if (!linked.sourceMessageKey || !linked.sourceMessageDbId || duplicate.filePath !== linked.filePath) throw new Error('메시지 일정 연결 검증 실패')
    const linkedCount = controller.getSnapshot().events.filter((event) => event.sourceMessageKey === 424242 && event.sourceMessageDbId === linked.sourceMessageDbId).length
    if (linkedCount !== 1) throw new Error('메시지 일정 중복 방지 검증 실패')
    checks.push('message-event-link-and-deduplication')

    const foldAt = Math.max(1, Math.floor(createdUid.length / 2))
    const parameterizedUid = `uid;VALUE=TEXT:${createdUid.slice(0, foldAt)}\r\n ${createdUid.slice(foldAt)}`
    writeFileSync(created.filePath, readFileSync(created.filePath, 'utf8').replace(`UID:${createdUid}`, parameterizedUid), 'utf8')
    if (eventUid(created.filePath) !== createdUid) throw new Error('접힌/매개변수 UID 해석 검증 실패')
    checks.push('case-insensitive-parameterized-folded-uid')

    const updated = controller.saveCalendarEvent({
      filePath: created.filePath, date: '2030-01-03', title: 'Updated smoke event',
      description: '수정된 메모', allDay: true, timeText: ''
    })
    if (!existsSync(updated.filePath) || existsSync(created.filePath) || updated.date !== '2030-01-03' || !updated.allDay || eventUid(updated.filePath) !== createdUid) throw new Error('일정 수정 검증 실패')
    checks.push('update-and-rename-ics-with-stable-uid')

    let rejectedUnsafeDate = false
    try {
      controller.saveCalendarEvent({ date: '..\\outside', title: 'Unsafe', description: '', allDay: true, timeText: '' })
    } catch {
      rejectedUnsafeDate = true
    }
    if (!rejectedUnsafeDate) throw new Error('일정 경로 검증 실패')
    checks.push('reject-unsafe-event-date')

    controller.setCompleted(updated.filePath, true)
    await controller.refresh()
    if (!controller.getSnapshot().events.find((event) => event.filePath === updated.filePath)?.completed) throw new Error('완료 상태 검증 실패')
    checks.push('completion-state')

    if (!controller.trashCalendarEvent(updated.filePath)) throw new Error('휴지통 이동 검증 실패')
    const trash = controller.listTrash()
    if (trash.length !== 1) throw new Error('휴지통 목록 검증 실패')
    checks.push('trash')

    const restored = controller.restoreCalendarEvent(trash[0].event.filePath)
    if (!restored || !existsSync(restored.filePath)) throw new Error('일정 복원 검증 실패')
    checks.push('restore')

    if (!controller.trashCalendarEvent(restored.filePath)) throw new Error('영구 삭제 준비 실패')
    const finalTrash = controller.listTrash()
    if (!finalTrash[0] || !controller.deleteForever(finalTrash[0].event.filePath)) throw new Error('영구 삭제 검증 실패')
    checks.push('delete-forever')

    return { ok: true, messageCount, checks }
  } catch (error) {
    return { ok: false, messageCount: controller.getSnapshot().messages.length, checks, error: error instanceof Error ? error.message : String(error) }
  } finally {
    controller.updateConfig(originalConfig, true)
    rmSync(eventDir, { recursive: true, force: true })
  }
}

export function writeSmokeResult(path: string, result: SmokeResult): void {
  if (path) writeFileSync(path, JSON.stringify(result, null, 2), 'utf8')
}
