import Database from 'better-sqlite3'
import { receivedMessageText } from './messages'
import { receivedFiles, type ReceivedFiles } from './received-attachments'
import { receivedColumns, storedRecipientKeys, storedRecipientList } from './received-recipients'
import { canonicalSender, ensureRecoveryColumns, hasSharedInbox, openSharedInbox, sharedInboxPath, sentSourcesPath } from './shared-inbox'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SentSource } from './message-upload'

export interface ReceiptRow {
  MessageKey: number
  SenderKey: string
  IsUnRead: number
  MemoID: number
}

export interface MemberRow {
  K_MemberID: number
  MemberID: string
  MemberName: string
}

export interface OutgoingRow {
  MessageKey: number
  MemoID: number
  ReceiverKey: string
  AnswerBack: string
}

export type IncomingReceipt = {
  memberKey: number
  memberId: string
  memberName: string
  receivedAt: string
} & (
  | { memoId: number; localKey?: number; queueId?: never }
  | { queueId: number; localKey: number; memoId?: never }
)

export interface IncomingMemo {
  recipientKeys: number[]
  ccKeys: number[]
  memoId: number
  senderKey: number
  senderId: string
  senderName: string
  title: string
  text: string
  richBody: string
  receivedAt: string
  unread: number
  missingReceipt?: boolean
  fallbackDate?: boolean
  filePath: string
  fileSessionId: string
  linkUrl?: string
}

export function hasMemoIdentity(memo: IncomingMemo): boolean {
  return Number.isSafeInteger(memo?.memoId) && memo.memoId > 0 &&
    Number.isSafeInteger(memo.senderKey) && memo.senderKey > 0 &&
    Number.isSafeInteger(memo.unread) && (memo.missingReceipt ? memo.unread === -1 : memo.unread >= 0)
}

export function initializeMessengerMailbox(dbPath: string): void {
  const db = new Database(dbPath)
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tbl_recv (
          MessageKey INTEGER PRIMARY KEY AUTOINCREMENT, SenderKey TEXT, IsUnRead INTEGER, MemoID INTEGER,
          MessageBody TEXT, Title TEXT, Sender TEXT, MessageType INTEGER, ReceiveDate TEXT, FilePath TEXT,
          CoolFile2SessionID TEXT, MessageText TEXT, IsChecked INTEGER, MessageCategory INTEGER, LinkURL TEXT,
          ReferenceList TEXT, CCList TEXT
        );
        CREATE INDEX IF NOT EXISTS received_memo ON tbl_recv (MemoID, SenderKey);
        CREATE TABLE IF NOT EXISTS tbl_send (
          MessageKey INTEGER PRIMARY KEY, MessageBody TEXT, Title TEXT, Receiver TEXT, ReceiverKey TEXT,
          ReferenceList TEXT, CCList TEXT, MessageType INTEGER, SendDate TEXT, FilePath TEXT, FileHost TEXT,
          AnswerBack TEXT, CoolFile2SessionID TEXT, ScheduledDate TEXT, MessageText TEXT, MemoID INTEGER,
          IsChecked INTEGER, IsMoved INTEGER, LinkURL TEXT, MessageCategory INTEGER, DeletedDate TEXT
        );
        CREATE INDEX IF NOT EXISTS sent_memo ON tbl_send (MemoID);
        CREATE TABLE IF NOT EXISTS tbl_member (K_MemberID INTEGER PRIMARY KEY, MemberID TEXT, MemberName TEXT);
      `)
      const columns = receivedColumns(db)
      for (const field of ['ReferenceList', 'CCList']) {
        if (!columns.has(field)) db.exec(`ALTER TABLE tbl_recv ADD COLUMN ${field} TEXT`)
      }
    }).immediate()
  } finally {
    db.close()
  }
}

function memberUpsert(db: Database.Database): Database.Statement {
  return db.prepare(`
    INSERT INTO tbl_member (K_MemberID, MemberID, MemberName) VALUES (?, ?, ?)
    ON CONFLICT (K_MemberID) DO UPDATE SET
      MemberID = COALESCE(NULLIF(excluded.MemberID, ''), tbl_member.MemberID),
      MemberName = COALESCE(NULLIF(excluded.MemberName, ''), tbl_member.MemberName)
  `)
}

export function syncMessengerMembers(dbPath: string, members: MemberRow[]): void {
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    const upsert = memberUpsert(db)
    db.transaction(() => {
      for (const member of members) upsert.run(member.K_MemberID, member.MemberID, member.MemberName)
    }).immediate()
  } finally {
    db.close()
  }
}

export function saveIncomingMemos(dbPath: string, memos: IncomingMemo[], managed = false, nativeCopy = false, timeout = 5000): boolean {
  const db = managed || nativeCopy ? new Database(dbPath, { fileMustExist: true, timeout }) : openSharedInbox(dbPath, { delivery: true, timeout })
  let directory: Database.Database | undefined
  try {
    db.function('canonical_sender', { deterministic: true }, canonicalSender)
    if (managed && !nativeCopy && memos.some(m => m.missingReceipt || m.fallbackDate)) {
      db.transaction(() => ensureRecoveryColumns(db)).immediate()
    }
    const columns = receivedColumns(db)
    const recovery = !nativeCopy && columns.has('FallbackDate')
    const lists = (['ReferenceList', 'CCList'] as const).filter(field => columns.has(field))
    const identityColumns = ['MessageKey', 'FilePath', 'CoolFile2SessionID', ...lists].join(', ')
    const existing = db.prepare(`
      SELECT ${identityColumns} FROM tbl_recv
      WHERE MemoID = ? AND MemoID > 0 AND SenderKey IS NOT NULL AND canonical_sender(SenderKey) = ?
    `)
    // Only repair values that this app marked as provisional. Older records
    // with a zero token (including genuine reads) are never guessed unread.
    const complete = recovery ? db.prepare(`
      UPDATE tbl_recv SET IsUnRead = @token,
        MessageBody = COALESCE(NULLIF(@body,''), MessageBody),
        MessageText = CASE WHEN @body <> '' THEN @text ELSE MessageText END
        ${managed ? '' : ', PendingRead = CASE WHEN @token = 0 THEN 1 ELSE PendingRead END'}
      WHERE MessageKey = @key AND IsUnRead = -1`) : undefined
    const markDate = recovery ? db.prepare('UPDATE tbl_recv SET FallbackDate=ReceiveDate WHERE MessageKey=?') : undefined
    const fixDate = db.prepare(`UPDATE tbl_recv SET ReceiveDate = ? WHERE MessageKey = ?
      AND (COALESCE(ReceiveDate,'') = '' OR ReceiveDate = ${recovery ? 'FallbackDate' : '?'}) AND ReceiveDate IS NOT ?`)
    // A native key can arrive first with no body, or a short live delivery can
    // precede the complete offline packet. Fill gaps without replacing edits.
    const fields = ['Title', 'MessageBody', 'MessageText', 'LinkURL'].filter(field => columns.has(field))
    const updateFiles = db.prepare('UPDATE tbl_recv SET FilePath = ?, CoolFile2SessionID = ? WHERE MessageKey = ?')
    const enrich = db.prepare(`
      UPDATE tbl_recv SET ${fields.map(field => `${field} = COALESCE(NULLIF(${field}, ''), NULLIF(@${field}, ''), ${field})`).join(', ')}
      WHERE MessageKey = @key AND (${fields.map(field => `(COALESCE(${field}, '') = '' AND @${field} <> '')`).join(' OR ')})
    `)
    const update = lists.length ? db.prepare(`
      UPDATE tbl_recv SET ${lists.map(field => `${field} = ?`).join(', ')} WHERE MessageKey = ?
    `) : undefined
    const memberQuery = 'SELECT MemberID, MemberName FROM tbl_member WHERE K_MemberID = ?'
    let member = managed ? db.prepare(memberQuery) : undefined
    if (!managed && !nativeCopy && memos.some(memo => !memo.senderId || !memo.senderName)) {
      try {
        directory = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 100 })
        member = directory.prepare(memberQuery)
      } catch { /* An unavailable address book must not prevent delivery. */ }
    }
    // A desktop read can precede both the delayed copy and an independent
    // native insert. Carry that read into the native transaction itself. The
    // app may log out before there is another combined mailbox query.
    type LocalCopy = {
      wasRead: number; ReceiveDate: string | null; FallbackDate: string | null
      MessageBody: string | null; MessageText: string | null; Title: string | null
      FilePath: string | null; CoolFile2SessionID: string | null; LinkURL: string | null
      ReferenceList: string | null; CCList: string | null
    }
    let localCopy: Database.Statement | undefined
    if (nativeCopy) {
      member = db.prepare(memberQuery)
      if (hasSharedInbox(dbPath)) {
        directory = new Database(sharedInboxPath(dbPath), { readonly: true, fileMustExist: true, timeout })
        const fallback = receivedColumns(directory).has('FallbackDate') ? 'FallbackDate' : 'NULL AS FallbackDate'
        localCopy = directory.prepare(`SELECT IsUnRead=0 AND (PendingRead IS NOT NULL OR NativeKey IS NULL) AS wasRead,
          ReceiveDate, ${fallback}, Title, FilePath, CoolFile2SessionID, LinkURL, ReferenceList, CCList,
          CASE WHEN @needBody THEN MessageBody END AS MessageBody, CASE WHEN @needBody THEN MessageText END AS MessageText
          FROM tbl_recv WHERE MemoID = @id AND MemoID > 0 AND SenderKey = @sender`)
      }
    }
    // A confirmed read overrides an earlier unread token, including a
    // native-only row whose app index has no token yet. Never do the reverse.
    const markRead = db.prepare(`UPDATE tbl_recv SET IsUnRead = 0
      ${!nativeCopy && !managed ? ', PendingRead = 1' : ''}
      ${recovery ? ', DeferredRead = NULL' : ''}
      WHERE MessageKey = ? AND (IsUnRead IS NOT 0 ${recovery ? 'OR DeferredRead IS NOT NULL' : ''})`)
    const rememberRead = !nativeCopy && !managed ? db.prepare('UPDATE tbl_recv SET PendingRead=1 WHERE MessageKey=?') : undefined
    const upsert = managed ? memberUpsert(db) : undefined
    const extraColumns = ['MessageCategory', 'LinkURL', ...lists].filter(field => columns.has(field))
    const insert = db.prepare(`
      INSERT INTO tbl_recv (MessageBody, Title, Sender, SenderKey, MessageType, ReceiveDate,
        FilePath, CoolFile2SessionID, IsUnRead, MessageText, MemoID, IsChecked${extraColumns.map(field => `, ${field}`).join('')})
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0${extraColumns.map(field => field === 'MessageCategory' ? ', 0' : ', ?').join('')})
    `)
    return db.transaction(() => {
      let changed = false
      for (const input of memos) {
        if (!hasMemoIdentity(input)) throw new Error('수신 쪽지의 식별자가 올바르지 않습니다.')
        const filesOnly = nativeCopy && input.missingReceipt
        const senderKey = `|1|${input.senderKey}|`
        // The packet that finally carries the token may lack the body or
        // attachment from the first packet. Mirror the combined result.
        const needBody = !filesOnly && !input.richBody && !input.text
        const local = localCopy?.get({id:input.memoId, sender:senderKey, needBody:Number(needBody)}) as LocalCopy | undefined
        const incoming = { FilePath: input.filePath, CoolFile2SessionID: input.fileSessionId }
        const files = local ? receivedFiles(local, incoming) : incoming
        const memo = local ? {
          ...input,
          title: input.title || local.Title || '',
          richBody: input.richBody || local.MessageBody || '',
          text: input.text || local.MessageText || '',
          filePath: files.FilePath || '',
          fileSessionId: files.CoolFile2SessionID || '',
          linkUrl: input.linkUrl || local.LinkURL || '',
          recipientKeys: input.recipientKeys.length ? input.recipientKeys : storedRecipientKeys(local.ReferenceList),
          ccKeys: input.ccKeys.length ? input.ccKeys : storedRecipientKeys(local.CCList)
        } : input
        if (memo.senderId || memo.senderName) upsert?.run(memo.senderKey, memo.senderId, memo.senderName)
        const recipients = { ReferenceList: memo.recipientKeys, CCList: memo.ccKeys }
        const listValues = lists.map(field => storedRecipientList([...new Set(recipients[field])]))
        const wasRead = Boolean(local?.wasRead)
        const date = memo.fallbackDate && local?.ReceiveDate ? local.ReceiveDate : memo.receivedAt
        const copies = existing.all(memo.memoId, senderKey) as
          Array<ReceivedFiles & { MessageKey: number; ReferenceList: string | null; CCList: string | null }>
        for (const copy of copies) {
          const merged = receivedFiles(copy, files)
          if (merged !== copy) {
            updateFiles.run(merged.FilePath, merged.CoolFile2SessionID, copy.MessageKey)
            changed = true
          }
        }
        if (filesOnly) continue
        if (copies.length) {
          const newKeys = new Set(lists.flatMap(field => recipients[field]))
          const content = {
            Title: memo.title, MessageBody: memo.richBody, MessageText: memo.text || receivedMessageText(memo.richBody),
            LinkURL: memo.linkUrl || ''
          }
          for (const copy of copies) {
            if (!memo.missingReceipt && complete?.run({
              token: memo.unread, body: memo.richBody, text: content.MessageText, key: copy.MessageKey
            }).changes) changed = true
            if ((wasRead || (!memo.missingReceipt && memo.unread === 0)) && markRead.run(copy.MessageKey).changes) changed = true
            if (!memo.fallbackDate && date) {
              const fixed = recovery ? fixDate.run(date, copy.MessageKey, date)
                : fixDate.run(date, copy.MessageKey, local?.FallbackDate ?? null, date)
              if (fixed.changes) changed = true
            }
            if (enrich.run({ ...content, key: copy.MessageKey }).changes) changed = true
            const oldKeys = new Set(lists.flatMap(field => storedRecipientKeys(copy[field])))
            if (update && newKeys.size > oldKeys.size && [...oldKeys].every(key => newKeys.has(key))) {
              update.run(...listValues, copy.MessageKey)
              changed = true
            }
          }
          continue
        }
        let sender: Pick<MemberRow, 'MemberID' | 'MemberName'> | undefined
        if (member && (!memo.senderId || !memo.senderName)) {
          try { sender = member.get(memo.senderKey) as typeof sender } catch (error) {
            if (managed) throw error
            member = undefined
          }
        }
        const id = memo.senderId || sender?.MemberID || ''
        const name = memo.senderName || sender?.MemberName || String(memo.senderKey)
        const extraValues = columns.has('LinkURL') ? [memo.linkUrl || '', ...listValues] : listValues
        const inserted = insert.run(memo.richBody, memo.title, id ? `${name}(${id})` : name, senderKey,
          date, memo.filePath, memo.fileSessionId, wasRead ? 0 : memo.unread,
          memo.text || receivedMessageText(memo.richBody), memo.memoId, ...extraValues)
        if (memo.fallbackDate) markDate?.run(inserted.lastInsertRowid)
        if (memo.unread === 0) rememberRead?.run(inserted.lastInsertRowid)
        changed = true
      }
      return changed
    }).immediate()
  } finally {
    directory?.close()
    db.close()
  }
}

export function readReceiptRow(dbPath: string, messageKey: number): ReceiptRow {
  const db = hasSharedInbox(dbPath) ? openSharedInbox(dbPath, { view: true }) : new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const row = db.prepare(`
      SELECT MessageKey, COALESCE(SenderKey, '') AS SenderKey,
        COALESCE(IsUnRead, 0) AS IsUnRead, COALESCE(MemoID, 0) AS MemoID
      FROM tbl_recv WHERE MessageKey = ?
    `).get(messageKey) as ReceiptRow | undefined
    if (!row) throw new Error('읽음 처리할 메시지를 찾을 수 없습니다.')
    return row
  } finally {
    db.close()
  }
}

// Record a real open, never just the arrival of an incomplete notification.
// Keep it in the owning app mailbox across logout/restart. The protocol
// must re-read the actual token and sender immediately before transmission.
export function deferRead(dbPath: string, row: ReceiptRow, owner: string, managed = false): boolean {
  if (!owner || !row.IsUnRead || row.IsUnRead < -1 || row.MemoID <= 0) return false
  const shared = hasSharedInbox(dbPath)
  const db = new Database(shared ? sharedInboxPath(dbPath) : dbPath, { fileMustExist: true })
  try {
    if (!receivedColumns(db).has('DeferredRead')) {
      if (!managed || shared) return false
      db.transaction(() => ensureRecoveryColumns(db)).immediate()
    }
    return db.prepare(`UPDATE tbl_recv SET DeferredRead = ? WHERE MessageKey = ? AND MemoID = ?
      AND SenderKey = ? AND IsUnRead IS NOT 0 AND (DeferredRead IS NULL OR DeferredRead = ?)`)
      .run(owner, row.MessageKey, row.MemoID, row.SenderKey, owner).changes > 0
  } finally { db.close() }
}

export function deferredReads(dbPath: string, owner: string): ReceiptRow[] {
  if (!owner) return []
  const shared = hasSharedInbox(dbPath)
  const db = new Database(shared ? sharedInboxPath(dbPath) : dbPath, { fileMustExist: true, timeout: 200 })
  try {
    if (!receivedColumns(db).has('DeferredRead')) return []
    // An explicit read in the official client or a complete, already-read
    // copy cancels any outstanding receipt without a second network write.
    db.prepare('UPDATE tbl_recv SET DeferredRead=NULL WHERE DeferredRead=? AND IsUnRead=0').run(owner)
    const pending = db.prepare('SELECT MessageKey, SenderKey, MemoID, IsUnRead FROM tbl_recv WHERE DeferredRead=?')
      .all(owner) as ReceiptRow[]
    if (!shared || !pending.length) return pending
  } finally { db.close() }
  const linked = openSharedInbox(dbPath, { view: true, timeout: 200 })
  try {
    linked.prepare('UPDATE main.tbl_recv SET DeferredRead=NULL WHERE DeferredRead=? AND IsUnRead=0').run(owner)
    return linked.prepare(`SELECT MessageKey, SenderKey, MemoID, IsUnRead FROM temp.tbl_recv
      WHERE DeferredRead=? AND IsUnRead<>0`).all(owner) as ReceiptRow[]
  } finally { linked.close() }
}

export function readMember(dbPath: string, memberKey: number, allowMissingId = false, directoryName?: string): MemberRow {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const row = db.prepare(`
      SELECT K_MemberID, COALESCE(MemberID, '') AS MemberID,
        COALESCE(MemberName, '') AS MemberName
      FROM tbl_member WHERE K_MemberID = ?
    `).get(memberKey) as MemberRow | undefined
    // Gentoo may not have run under this account since a colleague joined.
    // Only the live directory's exact numeric key can supply a missing recipient.
    if (directoryName && !row?.MemberID) return { K_MemberID: memberKey, MemberID: '', MemberName: directoryName }
    if (!row || (!allowMissingId && !row.MemberID)) throw new Error('현재 사용자의 쿨메신저 정보를 확인할 수 없습니다.')
    return row
  } finally {
    db.close()
  }
}

export function readOutgoingRow(dbPath: string, messageKey: number): OutgoingRow & { receiverKeys: number[] } {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const hasCc = (db.pragma('table_info(tbl_send)') as { name: string }[]).some(c => c.name === 'CCList')
    const row = db.prepare(`
      SELECT MessageKey, COALESCE(MemoID, 0) AS MemoID, ${hasCc ? 'CCList' : 'NULL AS CCList'},
        COALESCE(ReceiverKey, '') AS ReceiverKey,
        COALESCE(AnswerBack, '') AS AnswerBack
      FROM tbl_send WHERE MessageKey = ?
    `).get(messageKey) as (OutgoingRow & { CCList: string | null }) | undefined
    if (!row) throw new Error('회수할 보낸 쪽지를 찾을 수 없습니다.')
    if (row.MemoID <= 0) throw new Error('서버 발송 번호가 없는 쪽지는 회수할 수 없습니다.')
    if (parseAnswerBack(row.AnswerBack).length > 0) throw new Error('받는 사람이 이미 수신한 쪽지는 회수할 수 없습니다.')
    return { ...row, receiverKeys: [...new Set([...outgoingReceiverKeys(row.ReceiverKey), ...storedRecipientKeys(row.CCList)])] }
  } finally {
    db.close()
  }
}

function outgoingReceiverKeys(value: string): number[] {
  const values = String(value || '')
    .split('|')
    .map((item) => item.trim())
    .filter((item) => /^\d+$/.test(item))
    .map(Number)
  const declaredCount = values[0] || 0
  const keys = [...new Set(values.slice(1).filter((item) => item > 0))]
  const result = declaredCount > 0 ? keys.slice(0, declaredCount) : keys
  if (!result.length) throw new Error('회수할 쪽지의 받는 사람 정보를 확인할 수 없습니다.')
  return result
}

export function parseAnswerBack(value: string): Array<{ memberKey: number; receivedAt: string }> {
  const parts = String(value || '').split('|').filter(Boolean)
  const count = Math.max(0, Number(parts[0]) || 0)
  const receipts: Array<{ memberKey: number; receivedAt: string }> = []
  for (let index = 0; index < count && 2 + index * 2 < parts.length; index += 1) {
    const memberKey = Number(parts[1 + index * 2])
    const receivedAt = String(parts[2 + index * 2] || '').trim()
    if (Number.isInteger(memberKey) && memberKey > 0 && receivedAt) receipts.push({ memberKey, receivedAt })
  }
  return receipts
}

export function saveOutgoingReceipt(dbPath: string, input: IncomingReceipt | IncomingReceipt[], timeout = 5000): boolean {
  let changed = false
  for (const receipt of Array.isArray(input) ? input : [input]) {
    if (applyOutgoingReceipt(dbPath, receipt, timeout).stage === 'confirmed') changed = true
  }
  return changed
}

type ReceiptResult = { stage: 'confirmed' | 'duplicate' | 'unmatched' | 'early'; memoId?: number }

export function applyOutgoingReceipt(dbPath: string, receipt: IncomingReceipt, timeout: number): ReceiptResult {
  const unmatched = { stage: 'unmatched' } as const
  if (!Number.isSafeInteger(receipt.memberKey) || receipt.memberKey <= 0) return unmatched
  const db = new Database(dbPath, { fileMustExist: true, timeout })
  try {
    return db.transaction((): ReceiptResult => {
      const cc = (db.pragma('table_info(tbl_send)') as { name: string }[]).some(c => c.name === 'CCList')
      const fields = `SELECT MessageKey, MemoID, COALESCE(ReceiverKey, '') AS ReceiverKey,
        ${cc ? 'CCList' : 'NULL AS CCList'}, COALESCE(AnswerBack, '') AS AnswerBack FROM tbl_send`
      type Candidate = { MessageKey: number; MemoID: number; ReceiverKey: string; CCList: string | null; AnswerBack: string }
      const intended = (row: Candidate) => storedRecipientKeys(row.ReceiverKey).includes(receipt.memberKey)
        || storedRecipientKeys(row.CCList).includes(receipt.memberKey)
      let row: Candidate | undefined
      if (receipt.queueId !== undefined) {
        // An offline report has its own server ID, not the original memo ID.
        // Never use it as an ACK or match by subject, proximity or recipient alone.
        if (!Number.isSafeInteger(receipt.queueId) || receipt.queueId <= 0 ||
            !Number.isSafeInteger(receipt.localKey) || receipt.localKey <= 0) return unmatched
        const sent = db.prepare(`${fields} WHERE MessageKey = ? AND length(SendDate) >= 19
          AND datetime(replace(substr(SendDate,1,19), '/', '-')) <= datetime(?, '+5 seconds')`)
          .get(receipt.localKey, receipt.receivedAt.slice(0, 19).replaceAll('/', '-')) as Candidate | undefined
        if (!sent || !intended(sent) || !Number.isSafeInteger(sent.MemoID) ||
            sent.MemoID < 0 || sent.MemoID >= receipt.queueId) return unmatched
        // The original ACK may still be waiting for the official DB lock.
        // Keep the report in the bounded retry queue until the ACK is durable.
        if (sent.MemoID === 0) return { stage: 'early' }
        row = sent
      } else {
        if (!Number.isSafeInteger(receipt.memoId) || receipt.memoId <= 0) return unmatched
        const rows = db.prepare(`${fields} WHERE MemoID = ?`)
        const known = rows.all(receipt.memoId) as Candidate[]
        if (!known.length) {
          // A live receipt may race the server ACK. Wait without inventing acceptance.
          const waiting = (rows.all(0) as Candidate[]).some(candidate =>
            intended(candidate) && (!receipt.localKey || candidate.MessageKey === receipt.localKey))
          return waiting ? { stage: 'early' } : unmatched
        }
        const matches = known.filter(intended)
        row = matches.length === 1 ? matches[0] : matches.find(candidate => candidate.MessageKey === receipt.localKey)
        if (!row) return unmatched
      }
      const receipts = parseAnswerBack(row.AnswerBack)
      if (receipts.some(item => item.memberKey === receipt.memberKey)) return { stage: 'duplicate', memoId: row.MemoID }
      receipts.push({ memberKey: receipt.memberKey, receivedAt: receipt.receivedAt })
      const answerBack = `|${receipts.length}|${receipts.map(item => `${item.memberKey}|${item.receivedAt}|`).join('')}`
      db.prepare('UPDATE tbl_send SET AnswerBack = ? WHERE MessageKey = ?').run(answerBack, row.MessageKey)
      return { stage: 'confirmed', memoId: row.MemoID }
    }).immediate()
  } finally {
    db.close()
  }
}

export function setLocallyRead(dbPath: string, row: ReceiptRow, timeout = 3000): void {
  const shared = hasSharedInbox(dbPath)
  const db = shared ? openSharedInbox(dbPath, { view: true, timeout }) : new Database(dbPath, { fileMustExist: true, timeout })
  try {
    if (shared) {
      db.transaction(() => {
        const current = db.prepare('SELECT NativeKey FROM temp.tbl_recv WHERE MessageKey = ? AND MemoID = ? AND SenderKey = ?')
          .get(row.MessageKey, row.MemoID, row.SenderKey) as {NativeKey: number | null} | undefined
        if (!current) return
        db.prepare('UPDATE main.tbl_recv SET IsUnRead = 0, DeferredRead = NULL, PendingRead = ? WHERE MessageKey = ?').run(current.NativeKey === null ? 1 : 0, row.MessageKey)
        if (current.NativeKey !== null) db.prepare('UPDATE gentoo.tbl_recv SET IsUnRead = 0 WHERE MemoID = ? AND canonical_sender(SenderKey) = ? AND IsUnRead > 0').run(row.MemoID, row.SenderKey)
      }).immediate()
    } else {
      const clear = receivedColumns(db).has('DeferredRead') ? ', DeferredRead = NULL' : ''
      db.prepare(`
        UPDATE tbl_recv SET IsUnRead = 0${clear}
        WHERE MessageKey = ? AND MemoID = ? AND IsUnRead = ? AND SenderKey = ?
      `).run(row.MessageKey, row.MemoID, row.IsUnRead, row.SenderKey)
    }
  } finally {
    db.close()
  }
}

export function reserveOutgoingMessage(
  dbPath: string,
  recipients: MemberRow[],
  title: string,
  body: string,
  compressedBody: string,
  sendDate: string,
  attachment: { sessionId: string; filePath: string; sources?: SentSource[]; copyToken?: string } = { sessionId: '', filePath: '' },
  scheduledDate = '',
  ccKeys: number[] = []
): number {
  // Persist the upload identity before submission, even if the acknowledgement
  // is delayed. A renamed attachment may have no file at its displayed path.
  if (attachment.sessionId && attachment.sources?.length) {
    const path = sentSourcesPath(dbPath, attachment.sessionId)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(attachment.sources), { flag: 'wx', mode: 0o600 })
  }
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('busy_timeout = 5000')
    return db.transaction(() => {
      const row = db.prepare('SELECT COALESCE(MAX(MessageKey), 0) + 1 AS MessageKey FROM tbl_send').get() as { MessageKey: number }
      const messageKey = Number(row.MessageKey)
      const direct = recipients.filter(person => !ccKeys.includes(person.K_MemberID))
      const receiverKey = `|${direct.length}|${direct.map((recipient) => recipient.K_MemberID).join('|')}|`
      const receiverNames = direct.map((recipient) => `${recipient.MemberName}${recipient.MemberID ? `(${recipient.MemberID})` : ''};`).join(' ')
      db.prepare(`
        INSERT INTO tbl_send (
          MessageKey, MessageBody, Title, Receiver, ReceiverKey, ReferenceList, CCList,
          MessageType, SendDate, FilePath, FileHost, AnswerBack, CoolFile2SessionID,
          ScheduledDate, MessageText, MemoID, IsChecked, IsMoved, LinkURL,
          MessageCategory, DeletedDate
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 5, ?, ?, '', '', ?, ?, ?, 0, 0, NULL, '', 0, NULL)
      `).run(
        messageKey,
        `{COMP}${compressedBody}`,
        title,
        receiverNames,
        receiverKey,
        receiverKey,
        ccKeys.length ? `|${ccKeys.length}|${ccKeys.join('|')}|` : '|0|',
        sendDate,
        attachment.filePath,
        attachment.sessionId,
        scheduledDate,
        `\r\n${body}`
      )
      return messageKey
    }).immediate()
  } finally {
    db.close()
  }
}

export function deleteReservedOutgoingMessage(dbPath: string, messageKey: number): boolean {
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('busy_timeout = 5000')
    return db.prepare(`
      DELETE FROM tbl_send
      WHERE MessageKey = ? AND COALESCE(MemoID, 0) = 0
    `).run(messageKey).changes > 0
  } finally {
    db.close()
  }
}

export function setOutgoingMemoId(dbPath: string, messageKey: number, memoId: number, timeout = 5000): boolean {
  const db = new Database(dbPath, { fileMustExist: true, timeout })
  try {
    const updated = db.prepare('UPDATE tbl_send SET MemoID = ? WHERE MessageKey = ? AND MemoID = 0').run(memoId, messageKey)
    if (updated.changes > 0) return true
    const row = db.prepare('SELECT COALESCE(MemoID, 0) AS MemoID FROM tbl_send WHERE MessageKey = ?').get(messageKey) as { MemoID: number } | undefined
    return Number(row?.MemoID || 0) === memoId
  } finally {
    db.close()
  }
}
