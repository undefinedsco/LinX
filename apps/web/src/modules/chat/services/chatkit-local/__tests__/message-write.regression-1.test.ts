import { describe, expect, it, vi } from 'vitest'
import { subscribeUserMessagePersisted } from '../../../data/message-sync-events'
import { LocalChatKitStore } from '../store'

// Regression: ISSUE-CHAT-P0-WRITE — a successful Pod insert was followed by a hanging exact read.
// Found by /qa on 2026-08-04.
// Report: .gstack/qa-reports/qa-report-linx-local-2026-08-04.md
describe('ChatKit message write path', () => {
  it('does not re-read a message after its deterministic resource id was inserted', async () => {
    const findById = vi.fn(() => new Promise(() => {}))
    const execute = vi.fn().mockResolvedValue(undefined)
    const values = vi.fn(() => ({ execute }))
    const authFetch = vi.fn().mockResolvedValue(new Response(null, { status: 205 }))
    const store = new LocalChatKitStore(
      {
        findById,
        insert: () => ({ values }),
        getDialect: () => ({ getPodUrl: () => 'https://pod.example/alice/' }),
        resolveRowIri: (_resource: unknown, row: { id: string }) => new URL(`.data/${row.id}`, 'https://pod.example/alice/').toString(),
      } as any,
      'https://id.example/alice#me',
      authFetch as any,
      {
        id: 'chat/test/index.ttl#thread-1',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'test' },
      },
    )

    await expect(store.addThreadItem('chat/test/index.ttl#thread-1', {
      id: 'user-1',
      thread_id: 'chat/test/index.ttl#thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: 'hello' }],
      attachments: [],
      parent_item_id: 'branch-root:user-0',
      branch_id: 'branch-1',
      supersedes: 'user-0',
      created_at: 1,
    }, {})).resolves.toBeUndefined()

    expect(execute).toHaveBeenCalledOnce()
    expect(JSON.parse(values.mock.calls[0]?.[0]?.richContent)).toMatchObject({
      parent_item_id: 'branch-root:user-0',
      branch_id: 'branch-1',
      supersedes: 'user-0',
    })
    expect(findById).not.toHaveBeenCalled()
    const updateCall = authFetch.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(updateCall).toBeDefined()
    expect(updateCall?.[1]).toMatchObject({
      method: 'PATCH',
      headers: { 'Content-Type': 'application/sparql-update' },
    })
    expect(String(updateCall?.[1]?.body)).toContain('hello')
  })

  it('fast-paths ensureMessageDocument with a single HEAD on the daily message file when it already exists', async () => {
    const execute = vi.fn().mockResolvedValue(undefined)
    const values = vi.fn(() => ({ execute }))
    const authFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') return new Response(null, { status: 200 })
      return new Response(null, { status: 205 })
    })
    const store = new LocalChatKitStore(
      {
        findById: vi.fn().mockResolvedValue(null),
        insert: () => ({ values }),
        getDialect: () => ({ getPodUrl: () => 'https://pod.example/alice/' }),
        resolveRowIri: (_resource: unknown, row: { id: string }) => new URL(`.data/${row.id}`, 'https://pod.example/alice/').toString(),
      } as any,
      'https://id.example/alice#me',
      authFetch as any,
      {
        id: 'chat/test/index.ttl#thread-1',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: 'test' },
      },
    )

    await store.addThreadItem('chat/test/index.ttl#thread-1', {
      id: 'user-fast',
      thread_id: 'chat/test/index.ttl#thread-1',
      type: 'user_message',
      content: [{ type: 'input_text', text: '你好' }],
      attachments: [],
      created_at: 1,
    }, {})

    const headCalls = authFetch.mock.calls.filter(([, init]) => init?.method === 'HEAD')
    expect(headCalls).toHaveLength(1)
    expect(String(headCalls[0]?.[0])).toMatch(/messages\.ttl$/)
  })

  it('caches counterpart maker lookup across assistant message writes in the same chat', async () => {
    const execute = vi.fn().mockResolvedValue(undefined)
    const values = vi.fn(() => ({ execute }))
    const findById = vi.fn().mockResolvedValue({
      id: 'chat/__secretary__/index.ttl#this',
      participants: ['https://pod.example/alice/.data/contacts/sec.ttl#this'],
    })
    const findByIri = vi.fn().mockResolvedValue({
      about: 'https://pod.example/alice/agents/__secretary__/',
    })
    const authFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    const store = new LocalChatKitStore(
      {
        findById,
        findByIri,
        insert: () => ({ values }),
        getDialect: () => ({ getPodUrl: () => 'https://pod.example/alice/' }),
        resolveRowIri: (_resource: unknown, row: { id: string }) => new URL(`.data/${row.id}`, 'https://pod.example/alice/').toString(),
      } as any,
      'https://id.example/alice#me',
      authFetch as any,
      {
        id: 'chat/__secretary__/index.ttl#thread-1',
        status: { type: 'active' },
        created_at: 1,
        updated_at: 1,
        metadata: { chat_id: '__secretary__' },
      },
    )

    for (const id of ['assistant-1', 'assistant-2']) {
      await store.addThreadItem('chat/__secretary__/index.ttl#thread-1', {
        id,
        thread_id: 'chat/__secretary__/index.ttl#thread-1',
        type: 'assistant_message',
        content: [{ type: 'output_text', text: '', annotations: [] }],
        status: 'in_progress',
        created_at: 1,
      } as any, {})
    }

    expect(findById).toHaveBeenCalledTimes(1)
    expect(findByIri).toHaveBeenCalledTimes(1)
  })

  it('notifies user message sync listeners after persisting a user_message and skips assistant_message', async () => {
    const execute = vi.fn().mockResolvedValue(undefined)
    const values = vi.fn(() => ({ execute }))
    const authFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    const onPersisted = vi.fn()
    const unsubscribe = subscribeUserMessagePersisted(onPersisted)
    try {
      const store = new LocalChatKitStore(
        {
          findById: vi.fn().mockResolvedValue(null),
          insert: () => ({ values }),
          getDialect: () => ({ getPodUrl: () => 'https://pod.example/alice/' }),
          resolveRowIri: (_resource: unknown, row: { id: string }) => new URL(`.data/${row.id}`, 'https://pod.example/alice/').toString(),
        } as any,
        'https://id.example/alice#me',
        authFetch as any,
        {
          id: 'chat/test/index.ttl#thread-1',
          status: { type: 'active' },
          created_at: 1,
          updated_at: 1,
          metadata: { chat_id: 'test' },
        },
      )

      await store.addThreadItem('chat/test/index.ttl#thread-1', {
        id: 'user-cite-1',
        thread_id: 'chat/test/index.ttl#thread-1',
        type: 'user_message',
        content: [{ type: 'input_text', text: '这条为什么不自己做？' }],
        attachments: [],
        citation: {
          sourceUri: 'https://pod.example/alice/notes/meeting-notes.md',
          locator: { quote: '维护成本太高，先不自己做。' },
        },
        created_at: 1,
      } as any, {})

      expect(onPersisted).toHaveBeenCalledTimes(1)

      await store.addThreadItem('chat/test/index.ttl#thread-1', {
        id: 'assistant-reply-1',
        thread_id: 'chat/test/index.ttl#thread-1',
        type: 'assistant_message',
        content: [{ type: 'output_text', text: '因为维护成本太高。', annotations: [] }],
        status: 'completed',
        created_at: 2,
      } as any, {})

      expect(onPersisted).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })
})
