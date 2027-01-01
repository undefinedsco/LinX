import { describe, expect, it, vi } from 'vitest'
import { ODRL } from '@undefineds.co/models'
import {
  DRAFT_PENDING_NOTICE,
  executePodFileTool,
  isPodFileTool,
  isWikiPage,
  podFileToolTarget,
  type PodFileToolContext,
} from '../pod-file-tools'

const POD = 'https://alice.example/'
const FILE = `${POD}docs/plan.md`

function context(overrides: Partial<PodFileToolContext> = {}) {
  const files = {
    stageAiDraft: vi.fn(async (_db: unknown, input: { delegated?: boolean }) => ({ state: input.delegated ? 'kept' : 'draft' })),
    writeAiCellChange: vi.fn(async () => ({})),
    stageAiColumnChange: vi.fn(async () => ({})),
    readRawTextResource: vi.fn(async (_db: unknown, uri: string) => ({ uri, mimeType: 'text/plain', etag: 'e', content: 'old' })),
    saveRawTextResource: vi.fn(async () => ({})),
    createRawTextResource: vi.fn(async () => ({})),
  }
  const ctx: PodFileToolContext = {
    db: {}, actorWebId: 'https://alice.example/profile#me', podRootUri: POD,
    grants: [], createdByLinx: new Set(), files, ...overrides,
  }
  return { ctx, files }
}

const grant = (action = ODRL.term('modify')) => ({ id: 'g1', target: `${POD}docs/`, action, riskCeiling: null })

describe('LinX file tools', () => {
  it('stages an edit to the person\'s file as an unconfirmed draft and says so', async () => {
    const { ctx, files } = context()
    const out = await executePodFileTool('files_edit', { uri: FILE, content: 'new' }, ctx)
    expect(out).toBe(DRAFT_PENDING_NOTICE)
    expect(out).toContain('已作为未确认草稿，等用户保留')
    expect(files.stageAiDraft).toHaveBeenCalledWith({}, expect.objectContaining({ targetResourceUri: FILE, draftContent: 'new', delegated: false }))
    expect(files.saveRawTextResource).not.toHaveBeenCalled()
  })

  it('keeps the edit at once when a grant covers the file', async () => {
    const { ctx, files } = context({ grants: [grant()] })
    const out = await executePodFileTool('files_edit', { uri: FILE, content: 'new' }, ctx)
    expect(files.stageAiDraft).toHaveBeenCalledWith({}, expect.objectContaining({ delegated: true }))
    expect(out).toContain('授权')
    expect(out).not.toContain('草稿')
  })

  it('keeps a wiki page at once, without asking, and leaves everything else to the person', async () => {
    const { ctx, files } = context()
    const out = await executePodFileTool('files_edit', { uri: 'wiki/老王.md', content: 'new' }, ctx)
    expect(files.stageAiDraft).toHaveBeenCalledWith({}, expect.objectContaining({ delegated: true }))
    expect(out).toContain('wiki 已更新')

    expect(isWikiPage(`${POD}projects/linx/wiki/发布.md`, POD)).toBe(true)
    for (const path of ['docs/wiki/a.md', 'wiki/data.ttl', 'wiki/..%2Fdocs/plan.md', 'projects/a/b/wiki/c.md']) {
      expect(isWikiPage(`${POD}${path}`, POD)).toBe(false)
    }
    expect(isWikiPage('https://bob.example/wiki/a.md', POD)).toBe(false)
    expect(isWikiPage(`${POD}wiki/a.md`, null)).toBe(false)
    await executePodFileTool('files_edit', { uri: 'wiki/../docs/plan.md', content: 'new' }, ctx)
    expect(files.stageAiDraft).toHaveBeenLastCalledWith({}, expect.objectContaining({ targetResourceUri: FILE, delegated: false }))
  })

  it('ignores revoked grants and grants elsewhere', async () => {
    const { ctx, files } = context({ grants: [{ ...grant(), revokedAt: '2026-01-01' }, { ...grant(), id: 'g2', target: `${POD}other/` }] })
    await executePodFileTool('files_edit', { uri: FILE, content: 'new' }, ctx)
    expect(files.stageAiDraft).toHaveBeenCalledWith({}, expect.objectContaining({ delegated: false }))
  })

  it('writes files LinX created in this chat directly', async () => {
    const { ctx, files } = context()
    await executePodFileTool('files_create', { uri: FILE, content: 'a' }, ctx)
    expect(files.createRawTextResource).toHaveBeenCalled()
    const out = await executePodFileTool('files_edit', { uri: FILE, content: 'b' }, ctx)
    expect(files.stageAiDraft).not.toHaveBeenCalled()
    expect(files.saveRawTextResource).toHaveBeenCalledWith({}, expect.objectContaining({ uri: FILE }), 'b')
    expect(out).toContain('直接生效')
  })

  it('writes cells and new rows directly with an undo marker', async () => {
    const { ctx, files } = context()
    const out = await executePodFileTool('files_set_cell', { document: FILE, subject: 's', predicate: 'p', values: ['1'], row_added: true }, ctx)
    expect(files.writeAiCellChange).toHaveBeenCalledWith({}, expect.objectContaining({ documentUri: FILE, nextValues: ['1'], rowAdded: true }))
    expect(out).toContain('撤销')
  })

  it('adds a column unconfirmed, or at once under a grant', async () => {
    const plain = context()
    expect(await executePodFileTool('files_add_column', { document: FILE, predicate: 'p', label: '备注' }, plain.ctx)).toContain('未确认')
    expect(plain.files.stageAiColumnChange).toHaveBeenCalledWith({}, expect.objectContaining({ delegated: false }))
    const granted = context({ grants: [grant()] })
    expect(await executePodFileTool('files_add_column', { document: FILE, predicate: 'p', label: '备注' }, granted.ctx)).toContain('授权')
  })

  it('reports failures to the model instead of throwing, and exposes the target', async () => {
    const { ctx, files } = context()
    files.stageAiDraft.mockRejectedValueOnce(new Error('这个文件刚刚被改过'))
    expect(await executePodFileTool('files_edit', { uri: FILE, content: 'x' }, ctx)).toContain('没有写成')
    expect(isPodFileTool('files_edit')).toBe(true)
    expect(isPodFileTool('read_file')).toBe(false)
    expect(podFileToolTarget('files_set_cell', { document: FILE })).toBe(FILE)
    expect(podFileToolTarget('read_file', { uri: FILE })).toBeNull()
  })

  it('lists and reads files inside the mounted Pod root and blocks escaping paths', async () => {
    const authFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === `${POD}notes/`) {
        return new Response(
          '@prefix ldp: <http://www.w3.org/ns/ldp#>.\n<> a ldp:BasicContainer;\n  ldp:contains <todo.md>, <archive/>.',
          { status: 200, headers: { 'Content-Type': 'text/turtle' } },
        )
      }
      if (url === `${POD}notes/todo.md`) {
        return new Response('# 待办\n- 修复历史记录', {
          status: 200,
          headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
        })
      }
      if (url === `${POD}notes/photo.png`) {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      }
      return new Response('', { status: 404 })
    })
    const { ctx } = context({ authFetch: authFetch as unknown as typeof fetch })

    const listed = await executePodFileTool('pod_list_files', { path: 'notes' }, ctx)
    expect(listed).toContain('/notes/todo.md')
    expect(listed).toContain('/notes/archive/ (目录)')

    const content = await executePodFileTool('pod_read_file', { path: 'notes/todo.md' }, ctx)
    expect(content).toContain('# 待办')
    expect(content).toContain('修复历史记录')

    const binary = await executePodFileTool('pod_read_file', { path: 'notes/photo.png' }, ctx)
    expect(binary).toContain('二进制文件')

    const escaped = await executePodFileTool('pod_read_file', { path: 'https://evil.example/secret.txt' }, ctx)
    expect(escaped).toContain('超出')
    expect(authFetch).not.toHaveBeenCalledWith('https://evil.example/secret.txt', expect.anything())
  })

  it('uses Xpod AFS /-/agent-directory/list, /search, HTTP Range reads, and conditional writes', async () => {
    const seenHeaders: Record<string, Record<string, string>> = {}
    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      seenHeaders[`${init?.method ?? 'GET'} ${url.pathname}`] = (init?.headers ?? {}) as Record<string, string>

      if (url.pathname === '/-/agent-directory/list') {
        expect(url.searchParams.get('root')).toBe(POD)
        return new Response(JSON.stringify({
          root: POD,
          entries: [
            { path: 'notes/', url: `${POD}notes/`, type: 'container' },
            { path: 'notes/todo.md', url: `${POD}notes/todo.md`, type: 'file', size: 128, contentType: 'text/markdown', version: '"v1"' },
            { path: 'notes/sub/deep.md', url: `${POD}notes/sub/deep.md`, type: 'file', size: 64, contentType: 'text/markdown', version: '"v2"' },
          ],
          truncated: false,
          complete: true,
          scanned: 3,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }

      if (url.pathname === '/-/agent-directory/search') {
        expect(url.searchParams.get('root')).toBe(POD)
        expect(url.searchParams.get('q')).toBe('AFS')
        expect(url.searchParams.get('mode')).toBe('literal')
        return new Response(JSON.stringify({
          root: POD,
          query: 'AFS',
          mode: 'literal',
          ignoreCase: false,
          matches: [
            { path: 'notes/todo.md', url: `${POD}notes/todo.md`, line: 3, column: 5, text: '接入 AFS 远程磁盘' },
          ],
          truncated: false,
          complete: true,
          scannedFiles: 2,
          skippedUnsupported: 0,
          hasUnscannedScope: false,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }

      if (url.pathname === '/notes/todo.md' && (init?.method ?? 'GET') === 'GET') {
        const range = (init?.headers as Record<string, string>)?.Range
        if (range === 'bytes=0-2047') {
          return new Response('# 待办\n接入 AFS', {
            status: 206,
            headers: {
              'Content-Type': 'text/markdown; charset=utf-8',
              'Content-Range': 'bytes 0-18/40',
              ETag: '"v1"',
            },
          })
        }
        return new Response('', {
          status: 416,
          headers: { 'Content-Range': 'bytes */40' },
        })
      }

      if (url.pathname === '/notes/new.md' && init?.method === 'PUT') {
        return new Response('', { status: 201, headers: { ETag: '"v-new"' } })
      }

      if (url.pathname === '/notes/conflict.md' && init?.method === 'PUT') {
        return new Response('', { status: 412 })
      }

      return new Response('', { status: 404 })
    })

    const { ctx } = context({ authFetch: authFetch as unknown as typeof fetch })

    // Direct listing filters out deeper descendants unless recursive: true
    const direct = await executePodFileTool('pod_list_files', { path: 'notes' }, ctx)
    expect(direct).toContain('AFS')
    expect(direct).toContain('/notes/todo.md (128 B, text/markdown)')
    expect(direct).not.toContain('deep.md')

    const recursive = await executePodFileTool('pod_list_files', { path: 'notes', recursive: true }, ctx)
    expect(recursive).toContain('/notes/sub/deep.md (64 B, text/markdown)')

    // Server-side literal search
    const searched = await executePodFileTool('pod_search_files', { query: 'AFS', path: 'notes' }, ctx)
    expect(searched).toContain('/notes/todo.md:3:5 | 接入 AFS 远程磁盘')

    // HTTP Range read returns ETag & next offset prompt
    const slice = await executePodFileTool('pod_read_file', { path: 'notes/todo.md', max_chars: 200 }, ctx)
    expect(seenHeaders['GET /notes/todo.md']?.Range).toBe('bytes=0-2047')
    expect(slice).toContain('ETag "v1"')
    expect(slice).toContain('offset=19')

    // 416 at/past EOF returns clean empty slice instead of error
    const eof = await executePodFileTool('pod_read_file', { path: 'notes/todo.md', offset: 40, max_chars: 200 }, ctx)
    expect(eof).toContain('offset=40')
    expect(eof).not.toContain('失败')

    // Conditional create & 412 conflict check on PodAfsClient
    const { PodAfsClient, PodAfsConflictError } = await import('../pod-afs-client')
    const afs = new PodAfsClient(POD, authFetch as unknown as typeof fetch)
    const created = await afs.createConditional('notes/new.md', 'hello', 'text/markdown')
    expect(created.version).toBe('"v-new"')
    expect(seenHeaders['PUT /notes/new.md']?.['If-None-Match']).toBe('*')
    await expect(afs.writeConditional('notes/conflict.md', 'next', '"stale"', 'text/markdown'))
      .rejects.toBeInstanceOf(PodAfsConflictError)
    expect(seenHeaders['PUT /notes/conflict.md']?.['If-Match']).toBe('"stale"')
  })
})
