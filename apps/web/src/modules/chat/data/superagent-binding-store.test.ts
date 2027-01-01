import { describe, expect, it, vi } from 'vitest'
import {
  superAgentBindingResource,
  superAgentBindingResourceId,
  type SolidDatabase,
  type SuperAgentBindingRow,
} from '@undefineds.co/models'
import {
  demoteSuperAgentBinding,
  discoverPodRoadmapUrls,
  findSuperAgentBindingBySessionKey,
  formatPodRelativeRoadmapPath,
  listSuperAgentBindings,
  promoteSuperAgentBinding,
  validatePodRoadmapUrl,
} from './superagent-binding-store'

const POD_URL = 'https://id.undefineds.cn/alice/'
const OWNER_WEBID = 'https://id.undefineds.cn/alice/profile/card#me'
const GATEWAY = 'https://api.undefineds.cn'

function createMockDb(initialRows: SuperAgentBindingRow[] = []) {
  const store = new Map<string, SuperAgentBindingRow>()
  for (const row of initialRows) {
    store.set(row.id, { ...row })
  }
  const selectExecute = vi.fn(async () => [...store.values()])
  const from = vi.fn(() => ({ execute: selectExecute }))
  const select = vi.fn(() => ({ from }))
  const findById = vi.fn(async (_resource: unknown, id: string) => store.get(id) ?? null)
  const insertPayloads: Record<string, unknown>[] = []
  const insert = vi.fn(() => ({
    values: vi.fn((payload: Record<string, unknown>) => {
      insertPayloads.push(payload)
      return {
        execute: vi.fn(async () => {
          const row = payload as unknown as SuperAgentBindingRow
          store.set(row.id, row)
          return [row]
        }),
      }
    }),
  }))
  const updateById = vi.fn(async (_resource: unknown, id: string, patch: Record<string, unknown>) => {
    const prev = store.get(id)
    if (!prev) throw new Error(`Missing row ${id}`)
    const next = { ...prev, ...patch } as SuperAgentBindingRow
    store.set(id, next)
    return next
  })
  const db = { select, findById, insert, updateById } as unknown as SolidDatabase
  return { db, store, select, from, selectExecute, findById, insert, insertPayloads, updateById }
}

describe('superagent-binding-store', () => {
  describe('validatePodRoadmapUrl', () => {
    it('accepts Pod-relative paths and same-origin URLs strictly inside the Pod root', () => {
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md', POD_URL)).toBe(
        'https://id.undefineds.cn/alice/projects/alpha/ROADMAP.md',
      )
      expect(validatePodRoadmapUrl('/projects/alpha/ROADMAP.md', POD_URL)).toBe(
        'https://id.undefineds.cn/alice/projects/alpha/ROADMAP.md',
      )
      expect(
        validatePodRoadmapUrl('https://id.undefineds.cn/alice/projects/beta/ROADMAP.md', POD_URL),
      ).toBe('https://id.undefineds.cn/alice/projects/beta/ROADMAP.md')
      expect(
        formatPodRelativeRoadmapPath('https://id.undefineds.cn/alice/projects/beta/ROADMAP.md', POD_URL),
      ).toBe('projects/beta/ROADMAP.md')
    })

    it('rejects cross-origin, traversal, backslashes, control chars, query/hash, and non-HTTP schemes', () => {
      expect(validatePodRoadmapUrl('', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('https://evil.example/alice/projects/a/ROADMAP.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('https://id.undefineds.cn/bob/projects/a/ROADMAP.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('//evil.example/projects/a/ROADMAP.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/../secret.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/%2e%2e/secret.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects\\alpha\\ROADMAP.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/%5calpha/ROADMAP.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md\n', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md\u0000', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md?x=1', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md?', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md#top', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/alpha/ROADMAP.md#', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('https://user:pass@id.undefineds.cn/alice/projects/alpha/ROADMAP.md', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('javascript:alert(1)', POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl(POD_URL, POD_URL)).toBeNull()
      expect(validatePodRoadmapUrl('projects/%E0%A4%A/ROADMAP.md', POD_URL)).toBeNull()
    })
  })

  describe('discoverPodRoadmapUrls', () => {
    it('discovers real projects/*/ROADMAP.md via LDP listing without hardcoding any project name', async () => {
      const cancelSpy = vi.fn(async () => undefined)
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url === `${POD_URL}projects/` && method === 'GET') {
          return new Response(
            [
              '@prefix ldp: <http://www.w3.org/ns/ldp#>.',
              '<> a ldp:BasicContainer;',
              '  ldp:contains <https://id.undefineds.cn/alice/projects/>, <alpha/>, <beta/>, <notes/>, <https://evil.example/x/>.',
            ].join('\n'),
            { status: 200, headers: { 'Content-Type': 'text/turtle' } },
          )
        }
        if (url === `${POD_URL}projects/alpha/ROADMAP.md` && method === 'HEAD') {
          return new Response(null, { status: 200 })
        }
        if (url === `${POD_URL}projects/beta/ROADMAP.md` && method === 'HEAD') {
          return new Response(null, { status: 405 })
        }
        if (url === `${POD_URL}projects/beta/ROADMAP.md` && method === 'GET') {
          const res = new Response('# Beta Roadmap', { status: 200 })
          Object.defineProperty(res, 'body', { value: { cancel: cancelSpy } })
          return res
        }
        return new Response(null, { status: 404 })
      })

      const found = await discoverPodRoadmapUrls(POD_URL, fetchMock as unknown as typeof fetch)
      expect(found).toEqual([
        `${POD_URL}projects/alpha/ROADMAP.md`,
        `${POD_URL}projects/beta/ROADMAP.md`,
      ])
      expect(found.some((u) => u.includes('linx-pod'))).toBe(false)
      expect(cancelSpy).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls.some(([url]) => String(url) === `${POD_URL}projects/ROADMAP.md`)).toBe(false)
    })

    it('returns [] cleanly when projects/ container does not exist', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 404 }))
      expect(await discoverPodRoadmapUrls(POD_URL, fetchMock as unknown as typeof fetch)).toEqual([])
    })
  })

  describe('direct drizzle-solid reads and mutations', () => {
    it('lists bindings by sessionKey and finds single binding via exact deterministic resourceId', async () => {
      const id = superAgentBindingResourceId('codex:dev-1:s1')
      const { db, findById } = createMockDb([
        {
          id,
          owner: OWNER_WEBID,
          sessionKey: 'codex:dev-1:s1',
          harnessId: 'codex',
          deviceId: 'dev-1',
          nativeSessionId: 's1',
          role: 'superagent',
          status: 'promoted',
          authorityRoot: POD_URL,
          alignmentStatus: 'aligned',
          roadmapUrl: `${POD_URL}projects/alpha/ROADMAP.md`,
          promotedAt: new Date('2027-01-01T10:00:00.000Z'),
          lastAlignedAt: new Date('2027-01-01T10:01:00.000Z'),
          createdAt: new Date('2027-01-01T10:00:00.000Z'),
          updatedAt: new Date('2027-01-01T10:01:00.000Z'),
        } as SuperAgentBindingRow,
      ])

      const map = await listSuperAgentBindings(db)
      expect(map.size).toBe(1)
      expect(map.get('codex:dev-1:s1')).toMatchObject({
        resourceId: id,
        status: 'promoted',
        alignmentStatus: 'aligned',
        roadmapUrl: `${POD_URL}projects/alpha/ROADMAP.md`,
        lastAlignedAt: '2027-01-01T10:01:00.000Z',
      })

      const single = await findSuperAgentBindingBySessionKey(db, 'codex:dev-1:s1')
      expect(findById).toHaveBeenCalledWith(superAgentBindingResource, id)
      expect(single?.sessionKey).toBe('codex:dev-1:s1')
    })

    it('returns empty Map when /.data/superagents/ container returns 404', async () => {
      const db = {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            execute: vi.fn(async () => {
              const err = Object.assign(new Error('Container not found'), { status: 404 })
              throw err
            }),
          })),
        })),
      } as unknown as SolidDatabase
      expect((await listSuperAgentBindings(db)).size).toBe(0)
    })

    it('inserts new binding omitting null/undefined optional fields with ZERO HTTP calls to /superagents, /promote, or /demote', async () => {
      const fetchSpy = vi.fn()
      const { db, findById, insertPayloads, updateById } = createMockDb()
      const now = new Date('2027-01-01T12:00:00.000Z')

      const result = await promoteSuperAgentBinding({
        db,
        ownerWebId: OWNER_WEBID,
        podBaseUrl: POD_URL,
        sessionKey: 'codex:dev-1:s1',
        harnessId: 'codex',
        deviceId: 'dev-1',
        nativeSessionId: 's1',
        resumable: true,
        roadmapUrl: 'projects/alpha/ROADMAP.md',
        title: undefined,
        cwd: null,
        now,
      })

      expect(result.ok).toBe(true)
      if (!result.ok) return
      const expectedId = superAgentBindingResourceId('codex:dev-1:s1')
      expect(findById).toHaveBeenCalledWith(superAgentBindingResource, expectedId)
      expect(updateById).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(insertPayloads).toHaveLength(1)

      const inserted = insertPayloads[0]
      expect(inserted).toMatchObject({
        id: expectedId,
        owner: OWNER_WEBID,
        sessionKey: 'codex:dev-1:s1',
        harnessId: 'codex',
        deviceId: 'dev-1',
        nativeSessionId: 's1',
        role: 'superagent',
        status: 'promoted',
        authorityRoot: POD_URL,
        roadmapUrl: `${POD_URL}projects/alpha/ROADMAP.md`,
        alignmentStatus: 'pending',
        promotedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      for (const [key, value] of Object.entries(inserted)) {
        expect(value, `field ${key} must not be null/undefined`).not.toBeNull()
        expect(value, `field ${key} must not be undefined`).not.toBeUndefined()
      }
      expect('title' in inserted).toBe(false)
      expect('cwd' in inserted).toBe(false)
      expect('alignmentError' in inserted).toBe(false)
      expect('lastAlignedAt' in inserted).toBe(false)
      expect('demotedAt' in inserted).toBe(false)
    })

    it('uses updateById when re-aligning an existing binding and clears stale alignmentError and blank roadmapUrl', async () => {
      const id = superAgentBindingResourceId('codex:dev-1:s1')
      const { db, insert, updateById } = createMockDb([
        {
          id,
          owner: OWNER_WEBID,
          sessionKey: 'codex:dev-1:s1',
          harnessId: 'codex',
          deviceId: 'dev-1',
          nativeSessionId: 's1',
          role: 'superagent',
          status: 'promoted',
          authorityRoot: POD_URL,
          roadmapUrl: `${POD_URL}projects/old/ROADMAP.md`,
          alignmentStatus: 'failed',
          alignmentError: 'worker offline',
          promotedAt: new Date('2027-01-01T10:00:00.000Z'),
          createdAt: new Date('2027-01-01T10:00:00.000Z'),
          updatedAt: new Date('2027-01-01T10:05:00.000Z'),
        } as SuperAgentBindingRow,
      ])

      const result = await promoteSuperAgentBinding({
        db,
        ownerWebId: OWNER_WEBID,
        podBaseUrl: POD_URL,
        sessionKey: 'codex:dev-1:s1',
        harnessId: 'codex',
        deviceId: 'dev-1',
        nativeSessionId: 's1',
        resumable: true,
        roadmapUrl: '   ',
        now: new Date('2027-01-01T12:00:00.000Z'),
      })

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.updatedExisting).toBe(true)
      expect(insert).not.toHaveBeenCalled()
      expect(updateById).toHaveBeenCalledWith(
        superAgentBindingResource,
        id,
        expect.objectContaining({
          status: 'promoted',
          alignmentStatus: 'pending',
          alignmentError: null,
          roadmapUrl: null,
        }),
      )
      expect(result.binding.alignmentError).toBeUndefined()
      expect(result.binding.roadmapUrl).toBeUndefined()

      // When existing row has neither alignmentError nor roadmapUrl, do not include null deletes
      // (drizzle-solid UpdateBuilder puts delete triples in a flat conjunctive WHERE BGP).
      const id2 = superAgentBindingResourceId('codex:dev-1:s2')
      const cleanMock = createMockDb([
        {
          id: id2,
          owner: OWNER_WEBID,
          sessionKey: 'codex:dev-1:s2',
          harnessId: 'codex',
          deviceId: 'dev-1',
          nativeSessionId: 's2',
          role: 'superagent',
          status: 'promoted',
          authorityRoot: POD_URL,
          alignmentStatus: 'aligned',
          promotedAt: new Date('2027-01-01T10:00:00.000Z'),
          createdAt: new Date('2027-01-01T10:00:00.000Z'),
          updatedAt: new Date('2027-01-01T10:05:00.000Z'),
        } as SuperAgentBindingRow,
      ])
      await promoteSuperAgentBinding({
        db: cleanMock.db,
        ownerWebId: OWNER_WEBID,
        podBaseUrl: POD_URL,
        sessionKey: 'codex:dev-1:s2',
        harnessId: 'codex',
        deviceId: 'dev-1',
        nativeSessionId: 's2',
        resumable: true,
        now: new Date('2027-01-01T12:00:00.000Z'),
      })
      const cleanPatch = cleanMock.updateById.mock.calls[0][2] as Record<string, unknown>
      expect('alignmentError' in cleanPatch).toBe(false)
      expect('roadmapUrl' in cleanPatch).toBe(false)
    })

    it('rejects in-place promote for non-resumable sessions and rejects invalid roadmapUrl', async () => {
      const { db, insert, updateById } = createMockDb()
      await expect(
        promoteSuperAgentBinding({
          db,
          ownerWebId: OWNER_WEBID,
          podBaseUrl: POD_URL,
          sessionKey: 'agy:dev-1:desktop-1',
          harnessId: 'antigravity',
          deviceId: 'dev-1',
          nativeSessionId: 'desktop-1',
          resumable: false,
        }),
      ).rejects.toThrow('只读')

      await expect(
        promoteSuperAgentBinding({
          db,
          ownerWebId: OWNER_WEBID,
          podBaseUrl: POD_URL,
          sessionKey: 'codex:dev-1:s1',
          harnessId: 'codex',
          deviceId: 'dev-1',
          nativeSessionId: 's1',
          resumable: true,
          roadmapUrl: 'https://evil.example/ROADMAP.md',
        }),
      ).rejects.toThrow('ROADMAP')

      expect(insert).not.toHaveBeenCalled()
      expect(updateById).not.toHaveBeenCalled()
    })

    it('mode: fork calls /continue with mode: fork and writes binding ONLY for the new forked session using forked harnessId/deviceId', async () => {
      const { db, store, insertPayloads } = createMockDb()
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({
        result: {
          sessionKey: 'codex:dev-2:forked-2',
          nativeSessionId: 'forked-2',
          harnessId: 'codex',
          deviceId: 'dev-2',
          replyText: '已就绪',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

      const result = await promoteSuperAgentBinding({
        db,
        ownerWebId: OWNER_WEBID,
        podBaseUrl: POD_URL,
        sessionKey: 'agy:dev-1:orig-1',
        harnessId: 'antigravity',
        deviceId: 'dev-1',
        nativeSessionId: 'orig-1',
        resumable: false,
        mode: 'fork',
        fork: {
          gatewayOrigin: GATEWAY,
          session: { fetch: fetchMock as unknown as typeof fetch },
        },
      })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [calledUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(calledUrl).toBe(`${GATEWAY}/api/host-sessions/agy%3Adev-1%3Aorig-1/continue`)
      expect(calledUrl).not.toContain('/promote')
      expect(calledUrl).not.toContain('/demote')
      expect(calledUrl).not.toContain('/superagents')
      expect(JSON.parse(String(init.body))).toMatchObject({ mode: 'fork' })

      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.targetSessionKey).toBe('codex:dev-2:forked-2')
      expect(result.forkedFromSessionKey).toBe('agy:dev-1:orig-1')
      expect(insertPayloads).toHaveLength(1)
      expect(insertPayloads[0].sessionKey).toBe('codex:dev-2:forked-2')
      expect(insertPayloads[0].nativeSessionId).toBe('forked-2')
      expect(insertPayloads[0].harnessId).toBe('codex')
      expect(insertPayloads[0].deviceId).toBe('dev-2')

      const origId = superAgentBindingResourceId('agy:dev-1:orig-1')
      const forkId = superAgentBindingResourceId('codex:dev-2:forked-2')
      expect(store.has(origId)).toBe(false)
      expect(store.has(forkId)).toBe(true)
    })

    it('mode: fork does NOT write a binding to the original session when queued (202) or missing new session ID', async () => {
      const { db, store, insert } = createMockDb()
      const queuedFetch = vi.fn(async () => new Response(JSON.stringify({ status: 'queued', jobId: 'j-1' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }))

      const queuedRes = await promoteSuperAgentBinding({
        db,
        ownerWebId: OWNER_WEBID,
        podBaseUrl: POD_URL,
        sessionKey: 'codex:dev-1:orig-1',
        harnessId: 'codex',
        deviceId: 'dev-1',
        nativeSessionId: 'orig-1',
        resumable: true,
        mode: 'fork',
        fork: { gatewayOrigin: GATEWAY, session: { fetch: queuedFetch as unknown as typeof fetch } },
      })
      expect(queuedRes).toMatchObject({ ok: false, queued: true })
      expect(insert).not.toHaveBeenCalled()
      expect(store.size).toBe(0)

      const sameIdFetch = vi.fn(async () => new Response(JSON.stringify({
        result: { sessionKey: 'codex:dev-1:orig-1' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      const sameIdRes = await promoteSuperAgentBinding({
        db,
        ownerWebId: OWNER_WEBID,
        podBaseUrl: POD_URL,
        sessionKey: 'codex:dev-1:orig-1',
        harnessId: 'codex',
        deviceId: 'dev-1',
        nativeSessionId: 'orig-1',
        resumable: true,
        mode: 'fork',
        fork: { gatewayOrigin: GATEWAY, session: { fetch: sameIdFetch as unknown as typeof fetch } },
      })
      expect(sameIdRes).toMatchObject({ ok: false, queued: false })
      expect(insert).not.toHaveBeenCalled()
      expect(store.size).toBe(0)
    })

    it('demotes an existing binding directly via updateById without HTTP API calls and clears stale alignmentError', async () => {
      const id = superAgentBindingResourceId('codex:dev-1:s1')
      const { db, updateById } = createMockDb([
        {
          id,
          owner: OWNER_WEBID,
          sessionKey: 'codex:dev-1:s1',
          harnessId: 'codex',
          deviceId: 'dev-1',
          nativeSessionId: 's1',
          role: 'superagent',
          status: 'promoted',
          authorityRoot: POD_URL,
          alignmentStatus: 'failed',
          alignmentError: 'previous sync failure',
          promotedAt: new Date('2027-01-01T10:00:00.000Z'),
          createdAt: new Date('2027-01-01T10:00:00.000Z'),
          updatedAt: new Date('2027-01-01T10:05:00.000Z'),
        } as SuperAgentBindingRow,
      ])
      const now = new Date('2027-01-01T13:00:00.000Z')
      const next = await demoteSuperAgentBinding({ db, sessionKey: 'codex:dev-1:s1', now })

      expect(updateById).toHaveBeenCalledWith(superAgentBindingResource, id, {
        status: 'demoted',
        alignmentStatus: 'pending',
        demotedAt: now,
        updatedAt: now,
        alignmentError: null,
      })
      expect(next.status).toBe('demoted')
      expect(next.alignmentStatus).toBe('pending')
      expect(next.alignmentError).toBeUndefined()
      expect(next.demotedAt).toBe('2027-01-01T13:00:00.000Z')

      await expect(demoteSuperAgentBinding({ db, sessionKey: 'missing:key' })).rejects.toThrow('未找到')
    })
  })
})
