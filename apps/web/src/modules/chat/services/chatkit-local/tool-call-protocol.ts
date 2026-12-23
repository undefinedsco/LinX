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

// Some providers leak their private tool syntax into ordinary assistant text
// (either at offset 0 or after an opening sentence). Only structured tool_calls
// are executable. Quoted examples inside fenced markdown code blocks stay intact.
const LEAKED_TOOL_MARKERS = [
  '<｜｜DSML｜｜',
  '<｜DSML｜',
  '<|DSML|',
  '<｜tool▁calls▁begin｜>',
  '<｜tool▁call▁begin｜>',
  '<tool_call>',
  '<function_calls>',
] as const

const MAX_MARKER_LEN = Math.max(...LEAKED_TOOL_MARKERS.map((marker) => marker.length))

export class ToolTextError extends Error {
  constructor() {
    super('模型返回了无法识别的工具调用。这段指令未执行，请重试或切换模型。')
  }
}

function stripFencedCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)/gu, '')
}

export function containsLeakedToolMarkup(text: string): boolean {
  const outsideCode = stripFencedCodeBlocks(text)
  return LEAKED_TOOL_MARKERS.some((marker) => outsideCode.includes(marker))
}

function trailingMarkerPrefixLength(text: string, atStreamStart: boolean): number {
  const start = Math.max(0, text.length - (MAX_MARKER_LEN - 1))
  for (let i = start; i < text.length; i += 1) {
    const suffix = text.slice(i)
    if (!LEAKED_TOOL_MARKERS.some((marker) => marker.startsWith(suffix))) {
      continue
    }
    // A bare trailing `<` mid-line (e.g. `a <` followed by ` b`) is ordinary
    // prose unless it starts the reply or starts a new line. Multi-char
    // prefixes (`<｜`, `<|`, `<t`, `<f`) are always held until resolved.
    if (suffix.length === 1 && !atStreamStart) {
      const before = text.slice(0, i)
      const isLineStart = before.length === 0 || before.endsWith('\n') || /\n[ \t]*$/u.test(before)
      if (!isLineStart) continue
    }
    return suffix.length
  }
  return 0
}

export async function* guardToolText<T extends { text: string; annotations?: unknown[]; toolCalls?: unknown[] }>(stream: AsyncIterable<T>): AsyncGenerator<T> {
  let pendingText = ''
  let emittedNonWhitespace = false
  let inFence = false
  let fenceTickCarry = ''

  const countFenceToggles = (segment: string): void => {
    const combined = fenceTickCarry + segment
    let idx = 0
    while ((idx = combined.indexOf('```', idx)) !== -1) {
      inFence = !inFence
      idx += 3
    }
    if (combined.endsWith('``')) fenceTickCarry = '``'
    else if (combined.endsWith('`')) fenceTickCarry = '`'
    else fenceTickCarry = ''
  }

  for await (const chunk of stream) {
    if (!chunk.text) {
      yield chunk
      continue
    }
    const combined = pendingText + chunk.text
    pendingText = ''

    if (inFence) {
      const closeIdx = combined.indexOf('```')
      if (closeIdx === -1) {
        countFenceToggles(combined)
        if (combined.trim()) emittedNonWhitespace = true
        yield { ...chunk, text: combined }
        continue
      }
      const inside = combined.slice(0, closeIdx + 3)
      const after = combined.slice(closeIdx + 3)
      inFence = false
      fenceTickCarry = ''
      if (containsLeakedToolMarkup(after)) throw new ToolTextError()
      const hold = trailingMarkerPrefixLength(after, false)
      const safeAfter = after.slice(0, after.length - hold)
      pendingText = after.slice(after.length - hold)
      countFenceToggles(safeAfter)
      const emit = inside + safeAfter
      if (emit.trim()) emittedNonWhitespace = true
      if (emit || chunk.toolCalls?.length || chunk.annotations?.length) {
        yield { ...chunk, text: emit }
      }
      continue
    }

    const openIdx = combined.indexOf('```')
    if (openIdx !== -1) {
      const before = combined.slice(0, openIdx)
      if (containsLeakedToolMarkup(before)) throw new ToolTextError()
      const rest = combined.slice(openIdx)
      countFenceToggles(rest)
      if (combined.trim()) emittedNonWhitespace = true
      yield { ...chunk, text: combined }
      continue
    }

    if (containsLeakedToolMarkup(combined)) throw new ToolTextError()
    const hold = trailingMarkerPrefixLength(combined, !emittedNonWhitespace && combined.trimStart().startsWith('<'))
    if (hold > 0) {
      const safe = combined.slice(0, combined.length - hold)
      pendingText = combined.slice(combined.length - hold)
      if (safe.trim()) emittedNonWhitespace = true
      if (safe || chunk.toolCalls?.length || chunk.annotations?.length) {
        yield { ...chunk, text: safe }
      }
      continue
    }

    if (combined.trim()) emittedNonWhitespace = true
    yield { ...chunk, text: combined }
  }

  if (pendingText) {
    if (!inFence && containsLeakedToolMarkup(pendingText)) throw new ToolTextError()
    yield { text: pendingText, annotations: [] } as unknown as T
  }
}

export function normalizeAssistantReplay(item: ThreadItem): ThreadItem {
  if (item.type !== 'assistant_message' || !Array.isArray(item.content)) return item
  if (!item.content.some(part => part.type === 'output_text' && containsLeakedToolMarkup(part.text))) return item
  const message = new ToolTextError().message
  return {
    ...item,
    status: 'failed',
    content: [],
    error: {
      code: 'tool_text_error',
      message,
      retryable: false,
    },
  }
}
