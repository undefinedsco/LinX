/**
 * The assistant runs in xpod, not in this page (xpod docs/assistant-runtime.md).
 *
 * The page writes the person's message to the Pod and asks xpod to answer it in
 * the same thread. xpod writes the answer there too and goes on when the page is
 * closed, so nothing here may save a second copy. Stopping is a cancellation.
 */
import type { ThreadStreamEvent } from '@/lib/vendor/xpod-chatkit'

export interface ServerAssistantTurn {
  /** API origin of the Cloud that serves the Pod. */
  origin: string
  podUrl: string
  authFetch: typeof fetch
  threadUri: string
  /** The message to answer. It has to be in the Pod already. */
  messageUri: string
  model?: string
  reasoningEffort?: string
  signal?: AbortSignal
}

/** The person opened something else. An answer that xpod writes goes on. */
export class LeftConversation extends DOMException {
  constructor() {
    super('The conversation was left', 'AbortError')
  }
}

/** xpod did not take the request, so nothing was written and the page may still answer itself. */
export class ServerAssistantUnavailable extends Error {
  constructor(public readonly status?: number) {
    super(`The assistant on the server is not available${status ? ` (HTTP ${status})` : ''}`)
    this.name = 'ServerAssistantUnavailable'
  }
}

/** `https://…/alice/.data/chat/x/index.ttl#t` is `chat/x/index.ttl#t` for xpod. */
function resourceId(uri: string, podUrl: string): string {
  const data = `${podUrl.replace(/\/?$/u, '/')}.data/`
  if (!uri.startsWith(data)) throw new ServerAssistantUnavailable()
  return uri.slice(data.length)
}

export async function* answerOnServer(turn: ServerAssistantTurn): AsyncGenerator<ThreadStreamEvent, void> {
  const { origin, podUrl, authFetch, signal } = turn
  const threadId = resourceId(turn.threadUri, podUrl)
  const headers = { 'Content-Type': 'application/json', 'X-Xpod-Pod-Url': podUrl }
  const inference = {
    ...(turn.model ? { model: turn.model } : {}),
    ...(turn.reasoningEffort ? { reasoning_effort: turn.reasoningEffort } : {}),
  }
  let response: Response
  try {
    response = await authFetch(`${origin}/v1/chatkit`, {
      method: 'POST',
      cache: 'no-store',
      headers: { ...headers, Accept: 'text/event-stream' },
      body: JSON.stringify({
        type: 'threads.retry_after_item',
        params: { thread_id: threadId, item_id: resourceId(turn.messageUri, podUrl), inference_options: inference },
      }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ServerAssistantUnavailable()
  }
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel()
    throw new ServerAssistantUnavailable(response.status)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split(/\r?\n\r?\n/u)
      buffer = parts.pop() ?? ''
      for (const part of parts) {
        const data = part.split(/\r?\n/u).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')
        if (data && data !== '[DONE]') yield JSON.parse(data) as ThreadStreamEvent
      }
    }
  } catch (error) {
    if (signal?.aborted && !(signal.reason instanceof LeftConversation)) void stopServerAnswer(turn, threadId, headers)
    throw error
  } finally {
    reader.releaseLock()
  }
}

const STOP_ATTEMPTS = 4

/** Leaving the page lets xpod finish; only the stop button ends the answer. */
async function stopServerAnswer({ origin, authFetch }: ServerAssistantTurn, threadId: string, headers: Record<string, string>): Promise<void> {
  try {
    // xpod writes the run while the model thinks, so a quick stop may come before it.
    for (let attempt = 0; attempt < STOP_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_500))
      const response = await authFetch(`${origin}/v1/runs?${new URLSearchParams({ thread: threadId, status: 'running', limit: '5' })}`, { headers, cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const { runs = [] } = await response.json() as { runs?: Array<{ id: string }> }
      if (runs.length === 0) continue
      await Promise.all(runs.map(({ id }) => authFetch(`${origin}/v1/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers, body: '{}' })))
      return
    }
  } catch (error) {
    console.warn('[server-assistant] The answer could not be stopped', error instanceof Error ? error.message : error)
  }
}
