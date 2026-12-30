import { Bell, FolderOpen, MessageCircle, UserRound } from 'lucide-react'
import { cn } from '@/lib/utils'
import { preloadMicroApp, type MicroAppId } from './micro-app-registry'

const TABS: Array<{ id: MicroAppId; label: string; icon: typeof MessageCircle }> = [
  { id: 'chat', label: '对话', icon: MessageCircle },
  { id: 'files', label: '文件', icon: FolderOpen },
  { id: 'inbox', label: '收件箱', icon: Bell },
  { id: 'me', label: '我', icon: UserRound },
]

export function compactTabFor(id: MicroAppId): MicroAppId | null {
  return TABS.some((tab) => tab.id === id) ? id : null
}

export interface CompactTabBarProps {
  activeId: MicroAppId
  onNavigate: (id: MicroAppId) => void
  inboxPendingCount?: number
}

/**
 * Narrow windows (< 700): unified 4-tab mobile PWA bar — 对话 / 文件 / 收件箱 / 我.
 * Secondary entries (项目 / 联系人 / 收藏 / 设置) live in 我 and the top-right ⋯ menu.
 */
export function CompactTabBar({ activeId, onNavigate, inboxPendingCount = 0 }: CompactTabBarProps) {
  const activeTab = compactTabFor(activeId)

  return (
    <nav
      aria-label="主导航"
      className="flex shrink-0 border-t border-border bg-layout-list-item pb-[env(safe-area-inset-bottom)] [[data-native-platform='android']_&]:pb-[max(env(safe-area-inset-bottom),20px)] [[data-keyboard-open='true']_&]:hidden"
    >
      {TABS.map((tab) => {
        const active = activeTab === tab.id
        const Icon = tab.icon
        const badgeCount = tab.id === 'inbox' ? inboxPendingCount : 0
        const accessibleName = badgeCount > 0 ? `${tab.label}，${badgeCount} 项待处理` : tab.label
        return (
          <button
            key={tab.id}
            type="button"
            aria-label={accessibleName}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative flex h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:ring-offset-0',
              active
                ? 'font-semibold text-primary shadow-[inset_0_2px_0_hsl(var(--primary))]'
                : 'text-muted-foreground hover:text-foreground',
            )}
            onPointerDown={() => preloadMicroApp(tab.id)}
            onMouseEnter={() => preloadMicroApp(tab.id)}
            onClick={() => onNavigate(tab.id)}
          >
            <span className="relative inline-flex items-center justify-center">
              <Icon className="h-5 w-5" strokeWidth={active ? 2 : 1.5} aria-hidden="true" />
              {badgeCount > 0 ? (
                <span
                  aria-hidden="true"
                  data-testid="compact-inbox-badge"
                  className="absolute -right-2.5 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground"
                >
                  {badgeCount > 99 ? '99+' : badgeCount}
                </span>
              ) : null}
            </span>
            <span>{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
