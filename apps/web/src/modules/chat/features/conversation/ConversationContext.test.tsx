import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const mockState = vi.hoisted(() => ({
  chats: [] as Array<Record<string, unknown>>,
  threads: [] as Array<Record<string, unknown>>,
  agent: null as Record<string, unknown> | null,
}))

vi.mock('@/providers/solid-session-context', () => ({
  useSession: () => ({ session: { info: { webId: 'https://alice.example/profile/card#me' } } }),
}))
vi.mock('@/providers/solid-database-provider', () => ({
  useSolidDatabase: () => ({ db: null }),
}))
vi.mock('@/lib/data/use-entity', () => ({
  useEntity: (_resource: unknown, uri: string | null) => {
    if (uri?.includes('contact')) return { data: { id: 'c1', about: 'https://alice.example/agents/a1' } }
    if (uri?.includes('agents')) return { data: mockState.agent }
    return { data: null }
  },
}))
vi.mock('@/modules/model-services/data/use-model-services', () => ({
  useModelServices: () => ({ providers: {} }),
}))
vi.mock('../../collections', () => ({
  LINX_DEFAULT_SECRETARY: { chatId: '__secretary__', agentId: 'agents/__secretary__/', contactId: 'contact-sec' },
  isLinxDefaultSecretaryChat: (chat: { id?: string } | null) => chat?.id === '__secretary__',
  useChatList: () => ({ data: mockState.chats }),
  useThreadList: () => ({ data: mockState.threads }),
}))
vi.mock('../../contacts-port', () => ({
  agentCollection: { get: () => null },
}))
vi.mock('../../utils/chat-participants', () => ({
  getPrimaryParticipantUri: () => 'https://alice.example/contacts/c1',
}))

import { useResolveConversationIdentity } from './ConversationContext'

describe('useResolveConversationIdentity modelLabel', () => {
  beforeEach(() => {
    mockState.chats = []
    mockState.threads = []
    mockState.agent = null
  })

  it('uses the actual host-harness protocol model instead of falling back to LinX Lite', () => {
    mockState.chats = [{ id: 'chat-worker', title: 'Codex', metadata: { source: 'host-harness' } }]
    mockState.threads = [{
      id: 'hs_1',
      title: 'Session 1',
      metadata: { protocols: { hostHarness: { source: 'host-harness', model: 'gpt-5.4' } } },
    }]

    const { result } = renderHook(() => useResolveConversationIdentity({
      chatId: 'chat-worker',
      threadId: 'hs_1',
      threadUri: null,
    }))
    expect(result.current.isHostHarness).toBe(true)
    expect(result.current.modelLabel).toBe('gpt-5.4')
  })

  it('falls back to top-level thread metadata.model for host-harness sessions', () => {
    mockState.chats = [{ id: 'chat-worker', title: 'Codex', metadata: { source: 'host-harness' } }]
    mockState.threads = [{
      id: 'hs_2',
      title: 'Session 2',
      metadata: JSON.stringify({ model: '  claude-opus-4-1  ', protocols: { hostHarness: { source: 'host-harness' } } }),
    }]

    const { result } = renderHook(() => useResolveConversationIdentity({
      chatId: 'chat-worker',
      threadId: 'hs_2',
      threadUri: null,
    }))
    expect(result.current.isHostHarness).toBe(true)
    expect(result.current.modelLabel).toBe('claude-opus-4-1')
  })

  it('returns null (never LinX Lite) when a host-harness session has no model metadata', () => {
    mockState.chats = [{ id: 'chat-worker', title: 'Codex', metadata: { source: 'host-harness' } }]
    mockState.threads = [{
      id: 'hs_3',
      title: 'Session 3',
      metadata: { protocols: { hostHarness: { source: 'host-harness' } } },
    }]
    mockState.agent = { id: 'a1', name: 'Worker', provider: '', model: '' }

    const { result } = renderHook(() => useResolveConversationIdentity({
      chatId: 'chat-worker',
      threadId: 'hs_3',
      threadUri: null,
    }))
    expect(result.current.isHostHarness).toBe(true)
    expect(result.current.modelLabel).toBeNull()
  })

  it('keeps normal LinX assistant fallback to LinX Lite unchanged', () => {
    mockState.chats = [{ id: '__secretary__', title: 'LinX 助手', participants: ['a', 'b'] }]
    mockState.threads = [{ id: 't1', title: '默认话题' }]
    mockState.agent = { id: 'a1', name: 'LinX 助手', provider: '', model: '' }

    const { result } = renderHook(() => useResolveConversationIdentity({
      chatId: '__secretary__',
      threadId: 't1',
      threadUri: null,
    }))
    expect(result.current.isHostHarness).toBe(false)
    expect(result.current.modelLabel).toBe('LinX Lite')
  })
})
