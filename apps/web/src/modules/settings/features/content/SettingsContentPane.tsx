import { lazy, Suspense } from 'react'
import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { AudioSettingsCard, VoiceprintManagerPanel } from '@/modules/voice'
import { SettingsContentView } from '../../ui/SettingsContentView'
import { LocalNetworkSettingsCard } from '../network/LocalNetworkSettingsCard'
import { SpaceServicesSection } from '../space/SpaceServicesSection'
import { useSettingsContentPaneController } from './useSettingsContentPaneController'

const GrantsView = lazy(() => import('@/modules/inbox').then((mod) => ({ default: mod.GrantsView })))

export function SettingsContentPane({ compact, compactNavigation }: MicroAppPaneProps) {
  const controller = useSettingsContentPaneController({ compact })
  return (
    <SettingsContentView
      {...controller}
      compactNavigation={compactNavigation}
      networkContent={<LocalNetworkSettingsCard />}
      spaceContent={<SpaceServicesSection />}
      grantsContent={<Suspense fallback={null}><GrantsView /></Suspense>}
      voiceModelsContent={(
        <>
          <AudioSettingsCard onOpenModelServices={controller.openModelServices} />
          <VoiceprintManagerPanel title="我的声纹（本人）" defaultIsOwner />
        </>
      )}
    />
  )
}
