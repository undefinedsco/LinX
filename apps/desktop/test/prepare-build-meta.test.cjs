const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const desktopRoot = path.resolve(__dirname, '..')
const repoRoot = path.resolve(desktopRoot, '../..')
const rootPackageJson = require(path.join(repoRoot, 'package.json'))
const declaredXpodVersion = rootPackageJson.dependencies?.['@undefineds.co/xpod']

test('prepare-build-meta records the declared xpod dependency version by default', (t) => {
  const meta = runInWorkspaceCopy(t, {})
  assert.equal(meta.version, '1.2.3')
  assert.equal(meta.xpodVersion, declaredXpodVersion)
})

test('prepare-build-meta can record a local packaged xpod resource version for explicit experiments', (t) => {
  const meta = runInWorkspaceCopy(t, { LINX_DESKTOP_USE_XPOD_RESOURCE_VERSION: '1' })
  assert.equal(meta.version, '1.2.3')
  assert.equal(meta.xpodVersion, '9.8.7')
})

// The script resolves every path from its own location. Run a copy, because test files run
// in parallel and others read the real src/generated/build-meta.json.
function runInWorkspaceCopy(t, env) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'linx-build-meta-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const desktop = path.join(root, 'apps/desktop')
  const scriptPath = path.join(desktop, 'scripts/prepare-build-meta.mjs')
  const resourcePackagePath = path.join(desktop, 'build/xpod-resource/package.json')
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true })
  fs.mkdirSync(path.dirname(resourcePackagePath), { recursive: true })
  fs.copyFileSync(path.join(repoRoot, 'package.json'), path.join(root, 'package.json'))
  fs.copyFileSync(path.join(desktopRoot, 'package.json'), path.join(desktop, 'package.json'))
  fs.copyFileSync(path.join(desktopRoot, 'scripts/prepare-build-meta.mjs'), scriptPath)
  fs.writeFileSync(resourcePackagePath, JSON.stringify({ name: '@undefineds.co/xpod', version: '9.8.7' }))

  const result = spawnSync(process.execPath, [scriptPath], {
    cwd: desktop,
    env: {
      ...process.env,
      LINX_APP_VERSION: '1.2.3',
      ...env,
    },
    encoding: 'utf8',
  })

  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(fs.readFileSync(path.join(desktop, 'src/generated/build-meta.json'), 'utf8'))
}
