import { useEffect, useRef } from 'react'
import { clearChatDraft, loadChatDraft, saveChatDraft, type ChatDraftScope } from '../../draft-store'

export interface UseConversationDraftOptions {
  scope: ChatDraftScope | null
  text: string
  setText: (text: string) => void
  suspended?: boolean
}

function scopeKeyOf(scope: ChatDraftScope | null): string | null {
  if (!scope) return null
  return JSON.stringify([scope.accountScope, scope.chatId, scope.threadId ?? null])
}

/**
 * Mirrors the plain-text composer state into the per-account/chat/thread draft store.
 *
 * - The first empty mount never writes over a stored draft; it restores instead.
 * - Non-empty composer text on mount is active input and is left untouched.
 * - Every later composer change is saved, so an explicit clear stays cleared and a
 *   composer cleared by sending clears the stored draft too. Send/failure lifecycle
 *   remains owned by assistant-ui; this hook never sends.
 * - Suspended scopes (pending handoff, attachments, dictation) neither restore over
 *   nor persist while suspended.
 */
export function useConversationDraft({ scope, text, setText, suspended = false }: UseConversationDraftOptions) {
  const scopeKey = scopeKeyOf(scope)
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const setTextRef = useRef(setText)
  setTextRef.current = setText
  const suspendedRef = useRef(suspended)
  suspendedRef.current = suspended

  const initializedRef = useRef(false)
  const activeScopeKeyRef = useRef<string | null>(null)
  const observedTextRef = useRef('')
  const restoredTextRef = useRef<string | null>(null)
  const lastEffectRef = useRef<{ scopeKey: string | null; text: string; suspended: boolean } | null>(null)

  useEffect(() => {
    const lastEffect = lastEffectRef.current
    if (lastEffect && lastEffect.scopeKey === scopeKey && lastEffect.text === text && lastEffect.suspended === suspended) {
      return
    }
    lastEffectRef.current = { scopeKey, text, suspended }

    const currentScope = scopeRef.current
    if (!scopeKey || !currentScope) {
      const firstMount = !initializedRef.current
      const wasInScope = activeScopeKeyRef.current !== null
      initializedRef.current = true
      activeScopeKeyRef.current = null
      restoredTextRef.current = null
      if (!firstMount && wasInScope) {
        // Logging out drops the previous identity's in-memory text without touching storage.
        observedTextRef.current = ''
        if (text !== '') setTextRef.current('')
        return
      }
      observedTextRef.current = text
      return
    }

    if (activeScopeKeyRef.current !== scopeKey) {
      const firstMount = !initializedRef.current
      initializedRef.current = true
      activeScopeKeyRef.current = scopeKey
      restoredTextRef.current = null
      if (firstMount) {
        // First mount: keep active input, and never write the empty initial value.
        observedTextRef.current = text
        if (suspendedRef.current || text !== '') return
      } else {
        // A different account/chat/thread must never inherit the old composer text.
        observedTextRef.current = ''
        if (suspendedRef.current) {
          if (text !== '') setTextRef.current('')
          return
        }
      }
      const saved = loadChatDraft(currentScope)
      observedTextRef.current = saved
      if (saved) {
        restoredTextRef.current = saved
        setTextRef.current(saved)
      } else if (text !== '') {
        setTextRef.current('')
      }
      return
    }

    if (suspendedRef.current) return
    if (text === observedTextRef.current) return
    const previousText = observedTextRef.current
    observedTextRef.current = text
    if (restoredTextRef.current !== null) {
      const restored = restoredTextRef.current
      restoredTextRef.current = null
      if (text === restored) return
    }
    if (text === '') {
      const persisted = loadChatDraft(currentScope)
      if (persisted === '' || persisted === previousText) {
        clearChatDraft(currentScope)
      }
    } else {
      saveChatDraft(currentScope, text)
    }
  }, [scopeKey, suspended, text])
}
