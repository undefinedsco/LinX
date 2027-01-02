import type { MicroAppPaneProps } from '@/modules/layout/micro-app-registry'
import { MatrixInvitationList } from '@/modules/chat/components/MatrixInvitationList'
import { InboxList } from '../../ui/InboxList'
import { useInboxListPaneController } from './useInboxListPaneController'

export function InboxListPane(props: MicroAppPaneProps) {
  const {
    onOpenGroupChat,
    hideMatrixAuthBanner,
    onDismissMatrixAuth,
    onMatrixAuthorized,
    ...controller
  } = useInboxListPaneController({ compact: props.compact })

  return (
    <InboxList
      {...controller}
      compactNavigation={props.compactNavigation}
      topSlot={(
        <MatrixInvitationList
          onOpenChat={onOpenGroupChat}
          hideWhenUnauthorized={hideMatrixAuthBanner}
          onDismiss={onDismissMatrixAuth}
          onAuthorized={onMatrixAuthorized}
        />
      )}
    />
  )
}

export default InboxListPane
