import { describe, expect, it, vi } from 'vitest'
import { LinxConversationAgent } from './agent'
import type { LocalConversationApi } from '../../../services/chatkit-local/fetch-handler'

const uri = (id: string) => `https://alice.example/${id}`

describe('host history identity and active runs', () => {
  it('uses the acknowledged item ID, never matching messages by text', async () => {
    const backend = {
      resolveItemUri: uri,
      async *run() {
        yield { type: 'thread.item.added', item: { id: 'saved-user', thread_id: 'thread', type: 'user_message', content: [{ type: 'input_text', text: 'same text' }], created_at: 1 } }
      },
    } as unknown as LocalConversationApi
    const agent = new LinxConversationAgent({ localThreadId: 'thread', threadUri: uri('thread'), backend })
    expect(agent.resolveHistoryMessageId('temporary')).toBe('temporary')
    for await (const _event of agent.stream({ threadId: uri('thread'), messages: [{ id: 'temporary', role: 'user', content: 'same text' }] })) { /* drain */ }
    expect(agent.resolveHistoryMessageId('temporary')).toBe(uri('saved-user'))
    expect(agent.resolveHistoryMessageId('different-temporary')).toBe('different-temporary')
  })

  it('waits for an already active host run before starting the authoritative read', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const running = new Promise<void>((resolve) => { started = resolve })
    const load = vi.fn(async () => ({ threadUri: uri('thread'), items: [] }))
    const backend = { resolveItemUri: uri, load, async *run() { started(); await gate } } as unknown as LocalConversationApi
    const agent = new LinxConversationAgent({ localThreadId: 'thread', threadUri: uri('thread'), backend })
    const run = (async () => { for await (const _event of agent.stream({ threadId: uri('thread'), messages: [{ id: 'local', role: 'user', content: 'pending' }] })) { /* drain */ } })()
    await running
    const read = agent.loadSettled({ waitForActiveRun: true })
    await Promise.resolve()
    expect(load).not.toHaveBeenCalled()
    release()
    await run
    await read
    expect(load).toHaveBeenCalledTimes(1)
  })
})
