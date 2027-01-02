import { UserPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toStringArray } from '@/lib/utils'
import { useChatStore } from '../../store'
import { readMatrixRoomId } from '../../data/matrix-service'
import { hasMemberRoles } from '../../domain/chat-identity'

export interface SoloGroupInviteBannerProps {
  chat: {
    participants?: unknown
    metadata?: unknown
  } | null | undefined
  isSharedRoomChat: boolean
  selfWebId: string | null | undefined
}

export function shouldShowSoloGroupInviteBanner(input: SoloGroupInviteBannerProps): boolean {
  const { chat, isSharedRoomChat, selfWebId } = input
  if (!chat || isSharedRoomChat || !readMatrixRoomId(chat.metadata)) return false
  const participants = Array.from(new Set(toStringArray(chat.participants)))
  if (!hasMemberRoles(chat.metadata) && participants.length > 1) return false
  return participants.filter((participant) => participant && participant !== selfWebId).length === 0
}

/**
 * Unobtrusive invite CTA shown inside an owner-side Matrix group chat when the
 * owner is currently the only member, making invite links and QR codes obvious.
 */
export function SoloGroupInviteBanner(props: SoloGroupInviteBannerProps) {
  const requestInviteLinks = useChatStore((state) => state.requestInviteLinks)
  if (!shouldShowSoloGroupInviteBanner(props)) return null

  return (
    <div
      data-testid="solo-group-invite-cta"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/15 bg-primary/5 px-4 py-2.5 text-xs"
    >
      <p className="min-w-0 flex-1 leading-relaxed text-foreground">
        当前只有你一人，生成邀请链接或二维码即可拉人进群（无账号也能注册加入）。
      </p>
      <Button
        type="button"
        size="sm"
        className="h-8 shrink-0 gap-1.5 text-xs max-md:min-h-11 max-md:px-3"
        onClick={requestInviteLinks}
      >
        <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
        邀请进群
      </Button>
    </div>
  )
}
