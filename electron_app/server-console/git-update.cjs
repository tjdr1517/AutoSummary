const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const exec = promisify(execFile)

// Fetch once and fast-forward to exactly the commit shown to the operator.
async function prepareUpdate(cwd) {
  async function git(...args) {
    try {
      const { stdout } = await exec('git', args, {
        cwd, windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' }
      })
      return stdout.trimEnd()
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Git for Windows를 설치한 뒤 관리 창을 다시 열어 주세요.')
      // Git stderr may contain a remote URL with credentials.
      throw new Error('Git ' + args[0] + ' 실패. 서버 PC의 저장소, 네트워크 및 origin 접근 권한을 확인하세요.')
    }
  }

  async function current() {
    if (await git('rev-parse', '--show-prefix') || await git('branch', '--show-current') !== 'main') {
      throw new Error('서버 PC에서 프로젝트를 main 브랜치로 복제한 폴더를 사용하세요.')
    }
    const changes = await git('status', '--porcelain', '-z', '--untracked-files=no')
    if (changes) {
      throw new Error('서버 PC에서 수정한 파일이 있습니다. git status로 확인하세요. 첫 항목: ' + changes.split('\0')[0].slice(3))
    }
    return git('rev-parse', 'HEAD')
  }

  const before = await current()
  await git('fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main')
  const target = await git('rev-parse', 'refs/remotes/origin/main')
  if (before === target) return null
  if (await git('merge-base', before, target) !== before) {
    throw new Error('서버 PC에 별도 커밋이 있어 main을 그대로 적용할 수 없습니다.')
  }
  const paths = (await git('diff', '--name-only', '--no-renames', '-z', before, target)).split('\0').filter(Boolean)
  const protectedPath = /^school_server\/(?:(?:data|backups|service|certificates|school-tls)(?:\/|$)|(?:local-)?server\.json$|.*\.(?:key|pfx|sqlite|pem)$)/i
  if (paths.some(path => protectedPath.test(path) && path !== 'school_server/release-signing-public.pem')) {
    throw new Error('운영 데이터, 설정 또는 인증서 경로에 변경이 있어 적용을 중단했습니다.')
  }
  // Check both file/directory replacement directions on case-insensitive Windows.
  const incoming = new Set(paths.map(path => path.toLowerCase()))
  function parents(path) {
    const result = []
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) result.push(path.slice(0, i))
    return result
  }
  const directories = new Set([...incoming].flatMap(parents))
  async function checkLocalFiles() {
    const files = await git('ls-files', '--others', '--exclude-standard', '-z')
    for (const file of files.split('\0')) {
      const path = file.toLowerCase().replace(/\/$/, '')
      if (incoming.has(path) || directories.has(path) || parents(path).some(dir => incoming.has(dir))) {
        throw new Error('업데이트 경로와 겹치는 서버 PC 파일이 있습니다. 별도로 보관한 뒤 다시 시도하세요. 파일: ' + file)
      }
    }
  }
  await checkLocalFiles()
  return {
    before, target, subject: await git('log', '-1', '--format=%s', target),
    async apply() {
      if (await current() !== before) throw new Error('확인 중 서버 PC의 커밋이 변경되었습니다. 다시 시도하세요.')
      await checkLocalFiles()
      await git('merge', '--ff-only', '--no-overwrite-ignore', target)
    }
  }
}

module.exports = { prepareUpdate }
