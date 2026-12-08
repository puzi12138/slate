const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { once } = require('node:events')
const { createRequire } = require('node:module')
const chokidar = require('chokidar')
const fromChokidar = createRequire(require.resolve('chokidar'))
const fsevents = fromChokidar('fsevents')
assert.equal(typeof fsevents.watch, 'function')
assert.ok(!/^"tar@|^"node-gyp@/m.test(fs.readFileSync('yarn.lock', 'utf8')))
async function verify() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slate-watch-'))
  const file = path.join(dir, 'hello.txt')
  const watcher = chokidar.watch(dir, { useFsEvents: true, ignoreInitial: true })
  const timeout = setTimeout(() => { console.error('Timed out waiting for native event'); process.exit(1) }, 30000)
  try {
    await once(watcher, 'ready')
    assert.equal(watcher.options.useFsEvents, true)
    const added = once(watcher, 'add')
    fs.writeFileSync(file, 'hello')
    const [name] = await added
    assert.equal(path.basename(name), 'hello.txt')
    console.log('macOS chokidar observed the created file using fsevents')
  } finally {
    clearTimeout(timeout)
    await watcher.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
