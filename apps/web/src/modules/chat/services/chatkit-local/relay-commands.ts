import type { ThreadItem } from '@/lib/vendor/xpod-chatkit'

export const pairingMarker = /^手机联调 [0-9]{4,8}$/u

// The relay reads the original user item. A local assistant placeholder would
// create a competing reply before the relay has even seen this turn.
export function relayNotice(chatId: string | null, item: ThreadItem, remote: boolean): string | null {
  if (remote || chatId !== '__secretary__' || item.type !== 'user_message'
    || item.attachments?.length || ('citation' in item && item.citation)
    || item.content.length !== 1 || item.content[0]?.type !== 'input_text') return null
  const text = item.content[0].text.trim()
  if (pairingMarker.test(text)) return '联调标记已保存到当前空间，尚未确认配对。'
  if (/^\/codex 对话\s+\S/u.test(text)) return '对话已保存到当前空间，等待中继回复。'
  if (text === '/codex 查看当前进度') return '进度查询已保存到当前空间，等待中继回复。'
  if (/^\/codex 只读\s+\S/u.test(text)) return '只读需求已保存到当前空间，等待确认派单。'
  return null
}
