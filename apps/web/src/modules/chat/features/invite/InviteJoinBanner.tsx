import { useState } from 'react'
import { Download, Smartphone, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { usePwaEnvironment } from '@/lib/pwa/pwa-runtime'
import { PwaGuideDialog } from '@/modules/layout/PwaGuideDialog'
import {
  LINX_RELEASES_LATEST_URL,
  dismissInviteJoinBanner,
  isInviteJoinBannerPending,
} from '../../data/matrix-room-invites'

export interface InviteJoinBannerProps {
  chatId: string | null | undefined
}

/**
 * Dismissible one-time banner displayed inside a group chat right after joining via an invite link.
 * Mobile users open the existing PWA guide; desktop users open the latest desktop release.
 */
export function InviteJoinBanner({ chatId }: InviteJoinBannerProps) {
  const { env } = usePwaEnvironment()
  const [dismissedForChat, setDismissedForChat] = useState<string | null>(null)
  const [pwaGuideOpen, setPwaGuideOpen] = useState(false)

  const visible = Boolean(
    chatId
      && dismissedForChat !== chatId
      && !env.isNativeApp
      && !env.isStandalone
      && isInviteJoinBannerPending(chatId),
  )

  if (!visible || !chatId) return null

  const handleDismiss = () => {
    dismissInviteJoinBanner(chatId)
    setDismissedForChat(chatId)
  }

  return (
    <>
      <div
        data-testid="invite-join-banner"
        role="status"
        className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-2 text-xs"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2 text-muted-foreground">
          {env.isMobile ? (
            <Smartphone className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <Download className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="line-clamp-2 leading-snug">
            {env.isMobile
              ? '已加入群聊。将 LinX 添加到主屏幕，随时接收群消息提醒。'
              : '已加入群聊。下载 LinX 桌面客户端，获得更稳定的多端协作体验。'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {env.isMobile ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs max-md:min-h-11"
              onClick={() => setPwaGuideOpen(true)}
            >
              添加到主屏幕
            </Button>
          ) : (
            <Button asChild size="sm" variant="outline" className="h-7 px-2.5 text-xs max-md:min-h-11">
              <a href={LINX_RELEASES_LATEST_URL} target="_blank" rel="noreferrer">
                下载 LinX
              </a>
            </Button>
          )}
          <button
            type="button"
            aria-label="关闭提示"
            onClick={handleDismiss}
            className="inline-flex items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-muted/60 hover:text-foreground max-md:min-h-11 max-md:min-w-11"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <PwaGuideDialog open={pwaGuideOpen} onOpenChange={setPwaGuideOpen} />
    </>
  )
}
