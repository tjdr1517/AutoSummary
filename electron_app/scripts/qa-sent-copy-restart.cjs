// Run after an Electron dev build: node scripts/qa-sent-copy-restart.cjs
// Only temporary files. The production worker never opens a network connection.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { mkdtempSync, mkdirSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { Worker, setEnvironmentData } = require('node:worker_threads')
const { createHash, randomUUID } = require('node:crypto')
const { once } = require('node:events')

if (!process.versions.electron) {
  const result = spawnSync(require('electron'), [__filename], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE:'1' }, stdio:'inherit'
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} else {
  exercise().catch(error=>{console.error(error); process.exitCode=1})
}

async function exercise() {
  const Database = require('better-sqlite3')
  const dir = mkdtempSync(join(tmpdir(),'qa-copy-restart-'))
  const root = join(dir,'shared-inboxes')
  mkdirSync(root)
  setEnvironmentData('coolcalendar.sharedInboxRoot',root)
  const owner = 'd'.repeat(64)
  const file = join(dir,'first.udb'), other = join(dir,'new.udb')
  const history = join(root,owner+'.sent.sqlite')
  const queue = join(root,createHash('sha256').update(process.platform==='win32'?file.toLowerCase():file).digest('hex')+'.sqlite.delivery.sqlite')
  const start = () => new Worker(join(__dirname,'../out/main/messenger-db-worker.js'),{workerData:{owner,durable:true}})
  let worker = start(), locker
  let id=0
  async function query(operation,...args) {
    const response = once(worker,'message')
    worker.postMessage({ id:++id, operation,args })
    const [r]=await response
    assert.equal(r.id,id)
    if (r.error) throw new Error(r.error)
    return r.result
  }
  const reserve = token => query('reserveOutgoingMessage',file,[{K_MemberID:72,MemberName:'시험용',MemberID:'demo'}],
    '발신 저장 시험','재전송 금지','','2026/12/12 09:10:11',{filePath:'',sessionId:'',copyToken:token},'')
  const list = async path => (await query('sentCopies',{action:'list'},path)).items.map(r=>[r.memoId,r.read])
  try {
    await query('initializeMessengerMailbox',file)
    const first = randomUUID()
    const key = await reserve(first)
    await query('setOutgoingMemoId',file,key,101,first)
    locker = new Database(history)
    locker.exec('BEGIN IMMEDIATE')
    const next = randomUUID()
    const key2 = await reserve(next)
    await query('setOutgoingMemoId',file,key2,102,next)
    await query('saveOutgoingReceipt',file,[{memoId:102,memberKey:72,receivedAt:'2026/12/12 09:10:13'}])
    assert.deepEqual(await list(file),[[101,0]])
    await worker.terminate()
    locker.exec('ROLLBACK')
    locker.close()
    const journal = new Database(queue)
    try {
      assert.equal(journal.prepare("SELECT count(*) FROM jobs WHERE error='sent-copy'").pluck().get(),3)
      journal.prepare("UPDATE jobs SET due=0 WHERE error='sent-copy'").run()
    } finally { journal.close() }
    worker = start()
    await query('replayDelivery',file)
    await query('replayDelivery',file)
    await query('initializeMessengerMailbox',other)
    assert.deepEqual(await list(other),[[102,1],[101,0]])
    const native = new Database(other,{readonly:true})
    try { assert.equal(native.prepare('SELECT count(*) FROM tbl_send').pluck().get(),0) } finally { native.close() }
    console.log('PASS: worker killed with reservation, ACK and read pending, new UDB can access both records without restoring either')
    await worker.terminate()
    // Directories in place of both writable files force real open failures.
    for (const path of [history,queue]) {
      rmSync(path,{force:true})
      mkdirSync(path)
    }
    worker=start()
    await assert.rejects(reserve(randomUUID()),/보내지 않았습니다/)
    const check = new Database(file,{readonly:true})
    try {
      assert.equal(check.prepare('SELECT count(*) FROM tbl_send').pluck().get(),2)
      assert.equal(check.prepare('SELECT count(*) FROM tbl_send WHERE MemoID=0').pluck().get(),0)
    } finally { check.close() }
    console.log('PASS: unavailable copy and journal fail before network submission, no failed reservation remains')
  } finally {
    if (locker?.open) locker.close()
    await worker.terminate()
    rmSync(dir,{recursive:true,force:true})
  }
}
