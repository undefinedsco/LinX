import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { AudioSettingsCard, VoiceprintManagerPanel } from '@/modules/voice'
import { SettingsContentView } from '../../ui/SettingsContentView'
import { LocalNetworkSettingsCard } from '../network/LocalNetworkSettingsCard'
import { SpaceServicesSection } from '../space/SpaceServicesSection'
import { useSettingsContentPaneController } from './useSettingsContentPaneController'

export function SettingsContentPane({ compact, compactNavigation }: MicroAppPaneProps) {
  const controller = useSettingsContentPaneController({ compact })
  return (
    <SettingsContentView
      {...controller}
      compactNavigation={compactNavigation}
      networkContent={<LocalNetworkSettingsCard />}
      spaceContent={<SpaceServicesSection />}
      voiceModelsContent={(
        <>
          <AudioSettingsCard onOpenModelServices={controller.openModelServices} />
          <VoiceprintManagerPanel title="我的声纹（本人）" defaultIsOwner />
        </>
      )}
    />
  )
}
