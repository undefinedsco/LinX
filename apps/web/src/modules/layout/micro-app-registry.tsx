import { lazy, useCallback, type ComponentType, type PropsWithChildren, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { LucideIcon } from 'lucide-react'
import {
  FolderKanban,
  MessageSquare,
  Bell,
  Users,
  FolderOpen,
  Star,
  Settings as SettingsIcon,
  Bot,
  Cpu,
  User,
  UserRound,
} from 'lucide-react'

export const microAppIds = [
  'chat',
  'projects',
  'inbox',
  'contacts',
  'files',
  'favorites',
  'tasks',
  'me',
  'profile',
  'settings',
  'model-services',
] as const

export type MicroAppId = (typeof microAppIds)[number]
export type ThemeMode = 'light' | 'dark'
export type MicroAppNavigationIntent = 'default' | 'chat-files'

export interface MicroAppPaneProps {
  theme: ThemeMode
  compact?: boolean
  compactNavigation?: ReactNode
}

export type MicroAppListPane = ComponentType<MicroAppPaneProps>
export type MicroAppContentPane = ComponentType<MicroAppPaneProps>

export interface MicroAppHeaderMeta {
  moduleTitle: string
}

export interface MicroAppLayoutConfig {
  header?: ReactNode
  mainTitle?: ReactNode
  subtitle?: string
  topActions?: ReactNode
  listPanel?: {
    defaultWidth?: number
    minWidth?: number
    maxWidth?: number
  }
  rightSidebar?: ReactNode
  rightSidebarWidth?: number
  rightSidebarToggle?: {
    label?: string
    open: boolean
    onToggle: () => void
  }
  hideIcon?: boolean
  hideHeader?: boolean
  hideHeaderOnCompact?: boolean
}

export interface MicroAppLayoutConfigBridgeProps {
  onConfigChange: (config: MicroAppLayoutConfig | undefined) => void
}

export type MicroAppLayoutConfigBridge = ComponentType<MicroAppLayoutConfigBridgeProps>

export interface MicroAppDefinition {
  id: MicroAppId
  label: string
  icon: LucideIcon
  header: MicroAppHeaderMeta
  /** Omitted for single-page apps (for example 个人资料): no list pane, no shell head. */
  ListPane?: MicroAppListPane
  ContentPane: MicroAppContentPane
  LayoutConfigBridge?: MicroAppLayoutConfigBridge
  Provider?: ComponentType<PropsWithChildren>
  hidePrimaryRailOnCompact?: boolean
  hideContentHeaderOnCompact?: boolean
  /** The page draws its own head (for example 个人资料 with its back button). */
  hideContentHeader?: boolean
}

function lazyPane<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
): T {
  return lazy(loader) as unknown as T
}

function lazyBridge<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
): T {
  return lazy(loader) as unknown as T
}

const ChatListPane = lazyPane(() =>
  import('@/modules/chat/components/ChatListPane').then((mod) => ({ default: mod.ChatListPane })),
)
const ChatContentPane = lazyPane(() =>
  import('@/modules/chat/components/ChatContentPane').then((mod) => ({ default: mod.ChatContentPane })),
)
const OverviewListPane = lazyPane(() =>
  import('@/modules/overview/components/OverviewListPane').then((mod) => ({ default: mod.OverviewListPane })),
)
const OverviewContentPane = lazyPane(() =>
  import('@/modules/overview/components/OverviewContentPane').then((mod) => ({
    default: function OverviewContentPaneRoute(props: MicroAppPaneProps) {
      const navigate = useNavigate()
      const handleOpenInFiles = useCallback((workspaceUri: string) => {
        void import('@/modules/files/app/store').then(({ useFilesStore }) => {
          const normalized = workspaceUri.endsWith('/') ? workspaceUri : `${workspaceUri}/`
          const store = useFilesStore.getState()
          store.openAllFilesScope()
          store.selectTreeNode(`container:${normalized}`, normalized)
          void navigate({ to: '/$microAppId', params: { microAppId: 'files' } })
        })
      }, [navigate])
      const handleOpenChat = useCallback((sessionRef: string) => {
        void import('@/modules/chat/store').then(({ useChatStore }) => {
          useChatStore.getState().selectChat(sessionRef)
          void navigate({ to: '/$microAppId', params: { microAppId: 'chat' } })
        })
      }, [navigate])
      return (
        <mod.OverviewContentPane
          {...props}
          onOpenInFiles={handleOpenInFiles}
          onOpenChat={handleOpenChat}
        />
      )
    },
  })),
)
const InboxListPane = lazyPane(() =>
  import('@/modules/inbox/components/InboxListPane').then((mod) => ({ default: mod.InboxListPane })),
)
const InboxContentPane = lazyPane(() =>
  import('@/modules/inbox/components/InboxContentPane').then((mod) => ({ default: mod.InboxContentPane })),
)
const ContactListPane = lazyPane(() =>
  import('@/modules/contacts/features/list/ContactListPane').then((mod) => ({ default: mod.ContactListPane })),
)
const ContactDetailPane = lazyPane(() =>
  import('@/modules/contacts/features/detail/ContactDetailPane').then((mod) => ({ default: mod.ContactDetailPane })),
)
// K7: groups | list | preview at desktop widths; the one-level flow when compact.
const FavoriteListPane = lazyPane(() =>
  import('@/modules/favorites/features/shell/FavoriteThreePane').then((mod) => ({ default: mod.FavoriteGroupsPane })),
)
const FavoriteContentPane = lazyPane(() =>
  import('@/modules/favorites/features/shell/FavoriteThreePane').then((mod) => ({ default: mod.FavoriteItemsPane })),
)
const FavoritesLayoutConfigBridge = lazyBridge(() =>
  import('@/modules/favorites/features/shell/FavoriteThreePane').then((mod) => ({ default: mod.FavoritesLayoutConfigBridge })),
)
const loadFilesWorkspacePane = () => import('@/modules/files/app/FilesWorkspacePane')
const FilesListPane = lazyPane(() =>
  import('@/modules/files/features/tree/FilesTreePane').then((mod) => ({ default: mod.FilesTreePane })),
)
const FilesWorkspacePane = lazyPane(() =>
  loadFilesWorkspacePane().then((mod) => ({
    default: function FilesWorkspacePaneRoute(props: MicroAppPaneProps) {
      const navigate = useNavigate()
      const handleOpenProjectOverview = useCallback((workspaceUri: string) => {
        void import('@/modules/overview/app/store').then(({ useOverviewStore }) => {
          useOverviewStore.getState().selectProject(workspaceUri)
          void navigate({ to: '/$microAppId', params: { microAppId: 'projects' } })
        })
      }, [navigate])
      return (
        <mod.FilesWorkspacePane
          {...props}
          onOpenProjectOverview={handleOpenProjectOverview}
        />
      )
    },
  })),
)
const ModelServicesListPane = lazyPane(() =>
  import('@/modules/model-services/features/list/ModelServicesListPane').then((mod) => ({ default: mod.ModelServicesListPane })),
)
const ModelServicesContentPane = lazyPane(() =>
  import('@/modules/model-services/features/detail/ModelServicesContentPane').then((mod) => ({ default: mod.ModelServicesContentPane })),
)
const TasksWorkspacePane = lazyPane(() =>
  import('@/modules/tasks/TasksWorkspacePage').then((mod) => ({ default: mod.TasksWorkspacePage })),
)
const loadMePage = () => import('@/modules/layout/MePage')
const MeListPane = lazyPane(() =>
  loadMePage().then((mod) => ({ default: mod.MeListPane })),
)
const MeContentPane = lazyPane(() =>
  loadMePage().then((mod) => ({ default: mod.MeContentPane })),
)
const ProfileEditorPane = lazyPane(() =>
  import('@/modules/profile/ProfileEditorPage').then((mod) => ({ default: mod.ProfileEditorPage })),
)
const SettingsListPane = lazyPane(() =>
  import('@/modules/settings/features/list/SettingsListPane').then((mod) => ({ default: mod.SettingsListPane })),
)
const SettingsContentPane = lazyPane(() =>
  import('@/modules/settings/features/content/SettingsContentPane').then((mod) => ({ default: mod.SettingsContentPane })),
)
const ChatLayoutConfigBridge = lazyBridge(() =>
  import('@/modules/chat/layout/ChatLayoutConfigBridge').then((mod) => ({ default: mod.ChatLayoutConfigBridge })),
)
const ModelServicesLayoutConfigBridge = lazyBridge(() =>
  import('@/modules/model-services/app/ModelServicesLayoutConfigBridge').then((mod) => ({ default: mod.ModelServicesLayoutConfigBridge })),
)
const ModelServicesProvider = lazyBridge(() =>
  import('@/modules/model-services/xpod/ModelServicesProvider').then((mod) => ({ default: mod.ModelServicesProvider })),
)
const FilesLayoutConfigBridge = lazyBridge(() =>
  import('@/modules/files/app/FilesLayoutConfigBridge').then((mod) => ({ default: mod.FilesLayoutConfigBridge })),
)

export const microAppRegistry: Record<MicroAppId, MicroAppDefinition> = {
  chat: {
    id: 'chat',
    label: '聊天',
    icon: MessageSquare,
    header: {
      moduleTitle: '聊天',
    },
    ListPane: ChatListPane,
    ContentPane: ChatContentPane,
    LayoutConfigBridge: ChatLayoutConfigBridge,
  },
  projects: {
    id: 'projects',
    label: '项目',
    icon: FolderKanban,
    header: {
      moduleTitle: '项目',
    },
    ListPane: OverviewListPane,
    ContentPane: OverviewContentPane,
    hideContentHeaderOnCompact: true,
  },
  inbox: {
    id: 'inbox',
    label: '收件箱',
    icon: Bell,
    header: {
      moduleTitle: '收件箱',
    },
    ListPane: InboxListPane,
    ContentPane: InboxContentPane,
    hideContentHeaderOnCompact: true,
  },
  contacts: {
    id: 'contacts',
    label: '联系人',
    icon: Users,
    header: {
      moduleTitle: '联系人',
    },
    ListPane: ContactListPane,
    ContentPane: ContactDetailPane,
  },
  files: {
    id: 'files',
    label: '文件',
    icon: FolderOpen,
    header: {
      moduleTitle: '文件',
    },
    ListPane: FilesListPane,
    ContentPane: FilesWorkspacePane,
    LayoutConfigBridge: FilesLayoutConfigBridge,
    hidePrimaryRailOnCompact: true,
    hideContentHeaderOnCompact: true,
  },
  favorites: {
    id: 'favorites',
    label: '收藏',
    icon: Star,
    header: {
      moduleTitle: '收藏',
    },
    ListPane: FavoriteListPane,
    ContentPane: FavoriteContentPane,
    LayoutConfigBridge: FavoritesLayoutConfigBridge,
  },
  tasks: {
    id: 'tasks',
    label: '设备与任务',
    icon: Cpu,
    header: {
      moduleTitle: '设备与后台任务',
    },
    ContentPane: TasksWorkspacePane,
    hideContentHeader: true,
  },
  // R6: 我的 AI 这一轮不做；做事的方法改从聊天信息和联系人里用弹窗打开。
  // 我: desktop embeds 个人资料 beside MeListPane; compact shows the flat icon menu.
  me: {
    id: 'me',
    label: '我',
    icon: User,
    header: {
      moduleTitle: '我',
    },
    ListPane: MeListPane,
    ContentPane: MeContentPane,
    hideContentHeader: true,
  },
  profile: {
    id: 'profile',
    label: '个人资料',
    icon: UserRound,
    header: {
      moduleTitle: '个人资料',
    },
    ContentPane: ProfileEditorPane,
    hideContentHeader: true,
  },
  settings: {
    id: 'settings',
    label: '设置',
    icon: SettingsIcon,
    header: {
      moduleTitle: '设置',
    },
    ListPane: SettingsListPane,
    ContentPane: SettingsContentPane,
    hideContentHeaderOnCompact: true,
  },
  'model-services': {
    id: 'model-services',
    label: '模型连接',
    icon: Bot, // Using Bot icon for AI Model Services
    header: {
      moduleTitle: '模型连接',
    },
    ListPane: ModelServicesListPane,
    ContentPane: ModelServicesContentPane,
    LayoutConfigBridge: ModelServicesLayoutConfigBridge,
    Provider: ModelServicesProvider,
    hideContentHeaderOnCompact: true,
  },
}

export const defaultMicroAppId: MicroAppId = 'chat'

export const isValidMicroAppId = (value: string | undefined): value is MicroAppId =>
  Boolean(value && microAppIds.includes(value as MicroAppId))

const preloadedMicroApps = new Set<MicroAppId>()

/** Warm lazy module chunks on pointer/hover intent before navigation click finishes. */
export function preloadMicroApp(id: MicroAppId): void {
  if (preloadedMicroApps.has(id)) return
  if (id === 'files') {
    preloadedMicroApps.add(id)
    void loadFilesWorkspacePane().catch(() => {
      preloadedMicroApps.delete(id)
    })
  }
}
