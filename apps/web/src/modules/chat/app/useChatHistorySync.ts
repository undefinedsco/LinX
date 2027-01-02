import { useEffect, useRef, useState } from 'react'
import { useChatStore } from '../store'

export const LINX_CHAT_NAV_STATE_KEY = '__linxChatNav'

const COMPACT_VIEWPORT_QUERY = '(max-width: 699px)'
const DESKTOP_VIEWPORT_QUERY = '(min-width: 700px)'

export type ChatNavLevel = 1 | 2 | 3

export interface ChatNavHistoryPayload {
  chatId: string
  threadId: string | null
}

export interface ChatNavSnapshot {
  level: ChatNavLevel
  chatId: string | null
  threadId: string | null
}

export interface UseChatHistorySyncOptions {
  isCompact: boolean
  selectedChatId: string | null
  selectedThreadId: string | null
  isMultiSessionWorker: boolean
}

export interface NavigateChatBackOptions {
  isCompact: boolean
  backToSessionList?: boolean
  selectChat: (id: string | null, options?: { resetThread?: boolean }) => void
  selectThread: (id: string | null) => void
}

export function readIsCompactViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  if (window.matchMedia(DESKTOP_VIEWPORT_QUERY).matches) return false
  return window.matchMedia(COMPACT_VIEWPORT_QUERY).matches
}

export function useCompactViewport(): boolean {
  const [isCompactViewport, setIsCompactViewport] = useState(readIsCompactViewport)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const compactQuery = window.matchMedia(COMPACT_VIEWPORT_QUERY)
    const desktopQuery = window.matchMedia(DESKTOP_VIEWPORT_QUERY)
    const update = () => setIsCompactViewport(readIsCompactViewport())
    update()
    compactQuery.addEventListener?.('change', update)
    desktopQuery.addEventListener?.('change', update)
    return () => {
      compactQuery.removeEventListener?.('change', update)
      desktopQuery.removeEventListener?.('change', update)
    }
  }, [])

  return isCompactViewport
}

export function resolveChatNavLevel(state: {
  selectedChatId: string | null
  selectedThreadId: string | null
  isMultiSessionWorker: boolean
}): ChatNavLevel {
  if (!state.selectedChatId) return 1
  if (state.isMultiSessionWorker && !state.selectedThreadId) return 2
  return 3
}

export function readChatNavHistoryState(
  state: unknown = typeof window !== 'undefined' ? window.history.state : null,
): ChatNavHistoryPayload | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null
  const candidate = (state as Record<string, unknown>)[LINX_CHAT_NAV_STATE_KEY]
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
  const raw = candidate as Record<string, unknown>
  if (typeof raw.chatId !== 'string' || raw.chatId.length === 0) return null
  const threadId = typeof raw.threadId === 'string' && raw.threadId.length > 0 ? raw.threadId : null
  return { chatId: raw.chatId, threadId }
}

function cloneBaseHistoryState(state: unknown): Record<string, unknown> {
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    return { ...(state as Record<string, unknown>) }
  }
  return {}
}

function buildNextHistoryState(payload: ChatNavHistoryPayload): Record<string, unknown> {
  return {
    ...cloneBaseHistoryState(window.history.state),
    [LINX_CHAT_NAV_STATE_KEY]: payload,
  }
}

/**
 * Shared handler for in-app compact back buttons (`<ChevronLeft />`).
 * When the current history entry was pushed by `useChatHistorySync`, delegates
 * to `window.history.back()` so browser history stays clean with no dangling
 * forward entries; otherwise clears Zustand state directly.
 */
export function navigateChatBack({
  isCompact,
  backToSessionList = false,
  selectChat,
  selectThread,
}: NavigateChatBackOptions): boolean {
  if (
    isCompact
    && typeof window !== 'undefined'
    && readChatNavHistoryState(window.history.state) !== null
  ) {
    window.history.back()
    return true
  }
  if (backToSessionList) {
    selectThread(null)
  } else {
    selectChat(null)
  }
  return false
}

/**
 * Synchronizes compact/mobile `/chat` navigation depth (Level 1 / 2 / 3) with
 * `window.history.pushState` and `popstate` so native iOS left-edge swipe-back
 * and Android hardware back step back one level instead of jumping out of `/chat`.
 *
 * Preserves all existing `window.history.state` keys (e.g. TanStack Router's
 * `__TSR_index` and `key`) and keeps `window.location.href` untouched.
 * Completely a no-op on desktop (non-compact) viewports.
 */
export function useChatHistorySync({
  isCompact,
  selectedChatId,
  selectedThreadId,
  isMultiSessionWorker,
}: UseChatHistorySyncOptions): void {
  const selectChat = useChatStore((state) => state.selectChat)
  const selectThread = useChatStore((state) => state.selectThread)

  const latestRef = useRef({
    selectedChatId,
    selectedThreadId,
    isMultiSessionWorker,
    selectChat,
    selectThread,
  })
  latestRef.current = {
    selectedChatId,
    selectedThreadId,
    isMultiSessionWorker,
    selectChat,
    selectThread,
  }

  const lastSyncedRef = useRef<ChatNavSnapshot | null>(null)
  const pendingPopstateRef = useRef<{ chatId: string | null; threadId: string | null } | null>(null)

  useEffect(() => {
    if (!isCompact || typeof window === 'undefined') {
      lastSyncedRef.current = null
      pendingPopstateRef.current = null
      return undefined
    }

    const handlePopState = (event: PopStateEvent) => {
      const target = readChatNavHistoryState(event.state)
      const current = latestRef.current

      if (!target) {
        if (current.selectedChatId !== null || current.selectedThreadId !== null) {
          pendingPopstateRef.current = { chatId: null, threadId: null }
          current.selectChat(null)
        } else {
          pendingPopstateRef.current = null
          lastSyncedRef.current = { level: 1, chatId: null, threadId: null }
        }
        return
      }

      const targetChatId = target.chatId
      const targetThreadId = target.threadId

      if (current.selectedChatId === targetChatId && current.selectedThreadId === targetThreadId) {
        pendingPopstateRef.current = null
        lastSyncedRef.current = {
          level: resolveChatNavLevel({
            selectedChatId: targetChatId,
            selectedThreadId: targetThreadId,
            isMultiSessionWorker: current.isMultiSessionWorker,
          }),
          chatId: targetChatId,
          threadId: targetThreadId,
        }
        return
      }

      pendingPopstateRef.current = { chatId: targetChatId, threadId: targetThreadId }

      if (current.selectedChatId !== targetChatId) {
        current.selectChat(targetChatId, { resetThread: true })
        if (targetThreadId !== null) {
          current.selectThread(targetThreadId)
        }
      } else {
        current.selectThread(targetThreadId)
      }
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [isCompact])

  useEffect(() => {
    if (!isCompact || typeof window === 'undefined') {
      lastSyncedRef.current = null
      pendingPopstateRef.current = null
      return
    }

    const level = resolveChatNavLevel({
      selectedChatId,
      selectedThreadId,
      isMultiSessionWorker,
    })
    const current: ChatNavSnapshot = {
      level,
      chatId: selectedChatId,
      threadId: selectedChatId ? selectedThreadId : null,
    }

    const pendingPop = pendingPopstateRef.current
    if (pendingPop) {
      if (pendingPop.chatId === current.chatId && pendingPop.threadId === current.threadId) {
        pendingPopstateRef.current = null
        lastSyncedRef.current = current
      }
      return
    }

    const prev = lastSyncedRef.current
    if (!prev) {
      lastSyncedRef.current = current
      return
    }

    if (
      current.level > prev.level
      && current.chatId !== null
    ) {
      window.history.pushState(
        buildNextHistoryState({ chatId: current.chatId, threadId: current.threadId }),
        '',
        window.location.href,
      )
      lastSyncedRef.current = current
      return
    }

    if (
      current.level === prev.level
      && current.level > 1
      && current.chatId !== null
      && (current.chatId !== prev.chatId || current.threadId !== prev.threadId)
    ) {
      const existingNav = readChatNavHistoryState(window.history.state)
      if (existingNav) {
        window.history.replaceState(
          buildNextHistoryState({ chatId: current.chatId, threadId: current.threadId }),
          '',
          window.location.href,
        )
      }
      lastSyncedRef.current = current
      return
    }

    lastSyncedRef.current = current
  }, [isCompact, isMultiSessionWorker, selectedChatId, selectedThreadId])
}
