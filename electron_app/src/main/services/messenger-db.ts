import Database from 'better-sqlite3'
import { receivedMessageText } from './messages'
import { receivedColumns, storedRecipientKeys, storedRecipientList } from './received-recipients'
import { hasSharedInbox, openSharedInbox } from './shared-inbox'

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

export interface IncomingReceipt {
  memberKey: number
  memberId: string
  memberName: string
  memoId: number
  receivedAt: string
}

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
  filePath: string
  fileSessionId: string
  linkUrl?: string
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

export function saveIncomingMemos(dbPath: string, memos: IncomingMemo[], managed = false): boolean {
  const db = managed ? new Database(dbPath, { fileMustExist: true }) : openSharedInbox(dbPath, { delivery: true })
  let directory: Database.Database | undefined
  try {
    db.pragma('busy_timeout = 5000')
    const columns = receivedColumns(db)
    const lists = (['ReferenceList', 'CCList'] as const).filter(field => columns.has(field))
    const identityColumns = ['MessageKey', ...lists].join(', ')
    const existing = db.prepare(`
      SELECT ${identityColumns} FROM tbl_recv
      WHERE MemoID = ? AND SenderKey IN (?, ?, ?)
    `)
    const update = lists.length ? db.prepare(`
      UPDATE tbl_recv SET ${lists.map(field => `${field} = ?`).join(', ')} WHERE MessageKey = ?
    `) : undefined
    const memberQuery = 'SELECT MemberID, MemberName FROM tbl_member WHERE K_MemberID = ?'
    let member = managed ? db.prepare(memberQuery) : undefined
    if (!managed && memos.some(memo => !memo.senderId || !memo.senderName)) {
      try {
        directory = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 100 })
        member = directory.prepare(memberQuery)
      } catch { /* An unavailable address book must not prevent delivery. */ }
    }
    const upsert = managed ? memberUpsert(db) : undefined
    const extraColumns = ['MessageCategory', 'LinkURL', ...lists].filter(field => columns.has(field))
    const insert = db.prepare(`
      INSERT INTO tbl_recv (MessageBody, Title, Sender, SenderKey, MessageType, ReceiveDate,
        FilePath, CoolFile2SessionID, IsUnRead, MessageText, MemoID, IsChecked${extraColumns.map(field => `, ${field}`).join('')})
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0${extraColumns.map(field => field === 'MessageCategory' ? ', 0' : ', ?').join('')})
    `)
    return db.transaction(() => {
      let changed = false
      for (const memo of memos) {
        if (memo.memoId <= 0 || memo.senderKey <= 0 || memo.unread < 0) throw new Error('수신 쪽지의 식별자가 올바르지 않습니다.')
        const senderKey = `|1|${memo.senderKey}|`
        if (memo.senderId || memo.senderName) upsert?.run(memo.senderKey, memo.senderId, memo.senderName)
        const recipients = { ReferenceList: memo.recipientKeys, CCList: memo.ccKeys }
        const listValues = lists.map(field => storedRecipientList([...new Set(recipients[field])]))
        const copies = existing.all(memo.memoId, senderKey, senderKey.slice(1), String(memo.senderKey)) as
          Array<{ MessageKey: number; ReferenceList: string | null; CCList: string | null }>
        if (copies.length) {
          const newKeys = new Set(lists.flatMap(field => recipients[field]))
          for (const copy of copies) {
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
        insert.run(memo.richBody, memo.title, id ? `${name}(${id})` : name, senderKey,
          memo.receivedAt, memo.filePath, memo.fileSessionId, memo.unread,
          memo.text || receivedMessageText(memo.richBody), memo.memoId, ...extraValues)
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

export function readMember(dbPath: string, memberKey: number, allowMissingId = false): MemberRow {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const row = db.prepare(`
      SELECT K_MemberID, COALESCE(MemberID, '') AS MemberID,
        COALESCE(MemberName, '') AS MemberName
      FROM tbl_member WHERE K_MemberID = ?
    `).get(memberKey) as MemberRow | undefined
    if (!row || (!allowMissingId && !row.MemberID)) throw new Error('현재 사용자의 쿨메신저 정보를 확인할 수 없습니다.')
    return row
  } finally {
    db.close()
  }
}

export function readOutgoingRow(dbPath: string, messageKey: number): OutgoingRow & { receiverKeys: number[] } {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const row = db.prepare(`
      SELECT MessageKey, COALESCE(MemoID, 0) AS MemoID,
        COALESCE(ReceiverKey, '') AS ReceiverKey,
        COALESCE(AnswerBack, '') AS AnswerBack
      FROM tbl_send WHERE MessageKey = ?
    `).get(messageKey) as OutgoingRow | undefined
    if (!row) throw new Error('회수할 보낸 쪽지를 찾을 수 없습니다.')
    if (row.MemoID <= 0) throw new Error('서버 발송 번호가 없는 쪽지는 회수할 수 없습니다.')
    if (parseAnswerBack(row.AnswerBack).length > 0) throw new Error('받는 사람이 이미 수신한 쪽지는 회수할 수 없습니다.')
    return { ...row, receiverKeys: outgoingReceiverKeys(row.ReceiverKey) }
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

function parseAnswerBack(value: string): Array<{ memberKey: number; receivedAt: string }> {
  const parts = String(value || '').split('|').filter(Boolean)
  const count = Math.max(0, Number(parts[0]) || 0)
  const receipts: Array<{ memberKey: number; receivedAt: string }> = []
  for (let index = 0; index < count; index += 1) {
    const memberKey = Number(parts[1 + index * 2])
    const receivedAt = String(parts[2 + index * 2] || '').trim()
    if (Number.isInteger(memberKey) && memberKey > 0 && receivedAt) receipts.push({ memberKey, receivedAt })
  }
  return receipts
}

export function saveOutgoingReceipt(dbPath: string, receipt: IncomingReceipt): boolean {
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('busy_timeout = 5000')
    return db.transaction(() => {
      const row = db.prepare(`
        SELECT MessageKey, COALESCE(ReceiverKey, '') AS ReceiverKey,
          COALESCE(AnswerBack, '') AS AnswerBack
        FROM tbl_send WHERE MemoID = ? ORDER BY MessageKey DESC LIMIT 1
      `).get(receipt.memoId) as { MessageKey: number; ReceiverKey: string; AnswerBack: string } | undefined
      if (!row || !outgoingReceiverKeys(row.ReceiverKey).includes(receipt.memberKey)) return false
      const receipts = parseAnswerBack(row.AnswerBack)
      if (receipts.some((item) => item.memberKey === receipt.memberKey)) return false
      receipts.push({ memberKey: receipt.memberKey, receivedAt: receipt.receivedAt })
      const answerBack = `|${receipts.length}|${receipts.map((item) => `${item.memberKey}|${item.receivedAt}|`).join('')}`
      return db.prepare('UPDATE tbl_send SET AnswerBack = ? WHERE MessageKey = ?').run(answerBack, row.MessageKey).changes > 0
    })()
  } finally {
    db.close()
  }
}

export function setLocallyRead(dbPath: string, row: ReceiptRow): void {
  const shared = hasSharedInbox(dbPath)
  const db = shared ? openSharedInbox(dbPath, { view: true }) : new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('busy_timeout = 3000')
    if (shared) {
      db.transaction(() => {
        const current = db.prepare('SELECT NativeKey FROM temp.tbl_recv WHERE MessageKey = ? AND MemoID = ? AND SenderKey = ? AND IsUnRead = ?')
          .get(row.MessageKey, row.MemoID, row.SenderKey, row.IsUnRead) as {NativeKey: number | null} | undefined
        if (!current) return
        db.prepare('UPDATE main.tbl_recv SET IsUnRead = 0, PendingRead = ? WHERE MessageKey = ?').run(current.NativeKey === null ? 1 : null, row.MessageKey)
        if (current.NativeKey !== null) db.prepare('UPDATE gentoo.tbl_recv SET IsUnRead = 0 WHERE MessageKey = ? AND MemoID = ?').run(current.NativeKey, row.MemoID)
      }).immediate()
    } else {
      db.prepare(`
        UPDATE tbl_recv SET IsUnRead = 0
        WHERE MessageKey = ? AND MemoID = ? AND IsUnRead = ?
      `).run(row.MessageKey, row.MemoID, row.IsUnRead)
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
  attachment: { sessionId: string; filePath: string } = { sessionId: '', filePath: '' },
  scheduledDate = ''
): number {
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('busy_timeout = 5000')
    return db.transaction(() => {
      const row = db.prepare('SELECT COALESCE(MAX(MessageKey), 0) + 1 AS MessageKey FROM tbl_send').get() as { MessageKey: number }
      const messageKey = Number(row.MessageKey)
      const receiverKey = `|${recipients.length}|${recipients.map((recipient) => recipient.K_MemberID).join('|')}|`
      const receiverNames = recipients.map((recipient) => `${recipient.MemberName}${recipient.MemberID ? `(${recipient.MemberID})` : ''};`).join(' ')
      db.prepare(`
        INSERT INTO tbl_send (
          MessageKey, MessageBody, Title, Receiver, ReceiverKey, ReferenceList, CCList,
          MessageType, SendDate, FilePath, FileHost, AnswerBack, CoolFile2SessionID,
          ScheduledDate, MessageText, MemoID, IsChecked, IsMoved, LinkURL,
          MessageCategory, DeletedDate
        ) VALUES (?, ?, ?, ?, ?, ?, '|0|', 5, ?, ?, '', '', ?, ?, ?, 0, 0, NULL, '', 0, NULL)
      `).run(
        messageKey,
        `{COMP}${compressedBody}`,
        title,
        receiverNames,
        receiverKey,
        receiverKey,
        sendDate,
        attachment.filePath,
        attachment.sessionId,
        scheduledDate,
        `\r\n${body}`
      )
      return messageKey
    })()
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

export function setOutgoingMemoId(dbPath: string, messageKey: number, memoId: number): boolean {
  const db = new Database(dbPath, { fileMustExist: true })
  try {
    db.pragma('busy_timeout = 5000')
    const updated = db.prepare('UPDATE tbl_send SET MemoID = ? WHERE MessageKey = ? AND MemoID = 0').run(memoId, messageKey)
    if (updated.changes > 0) return true
    const row = db.prepare('SELECT COALESCE(MemoID, 0) AS MemoID FROM tbl_send WHERE MessageKey = ?').get(messageKey) as { MemoID: number } | undefined
    return Number(row?.MemoID || 0) === memoId
  } finally {
    db.close()
  }
}
