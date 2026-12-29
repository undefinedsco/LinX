import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('./rc-provider-read.mjs', import.meta.url))
const tls = { status: 1, stderr: 'Unable to connect to the server: net/http: TLS handshake timeout\n', stdout: '{partial' }

function run(responses, kind = 'deployment', existing, original = false) {
  const dir = mkdtempSync(join(tmpdir(), 'rc-provider-read-test-'))
  try {
    const fake = join(dir, 'kubectl')
    writeFileSync(join(dir, 'responses.json'), JSON.stringify(responses))
    writeFileSync(fake, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const dir = __dirname, calls = path.join(dir, 'calls.json');
const list = fs.existsSync(calls) ? JSON.parse(fs.readFileSync(calls)) : [];
list.push(process.argv.slice(2)); fs.writeFileSync(calls, JSON.stringify(list));
const response = JSON.parse(fs.readFileSync(path.join(dir, 'responses.json')))[list.length - 1];
if (!response) process.exit(99);
process.stdout.write(response.stdout || ''); process.stderr.write(response.stderr || '');
process.exitCode = response.status;
if (response.hang) setTimeout(() => {}, 20_000);
`)
    chmodSync(fake, 0o700)
    const output = join(dir, 'observation.json')
    if (existing !== undefined) writeFileSync(output, existing)
    const command = original ? 'bash' : process.execPath
    const args = original ? ['-euo', 'pipefail', '-c', 'kubectl -n "$NAMESPACE" get deployment xpod-rc -o json > "$OUTPUT"'] : [script, kind, output]
    const result = spawnSync(command, args, {
      encoding: 'utf8', timeout: 45_000,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, NAMESPACE: 'synthetic-rc', OUTPUT: output },
    })
    assert.ifError(result.error)
    return {
      ...result,
      calls: existsSync(join(dir, 'calls.json')) ? JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8')) : [],
      output: existsSync(output) ? readFileSync(output, 'utf8') : undefined,
      mode: existsSync(output) ? statSync(output).mode & 0o777 : undefined,
      scratch: readdirSync(dir).filter((name) => name.startsWith('.rc-provider-read-')),
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('original workflow read fails on the first synthetic TLS timeout', () => {
  const result = run([tls, { status: 0, stdout: '{}' }], 'deployment', undefined, true)
  assert.equal(result.status, 1)
  assert.equal(result.calls.length, 1)
  assert.equal(result.output, '{partial')
})

test('only TLS handshake failures retry; only successful JSON is published', () => {
  const result = run([tls, tls, { status: 0, stdout: '{"metadata":{"generation":7}}\n' }])
  assert.equal(result.status, 0)
  assert.equal(result.calls.length, 3)
  assert.ok(result.calls.every((args) => JSON.stringify(args) === JSON.stringify([
    '--request-timeout=10s', '-n', 'synthetic-rc', 'get', 'deployment', 'xpod-rc', '-o', 'json',
  ])))
  assert.equal(result.output, '{"metadata":{"generation":7}}\n')
  assert.equal(result.mode, 0o600)
  assert.deepEqual(result.scratch, [])
})

test('three TLS failures fail without publishing partial JSON', () => {
  const result = run([tls, tls, tls, { status: 0, stdout: '{}' }])
  assert.equal(result.status, 1)
  assert.equal(result.calls.length, 3)
  assert.equal(result.output, undefined)
  assert.match(result.stderr, /after 3 attempts/)
})

test('non-TLS errors and mixed authentication errors fail immediately', () => {
  for (const stderr of ['Forbidden (403)', 'Unauthorized (401)', 'connection refused', `${tls.stderr}Forbidden`, 'context deadline exceeded']) {
    const result = run([{ status: 1, stderr, stdout: '{partial' }, { status: 0, stdout: '{}' }])
    assert.equal(result.status, 1)
    assert.equal(result.calls.length, 1)
    assert.equal(result.output, undefined)
    assert.match(result.stderr, /non-retryable/)
  }
})

test('malformed successful JSON fails immediately and preserves previous output without consuming it', () => {
  const result = run([{ status: 0, stdout: '{partial' }, { status: 0, stdout: '{}' }], 'deployment', '{"old":true}')
  assert.equal(result.status, 1)
  assert.equal(result.calls.length, 1)
  assert.equal(result.output, '{"old":true}')
  assert.match(result.stderr, /invalid JSON/)
})

test('pods reads use the fixed selector; runtime identity validation remains downstream', () => {
  const result = run([{ status: 0, stdout: '{"items":[]}' }], 'pods')
  assert.equal(result.status, 0)
  assert.deepEqual(result.calls[0], ['--request-timeout=10s', '-n', 'synthetic-rc', 'get', 'pods', '-l', 'app=xpod-rc', '-o', 'json'])
  assert.equal(result.output, '{"items":[]}')
})

test('write commands are rejected before kubectl executes', () => {
  for (const kind of ['apply', 'patch', 'delete', 'scale', 'exec', 'rollout', 'constructor', '__proto__']) {
    const result = run([], kind)
    assert.equal(result.status, 1)
    assert.equal(result.calls.length, 0)
    assert.equal(result.output, undefined)
  }
})

test('a hung process is killed within the per-read budget and is not retried', () => {
  const started = Date.now()
  const result = run([{ status: 0, hang: true, stdout: '{}' }, { status: 0, stdout: '{}' }])
  assert.equal(result.status, 1)
  assert.equal(result.calls.length, 1)
  assert.equal(result.output, undefined)
  assert.match(result.stderr, /process failed or timed out/)
  assert.ok(Date.now() - started < 16_000)
})

test('both observations use the helper and keep strict runtime checks', () => {
  const workflow = readFileSync(new URL('../.github/workflows/candidate.yml', import.meta.url), 'utf8')
  assert.equal((workflow.match(/node scripts\/rc-provider-read\.mjs deployment/g) ?? []).length, 2)
  assert.equal((workflow.match(/node scripts\/rc-provider-read\.mjs pods/g) ?? []).length, 2)
  assert.equal((workflow.match(/node scripts\/rc-provider-runtime\.mjs observe/g) ?? []).length, 2)
  assert.equal((workflow.match(/node scripts\/rc-provider-runtime\.mjs compare/g) ?? []).length, 1)
  assert.match(workflow, /node --test [^\n]*scripts\/rc-provider-read\.test\.mjs/)
})
