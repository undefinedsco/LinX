#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'

// Only these two read-only observations may retry. Runtime identity checks do not.
const resources = {
  deployment: ['get', 'deployment', 'xpod-rc', '-o', 'json'],
  pods: ['get', 'pods', '-l', 'app=xpod-rc', '-o', 'json'],
}
const tlsTimeout = /^Unable to connect to the server: net\/http: TLS handshake timeout\s*$/

try {
  const [kind, output, ...extra] = process.argv.slice(2)
  const namespace = process.env.NAMESPACE
  if (!Object.hasOwn(resources, kind) || !output || extra.length
    || !namespace || !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(namespace) || namespace.length > 63) {
    throw new Error('usage: NAMESPACE=<namespace> rc-provider-read deployment|pods OUTPUT')
  }
  const deadline = Date.now() + 38_000
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('observation read exceeded its time budget')
    const result = spawnSync('kubectl', ['--request-timeout=10s', '-n', namespace, ...resources[kind]], {
      encoding: 'utf8', timeout: Math.min(12_000, remaining), killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
    })
    if (result.error || result.signal) throw new Error('kubectl observation process failed or timed out')
    if (result.status !== 0) {
      if (!tlsTimeout.test(result.stderr.trim())) throw new Error('kubectl observation failed with a non-retryable error')
      if (attempt === 3) throw new Error('kubectl TLS handshake timeout after 3 attempts')
      console.error(`xpod RC observation: TLS handshake timeout; retrying ${kind} read (${attempt + 1}/3)`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(1000, Math.max(0, deadline - Date.now())))
      continue
    }
    // Never publish a partial/failed response, or retry a malformed successful response.
    try { JSON.parse(result.stdout) } catch { throw new Error('kubectl observation returned invalid JSON') }
    const scratch = mkdtempSync(join(dirname(output), '.rc-provider-read-'))
    try {
      const staged = join(scratch, 'observation.json')
      writeFileSync(staged, result.stdout, { mode: 0o600 })
      renameSync(staged, output)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    break
  }
} catch (error) {
  console.error(`xpod RC observation read: ${error.message}`)
  process.exitCode = 1
}
