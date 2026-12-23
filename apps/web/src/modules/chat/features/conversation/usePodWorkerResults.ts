/**
 * Brings the outcome of Tasks this chat gave to a device back into the chat.
 *
 * The device only writes on the Task. Whichever client has the chat open turns
 * that into one assistant message, so the outcome is waiting even when no
 * client was open when the Task ended.
 */
import { useEffect, useRef } from 'react'
import { extractChatIdFromChatRef, extractChatThreadRef } from '@undefineds.co/models'
import { hashText } from '@/modules/files/domain/history/text-hash'
import { refreshInboxRequests } from '@/modules/inbox/collections'
import { PodWorkerTasksClient, type PodWorkerTask } from '@/modules/tasks/pod-worker-tasks'
import type { ConversationNote, LocalConversationApi } from '../../services/chatkit-local/fetch-handler'
import type { LinxConversationAgent } from './ag-ui/agent'

const POLL_MS = 5_000
/** Older outcomes were read long ago; a message someone deleted must not come back either. */
const DELIVER_WITHIN_MS = 7 * 24 * 60 * 60_000
const REMEMBERED = 200

/** The device's own code for a turn that ended because nobody finished the sign-in in time. */
const SIGN_IN_REQUIRED = 'Reason: sign-in-required'

/** The device writes its reasons in English; one it learns later is shown as written. */
function describeBlockedReason(reason: string): string {
  if (reason === 'This task names no workspace') return '任务没有指定工作区。'
  const [, model, approved] = /^Model (\S+) is not approved on this device(?:; it runs (\S+))?$/u.exec(reason) ?? []
  if (model) return `设备没有批准使用模型 ${model}${approved ? `，批准的是 ${approved}` : ''}。`
  const [, unavailable] = /^acp:(\S+) cannot start on this device$/u.exec(reason) ?? []
  if (unavailable) return `设备上的 ${unavailable} 现在启动不了，可能是没有安装好，或者网络代理没有开。`
  const [, runner, workspace] = /^(?:acp:(\S+) in )?(\S+) is not approved on this device$/u.exec(reason) ?? []
  if (workspace) return `设备没有批准${runner ? ` ${runner} ` : ''}使用这个目录：${workspace}`
  return reason
}

/** What to say about a Task now; null while there is nothing to report. */
export function describeWorkerOutcome(task: PodWorkerTask, now = Date.now()): ConversationNote | null {
  const at = Date.parse(task.updatedAt ?? '')
  if (!task.notes || !(now - at < DELIVER_WITHIN_MS)) return null
  const note = (text: string, id = `${task.id}-${task.status}`) => ({ id, text, createdAt: Math.floor(at / 1000) })
  // The first line only repeats the device, the status and an internal id.
  const detail = task.notes.replace(/^Finished on [^\n]*(?:\n+|$)/u, '')
    .replace(SIGN_IN_REQUIRED, '原因：设备上的账号没有登录，登录请求也已失效。重试后会收到新的登录请求。')
    .replace(/^Reason: /u, '原因：').trim()
  if (task.status === 'completed') return note(`「${task.title}」已完成。\n\n${detail || '设备没有留下说明。'}`)
  if (task.status === 'failed') {
    return note(`「${task.title}」没有完成。\n\n${detail || '设备没有留下原因。'}\n\n想再试一次，直接回复“重试”。`)
  }
  if (task.status === 'blocked') {
    // Once one obstacle is gone another may show up, and each one needs the owner.
    return note(`「${task.title}」暂时没能开始，条件满足后设备会自动继续。\n\n原因：${describeBlockedReason(detail)}`, `${task.id}-blocked-${hashText(detail)}`)
  }
  return null
}

function storageKey(webId: string | undefined): string {
  return `linx:worker-results:v1:${webId ?? ''}`
}

function readDelivered(webId: string | undefined): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(storageKey(webId)) ?? '[]')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function rememberDelivered(webId: string | undefined, ids: readonly string[]): void {
  try {
    const all = [...new Set([...readDelivered(webId), ...ids])]
    window.localStorage.setItem(storageKey(webId), JSON.stringify(all.slice(-REMEMBERED)))
  } catch {
    // The chat itself still tells which messages exist.
  }
}

export function usePodWorkerResults({ agent, runtime, podBaseUrl, chatId, webId, ready, messageCount, refresh }: {
  agent: Pick<LinxConversationAgent, 'whenIdle' | 'onRunEnded' | 'sendThreadId'>
  /** A shared room is not ours to write to, and has no `addNotes`. */
  runtime: { conversation: Pick<LocalConversationApi, 'addNotes'>; authFetch: typeof fetch }
  podBaseUrl: string | null
  chatId: string
  webId: string | undefined
  ready: boolean
  /** A message from another client may have given a device something to do. */
  messageCount: number
  refresh: () => Promise<void>
}) {
  const { authFetch, conversation: { addNotes } } = runtime
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  useEffect(() => {
    if (!ready || !addNotes || !podBaseUrl) return
    const client = new PodWorkerTasksClient({ podUrl: podBaseUrl, authFetch })
    // The selected chat may be named by its resource (`c1/index.ttl#this`), a task's source gives the bare id.
    const bareChatId = extractChatIdFromChatRef(chatId) ?? chatId
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async (): Promise<boolean> => {
      // A run may be about to dispatch, and its messages come before the outcome.
      await agent.whenIdle()
      if (cancelled) return false
      const tasks = (await client.listTasks()).filter((task) => (
        task.source && extractChatThreadRef(task.source).chatId === bareChatId
      ))
      const delivered = new Set(readDelivered(webId))
      const notes = tasks.flatMap((task) => describeWorkerOutcome(task) ?? []).filter((note) => !delivered.has(note.id))
      if (notes.length > 0) {
        await agent.whenIdle()
        if (cancelled) return false
        await addNotes(chatId, agent.sendThreadId, notes)
        // Not remembered yet, so the check that replaced this one still shows them.
        if (cancelled) return false
        await refreshRef.current()
        rememberDelivered(webId, notes.map((note) => note.id))
      }
      const open = tasks.some((task) => task.status === 'active' || task.status === 'blocked')
      // A phone that slept missed the announcement of a question the device is waiting on.
      if (open) refreshInboxRequests()
      return open
    }
    let checking = false
    let again = false
    const poll = async () => {
      if (checking) {
        again = true
        return
      }
      clearTimeout(timer)
      checking = true
      again = false
      const open = document.hidden || await check().catch(() => true)
      checking = false
      if (cancelled) return
      if (again) void poll()
      else if (open) timer = setTimeout(() => { void poll() }, POLL_MS)
    }
    // Someone coming back to the chat is looking for the outcome now.
    const onVisible = () => { if (!document.hidden) void poll() }
    document.addEventListener('visibilitychange', onVisible)
    // Our own run may just have dispatched; its messages can reach `messageCount` late or not at all.
    const stopListening = agent.onRunEnded(() => { void poll() })
    void poll()
    return () => {
      cancelled = true
      stopListening()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [addNotes, agent, authFetch, chatId, messageCount, podBaseUrl, ready, webId])
}
