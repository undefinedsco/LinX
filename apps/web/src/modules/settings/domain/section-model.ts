export type SettingsSectionId = 'space' | 'general' | 'models' | 'grants' | 'runtime' | 'network' | 'updates' | 'about'

export type SettingsSectionIcon = 'space' | 'palette' | 'models' | 'grants' | 'runtime' | 'network' | 'updates' | 'about'

/** S7: 空间与服务 / 通用 / 模型连接 / 授权, then 这台电脑, then 关于. */
export type SettingsSectionGroup = 'main' | 'device' | 'device-mobile' | 'about'

export interface SettingsSectionItem {
  id: SettingsSectionId
  title: string
  icon: SettingsSectionIcon
  group: SettingsSectionGroup
}

export const SETTINGS_SECTIONS: readonly SettingsSectionItem[] = [
  { id: 'space', title: '空间与服务', icon: 'space', group: 'main' },
  { id: 'general', title: '通用', icon: 'palette', group: 'main' },
  { id: 'models', title: '模型连接', icon: 'models', group: 'main' },
  // 同一页也在文件树助手文件夹的“授权”里；名称保持一致。
  { id: 'grants', title: '授权', icon: 'grants', group: 'main' },
  // 原“运行环境”“本地网络”
  { id: 'runtime', title: '本机服务', icon: 'runtime', group: 'device' },
  { id: 'network', title: '外部访问', icon: 'network', group: 'device' },
  { id: 'updates', title: '版本更新', icon: 'updates', group: 'device' },
  { id: 'about', title: '关于 LinX', icon: 'about', group: 'about' },
]

export const SETTINGS_GROUP_LABELS: Partial<Record<SettingsSectionGroup, string>> = {
  device: '这台电脑',
  'device-mobile': '设备与运行',
}

function normalizeViewportFlag(isMobileOrCompact?: boolean | { isMobileOrCompact?: boolean }): boolean {
  if (typeof isMobileOrCompact === 'boolean') return isMobileOrCompact
  return Boolean(isMobileOrCompact?.isMobileOrCompact)
}

/**
 * Returns the section list for the active viewport. Desktop keeps the
 * canonical `SETTINGS_SECTIONS`; compact/mobile swaps the desktop-only labels
 * (`本机服务` / `这台电脑`) for device-neutral wording.
 */
export function getSettingsSectionsForViewport(
  isMobileOrCompact?: boolean | { isMobileOrCompact?: boolean },
): readonly SettingsSectionItem[] {
  if (!normalizeViewportFlag(isMobileOrCompact)) return SETTINGS_SECTIONS
  return SETTINGS_SECTIONS.map((section) => {
    if (section.id === 'runtime') {
      return { ...section, title: '设备与后台', group: 'device-mobile' as const }
    }
    if (section.group === 'device') {
      return { ...section, group: 'device-mobile' as const }
    }
    return section
  })
}

export function settingsSectionTitle(
  id: SettingsSectionId,
  isMobileOrCompact?: boolean | { isMobileOrCompact?: boolean },
): string {
  return getSettingsSectionsForViewport(isMobileOrCompact).find((section) => section.id === id)?.title ?? '设置'
}
