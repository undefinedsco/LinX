import { isSharedRoomChatRow } from '../../data/shared-room-runtime'
import { isMultiSessionWorkerChat, type HostSessionMetadataCandidate } from '../../domain/host-session-chat'

/**
 * Single source of truth for whether a chat opens on the WeChat-style Level 2
 * session list instead of a merged conversation timeline.
 *
 * Strictly metadata-driven via `isMultiSessionWorkerChat` — never matches
 * harness names, IDs, or filenames.
 */
export function resolveIsMultiSessionWorkerChat(
  chat: (HostSessionMetadataCandidate & {
    id: string
    metadata?: Record<string, unknown> | null
    title?: string | null
  }) | null | undefined,
  threads?: ReadonlyArray<HostSessionMetadataCandidate> | null,
  options?: { isSecretary?: boolean },
): boolean {
  if (!chat || options?.isSecretary) return false
  if (isSharedRoomChatRow(chat)) return false
  return isMultiSessionWorkerChat(chat, threads)
}
