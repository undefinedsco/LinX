import { expect, it } from 'vitest'
import { relayNotice } from '../relay-commands'
import type { ThreadItem } from '@/lib/vendor/xpod-chatkit'

const item = (text: string): ThreadItem => ({
  id: 'message', thread_id: 'thread', type: 'user_message', created_at: 1,
  content: [{ type: 'input_text', text }],
})
it.each(['/codex 对话 继续上个问题', '手机联调 852691', '/codex 查看当前进度', '/codex 只读 检查 XPod'])('keeps explicit relay input out of local model calls (%s)', text => {
  const message = item(text)
  const notice = relayNotice('__secretary__', message, false)
  expect(notice).toContain('已保存')
  expect(notice).not.toContain('已派发')
  expect(relayNotice('group', message, false)).toBeNull()
  expect(relayNotice('__secretary__', message, true)).toBeNull()
  expect(relayNotice('__secretary__', { ...message, attachments: [{}] } as ThreadItem, false)).toBeNull()
  expect(relayNotice('__secretary__', Object.assign({}, message, { citation: {} }), false)).toBeNull()
})
it.each(['/codex 对话 ', '解释 /codex 对话 问题', '手机联调 12', '解释 /codex 查看当前进度', '/codex 只读 ', '/codex 查看当前进度并总结', '查看当前进度'])('keeps ordinary text on its existing route (%s)', text => {
  expect(relayNotice('__secretary__', item(text), false)).toBeNull()
})

it('recovers an earlier unanswered command even when a later answer arrived first', async () => {
  const { pendingRelayCommands } = await import('../relay-commands')
  const first = { ...item('/codex 对话 问题一'), id: 'a', created_at: 101 }
  const second = { ...item('/codex 对话 问题二'), id: 'b', created_at: 102 }
  const reply = { id: 'answer', thread_id: 'thread', type: 'assistant_message' as const, content: [], created_at: 103, replyTo: 'doc#b', status: 'completed' }
  const history = [first, second, reply]
  expect(pendingRelayCommands(history, id => 'doc#' + id, 100)).toEqual([{ uri: 'doc#a', created: 101 }])
  expect(pendingRelayCommands(history, id => 'doc#' + id, 104)).toEqual([])
  expect(pendingRelayCommands([...history, { ...reply, replyTo: 'doc#a' }], id => 'doc#' + id, 100)).toEqual([])
})
