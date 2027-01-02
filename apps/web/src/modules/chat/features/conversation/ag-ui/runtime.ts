/**
 * Lean native `@assistant-ui/react` conversation runtime for LinX.
 *
 * Replaces `@assistant-ui/react-ag-ui`, `@ag-ui/client`, `@ag-ui/core`,
 * `@ag-ui/proto`, `@assistant-ui/generative-ui`, `fast-json-patch`, and `rxjs`
 * with a direct `useExternalStoreRuntime` bridge over {@link LinxConversationAgent}'s
 * plain-JSON AG-UI event stream (`AsyncIterable<AgUiEvent>`).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  ExportedMessageRepository,
  fromThreadMessageLike,
  generateId,
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type AttachmentAdapter,
  type CompleteAttachment,
  type DictationAdapter,
  type FeedbackAdapter,
  type ThreadAssistantMessage,
  type ThreadAssistantMessagePart,
  type ThreadHistoryAdapter,
  type ThreadMessage,
  type ThreadMessageLike,
  type ThreadUserMessage,
  type ToolCallMessagePart,
} from '@assistant-ui/react'
import type { ConversationRunInput, ConversationRunMessage, LinxConversationAgent } from './agent'
import type { AgUiHistoryMessage } from './history'

export interface UseLinxConversationRuntimeOptions {
  agent: Pick<LinxConversationAgent, 'threadId' | 'stream' | 'abortRun'> & Partial<Pick<LinxConversationAgent, 'resolveHistoryMessageId'>>
  adapters?: {
    history?: ThreadHistoryAdapter
    attachments?: AttachmentAdapter
    dictation?: DictationAdapter
    feedback?: FeedbackAdapter
  }
  onError?: (error: Error, meta?: { inlineRendered?: boolean }) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonLoose(text: string): unknown {
  if (!text) return text
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed = parseJsonLoose(text)
  return isRecord(parsed) ? parsed : {}
}

function extractA2uiSurfaceId(operations: unknown): string {
  if (Array.isArray(operations)) {
    for (const op of operations) {
      if (!isRecord(op)) continue
      for (const key of ['createSurface', 'updateComponents', 'updateDataModel'] as const) {
        const section = op[key]
        if (isRecord(section) && typeof section.surfaceId === 'string' && section.surfaceId) {
          return section.surfaceId
        }
      }
    }
  }
  return 'anonymous'
}

function a2uiCardPart(operations: unknown): ToolCallMessagePart {
  const surfaceId = extractA2uiSurfaceId(operations)
  return {
    type: 'tool-call',
    toolCallId: `a2ui:${surfaceId}`,
    toolName: 'present',
    args: {},
    argsText: '{}',
    artifact: { a2ui: operations },
  }
}

function historyAttachments(content: string | Array<Record<string, unknown>>): CompleteAttachment[] {
  if (!Array.isArray(content)) return []
  const attachments: CompleteAttachment[] = []
  for (const part of content) {
    if (!isRecord(part)) continue
    const type = typeof part.type === 'string' ? part.type : ''
    if (type !== 'image' && type !== 'document' && type !== 'audio' && type !== 'video') continue
    const source = isRecord(part.source) ? part.source : null
    const rawValue = source && typeof source.value === 'string' ? source.value : null
    if (!rawValue) continue
    const mimeType = source && typeof source.mimeType === 'string' ? source.mimeType : 'application/octet-stream'
    const value = source?.type === 'data' ? `data:${mimeType};base64,${rawValue}` : rawValue
    const metadata = isRecord(part.metadata) ? part.metadata : null
    const filename = metadata && typeof metadata.filename === 'string' ? metadata.filename : undefined
    const id = String(attachments.length)
    if (type === 'image') {
      attachments.push({
        id,
        type: 'image',
        name: filename ?? 'image',
        contentType: mimeType,
        status: { type: 'complete' },
        content: [{ type: 'image', image: value, ...(filename ? { filename } : {}) }],
      })
    } else {
      attachments.push({
        id,
        type: type === 'document' ? 'document' : 'file',
        name: filename ?? 'file',
        contentType: mimeType,
        status: { type: 'complete' },
        content: [{ type: 'file', data: value, mimeType, ...(filename ? { filename } : {}) }],
      })
    }
  }
  return attachments
}

function extractHistoryText(content: string | Array<Record<string, unknown>> | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n')
}

/**
 * Converts LinX AG-UI history messages (user, assistant, tool, activity) into
 * assistant-ui `ThreadMessageLike` entries ready for `ExportedMessageRepository`.
 */
export function fromAgUiMessages(messages: readonly AgUiHistoryMessage[]): ThreadMessageLike[] {
  const converted: ThreadMessageLike[] = []
  const activityByKey = new Map<string, { ownerIndex: number; partIndex: number }>()

  for (const raw of messages) {
    if (raw.role === 'user') {
      const attachments = historyAttachments(raw.content)
      converted.push({
        id: raw.id,
        role: 'user',
        content: extractHistoryText(raw.content),
        ...(attachments.length > 0 ? { attachments } : {}),
      })
      continue
    }

    if (raw.role === 'assistant') {
      const parts: ThreadAssistantMessagePart[] = []
      if (raw.content && raw.content.length > 0) {
        parts.push({ type: 'text', text: raw.content })
      }
      for (const call of raw.toolCalls ?? []) {
        const argsText = call.function.arguments || '{}'
        parts.push({
          type: 'tool-call',
          toolCallId: call.id,
          toolName: call.function.name || 'tool',
          argsText,
          args: parseJsonObject(argsText) as ToolCallMessagePart['args'],
        })
      }
      converted.push({
        id: raw.id,
        role: 'assistant',
        content: parts.length > 0 ? parts : '',
      })
      continue
    }

    if (raw.role === 'system') {
      if (raw.content.trim()) {
        converted.push({
          id: raw.id,
          role: 'system',
          content: raw.content,
        })
      }
      continue
    }

    if (raw.role === 'tool') {
      const result = parseJsonLoose(raw.content)
      let matched = false
      for (let i = converted.length - 1; i >= 0 && !matched; i -= 1) {
        const candidate = converted[i]
        if (!candidate || candidate.role !== 'assistant' || !Array.isArray(candidate.content)) continue
        for (let j = candidate.content.length - 1; j >= 0; j -= 1) {
          const part = candidate.content[j]
          if (isRecord(part) && part.type === 'tool-call' && part.toolCallId === raw.toolCallId) {
            const nextContent = [...candidate.content]
            nextContent[j] = { ...(part as ToolCallMessagePart), result }
            converted[i] = { ...candidate, content: nextContent }
            matched = true
            break
          }
        }
      }
      if (!matched) {
        converted.push({
          id: `${raw.id}:assistant`,
          role: 'assistant',
          content: [{
            type: 'tool-call',
            toolCallId: raw.toolCallId,
            toolName: 'tool',
            args: {},
            argsText: '{}',
            result,
          }],
        })
      }
      continue
    }

    if (raw.role === 'activity') {
      let ownerIndex = -1
      for (let i = converted.length - 1; i >= 0; i -= 1) {
        if (converted[i]?.role === 'assistant') {
          ownerIndex = i
          break
        }
      }
      if (ownerIndex === -1) continue
      const owner = converted[ownerIndex]
      const ownerParts: ThreadAssistantMessagePart[] = Array.isArray(owner.content)
        ? [...(owner.content as ThreadAssistantMessagePart[])]
        : typeof owner.content === 'string' && owner.content.length > 0
          ? [{ type: 'text', text: owner.content }]
          : []

      if (raw.activityType === 'a2ui-surface') {
        const operations = raw.content?.a2ui_operations
        if (!Array.isArray(operations)) continue
        const card = a2uiCardPart(operations)
        const existingIndex = ownerParts.findIndex(
          (part) => part.type === 'tool-call' && part.toolCallId === card.toolCallId,
        )
        if (existingIndex >= 0) ownerParts[existingIndex] = card
        else ownerParts.push(card)
        converted[ownerIndex] = { ...owner, content: ownerParts }
        continue
      }

      const part: ThreadAssistantMessagePart = {
        type: 'data',
        name: `agui-activity/${raw.activityType}`,
        data: raw.content,
      }
      const key = raw.id || `agui-activity:${raw.activityType}`
      const existing = activityByKey.get(key)
      if (existing && existing.ownerIndex === ownerIndex && existing.partIndex < ownerParts.length) {
        ownerParts[existing.partIndex] = part
      } else {
        activityByKey.set(key, { ownerIndex, partIndex: ownerParts.length })
        ownerParts.push(part)
      }
      converted[ownerIndex] = { ...owner, content: ownerParts }
    }
  }

  return converted
}

function parseDataUrl(value: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;,]+)?;base64,(.+)$/su.exec(value)
  if (!match) return null
  return { mimeType: match[1] || 'application/octet-stream', base64: match[2] }
}

function toRunUserContent(message: ThreadUserMessage): ConversationRunMessage['content'] {
  const parts: Array<Record<string, unknown>> = []
  for (const part of message.content) {
    if (part.type === 'text' && part.text) {
      parts.push({ type: 'text', text: part.text })
    } else if (part.type === 'image' && part.image) {
      const parsed = parseDataUrl(part.image)
      if (parsed) {
        parts.push({
          type: 'image',
          source: { type: 'data', value: parsed.base64, mimeType: parsed.mimeType },
          ...(part.filename ? { metadata: { filename: part.filename } } : {}),
        })
      }
    } else if (part.type === 'file' && part.data) {
      const parsed = parseDataUrl(part.data)
      const mimeType = parsed?.mimeType ?? part.mimeType ?? 'application/octet-stream'
      parts.push({
        type: mimeType.startsWith('image/') ? 'image' : 'document',
        source: { type: 'data', value: parsed ? parsed.base64 : part.data, mimeType },
        ...(part.filename ? { metadata: { filename: part.filename } } : {}),
      })
    }
  }
  for (const attachment of message.attachments ?? []) {
    for (const part of attachment.content ?? []) {
      if (part.type === 'image' && part.image) {
        const parsed = parseDataUrl(part.image)
        if (parsed) {
          parts.push({
            type: 'image',
            source: { type: 'data', value: parsed.base64, mimeType: attachment.contentType || parsed.mimeType },
            metadata: { filename: part.filename ?? attachment.name },
          })
        }
      } else if (part.type === 'file' && part.data) {
        const parsed = parseDataUrl(part.data)
        const mimeType = part.mimeType || attachment.contentType || parsed?.mimeType || 'application/octet-stream'
        parts.push({
          type: mimeType.startsWith('image/') ? 'image' : 'document',
          source: { type: 'data', value: parsed ? parsed.base64 : part.data, mimeType },
          metadata: { filename: part.filename ?? attachment.name },
        })
      }
    }
  }
  if (parts.some((part) => part.type !== 'text')) return parts
  return parts.map((part) => String(part.text ?? '')).join('\n')
}

function toRunMessages(messages: readonly ThreadMessage[]): ConversationRunMessage[] {
  return messages.flatMap((message): ConversationRunMessage[] => {
    if (message.role === 'user') {
      return [{ id: message.id, role: 'user', content: toRunUserContent(message) }]
    }
    if (message.role === 'assistant') {
      const text = message.content
        .filter((part): part is Extract<ThreadAssistantMessagePart, { type: 'text' }> => part.type === 'text')
        .map((part) => part.text)
        .join('')
      return [{ id: message.id, role: 'assistant', content: text }]
    }
    return []
  })
}

function toThreadUserMessage(message: AppendMessage): ThreadUserMessage {
  const converted = fromThreadMessageLike(
    {
      role: 'user',
      content: message.content as ThreadMessageLike['content'],
      attachments: message.attachments as ThreadMessageLike['attachments'],
      createdAt: message.createdAt ?? new Date(),
      metadata: message.metadata as ThreadMessageLike['metadata'],
    },
    generateId(),
    { type: 'complete', reason: 'unknown' },
  )
  return converted as ThreadUserMessage
}

function createAssistantMessage(
  id: string,
  content: ThreadAssistantMessagePart[] = [],
  status: ThreadAssistantMessage['status'] = { type: 'running' },
): ThreadAssistantMessage {
  return fromThreadMessageLike(
    { id, role: 'assistant', content, status, createdAt: new Date() },
    id,
    status,
  ) as ThreadAssistantMessage
}

interface TreeNode {
  parentId: string | null
  message: ThreadMessage
}

/** Minimal branch-preserving message tree backing `ExportedMessageRepository`. */
class MessageTree {
  private nodes = new Map<string, TreeNode>()
  private children = new Map<string | null, string[]>()
  headId: string | null = null

  clear(): void {
    this.nodes.clear()
    this.children.clear()
    this.headId = null
  }

  has(id: string): boolean {
    return this.nodes.has(id)
  }

  get(id: string): TreeNode | undefined {
    return this.nodes.get(id)
  }

  addOrUpdate(parentId: string | null, message: ThreadMessage): void {
    const existing = this.nodes.get(message.id)
    if (existing) {
      if (existing.parentId !== parentId) {
        this.detachChild(existing.parentId, message.id)
        this.attachChild(parentId, message.id)
      }
      this.nodes.set(message.id, { parentId, message })
      return
    }
    this.nodes.set(message.id, { parentId, message })
    this.attachChild(parentId, message.id)
  }

  rename(oldId: string, newId: string): boolean {
    if (oldId === newId) return true
    const existing = this.nodes.get(oldId)
    if (!existing || this.nodes.has(newId)) return false
    this.nodes.delete(oldId)
    const renamed: ThreadMessage = { ...existing.message, id: newId }
    this.nodes.set(newId, { parentId: existing.parentId, message: renamed })
    const siblings = this.children.get(existing.parentId)
    if (siblings) {
      const idx = siblings.indexOf(oldId)
      if (idx >= 0) siblings[idx] = newId
    }
    const ownChildren = this.children.get(oldId)
    if (ownChildren) {
      this.children.delete(oldId)
      this.children.set(newId, ownChildren)
      for (const childId of ownChildren) {
        const child = this.nodes.get(childId)
        if (child) this.nodes.set(childId, { ...child, parentId: newId })
      }
    }
    if (this.headId === oldId) this.headId = newId
    return true
  }

  importRepository(repo: ExportedMessageRepository): void {
    this.clear()
    let lastId: string | null = null
    for (const item of repo.messages) {
      this.addOrUpdate(item.parentId, item.message)
      lastId = item.message.id
    }
    if (repo.headId !== undefined) {
      this.headId = repo.headId !== null && this.nodes.has(repo.headId) ? repo.headId : lastId
    } else {
      this.headId = lastId
    }
  }

  applyVisibleMessages(messages: readonly ThreadMessage[]): void {
    if (messages.length === 0) {
      this.clear()
      return
    }
    // If every message is already in the tree along a valid parent chain (e.g.
    // a BranchPicker switch), update in place and move headId without dropping
    // hidden sibling branches.
    let expectedParent: string | null = null
    let matchesTree = true
    for (const message of messages) {
      const node = this.nodes.get(message.id)
      if (!node || node.parentId !== expectedParent) {
        matchesTree = false
        break
      }
      expectedParent = message.id
    }
    if (matchesTree) {
      for (const message of messages) {
        const node = this.nodes.get(message.id)!
        this.nodes.set(message.id, { parentId: node.parentId, message })
      }
      this.headId = messages[messages.length - 1].id
      return
    }
    // Otherwise merge linearly as a fresh chain.
    this.clear()
    let parentId: string | null = null
    for (const message of messages) {
      this.addOrUpdate(parentId, message)
      parentId = message.id
    }
    this.headId = parentId
  }

  getPath(targetId: string | null = this.headId): ThreadMessage[] {
    const path: ThreadMessage[] = []
    const visited = new Set<string>()
    let cursor = targetId
    while (cursor !== null && !visited.has(cursor)) {
      visited.add(cursor)
      const node = this.nodes.get(cursor)
      if (!node) break
      path.push(node.message)
      cursor = node.parentId
    }
    path.reverse()
    return path
  }

  export(): ExportedMessageRepository {
    const messages: ExportedMessageRepository['messages'] = []
    const visited = new Set<string>()
    const visit = (parentId: string | null) => {
      const kids = this.children.get(parentId)
      if (!kids) return
      for (const id of kids) {
        if (visited.has(id)) continue
        visited.add(id)
        const node = this.nodes.get(id)
        if (!node) continue
        messages.push({ parentId: node.parentId, message: node.message })
        visit(id)
      }
    }
    visit(null)
    return { headId: this.headId, messages }
  }

  private attachChild(parentId: string | null, childId: string): void {
    let list = this.children.get(parentId)
    if (!list) {
      list = []
      this.children.set(parentId, list)
    }
    if (!list.includes(childId)) list.push(childId)
  }

  private detachChild(parentId: string | null, childId: string): void {
    const list = this.children.get(parentId)
    if (!list) return
    const idx = list.indexOf(childId)
    if (idx >= 0) list.splice(idx, 1)
  }
}

interface RuntimeSnapshot {
  isLoading: boolean
  isRunning: boolean
  messageRepository: ExportedMessageRepository
}

class ConversationStore {
  private agent: UseLinxConversationRuntimeOptions['agent']
  private history: ThreadHistoryAdapter | undefined
  private onError: ((error: Error, meta?: { inlineRendered?: boolean }) => void) | undefined
  private readonly tree = new MessageTree()
  private readonly localMessageIds = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private snapshot: RuntimeSnapshot | null = null
  private isLoading = false
  private isRunning = false
  private loadStarted = false
  private historyLoadPromise: Promise<void> | null = null
  private activeRunToken = 0

  constructor(options: UseLinxConversationRuntimeOptions) {
    this.agent = options.agent
    this.history = options.adapters?.history
    this.onError = options.onError
  }

  updateOptions(options: UseLinxConversationRuntimeOptions): void {
    const prevHistory = this.history
    this.agent = options.agent
    this.history = options.adapters?.history
    this.onError = options.onError
    if (this.loadStarted && !prevHistory && this.history && this.tree.export().messages.length === 0) {
      void this.loadHistory()
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): RuntimeSnapshot => {
    if (!this.snapshot) {
      this.snapshot = {
        isLoading: this.isLoading,
        isRunning: this.isRunning,
        messageRepository: this.tree.export(),
      }
    }
    return this.snapshot
  }

  private publish(): void {
    this.snapshot = null
    for (const listener of this.listeners) listener()
  }

  loadHistory(): Promise<void> {
    if (this.loadStarted) return this.historyLoadPromise ?? Promise.resolve()
    this.loadStarted = true
    if (!this.history) return Promise.resolve()
    this.isLoading = true
    this.publish()
    const promise = this.history
      .load()
      .then((repo) => {
        if (repo) this.tree.importRepository(repo)
      })
      .catch((error) => {
        this.reportError(error)
      })
      .finally(() => {
        this.isLoading = false
        this.historyLoadPromise = null
        this.publish()
      })
    this.historyLoadPromise = promise
    return promise
  }

  importRepository(repo: ExportedMessageRepository, preserveLocal = false): void {
    if (preserveLocal) {
      const existing = this.tree.export()
      const savedIds = new Set(repo.messages.map(({ message }) => message.id))
      const savedId = (id: string) => this.agent.resolveHistoryMessageId?.(id) ?? id
      const local = existing.messages.filter(({ message }) => {
        if (!this.localMessageIds.has(message.id)) return false
        if (!savedIds.has(savedId(message.id))) return true
        this.localMessageIds.delete(message.id)
        return false
      })
      const retainedIds = new Set(local.map(({ message }) => message.id))
      const freshHead = repo.headId ?? repo.messages[repo.messages.length - 1]?.message.id ?? null
      const messages = [...repo.messages, ...local.map((entry) => {
        const parent = entry.parentId
        const parentId = parent === null ? null
          : retainedIds.has(parent) ? parent
            : savedIds.has(savedId(parent)) ? savedId(parent) : freshHead
        return { ...entry, parentId }
      })]
      repo = {
        messages,
        headId: existing.headId && retainedIds.has(existing.headId) ? existing.headId : freshHead,
      }
    } else {
      this.localMessageIds.clear()
    }
    this.tree.importRepository(repo)
    this.publish()
  }

  applyVisibleMessages(messages: readonly ThreadMessage[]): void {
    this.tree.applyVisibleMessages(messages)
    this.publish()
  }

  async append(message: AppendMessage): Promise<void> {
    if (this.historyLoadPromise) {
      const wasAtTail = message.parentId === this.tree.headId
      await this.historyLoadPromise
      if (wasAtTail) message = { ...message, parentId: this.tree.headId }
    }
    const parentId = message.parentId === null
      ? null
      : message.parentId && this.tree.has(message.parentId)
        ? message.parentId
        : this.tree.headId
    const userMessage = toThreadUserMessage(message)
    this.localMessageIds.add(userMessage.id)
    this.tree.addOrUpdate(parentId, userMessage)
    this.tree.headId = userMessage.id
    this.publish()
    if (message.startRun === false) return
    await this.startRun(userMessage.id)
  }

  async reload(parentId: string | null): Promise<void> {
    if (this.historyLoadPromise) await this.historyLoadPromise
    await this.startRun(parentId)
  }

  async cancel(): Promise<void> {
    if (!this.isRunning) return
    this.agent.abortRun()
  }

  teardown(): void {
    if (this.isRunning) this.agent.abortRun()
  }

  private reportError(error: unknown, meta?: { inlineRendered?: boolean }): void {
    if (!this.onError) return
    this.onError(error instanceof Error ? error : new Error(String(error)), meta)
  }

  private async startRun(parentId: string | null): Promise<void> {
    if (this.isRunning) this.agent.abortRun()
    const token = ++this.activeRunToken
    const historyMessages = this.tree.getPath(parentId)
    const runInput: ConversationRunInput = {
      threadId: this.agent.threadId,
      messages: toRunMessages(historyMessages),
    }

    let currentParentId = parentId
    let assistantId: string | null = null
    let hasServerId = false
    let parts: ThreadAssistantMessagePart[] = []
    let activeTextIndex = -1
    let activeReasoningIndex = -1
    const toolIndexById = new Map<string, number>()
    const activityIndexByKey = new Map<string, number>()
    let terminalStatus: ThreadAssistantMessage['status'] | null = null

    const commitAssistant = (status: ThreadAssistantMessage['status'] = { type: 'running' }) => {
      if (assistantId === null) {
        assistantId = generateId()
        this.localMessageIds.add(assistantId)
        this.tree.addOrUpdate(currentParentId, createAssistantMessage(assistantId, [...parts], status))
        this.tree.headId = assistantId
        return
      }
      const existing = this.tree.get(assistantId)
      const base = existing?.message.role === 'assistant'
        ? existing.message
        : createAssistantMessage(assistantId, [], status)
      const updated: ThreadAssistantMessage = {
        ...base,
        content: [...parts],
        status,
      }
      this.localMessageIds.add(assistantId)
      this.tree.addOrUpdate(existing?.parentId ?? currentParentId, updated)
      this.tree.headId = assistantId
    }

    const ensureAssistant = (serverMessageId?: string) => {
      if (assistantId === null) {
        if (serverMessageId && !this.tree.has(serverMessageId)) {
          assistantId = serverMessageId
          hasServerId = true
        } else {
          assistantId = generateId()
          hasServerId = Boolean(serverMessageId)
        }
        commitAssistant({ type: 'running' })
        return
      }
      if (serverMessageId && serverMessageId !== assistantId) {
        // If current assistant is still a generated placeholder (e.g. reasoning,
        // progress, or tool calls arrived before TEXT_MESSAGE_START), adopt the
        // server message URI in place so all turn parts stay on one message.
        if (!hasServerId) {
          if (this.tree.rename(assistantId, serverMessageId)) {
            this.localMessageIds.delete(assistantId)
            this.localMessageIds.add(serverMessageId)
            assistantId = serverMessageId
          }
          hasServerId = true
          return
        }
        // Otherwise finish the prior server message and chain a new assistant message.
        commitAssistant({ type: 'complete', reason: 'unknown' })
        currentParentId = assistantId
        assistantId = this.tree.has(serverMessageId) ? generateId() : serverMessageId
        hasServerId = true
        parts = []
        activeTextIndex = -1
        activeReasoningIndex = -1
        toolIndexById.clear()
        activityIndexByKey.clear()
        commitAssistant({ type: 'running' })
      }
    }

    this.isRunning = true
    this.publish()

    try {
      for await (const event of this.agent.stream(runInput)) {
        if (token !== this.activeRunToken) break
        switch (event.type) {
          case 'RUN_STARTED':
            break
          case 'TEXT_MESSAGE_START':
            ensureAssistant(event.messageId)
            activeTextIndex = -1
            this.publish()
            break
          case 'TEXT_MESSAGE_CONTENT':
            ensureAssistant(event.messageId)
            if (activeTextIndex < 0 || parts[activeTextIndex]?.type !== 'text') {
              activeTextIndex = parts.length
              parts.push({ type: 'text', text: event.delta })
            } else {
              const prev = parts[activeTextIndex] as Extract<ThreadAssistantMessagePart, { type: 'text' }>
              parts[activeTextIndex] = { type: 'text', text: prev.text + event.delta }
            }
            commitAssistant({ type: 'running' })
            this.publish()
            break
          case 'TEXT_MESSAGE_END':
            activeTextIndex = -1
            break
          case 'REASONING_START':
          case 'REASONING_MESSAGE_START':
            ensureAssistant()
            activeReasoningIndex = -1
            break
          case 'REASONING_MESSAGE_CONTENT':
            ensureAssistant()
            if (activeReasoningIndex < 0 || parts[activeReasoningIndex]?.type !== 'reasoning') {
              activeReasoningIndex = parts.length
              parts.push({ type: 'reasoning', text: event.delta })
            } else {
              const prev = parts[activeReasoningIndex] as Extract<ThreadAssistantMessagePart, { type: 'reasoning' }>
              parts[activeReasoningIndex] = { type: 'reasoning', text: prev.text + event.delta }
            }
            commitAssistant({ type: 'running' })
            this.publish()
            break
          case 'REASONING_MESSAGE_END':
          case 'REASONING_END':
            activeReasoningIndex = -1
            break
          case 'TOOL_CALL_START': {
            ensureAssistant(event.parentMessageId)
            const part: ToolCallMessagePart = {
              type: 'tool-call',
              toolCallId: event.toolCallId,
              toolName: event.toolCallName,
              argsText: '',
              args: {},
            }
            toolIndexById.set(event.toolCallId, parts.length)
            parts.push(part)
            commitAssistant({ type: 'running' })
            this.publish()
            break
          }
          case 'TOOL_CALL_ARGS': {
            const idx = toolIndexById.get(event.toolCallId)
            if (idx !== undefined && parts[idx]?.type === 'tool-call') {
              const prev = parts[idx] as ToolCallMessagePart
              const argsText = prev.argsText + event.delta
              parts[idx] = {
                ...prev,
                argsText,
                args: parseJsonObject(argsText) as ToolCallMessagePart['args'],
              }
              commitAssistant({ type: 'running' })
              this.publish()
            }
            break
          }
          case 'TOOL_CALL_END':
            break
          case 'TOOL_CALL_RESULT': {
            const idx = toolIndexById.get(event.toolCallId)
            const result = parseJsonLoose(event.content)
            if (idx !== undefined && parts[idx]?.type === 'tool-call') {
              const prev = parts[idx] as ToolCallMessagePart
              parts[idx] = { ...prev, result }
              commitAssistant({ type: 'running' })
              this.publish()
            }
            break
          }
          case 'ACTIVITY_SNAPSHOT': {
            ensureAssistant()
            if (event.activityType === 'a2ui-surface') {
              const operations = event.content?.a2ui_operations
              if (!Array.isArray(operations)) break
              const card = a2uiCardPart(operations)
              const existingIdx = parts.findIndex(
                (part) => part.type === 'tool-call' && part.toolCallId === card.toolCallId,
              )
              if (existingIdx >= 0) parts[existingIdx] = card
              else parts.push(card)
              commitAssistant({ type: 'running' })
              this.publish()
              break
            }
            const dataPart: ThreadAssistantMessagePart = {
              type: 'data',
              name: `agui-activity/${event.activityType}`,
              data: event.content,
            }
            const key = event.messageId || `agui-activity:${event.activityType}`
            const existingIdx = activityIndexByKey.get(key)
            if (existingIdx !== undefined && existingIdx < parts.length) {
              parts[existingIdx] = dataPart
            } else {
              activityIndexByKey.set(key, parts.length)
              parts.push(dataPart)
            }
            commitAssistant({ type: 'running' })
            this.publish()
            break
          }
          case 'RUN_ERROR': {
            ensureAssistant()
            terminalStatus = { type: 'incomplete', reason: 'error', error: event.message }
            commitAssistant(terminalStatus)
            this.publish()
            this.reportError(new Error(event.message), { inlineRendered: true })
            break
          }
          case 'RUN_FINISHED': {
            if (assistantId !== null) {
              terminalStatus = event.outcome?.type === 'cancelled'
                ? { type: 'incomplete', reason: 'cancelled' }
                : { type: 'complete', reason: 'stop' }
              commitAssistant(terminalStatus)
              this.publish()
            }
            break
          }
        }
      }
    } catch (error) {
      if (token === this.activeRunToken) {
        const message = error instanceof Error ? error.message : String(error)
        ensureAssistant()
        terminalStatus = { type: 'incomplete', reason: 'error', error: message }
        commitAssistant(terminalStatus)
        this.reportError(error, { inlineRendered: true })
      }
    } finally {
      if (token === this.activeRunToken) {
        if (assistantId !== null && terminalStatus === null) {
          commitAssistant({ type: 'complete', reason: 'stop' })
        }
        this.isRunning = false
        this.publish()
      }
    }
  }
}

export type LinxConversationRuntime = AssistantRuntime & {
  importHistory: (repository: ExportedMessageRepository, options?: { preserveLocal?: boolean }) => void
}

export function useLinxConversationRuntime(options: UseLinxConversationRuntimeOptions): LinxConversationRuntime {
  const storeRef = useRef<ConversationStore | null>(null)
  if (!storeRef.current) storeRef.current = new ConversationStore(options)
  const store = storeRef.current

  useEffect(() => {
    store.updateOptions(options)
  })

  useEffect(() => {
    void store.loadHistory()
  }, [store])

  useEffect(() => () => store.teardown(), [store])

  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const runtimeRef = useRef<AssistantRuntime | null>(null)

  const attachments = options.adapters?.attachments
  const dictation = options.adapters?.dictation
  const feedback = options.adapters?.feedback
  const externalAdapters = useMemo(
    () => ({ attachments, dictation, feedback }),
    [attachments, dictation, feedback],
  )

  const externalStore = useMemo(
    () => ({
      isLoading: snapshot.isLoading,
      isRunning: snapshot.isRunning,
      messageRepository: snapshot.messageRepository,
      onNew: (message: AppendMessage) => store.append(message),
      onEdit: (message: AppendMessage) => store.append(message),
      onReload: (parentId: string | null) => store.reload(parentId),
      onCancel: () => store.cancel(),
      setMessages: (messages: readonly ThreadMessage[]) => store.applyVisibleMessages(messages),
      onImport: (messages: readonly ThreadMessage[]) => {
        const exported = runtimeRef.current?.thread.export()
        if (exported) store.importRepository(exported)
        else store.applyVisibleMessages(messages)
      },
      adapters: externalAdapters,
    }),
    [externalAdapters, snapshot, store],
  )

  const runtime = useExternalStoreRuntime(externalStore)
  runtimeRef.current = runtime
  // Publish the repository and visible list through the same host snapshot.
  // thread.import notifies subscribers before refreshing its visible list.
  return useMemo(() => Object.assign(runtime, {
    importHistory: (repository: ExportedMessageRepository, options?: { preserveLocal?: boolean }) => store.importRepository(repository, options?.preserveLocal),
  }), [runtime, store])
}
