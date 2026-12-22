/**
 * Hosts the chat's dialogs (项目记忆 / 附件 / 产物 / 素材 / 分享 / 截图记录 / 语音对话).
 * Lazily mounts the dialog bundle only when a dialog is actually opened so chat
 * initial load and token streaming stay lean.
 */
import { Suspense, lazy, useEffect, type Dispatch, type SetStateAction } from 'react'
import type { Session } from '@inrupt/solid-client-authn-browser'
import type { SolidDatabase } from '@undefineds.co/models'
import type { Attachment } from '@/lib/vendor/xpod-chatkit'
import type { LocalChatKitFetch } from '../../services/chatkit-local/fetch-handler'
import { useWorkbenchDialogs } from './workbench-dialogs'

const LazyConversationDialogsHost = lazy(() =>
  import('./ConversationDialogsHost').then((mod) => ({ default: mod.ConversationDialogsHost })),
)

export interface ConversationDialogsProps {
  session: Session
  db: SolidDatabase | null | undefined
  podBaseUrl: string | null
  localFetch: LocalChatKitFetch
  authFetch: Session['fetch']
  chatId: string
  threadId: string
  threadTitle?: string
  sendDisabled: boolean
  threadAttachments: Attachment[]
  setThreadAttachments: Dispatch<SetStateAction<Attachment[]>>
  refresh: () => void
}

export function ConversationDialogs(props: ConversationDialogsProps) {
  const active = useWorkbenchDialogs((state) => state.active)
  const close = useWorkbenchDialogs((state) => state.close)
  // A dialog never outlives the chat it was opened for.
  useEffect(() => () => close(), [props.chatId, props.threadId, close])

  if (!active) return null

  return (
    <Suspense fallback={null}>
      <LazyConversationDialogsHost {...props} />
    </Suspense>
  )
}
