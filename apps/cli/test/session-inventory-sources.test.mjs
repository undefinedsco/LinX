import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scanSessionSources } from '../src/lib/session-inventory-sources.ts'

const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444']
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'linx-inventory-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  async function put(path, text) {
    const target = join(home, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, text)
    await utimes(target, 1700000000, 1700000000)
    return target
  }
  return { home, put }
}

test('scans native metadata and archived sessions without exporting content or full paths', async t => {
  const { home, put } = await fixture(t)
  await put(`.codex/archived_sessions/rollout-${ids[0]}.jsonl`, JSON.stringify({ type: 'session_meta', payload: { id: ids[0], cwd: '/private/project', secret: 'secret' } }) + '\n' + 'private message'.repeat(100000))
  await put(`.claude/projects/encoded/${ids[1]}.jsonl`, 'never parse this message')
  await put('.claude/projects/encoded/sessions-index.json', JSON.stringify({ version: 1, entries: [{ sessionId: ids[1], modified: '2024-01-01T00:00:00Z', projectPath: '/private/claude-project', firstPrompt: 'secret', summary: 'secret' }] }))
  await put(`.pi/agent/sessions/project/timestamp_${ids[2]}.jsonl`, JSON.stringify({ type: 'session', id: ids[2], cwd: '/private/pi-project' }) + '\nsecret')
  const result = await scanSessionSources(home)
  assert.equal(result.entries.length, 3)
  assert.deepEqual(result.warnings, [])
  const codex = result.entries.find(row => row.harness === 'codex')
  assert.deepEqual(codex, { harness: 'codex', sessionId: ids[0], updatedAt: 1700000000000, archived: true, workspace: 'project' })
  assert.equal(result.entries.find(row => row.harness === 'claude').updatedAt, Date.parse('2024-01-01T00:00:00Z'))
  assert.equal(result.entries.find(row => row.harness === 'pi').workspace, 'pi-project')
  assert.doesNotMatch(JSON.stringify(result), /secret|private|firstPrompt|summary/)
})

test('native Codex catalogue wins, normalizes seconds and includes fileless sessions', async t => {
  const { home, put } = await fixture(t)
  await put(`.codex/sessions/2026/12/16/rollout-${ids[0]}.jsonl`, 'invalid ignored when catalogue exists')
  const db = new DatabaseSync(join(home, '.codex/state_5.sqlite'))
  db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, updated_at INTEGER, archived INTEGER)')
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(ids[0], '/local/workspace', 1700000100, 1)
  db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)').run(ids[3], '/local/other', 1700000200, 0)
  db.close()
  const result = await scanSessionSources(home)
  assert.equal(result.entries.length, 2)
  assert.equal(result.entries[0].updatedAt, 1700000100000)
  assert.equal(result.entries[0].archived, true)
  assert.deepEqual(result.warnings, [])
})

test('rejects symlinks and oversized indices while discovering independent sources', async t => {
  const { home, put } = await fixture(t)
  const other = await mkdtemp(join(tmpdir(), 'linx-outside-'))
  t.after(() => rm(other, { recursive: true, force: true }))
  await symlink(other, join(home, '.codex'))
  await put('.claude/projects/project/sessions-index.json', ' '.repeat(8 * 1024 * 1024 + 1))
  await put(`.claude/projects/project/${ids[0]}.jsonl`, 'ignored message')
  await symlink(other, join(home, '.claude/projects/linked'))
  await put(`.pi/agent/sessions/project/${ids[1]}.jsonl`, ' '.repeat(65537))
  const result = await scanSessionSources(home)
  assert.equal(result.entries.length, 1)
  assert.deepEqual(result.warnings, ['header_too_large', 'index_too_large', 'symlink_skipped'])
  assert.doesNotMatch(JSON.stringify(result), new RegExp(other))
})

test('missing sources are empty, malformed metadata cannot produce entries', async t => {
  const { home, put } = await fixture(t)
  assert.deepEqual(await scanSessionSources(home), { entries: [], warnings: [] })
  await put(`.codex/sessions/rollout-${ids[0]}.jsonl`, JSON.stringify({ type: 'session_meta', payload: { id: 12 } }))
  await put(`.pi/agent/sessions/project/${ids[0]}.jsonl`, '{partial')
  await put('.claude/projects/project/sessions-index.json', JSON.stringify({ entries: [null, { sessionId: '../escape', fileMtime: 1 }] }))
  const result = await scanSessionSources(home)
  assert.deepEqual(result.entries, [])
  assert.deepEqual(result.warnings, ['invalid_metadata'])
})


test('compressed Codex rollouts use filename metadata without decompression', async t => {
  const { home, put } = await fixture(t)
  await put(`.codex/archived_sessions/rollout-${ids[0]}.jsonl.zst`, 'not a compressed payload')
  const result = await scanSessionSources(home)
  assert.deepEqual(result, { entries: [{ harness: 'codex', sessionId: ids[0], updatedAt: 1700000000000, archived: true }], warnings: [] })
})

test('symlinked session files and SQLite WAL files are not followed', async t => {
  const { home, put } = await fixture(t)
  const outside = await put('outside', 'private data')
  await put('.codex/state_5.sqlite', '')
  await symlink(outside, join(home, '.codex/state_5.sqlite-wal'))
  await put('.claude/projects/project/.keep', '')
  await symlink(outside, join(home, `.claude/projects/project/${ids[0]}.jsonl`))
  const result = await scanSessionSources(home)
  assert.deepEqual(result.entries, [])
  assert.deepEqual(result.warnings, ['codex_catalogue_unavailable', 'symlink_skipped'])
})

test('Codex subagent marker exposes no role and keeps ordinary sessions unmarked', async t => {
  const { home, put } = await fixture(t)
  await put('.codex/.keep', '')
  const db = new DatabaseSync(join(home, '.codex/state_5.sqlite'))
  db.exec('CREATE TABLE threads (id TEXT, updated_at_ms INTEGER, agent_role TEXT)')
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?)')
  insert.run(ids[0], 1700000000000, 'private-role')
  insert.run(ids[1], 1700000000000, '  ')
  insert.run(ids[2], 1700000000000, null)
  db.close()
  await put(`.codex/archived_sessions/rollout-${ids[3]}.jsonl`, JSON.stringify({ type: 'session_meta', payload: { id: ids[3], agent_role: 'another-private-role' } }))
  const result = await scanSessionSources(home)
  assert.deepEqual(result.entries.map(row => row.subagent), [true, undefined, undefined, true])
  assert.equal(result.entries[3].archived, true)
  assert.doesNotMatch(JSON.stringify(result), /private-role|agent_role/)
})

test('Claude subagent identities include parent UUID and coexist with main sessions', async t => {
  const { home, put } = await fixture(t)
  const agent = 'agent-a1234567890abcdef'
  for (const id of [ids[0], ids[1]]) {
    await put(`.claude/projects/project/${id}.jsonl`, 'not parsed')
    await put(`.claude/projects/project/${id}/subagents/${agent}.jsonl`, 'not parsed')
    await put(`.claude/projects/project/${id}/subagents/${agent}.meta.json`, 'not parsed')
  }
  await put(`.claude/projects/project/${ids[2]}/unrelated/${agent}.jsonl`, 'not parsed')
  await put(`.claude/projects/project/${ids[2]}/subagents/invalid.jsonl`, 'not parsed')
  const result = await scanSessionSources(home)
  assert.equal(result.entries.length, 4)
  assert.deepEqual(result.entries.filter(row => row.subagent).map(row => row.sessionId), [ids[0] + ':' + agent, ids[1] + ':' + agent])
  assert.equal(result.entries.filter(row => row.subagent === undefined).length, 2)
  assert.deepEqual(result.warnings, [])
})

test('Claude index sidechains retain only a boolean marker', async t => {
  const { home, put } = await fixture(t)
  await put('.claude/projects/project/sessions-index.json', JSON.stringify({ entries: [{ sessionId: ids[0], fileMtime: 1700000000000, isSidechain: true, summary: 'private title' }] }))
  const result = await scanSessionSources(home)
  assert.equal(result.entries[0].subagent, true)
  assert.doesNotMatch(JSON.stringify(result), /private title|isSidechain/)
})
