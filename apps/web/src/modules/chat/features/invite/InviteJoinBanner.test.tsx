import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const pwaState = vi.hoisted(() => ({ isMobile: false, isStandalone: false, isNativeApp: false }))

vi.mock('@/lib/pwa/pwa-runtime', () => ({
  usePwaEnvironment: () => ({
    env: {
      platform: pwaState.isMobile ? 'ios' : 'desktop',
      isMobile: pwaState.isMobile,
      isStandalone: pwaState.isStandalone,
      isNativeApp: pwaState.isNativeApp,
      supportsServiceWorker: true,
      supportsWebPush: false,
      notificationPermission: 'default',
    },
    canInstall: false,
    promptInstall: vi.fn(),
    requestNotifications: vi.fn(),
  }),
}))

vi.mock('@/modules/layout/PwaGuideDialog', () => ({
  PwaGuideDialog: ({ open }: { open: boolean }) => (open ? <div data-testid="pwa-guide-dialog">PWA Guide</div> : null),
}))

import { InviteJoinBanner } from './InviteJoinBanner'
import {
  LINX_RELEASES_LATEST_URL,
  isInviteJoinBannerPending,
  markInviteJoinBannerPending,
} from '../../data/matrix-room-invites'

describe('InviteJoinBanner', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
    pwaState.isMobile = false
    pwaState.isStandalone = false
    pwaState.isNativeApp = false
  })

  it('stays hidden when no join banner flag is set', () => {
    const { container } = render(<InviteJoinBanner chatId="chat-1" />)
    expect(container.innerHTML).toBe('')
  })

  it('shows desktop download link when pending and dismisses cleanly', () => {
    markInviteJoinBannerPending('chat-1')
    render(<InviteJoinBanner chatId="chat-1" />)

    expect(screen.getByTestId('invite-join-banner')).toBeInTheDocument()
    const message = screen.getByText(/已加入群聊/)
    expect(message.className).toContain('line-clamp-2')
    expect(message.className).not.toContain('truncate')
    const link = screen.getByRole('link', { name: '下载 LinX' })
    expect(link).toHaveAttribute('href', LINX_RELEASES_LATEST_URL)

    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(screen.queryByTestId('invite-join-banner')).not.toBeInTheDocument()
    expect(isInviteJoinBannerPending('chat-1')).toBe(false)
  })

  it('opens PwaGuideDialog on mobile browsers', () => {
    pwaState.isMobile = true
    markInviteJoinBannerPending('chat-1')
    render(<InviteJoinBanner chatId="chat-1" />)

    fireEvent.click(screen.getByRole('button', { name: '添加到主屏幕' }))
    expect(screen.getByTestId('pwa-guide-dialog')).toBeInTheDocument()
  })

  it('stays hidden inside standalone PWA or native app shells', () => {
    pwaState.isStandalone = true
    markInviteJoinBannerPending('chat-1')
    const { container } = render(<InviteJoinBanner chatId="chat-1" />)
    expect(container.innerHTML).toBe('')
  })
})
