import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'

export interface LocalSessionEntry {
  harness: 'codex' | 'claude' | 'pi'
  sessionId: string
  updatedAt: number
  archived: boolean
  workspace?: string
  subagent?: boolean
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const CLAUDE_SUBAGENT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:agent-[0-9a-f]{1,64}$/i
const FILE_UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i
const MAX_ENTRIES = 100_000
const MAX_INDEX = 8 * 1024 * 1024
const MAX_HEADER = 64 * 1024

/** Local discovery only. No message projection, network access or source mutation. */
export async function scanSessionSources(home: string): Promise<{ entries: LocalSessionEntry[], warnings: string[] }> {
  const root = await realpath(resolve(home))
  const entries = new Map<string, LocalSessionEntry>()
  const warnings = new Set<string>()
  let visited = 0
  const warn = (kind: string) => { warnings.add(kind) }
  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
  const workspace = (value: unknown) => typeof value === 'string' && value && !/[\x00-\x1f]/.test(value)
    ? basename(value.replace(/\\/g, '/')) || undefined : undefined
  const timestamp = (value: unknown) => {
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
    return Number.isFinite(n) && n >= 0 ? n : undefined
  }
  function add(harness: LocalSessionEntry['harness'], id: unknown, updatedAt: unknown, archived: boolean, cwd?: unknown, subagent = false) {
    if (typeof id !== 'string' || !(UUID.test(id) || (harness === 'claude' && subagent && CLAUDE_SUBAGENT.test(id))) || timestamp(updatedAt) === undefined) return
    const key = `${harness}:${id.toLowerCase()}`
    if (entries.has(key)) return
    if (entries.size >= MAX_ENTRIES) { warn('entry_limit'); return }
    const label = workspace(cwd)
    entries.set(key, { harness, sessionId: id.toLowerCase(), updatedAt: timestamp(updatedAt)!, archived,
      ...(label ? { workspace: label } : {}), ...(subagent ? { subagent: true } : {}) })
  }
  async function safe(path: string) {
    const parts = relative(root, path).split(sep)
    if (parts.includes('..')) { warn('unsafe_path'); return false }
    let current = root
    for (const part of parts) {
      current = join(current, part)
      try {
        if ((await lstat(current)).isSymbolicLink()) { warn('symlink_skipped'); return false }
      } catch (error) { if (!missing(error)) warn('source_unreadable'); return false }
    }
    try {
      if (await realpath(path) !== path) { warn('symlink_skipped'); return false }
      return true
    } catch (error) { if (!missing(error)) warn('source_unreadable'); return false }
  }
  async function modified(path: string) {
    try { return (await lstat(path)).mtimeMs } catch { warn('source_unreadable'); return undefined }
  }
  async function read(path: string, header = false): Promise<string | undefined> {
    if (!await safe(path)) return
    let handle
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = await handle.stat()
      if (!info.isFile()) { warn('non_regular_file'); return }
      const limit = header ? MAX_HEADER : MAX_INDEX
      if (!header && info.size > limit) { warn('index_too_large'); return }
      const chunks: Buffer[] = []
      let size = 0
      while (size < limit) {
        const buffer = Buffer.alloc(Math.min(1024, limit - size))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, size)
        if (!bytesRead) break
        const piece = buffer.subarray(0, bytesRead)
        const newline = header ? piece.indexOf(10) : -1
        if (newline >= 0) return Buffer.concat([...chunks, piece.subarray(0, newline)]).toString('utf8')
        chunks.push(piece)
        size += bytesRead
      }
      if (header && info.size > limit) { warn('header_too_large'); return }
      return Buffer.concat(chunks).toString('utf8')
    } catch { warn('source_unreadable') } finally { await handle?.close() }
  }
  async function files(directory: string, depth: number): Promise<string[]> {
    if (!await safe(directory)) return []
    const found: string[] = []
    try {
      for await (const entry of await opendir(directory)) {
        if (++visited > MAX_ENTRIES) { warn('entry_limit'); break }
        const path = join(directory, entry.name)
        if (entry.isSymbolicLink()) warn('symlink_skipped')
        else if (entry.isDirectory() && depth > 0) found.push(...await files(path, depth - 1))
        else if (entry.isFile()) found.push(path)
      }
    } catch { warn('source_unreadable') }
    return found.sort()
  }
  const parse = (text: string | undefined): any => {
    if (text === undefined) return
    try { return JSON.parse(text) } catch { warn('invalid_metadata'); return }
  }
  const codex = join(root, '.codex')
  const database = join(codex, 'state_5.sqlite')
  if (await safe(database)) {
    let db
    try {
      // Read only the native catalogue, including records no longer in rollout files.
      // SQLite may use adjacent WAL files, so reject symlinks there too.
      for (const suffix of ['-wal', '-shm']) {
        try { if ((await lstat(database + suffix)).isSymbolicLink()) throw Error('symlink') }
        catch (error) { if (!missing(error)) throw error }
      }
      if (!(await lstat(database)).isFile()) throw Error('not_file')
      const { DatabaseSync } = await import('node:sqlite')
      db = new DatabaseSync(database, { readOnly: true })
      const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name))
      const fields = ['id', 'cwd', 'updated_at_ms', 'updated_at', 'archived'].filter(field => columns.has(field))
      if (!fields.includes('id')) throw Error('schema')
      if (columns.has('agent_role')) fields.push("CASE WHEN agent_role IS NOT NULL AND trim(agent_role) <> '' THEN 1 ELSE 0 END AS is_subagent")
      for (const row of db.prepare(`SELECT ${fields.join(',')} FROM threads LIMIT ${MAX_ENTRIES + 1}`).iterate()) {
        add('codex', row.id, row.updated_at_ms ?? (typeof row.updated_at === 'number' ? row.updated_at * 1000 : row.updated_at), Boolean(row.archived), row.cwd, row.is_subagent === 1)
      }
    } catch { warn('codex_catalogue_unavailable') } finally { db?.close() }
  }
  for (const [directory, archived] of [['archived_sessions', true], ['sessions', false]] as const) {
    for (const file of await files(join(codex, directory), 5)) {
      const id = basename(file).match(FILE_UUID)?.[0]
      if (!id || entries.has(`codex:${id.toLowerCase()}`)) continue
      // Compressed rollouts retain their native UUID in the filename. Inventory
      // them without decompressing a potentially very large conversation.
      if (file.endsWith('.jsonl.zst')) { add('codex', id, await modified(file), archived); continue }
      if (!file.endsWith('.jsonl')) continue
      const metadata = parse(await read(file, true))
      if (metadata?.type !== 'session_meta' || typeof metadata.payload?.id !== 'string' || metadata.payload.id.toLowerCase() !== id.toLowerCase()) continue
      add('codex', id, await modified(file), archived, metadata.payload.cwd, typeof metadata.payload.agent_role === 'string' && metadata.payload.agent_role.trim().length > 0)
    }
  }
  const claudeRoot = join(root, '.claude', 'projects')
  const claudeFiles = await files(claudeRoot, 3)
  for (const file of claudeFiles.filter(path => relative(claudeRoot, path).split(sep).length === 2 && basename(path) === 'sessions-index.json')) {
    const index = parse(await read(file))
    if (!Array.isArray(index?.entries)) continue
    for (const row of index.entries) {
      if (row && typeof row === 'object') add('claude', row.sessionId, timestamp(row.modified) ?? row.fileMtime, false, row.projectPath, row.isSidechain === true)
    }
  }
  for (const file of claudeFiles.filter(path => path.endsWith('.jsonl'))) {
    const parts = relative(claudeRoot, file).split(sep)
    const id = basename(file, '.jsonl')
    if (!await safe(file)) continue
    if (parts.length === 2 && UUID.test(id)) add('claude', id, await modified(file), false)
    // Claude's short agent ID is scoped to a parent session. Preserve both to
    // avoid merging different agents without reading their message records.
    if (parts.length === 4 && parts[2] === 'subagents' && UUID.test(parts[1]) && /^agent-[0-9a-f]{1,64}$/i.test(id)) {
      add('claude', `${parts[1]}:${id}`, await modified(file), false, undefined, true)
    }
  }
  for (const file of await files(join(root, '.pi', 'agent', 'sessions'), 1)) {
    if (!file.endsWith('.jsonl')) continue
    const header = parse(await read(file, true))
    if (header?.type === 'session') add('pi', header.id, await modified(file), false, header.cwd)
  }
  return { entries: [...entries.values()].sort((a, b) => `${a.harness}:${a.sessionId}`.localeCompare(`${b.harness}:${b.sessionId}`)), warnings: [...warnings].sort() }
}
