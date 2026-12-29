import { describe, expect, it } from 'vitest'
import { describeConversationLoadError, isConversationPermissionError } from './conversation-load-error'

describe('conversation read errors', () => {
  it.each([
    new Error('Timed out loading messages for thread synthetic-private-thread'),
    new Error('synthetic-private-backend-body'),
    'synthetic-private-backend-body',
    '{"message":"synthetic-private-backend-body"}',
    { message: 'synthetic-private-backend-body' },
    new URL('https://private.example/synthetic-thread?token=synthetic'),
    null,
    undefined,
  ])('shows a safe read failure without forwarding an unknown payload', (error) => {
    expect(describeConversationLoadError(error)).toBe('读不到这个聊天的消息。请稍后重试。')
  })

  it('preserves permission classification without displaying a server URL or body', () => {
    const error = new Error('HTTP 403 Forbidden https://private.example/synthetic-thread?token=synthetic')
    expect(isConversationPermissionError(error)).toBe(true)
    expect(describeConversationLoadError(error)).toBe('没有读取这个聊天的权限。')
  })

  it('preserves the existing shared-room authorization action', () => {
    expect(describeConversationLoadError(new Error('shared_room_authorization_required')))
      .toBe('这个群聊需要先授权当前账号的群聊访问。')
  })
})
