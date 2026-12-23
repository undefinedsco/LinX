import type { ClientToolCallItem, ThreadItem } from '@/lib/vendor/xpod-chatkit'

type ToolArguments = Record<string, unknown>

function isRecord(value: unknown): value is ToolArguments {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Normalize runtime JSON strings to the structured arguments ChatKit expects. */
export function normalizeToolCallArguments(value: unknown): ToolArguments {
  if (isRecord(value)) return value

  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return {}
    try {
      const parsed = JSON.parse(trimmed) as unknown
      return isRecord(parsed) ? parsed : { value: parsed }
    } catch {
      return { raw: value }
    }
  }

  return value === undefined ? {} : { value }
}

/** Upgrade historical string-based tool items while replaying them from Pod. */
export function normalizeClientToolCallItem(item: ThreadItem): ThreadItem {
  if (item.type !== 'client_tool_call') return item
  return {
    ...item,
    arguments: normalizeToolCallArguments(item.arguments),
  } satisfies ClientToolCallItem
}

// Some providers leak their private tool syntax into ordinary assistant text.
// Only structured tool_calls are executable. Keep quoted examples in prose intact.
const callsPrefix = '<｜｜DSML｜｜ calls>'
export class ToolTextError extends Error {
  constructor() {
    super('模型返回了无法识别的工具调用。这段指令未执行，请重试或切换模型。')
  }
}

export async function* guardToolText<T extends { text: string; annotations?: unknown[]; toolCalls?: unknown[] }>(stream: AsyncIterable<T>): AsyncGenerator<T> {
  let checking = true
  let pending: T | undefined
  for await (const chunk of stream) {
    if (!checking || !chunk.text) {
      yield chunk
      continue
    }
    const text = (pending?.text ?? '') + chunk.text
    const start = text.trimStart()
    if (start.startsWith(callsPrefix)) throw new ToolTextError()
    if (start && callsPrefix.startsWith(start)) {
      pending = { ...chunk, text: start, annotations: [], toolCalls: undefined }
      yield { ...chunk, text: text.slice(0, text.length - start.length) }
      continue
    }
    checking = !start
    pending = undefined
    yield { ...chunk, text }
  }
  if (pending) yield pending
}

export function normalizeAssistantReplay(item: ThreadItem): ThreadItem {
  if (item.type !== 'assistant_message' || !Array.isArray(item.content)) return item
  if (!item.content.some(part => part.type === 'output_text' && part.text.trimStart().startsWith(callsPrefix))) return item
  return {
    ...item,
    status: 'failed',
    content: [{ type: 'output_text', text: new ToolTextError().message, annotations: [] }],
  }
}
