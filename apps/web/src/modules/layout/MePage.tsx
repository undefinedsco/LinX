import { useMemo } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  ChevronRight,
  FolderKanban,
  LogOut,
  Settings,
  Star,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { requestSwitchAccount } from '@/modules/login/login-utils'
import { profileInitial, useAuthenticatedAvatar } from '@/modules/profile/avatar'
import { readProfile } from '@/modules/profile/collections'
import { accountHandle } from '@/modules/profile/domain/account-handle'
import { profileDisplayName, readProfileValues } from '@/modules/profile/domain/profile-fields'
import type { SpaceAttention, SpaceAttentionAction } from '@/modules/profile/domain/space-status'
import { ProfileEditorPage } from '@/modules/profile/ProfileEditorPage'
import { useSpaceStatus } from '@/modules/profile/useSpaceStatus'
import { useSettingsStore } from '@/modules/settings/app/store'
import { useSession } from '@/providers/solid-session-context'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import type { MicroAppId, MicroAppPaneProps } from './micro-app-registry'
import { useShellStore } from './shell-store'

function useMePaneModel() {
  const navigate = useNavigate()
  const { session } = useSession()
  const { db } = useSolidDatabase()
  const webId = session.info.webId || ''
  const space = useSpaceStatus()
  const selectSettingsSection = useSettingsStore((state) => state.selectSection)
  const showSettingsList = useSettingsStore((state) => state.showSectionList)
  const setSignOutOpen = useShellStore((state) => state.setSignOutOpen)
  const { data: profile } = useQuery({
    queryKey: ['profile', webId],
    queryFn: async () => (db && webId ? await readProfile(db, webId) : null),
    enabled: !!db && !!webId,
  })
  const values = useMemo(() => readProfileValues(profile as Record<string, unknown> | null | undefined), [profile])
  const name = profileDisplayName(values)
  const handle = accountHandle(webId)
  const avatar = useAuthenticatedAvatar(values.avatar, session.fetch)

  const go = (id: MicroAppId) => void navigate({ to: '/$microAppId', params: { microAppId: id } })
  // Plain 设置 opens the section list; a problem row jumps straight to its section.
  const openSettings = (section?: 'space' | 'runtime') => {
    if (section) selectSettingsSection(section)
    else showSettingsList()
    go('settings')
  }
  const attentionActions: Record<SpaceAttentionAction, () => void> = {
    'open-space-settings': () => openSettings('space'),
    'open-local-service': () => openSettings('runtime'),
    'connect-ai': () => go('model-services'),
  }

  return {
    name,
    handle,
    avatar,
    attention: space.attention,
    go,
    openSettings,
    runAttentionAction: (action: SpaceAttentionAction) => attentionActions[action](),
    switchAccount: requestSwitchAccount,
    openSignOut: () => setSignOutOpen(true),
  }
}

function MeSeparator() {
  return <div role="separator" className="mx-2 my-1.5 h-px bg-border/60" />
}

function MeGroupLabel({ children }: { children: string }) {
  return <div className="px-3 pb-0.5 pt-1 text-xs text-muted-foreground">{children}</div>
}

function MeNavItem({
  icon: Icon,
  label,
  selected = false,
  onClick,
}: {
  icon: LucideIcon
  label: string
  selected?: boolean
  onClick?: () => void
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-current={selected ? 'page' : undefined}
      data-selected={selected}
      className={cn(
        'h-10 w-full justify-start gap-3 rounded-lg px-3 text-left',
        selected ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50',
      )}
      onClick={onClick}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
    </Button>
  )
}

function MeAttentionRow({
  attention,
  onAction,
}: {
  attention: SpaceAttention
  onAction: (action: SpaceAttentionAction) => void
}) {
  return (
    <div
      role="status"
      className="flex min-h-10 items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs text-foreground"
    >
      <span className="min-w-0 flex-1">{attention.message}</span>
      {attention.action ? (
        <button
          type="button"
          className="shrink-0 font-semibold text-primary hover:underline"
          onClick={() => onAction(attention.action!.id)}
        >
          {attention.action.label}
        </button>
      ) : null}
    </div>
  )
}

/**
 * Desktop left pane for 我, isomorphic to SettingsListPane.
 * Desktop rail already carries 项目 / 联系人 / 收藏, so this pane focuses on
 * 个人资料 and account actions while MeContentPane embeds ProfileEditorPage.
 */
export function MeListPane(_props: MicroAppPaneProps) {
  const me = useMePaneModel()
  const { previewUrl, failed, markFailed } = me.avatar

  return (
    <div className="flex h-full flex-col bg-layout-list-item">
      <div className="flex h-12 shrink-0 items-center border-b border-border bg-layout-list-header px-3">
        <h2 className="truncate text-sm font-semibold text-foreground">我</h2>
      </div>

      <div className="flex shrink-0 items-center gap-3 border-b border-border/60 px-3 py-3">
        <Avatar className="h-10 w-10 rounded-lg">
          {previewUrl && !failed ? <AvatarImage src={previewUrl} alt={me.name} className="object-cover" onError={markFailed} /> : null}
          <AvatarFallback className="!rounded-lg bg-accent text-base font-semibold text-foreground">
            {profileInitial(me.name)}
          </AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold text-foreground">{me.name}</span>
          <span className="truncate text-xs text-muted-foreground">{me.handle}</span>
        </div>
      </div>

      <nav aria-label="我的分类" className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        <MeNavItem icon={UserRound} label="个人资料" selected />
        {me.attention ? (
          <>
            <MeSeparator />
            <MeAttentionRow attention={me.attention} onAction={me.runAttentionAction} />
          </>
        ) : null}
        <MeSeparator />
        <MeGroupLabel>账号</MeGroupLabel>
        <MeNavItem icon={Settings} label="设置" onClick={() => me.openSettings()} />
        <MeNavItem icon={ArrowLeftRight} label="切换账号" onClick={me.switchAccount} />
        <MeNavItem icon={LogOut} label="退出登录" onClick={me.openSignOut} />
      </nav>
    </div>
  )
}

/**
 * S5b 我 (compact / mobile): unified header + identity row + flat icon-list
 * aligned with SettingsNavigation. A space problem adds one inline status row.
 */
export function MePage({ compactNavigation }: MicroAppPaneProps) {
  const me = useMePaneModel()
  const { previewUrl, failed, markFailed } = me.avatar

  return (
    <div className="flex h-full min-h-0 flex-col bg-layout-list-item">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-layout-list-header px-3">
        <h1 className="truncate text-sm font-semibold text-foreground">我</h1>
        {compactNavigation}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <button
          type="button"
          onClick={() => me.go('profile')}
          className="flex w-full shrink-0 items-center gap-3 border-b border-border/60 px-4 py-3.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:ring-offset-0"
        >
          <Avatar className="h-11 w-11 rounded-lg">
            {previewUrl && !failed ? <AvatarImage src={previewUrl} alt={me.name} className="object-cover" onError={markFailed} /> : null}
            <AvatarFallback className="!rounded-lg bg-accent text-lg font-semibold text-foreground">
              {profileInitial(me.name)}
            </AvatarFallback>
          </Avatar>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-semibold text-foreground">{me.name}</span>
            <span className="truncate text-xs text-muted-foreground">{me.handle}</span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70" aria-hidden="true" />
        </button>

        <nav aria-label="我的分类" className="flex flex-1 flex-col gap-0.5 p-2">
          <MeNavItem icon={FolderKanban} label="项目" onClick={() => me.go('projects')} />
          <MeNavItem icon={Users} label="联系人" onClick={() => me.go('contacts')} />
          <MeNavItem icon={Star} label="收藏" onClick={() => me.go('favorites')} />
          <MeSeparator />
          <MeNavItem icon={Settings} label="设置" onClick={() => me.openSettings()} />
          <MeSeparator />
          <MeNavItem icon={ArrowLeftRight} label="切换账号" onClick={me.switchAccount} />
          <MeNavItem icon={LogOut} label="退出登录" onClick={me.openSignOut} />
          {me.attention ? (
            <>
              <MeSeparator />
              <MeAttentionRow attention={me.attention} onAction={me.runAttentionAction} />
            </>
          ) : null}
        </nav>
      </div>
    </div>
  )
}

/**
 * Right/content pane for 我: embeds ProfileEditorPage on desktop (no back button),
 * and renders the compact flat-list MePage at mobile/narrow widths.
 */
export function MeContentPane(props: MicroAppPaneProps) {
  if (props.compact) {
    return <MePage {...props} />
  }
  return (
    <div className="h-full min-h-0 bg-layout-content">
      <ProfileEditorPage {...props} hideBackButton />
    </div>
  )
}

export default MePage
