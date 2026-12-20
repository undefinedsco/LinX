import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { InboxList } from '../../ui/InboxList'
import { useInboxListPaneController } from './useInboxListPaneController'

export function InboxListPane(props: MicroAppPaneProps) {
  const controller = useInboxListPaneController({ compact: props.compact })

  return <InboxList {...controller} compactNavigation={props.compactNavigation} />
}

export default InboxListPane
