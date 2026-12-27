// Run with electron scripts/verify-client-versions.cjs. All data stays in the temporary profile.
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const assert = require('node:assert/strict')

async function verify() {
  const root = mkdtempSync(join(tmpdir(), 'school-version-console-'))
  const config = join(root, 'server.json')
  app.setPath('userData', root)
  process.argv.push('--no-start', '--config=' + config)
  writeFileSync(config, JSON.stringify({ host:'127.0.0.1', port:17454, loopbackHttp:true, database:'school.sqlite' }))
  const { openStore } = await import('../../school_server/server.mjs')
  const db = openStore(join(root, 'school.sqlite'))
  try {
    db.exec("CREATE TABLE app_releases(version TEXT,published TEXT); INSERT INTO app_releases VALUES ('1.3.17','2026-12-16'),('1.3.18',NULL)")
    const people = [
      ['강민지','교육연구부','1.3.17'], ['김도현','교무기획부','1.3.16'], ['김은지','교무기획부','1.3.17','1.3.15'],
      ['박수현','행정실'], ['이수민','교육연구부','1.3.17'], ['장서윤','학생생활부','1.3.17'], ['정지호','정보부','1.3.17']
    ]
    const person = db.prepare("INSERT INTO users VALUES(?,?,?,?,'teacher',1,0,'fixture')")
    const client = db.prepare('INSERT INTO client_versions VALUES(?,?,?,0,?)')
    people.forEach(([name,dept,...versions], i) => {
      const id = randomUUID()
      person.run(id,'staff0' + (i+1),name,dept)
      versions.forEach((version,k) => client.run(id,randomUUID(),version,Date.now() - (i + k * 50) * 60000))
    })
    require('../server-console/main.cjs')
    const pause = () => new Promise(r => setTimeout(r,100))
    async function wait(check) {
      for (let i=0;i<120;i++) {
        const result = await check()
        if (result) return result
        await pause()
      }
      throw Error('Timed out: ' + check)
    }
    const win = await wait(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/server-console/index.html')))
    win.setIgnoreMouseEvents(true)
    const run = script => win.webContents.executeJavaScript(script)
    await wait(() => run('!!document.getElementById("version-tabs") && !document.querySelector("#refresh").disabled'))
    await run('document.querySelector(\'nav a[href="#versions"]\').click()')
    await wait(() => run('!!document.querySelector("#version-rows tr")'))
    assert.equal(await run("document.querySelectorAll('#version-rows tr').length"),8)
    assert.match(await run("document.querySelector('#version-reference').textContent"),/1\.3\.17/)
    for (const width of [1150,880]) {
      win.setContentSize(width,width===880?640:800)
      await pause()
      await pause()
      assert.ok(await run("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth"))
      if (process.env.VERSION_SHOTS) writeFileSync(process.env.VERSION_SHOTS+'-'+width+'.png',(await win.webContents.capturePage()).toPNG())
    }
    await run("document.querySelector('[data-filter=outdated]').click()")
    assert.equal(await run("document.querySelector('#version-count').textContent"),'2명')
    await run("const q=document.querySelector('#version-search');q.value='김은지'; q.dispatchEvent(new Event('input'))")
    assert.equal(await run("document.querySelector('#version-count').textContent"),'1명')
    await run("q.value='';q.dispatchEvent(new Event('input'));document.querySelector('[data-filter=all]').click();const s=document.querySelector('#version-select');s.value='1.3.17';s.dispatchEvent(new Event('change'))")
    assert.equal(await run("document.querySelector('#version-count').textContent"),'5명')
    db.prepare("UPDATE client_versions SET version='1.3.17' WHERE version='1.3.16'").run()
    await run("document.querySelector('#version-reload').click()")
    await wait(() => run("document.querySelector('#version-count').textContent==='6명'"))
    for (let i=0; i<110; i++) person.run(randomUUID(), 'other'+i, '테스트 교직원 '+i, '교무부')
    await run("s.value='';s.dispatchEvent(new Event('change'));document.querySelector('#version-reload').click()")
    await wait(() => run("document.querySelector('#version-count').textContent==='117명'"))
    await run("document.querySelector('#workspace').scrollTop=1350")
    await pause()
    const head = await run(`(() => {
      const pane = document.querySelector('main').getBoundingClientRect()
      const cell = document.querySelector('.version-table th').getBoundingClientRect()
      return { offset:cell.top - pane.top, visible:document.elementFromPoint(cell.x+5,cell.y+5)?.tagName }
    })()`)
    assert.ok(head.offset >= 0 && head.offset < 2 && head.visible==='TH',JSON.stringify(head))
    console.log('PASS: read-only server console, multiple profiles, status, search, version filter, refresh and compact layout')
  } finally { db.close() }
}
verify().then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)})
