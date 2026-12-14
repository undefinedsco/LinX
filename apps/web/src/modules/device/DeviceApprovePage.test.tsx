import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { consumePendingPostLoginPath, clearPendingPostLoginPath } from '@/modules/login/login-utils'
import { DeviceApprovePage, formatDeviceVerificationCode } from './DeviceApprovePage'

const mockNavigate = vi.fn()
const mockFetch = vi.fn()
const mockSessionState = {
  isLoggedIn: true,
  webId: 'https://alice.undefineds.cn/profile/card#me',
  sessionRequestInProgress: false,
}

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock('@/providers/solid-session-provider', () => ({
  useSession: () => ({
    session: {
      info: {
        isLoggedIn: mockSessionState.isLoggedIn,
        webId: mockSessionState.webId,
      },
      fetch: mockFetch,
    },
    sessionRequestInProgress: mockSessionState.sessionRequestInProgress,
  }),
}))

describe('DeviceApprovePage', () => {
  beforeEach(() => {
    mockNavigate.mockReset()
    mockFetch.mockReset()
    clearPendingPostLoginPath()
    mockSessionState.isLoggedIn = true
    mockSessionState.sessionRequestInProgress = false
  })

  it('formats 8-char verification codes cleanly', () => {
    expect(formatDeviceVerificationCode('ab12cd34')).toBe('AB12-CD34')
    expect(formatDeviceVerificationCode('ab12-cd34-extra')).toBe('AB12-CD34')
    expect(formatDeviceVerificationCode('xy')).toBe('XY')
  })

  it('persists /device?code=... as post-login return path when unauthenticated', () => {
    mockSessionState.isLoggedIn = false
    render(<DeviceApprovePage initialCode="ab12cd34" />)

    expect(screen.getByText('请先登录你的 LinX 账号')).toBeInTheDocument()
    expect(consumePendingPostLoginPath()).toBe('/device?code=AB12-CD34')
  })

  it('submits device approval with selected role and shows receipt', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ deviceName: 'Mac-mini.local' }),
    })

    render(<DeviceApprovePage initialCode="XK92M4P1" />)

    const input = screen.getByLabelText(/核对 8 位配对码/) as HTMLInputElement
    expect(input.value).toBe('XK92-M4P1')

    fireEvent.click(screen.getByRole('button', { name: /移动控制端/ }))
    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))

    await waitFor(() => {
      expect(screen.getByTestId('device-approved-receipt')).toBeInTheDocument()
    })

    expect(mockFetch).toHaveBeenCalledWith(
      'https://alice.undefineds.cn/api/device/approve',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          userCode: 'XK92-M4P1',
          role: 'controller',
          workspacePaths: ['~/develop'],
        }),
      }),
    )
    expect(screen.getByText('Mac-mini.local 已批准接入')).toBeInTheDocument()
  })

  it('shows honest fallback message when Xpod server returns 404', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      text: async () => 'Not Found',
    })

    render(<DeviceApprovePage initialCode="ABCD-EF12" />)
    fireEvent.click(screen.getByRole('button', { name: '批准接入' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('尚未开启无头设备配对接口')
    })
  })
})
