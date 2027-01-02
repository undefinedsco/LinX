import {
  Bot,
  Compass,
  Cpu,
  FolderKanban,
  LogOut,
  MoreHorizontal,
  QrCode,
  Settings,
  Smartphone,
  Star,
  UserRound,
  Users,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useCompactMoreMenuExtras } from '@/components/layout/compact-more-menu-extras'
import { usePwaEnvironment } from '@/lib/pwa/pwa-runtime'
import { formatShortVersion, getRunningBuildVersionInfo } from '@/lib/pwa/version-update'
import type { MicroAppId } from './micro-app-registry'

export interface CompactMoreMenuProps {
  onNavigate: (id: MicroAppId) => void
  onOpenDeviceApprove: () => void
  onOpenPwaGuide: () => void
  onOpenAgentMethod: () => void
  onOpenSettings: () => void
  onSignOut: () => void
}

/**
 * Narrow-viewport utility menu (⋯): holds secondary and demoted entries so the
 * mobile bottom bar stays strictly focused on 对话 / 文件 / 收件箱 / 我.
 */
export function CompactMoreMenu({
  onNavigate,
  onOpenDeviceApprove,
  onOpenPwaGuide,
  onOpenAgentMethod,
  onOpenSettings,
  onSignOut,
}: CompactMoreMenuProps) {
  const { env } = usePwaEnvironment()
  const { extras } = useCompactMoreMenuExtras()
  const runningVersionLabel = formatShortVersion(getRunningBuildVersionInfo()?.version)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            'relative h-9 w-9 rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground max-md:h-11 max-md:w-11',
            extras?.active && 'text-primary',
          )}
          aria-label="更多功能与设备"
          title="更多"
        >
          <MoreHorizontal className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          {extras?.active ? (
            <span
              data-testid="compact-more-active-dot"
              aria-hidden="true"
              className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary max-md:right-2 max-md:top-2"
            />
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52" align="end" sideOffset={8}>
        {extras?.content ? (
          <>
            {extras.content}
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem onSelect={() => onNavigate('projects')} className="cursor-pointer">
          <FolderKanban className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>项目</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onNavigate('contacts')} className="cursor-pointer">
          <Users className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>联系人</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onNavigate('favorites')} className="cursor-pointer">
          <Star className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>收藏</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenSettings} className="cursor-pointer">
          <Settings className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>设置</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenAgentMethod} className="cursor-pointer">
          <Compass className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>助手习惯与指令</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          设备与移动端
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onNavigate('tasks')} className="cursor-pointer">
          <Cpu className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>设备与后台任务</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenDeviceApprove} className="cursor-pointer">
          <QrCode className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>设备扫码接入</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenPwaGuide} className="cursor-pointer">
          <Smartphone className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>{env.isNativeApp ? '通知提醒' : '添加到主屏幕与通知'}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onNavigate('model-services')} className="cursor-pointer">
          <Bot className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>模型连接</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onNavigate('profile')} className="cursor-pointer">
          <UserRound className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>个人资料</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSignOut} className="cursor-pointer">
          <LogOut className="mr-2 h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>退出登录</span>
        </DropdownMenuItem>
        {runningVersionLabel ? (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1 text-[11px] text-muted-foreground">
              LinX {runningVersionLabel}
            </div>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
