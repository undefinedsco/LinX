import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'

function createService(chatId: string) {
  const store = {
    loadThreadItems: vi.fn(async () => ({ data: [], has_more: false })),
    loadThread: vi.fn(async (threadId: string) => ({
      id: threadId,
      status: { type: 'active' as const },
      created_at: 0,
      updated_at: 0,
      metadata: { chat_id: chatId },
    })),
    readAttachmentBytes: undefined,
  }
  const db = {
    getDialect: () => ({
      getPodUrl: () => 'https://alice.example/',
      getAuthenticatedFetch: () => vi.fn(),
    }),
  }
  return new LocalChatKitService({
    store: store as never,
    db: db as never,
    webId: 'https://alice.example/profile/card#me',
    authFetch: vi.fn() as unknown as typeof fetch,
    systemPrompt: '你是 LinX 助手。',
  })
}

describe('LocalChatKitService Secretary progressive-disclosure skills', () => {
  it('injects concise symphony and xpod-cli summaries for the default __secretary__ chat without developer skills or full bodies', async () => {
    const service = createService('__secretary__/index.ttl#this')
    const messages = await (service as any).buildConversationHistory('t-sec', {})
    const systemPrompt = String(messages[0]?.content ?? '')

    expect(systemPrompt).toContain('## 内置技能（按需渐进加载）')
    expect(systemPrompt).toContain('**symphony**')
    expect(systemPrompt).toContain('**xpod-cli**')
    expect(systemPrompt).toContain('https://alice.example/agents/__secretary__/skills/symphony/SKILL.md')
    expect(systemPrompt).toContain('https://alice.example/agents/__secretary__/skills/xpod-cli/SKILL.md')
    expect(systemPrompt).toContain('pod_read_file')
    // Progressive disclosure: full 40KB SKILL.md body is NOT inlined.
    expect(systemPrompt).not.toContain('## Core Loop')
    expect(systemPrompt).not.toContain('drizzle-solid')
    expect(systemPrompt).not.toContain('solid-modeling')
    expect(systemPrompt).not.toContain('xpod-componentsjs')
  })

  it('does not inject default Secretary built-in skills into non-secretary chats', async () => {
    const service = createService('custom-assistant/index.ttl#this')
    const messages = await (service as any).buildConversationHistory('t-custom', {})
    const systemPrompt = String(messages[0]?.content ?? '')

    expect(systemPrompt).not.toContain('## 内置技能（按需渐进加载）')
    expect(systemPrompt).not.toContain('skills/symphony/SKILL.md')
  })
})
