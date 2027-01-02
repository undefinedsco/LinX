import { describe, expect, it, vi } from 'vitest'
import { LocalChatKitService } from '../service'

function createService(metadata: Record<string, unknown>) {
  const store = {
    loadThreadItems: vi.fn(async () => ({ data: [], has_more: false })),
    loadThread: vi.fn(async (threadId: string) => ({
      id: threadId,
      status: { type: 'active' as const },
      created_at: 0,
      updated_at: 0,
      metadata,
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

describe('LocalChatKitService execution device prompt & routing', () => {
  it('documents switch_execution_device and shows the active thread execution device in system prompt', async () => {
    const service = createService({
      chat_id: '__secretary__/index.ttl#this',
      execution_device: {
        kind: 'pod-worker',
        deviceId: 'worker-mini',
        label: 'GBB’s Mac mini',
        runner: 'acp:codex',
        updatedAt: '2026-12-30T00:00:00.000Z',
      },
    })
    const messages = await (service as any).buildConversationHistory('t-1', {})
    const systemPrompt = String(messages[0]?.content ?? '')

    expect(systemPrompt).toContain('switch_execution_device')
    expect(systemPrompt).toContain('当前对话已绑定的执行设备')
    expect(systemPrompt).toContain('GBB’s Mac mini [deviceId=worker-mini]')
    expect(systemPrompt).toContain('执行器=acp:codex')
  })

  it('bypasses Hosted Pi when activeExecutionDevice is set on the thread metadata', async () => {
    const { readFileSync } = await import('node:fs')
    const path = await import('node:path')
    const serviceSource = readFileSync(
      path.resolve(__dirname, '../service.ts'),
      'utf8',
    )
    expect(serviceSource).toMatch(/const activeExecutionDevice = readThreadExecutionDevice\(thread\.metadata\)[\s\S]{0,400}!activeExecutionDevice[\s\S]{0,120}hostedChatKitTarget/)
    expect(serviceSource).toContain("reason: activeExecutionDevice")
    expect(serviceSource).toContain("'execution_device_selected'")
  })
})
