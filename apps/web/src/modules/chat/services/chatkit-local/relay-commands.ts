import type { ThreadItem } from '@/lib/vendor/xpod-chatkit'

export const relayWindowSeconds = 86_400
export const pairingMarker = /^手机联调 [0-9]{4,8}$/u

const notices = {
  pair: '联调标记已保存到当前空间，尚未确认配对。',
  chat: '对话已保存到当前空间，等待中继回复。',
  progress: '进度查询已保存到当前空间，等待中继回复。',
  read: '只读需求已保存到当前空间，等待确认派单。',
}

export function isRelayNotice(title: string): boolean {
  return Object.values(notices).includes(title)
}

// The relay reads the original user item. A local assistant placeholder would
// create a competing reply before the relay has even seen this turn.
export function relayNotice(chatId: string | null, item: ThreadItem, remote: boolean): string | null {
  if (remote || chatId !== '__secretary__' || item.type !== 'user_message'
    || item.attachments?.length || ('citation' in item && item.citation)
    || item.content.length !== 1 || item.content[0]?.type !== 'input_text') return null
  const text = item.content[0].text.trim()
  if (pairingMarker.test(text)) return notices.pair
  if (/^\/codex 对话\s+\S/u.test(text)) return notices.chat
  if (text === '/codex 查看当前进度') return notices.progress
  if (/^\/codex 只读\s+\S/u.test(text)) return notices.read
  return null
}

/** A later response is not evidence that an earlier command was answered.
 * The relay only observes the current 24-hour pairing window. */
export function pendingRelayCommands(
  items: readonly (ThreadItem & { replyTo?: string })[],
  resolve: (id: string) => string,
  since = Date.now() / 1000 - relayWindowSeconds,
): Array<{ uri: string; created: number }> {
  const answered = new Set(items.flatMap(item => (
    item.type === 'assistant_message' && item.status === 'completed' && item.replyTo ? [item.replyTo] : []
  )))
  return items.flatMap(item => {
    if (item.created_at < since || !relayNotice('__secretary__', item, false)) return []
    const uri = resolve(item.id)
    return answered.has(uri) ? [] : [{ uri, created: item.created_at }]
  })
}
