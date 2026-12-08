const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const requireFromSlate = createRequire(path.resolve('package.json'))
const pnp = requireFromSlate('pnpapi')
const requireFromRollup = createRequire(requireFromSlate.resolve('rollup'))
const fseventsEntry = requireFromRollup.resolve('fsevents')

function withTimeout(promise, label) {
  const timer = new AbortController()
  return Promise.race([
    promise,
    sleep(20000, null, { signal: timer.signal }).then(() => {
      throw new Error('Timed out waiting for ' + label)
    }),
  ]).finally(() => timer.abort())
}

async function fixtureDirectory(name, check) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'slate-' + name + '-'))
  try {
    await check(dir, path.join(dir, 'created.txt'))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function verifyNativeFsevents() {
  const fsevents = requireFromRollup('fsevents')
  await fixtureDirectory('fsevents', async (dir, file) => {
    let stop
    try {
      const created = new Promise(resolve => {
        stop = fsevents.watch(dir, (name, flags, id) => {
          const info = fsevents.getInfo(name, flags, id)
          if (path.basename(name) === path.basename(file) && info.event === 'created') {
            resolve(info)
          }
        })
      })
      await fs.writeFile(file, 'test\n')
      assert.equal((await withTimeout(created, 'fsevents create')).event, 'created')
      console.log('Rollup native fsevents observed create')
    } finally {
      if (stop) await stop()
    }
  })
}

async function verifyChokidar() {
  const requireFromMocha = createRequire(requireFromSlate.resolve('mocha'))
  const chokidar = requireFromMocha('chokidar')
  await fixtureDirectory('chokidar', async (dir, file) => {
    const watcher = chokidar.watch(dir, { ignoreInitial: true })
    try {
      await withTimeout(once(watcher, 'ready'), 'Chokidar ready')
      const created = once(watcher, 'add')
      await fs.writeFile(file, 'test\n')
      assert.equal(path.basename((await withTimeout(created, 'Chokidar add'))[0]), path.basename(file))
      console.log('Mocha Chokidar observed create')
    } finally {
      await watcher.close()
    }
  })
}

async function verifyParcel() {
  const requireFromJest = createRequire(requireFromSlate.resolve('jest'))
  const requireFromJestCore = createRequire(requireFromJest.resolve('@jest/core'))
  const requireFromHasteMap = createRequire(requireFromJestCore.resolve('jest-haste-map'))
  const watcher = requireFromHasteMap('@parcel/watcher')
  await fixtureDirectory('parcel', async (dir, file) => {
    let resolveCreated
    let rejectCreated
    const created = new Promise((resolve, reject) => {
      resolveCreated = resolve
      rejectCreated = reject
    })
    const subscription = await watcher.subscribe(dir, (err, events) => {
      if (err) {
        rejectCreated(err)
        return
      }
      if (events.some(event => event.type === 'create' && path.basename(event.path) === path.basename(file))) {
        resolveCreated()
      }
    }, { backend: 'fs-events' })
    try {
      await fs.writeFile(file, 'test\n')
      await withTimeout(created, 'Parcel create')
      console.log('Jest Parcel fs-events backend observed create')
    } finally {
      await subscription.unsubscribe()
    }
  })
}

async function resolveGypBin() {
  const gypDir = pnp.resolveToUnqualified('node-gyp', fseventsEntry)
  const gypManifest = path.join(gypDir, 'package.json')
  const gyp = JSON.parse(await fs.readFile(gypManifest, 'utf8'))
  const tarDir = pnp.resolveToUnqualified('tar', gypManifest)
  const tarManifest = JSON.parse(await fs.readFile(path.join(tarDir, 'package.json'), 'utf8'))
  assert.equal(gyp.version, '13.1.0')
  assert.equal(tarManifest.version, '8.1.4')
  const locator = pnp.findPackageLocator(gypManifest)
  assert.match(locator.reference, /^patch:/)
  console.log(createRequire(fseventsEntry).resolve('node-gyp/bin/node-gyp.js'))
}

async function main() {
  assert.equal(process.platform, 'darwin')
  assert.ok(process.versions.pnp)
  if (process.argv[2] === 'gyp-path') {
    await resolveGypBin()
    return
  }
  await verifyNativeFsevents()
  await verifyChokidar()
  await verifyParcel()
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
