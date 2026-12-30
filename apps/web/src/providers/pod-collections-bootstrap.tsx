import { useEffect, useRef, type ReactNode } from 'react'
import { clearAssistantSetupFailure, reportAssistantSetupFailure } from '@/modules/login/assistant-setup'
import type { SolidDatabase } from '@undefineds.co/models'
import { queryClient } from './query-provider'
import { useSolidDatabase } from './solid-database-provider'
import {
  chatCollection,
  chatOps,
  configureChatContactsPort,
  initializeChatCollections,
  LINX_DEFAULT_SECRETARY,
  threadCollection,
  type LinxWelcomeResult,
} from '@/modules/chat/collections'
import { createMatrixGroupRoom, loadMatrixChatRow, loadMatrixThreadRow, readMatrixRoomId } from '@/modules/chat/matrix-service'
import { markInviteJoinBannerPending } from '@/modules/chat/data/matrix-room-invites'
import {
  clearPendingSharedRoomJoin,
  readPendingSharedRoomJoin,
  rememberSharedRoom,
  sharedRoomIndexFromChat,
} from '@/modules/chat/data/shared-room-index'
import { useChatStore } from '@/modules/chat/store'
import {
  agentCollection,
  configureContactsChatPort,
  contactCollection,
  initializeContactCollections,
} from '@/modules/contacts/data/collections'
import { favoriteOps, initializeFavoriteCollections } from '@/modules/favorites/collections'
import { filesOps, initializeFilesCollections } from '@/modules/files/collections'
import { inboxOps, initializeInboxCollections } from '@/modules/inbox/collections'
import { initializeOverviewCollections } from '@/modules/overview'
import { initializeSymphonyControlCollections, symphonyControlOps } from '@/modules/symphony/collections'

interface PodCollectionsBootstrapProps {
  children?: ReactNode
}

function useSelectChat() {
  return useChatStore((state) => state.selectChat)
}

export function PodCollectionsBootstrap({ children }: PodCollectionsBootstrapProps) {
  const { db } = useSolidDatabase()
  const lastStartedRef = useRef<SolidDatabase | null>(null)
  // Xpod's streaming notification endpoint currently uses one long-lived
  // connection per collection. Opening every product collection during login
  // callback, root redirect, or Chat can exhaust the browser's per-origin
  // connection pool (HTTP/1.1 6-socket cap) and stall ordinary Pod reads/writes
  // and connectivity probes. Keep only Chat's live channels on chat-default
  // boot routes; other modules establish their channels when entered directly.
  const isChatRoute = typeof window !== 'undefined' && isChatDefaultBootRoute(window.location.pathname)

  configureChatContactsPort({ agentCollection, contactCollection })
  configureContactsChatPort({
    chatCollection,
    threadCollection,
    useSelectChat,
    createMatrixGroupRoom,
    loadMatrixChatRow,
    loadMatrixThreadRow,
  })

  startCollectionBinding('contacts', () => initializeContactCollections(db))

  useEffect(() => {
    initializeFavoriteCollections(db)
    initializeFilesCollections(db)
    initializeInboxCollections(db)
    startCollectionBinding('overview', () => initializeOverviewCollections(db))
    initializeSymphonyControlCollections(db)

    if (!db || isChatRoute) {
      return
    }

    let cancelled = false
    let unsubscribeFavorites: (() => void) | null = null
    let unsubscribeFiles: (() => void) | null = null
    let unsubscribeInbox: (() => void) | null = null
    let unsubscribeSymphony: (() => void) | null = null

    void filesOps.subscribeToPod()
      .then((nextUnsubscribe) => {
        if (cancelled) {
          nextUnsubscribe()
          return
        }
        unsubscribeFiles = nextUnsubscribe
      })
      .catch((error) => {
        console.warn('[PodCollectionsBootstrap] Failed to subscribe files collections:', error)
      })

    void favoriteOps.subscribeToPod()
      .then((nextUnsubscribe) => {
        if (cancelled) {
          nextUnsubscribe()
          return
        }
        unsubscribeFavorites = nextUnsubscribe
      })
      .catch((error) => {
        console.warn('[PodCollectionsBootstrap] Failed to subscribe favorite collection:', error)
      })

    void inboxOps.subscribeToPod()
      .then((nextUnsubscribe) => {
        if (cancelled) {
          nextUnsubscribe()
          return
        }
        unsubscribeInbox = nextUnsubscribe
      })
      .catch((error) => {
        console.warn('[PodCollectionsBootstrap] Failed to subscribe inbox collections:', error)
      })

    void symphonyControlOps.subscribeToPod()
      .then((nextUnsubscribe) => {
        if (cancelled) {
          nextUnsubscribe()
          return
        }
        unsubscribeSymphony = nextUnsubscribe
      })
      .catch((error) => {
        console.warn('[PodCollectionsBootstrap] Failed to subscribe Symphony control collections:', error)
      })

    return () => {
      cancelled = true
      unsubscribeFavorites?.()
      unsubscribeFiles?.()
      unsubscribeInbox?.()
      unsubscribeSymphony?.()
    }
  }, [db, isChatRoute])

  useEffect(() => {
    if (!db) {
      lastStartedRef.current = null
      void initializeChatCollections(null).catch((error) => {
        console.warn('[PodCollectionsBootstrap] Failed to unbind chat collections:', error)
      })
      return
    }

    let cancelled = false
    let unsubscribe: (() => void) | null = null
    const started = lastStartedRef.current
    const force = !!started && started !== db

    lastStartedRef.current = db

    const isCurrentBootstrap = () => !cancelled && lastStartedRef.current === db
    const applyWelcomeResult = (result: LinxWelcomeResult | null) => {
      if (!result) return
      selectInitialSecretary(result.chatId, result.threadId)
      if (!result.created) return
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['chats'] }),
        queryClient.invalidateQueries({ queryKey: ['chats', result.chatId, 'threads'] }),
      ]).catch((error) => {
        console.warn('[PodCollectionsBootstrap] Failed to refresh LinX welcome queries:', error)
      })
    }

    void initializeChatCollections(db)
      .then(async () => {
        if (!isCurrentBootstrap()) return

        chatOps.stageLinxDefaultSecretary(db)
        const stagedThread = chatOps.stageLinxDefaultSecretaryThread(db)
        selectInitialSecretary(LINX_DEFAULT_SECRETARY.chatId, stagedThread?.id)

        const pendingSharedRoom = readPendingSharedRoomJoin()
        if (pendingSharedRoom) {
          try {
            const existingRows = Array.from(chatCollection.state.values()) as Array<{
              id: string
              metadata?: Record<string, unknown> | null
            }>
            const existingMatch = existingRows.find((row) => (
              readMatrixRoomId(row.metadata) === pendingSharedRoom.roomId
              || sharedRoomIndexFromChat(row)?.roomId === pendingSharedRoom.roomId
            ))
            if (existingMatch) {
              clearPendingSharedRoomJoin()
              useChatStore.getState().selectChat(existingMatch.id)
            } else {
              const saved = await rememberSharedRoom(pendingSharedRoom, existingRows)
              clearPendingSharedRoomJoin()
              markInviteJoinBannerPending(saved.id)
              useChatStore.getState().selectChat(saved.id)
            }
          } catch (error) {
            console.warn('[PodCollectionsBootstrap] Failed to apply pending shared room join:', error)
          }
        }

        const subscriptionPromise = chatOps.subscribeToPod()
          .then((nextUnsubscribe) => {
            if (!isCurrentBootstrap()) {
              nextUnsubscribe()
              return
            }
            unsubscribe = nextUnsubscribe
          })
          .catch((error) => {
            console.warn('[PodCollectionsBootstrap] Failed to subscribe chat collections:', error)
          })

        const result = await chatOps.ensureLinxWelcome({ force })
        if (isCurrentBootstrap()) {
          clearAssistantSetupFailure()
          applyWelcomeResult(result)
        }
        await subscriptionPromise
      })
      .catch((cause) => {
        if (!isCurrentBootstrap()) return

        const nextError = cause instanceof Error ? cause : new Error(String(cause))
        if (!isRecoverableSecretaryBootstrapTimeout(cause)) {
          console.warn('[PodCollectionsBootstrap] Failed to prepare LinX welcome:', nextError)
          // S6b: tell the user once, with one action that runs the setup again.
          reportAssistantSetupFailure({
            detail: nextError.message,
            retry: () => {
              void chatOps.ensureLinxWelcome({ force: true })
                .then(() => clearAssistantSetupFailure())
                .catch((retryError) => reportAssistantSetupFailure({
                  detail: retryError instanceof Error ? retryError.message : String(retryError),
                }))
            },
          })
        }
        void queryClient.invalidateQueries({ queryKey: ['chats'] }).catch((error) => {
          console.warn('[PodCollectionsBootstrap] Failed to refresh chats after LinX welcome failure:', error)
        })
      })

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [db])

  return <>{children}</>
}

function isRecoverableSecretaryBootstrapTimeout(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false
  const error = cause as { kind?: unknown; name?: unknown; recoverable?: unknown }
  return error.kind === 'timeout'
    && error.name === 'SecretaryBootstrapTimeoutError'
    && error.recoverable === true
}

function startCollectionBinding(label: string, initialize: () => void | Promise<void>): void {
  try {
    void Promise.resolve(initialize()).catch((error) => {
      console.warn(`[PodCollectionsBootstrap] Failed to bind ${label} collections:`, error)
    })
  } catch (error) {
    console.warn(`[PodCollectionsBootstrap] Failed to bind ${label} collections:`, error)
  }
}

function isChatDefaultBootRoute(pathname: string): boolean {
  return pathname === '/'
    || pathname.startsWith('/chat')
    || pathname.startsWith('/auth')
}

function isCompactViewport(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(max-width: 699px)').matches
}

function selectInitialSecretary(chatId: string, threadId?: string): void {
  const state = useChatStore.getState()
  // Compact mobile uses WeChat-style two-level navigation: stay on the chat list
  // at boot, but still remember the staged/resolved thread so tapping the chat
  // opens the conversation immediately without waiting on another round-trip.
  if (isCompactViewport()) {
    if (threadId) {
      state.rememberChatThread?.(chatId, threadId)
    }
    return
  }

  const shouldSelectChat = !state.selectedChatId || state.selectedChatId === chatId

  if (!shouldSelectChat) {
    return
  }

  if (!state.selectedChatId) {
    state.selectChat(chatId)
  }

  if (threadId && !useChatStore.getState().selectedThreadId) {
    useChatStore.getState().selectThread(threadId)
  }
}
