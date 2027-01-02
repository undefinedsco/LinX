import { ListPaneShell } from '@/components/layout/ListPaneShell'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { useSettingsStore } from '../../app/store'
import { SETTINGS_SECTIONS } from '../../domain/section-model'
import { SettingsNavigation } from '../../ui/SettingsNavigation'
import { useSettingsNavigationHints } from './useSettingsNavigationHints'

export function SettingsListPane({}: MicroAppPaneProps) {
  const selectedSection = useSettingsStore((state) => state.selectedSection)
  const selectSection = useSettingsStore((state) => state.selectSection)
  const hints = useSettingsNavigationHints()

  return (
    <ListPaneShell title={{ text: '设置' }}>
      <SettingsNavigation items={SETTINGS_SECTIONS} selectedId={selectedSection} onSelect={selectSection} trailing={hints} />
    </ListPaneShell>
  )
}
