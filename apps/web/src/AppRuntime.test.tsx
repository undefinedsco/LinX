import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRuntime } from './AppRuntime'

const solidSessionProviderMock = vi.fn(({ children }) => <div>{children}</div>)

vi.mock('./providers/solid-session-provider', () => ({
  SolidSessionProvider: (props: unknown) => solidSessionProviderMock(props),
}))

vi.mock('./providers/solid-session-context', () => ({
  useSession: () => ({
    session: {
      info: { isLoggedIn: false, webId: null },
      fetch: vi.fn(),
      events: { on: vi.fn(), off: vi.fn() },
    },
    sessionRequestInProgress: false,
  }),
}))

vi.mock('./providers/solid-database-provider', () => ({
  SolidDatabaseProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

vi.mock('./providers/pod-collections-bootstrap', () => ({
  PodCollectionsBootstrap: () => null,
}))

vi.mock('./lib/telemetry/telemetry-provider', () => ({
  TelemetryProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

vi.mock('@tanstack/react-router', () => ({
  RouterProvider: () => null,
}))

vi.mock('./router', () => ({
  router: {},
}))

describe('AppRuntime', () => {
  afterEach(() => {
    vi.clearAllMocks()
    delete window.xpodDesktop
    delete window.__LINX_SERVICE__
    window.history.replaceState({}, '', '/')
  })

  it('lets the Inrupt provider restore sessions in normal web runtime', () => {
    render(<AppRuntime />)

    expect(solidSessionProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ restorePreviousSession: true }),
    )
  })

  it('restores persisted sessions when Web is served by the local LinX service', () => {
    window.__LINX_SERVICE__ = true

    render(<AppRuntime />)

    expect(solidSessionProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ restorePreviousSession: true }),
    )
  })

  it('restores persisted sessions when only the local onboarding bridge is present', () => {
    window.xpodDesktop = { localOnboarding: {} } as any

    render(<AppRuntime />)

    expect(solidSessionProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ restorePreviousSession: true }),
    )
  })

  it('disables iframe session restore in desktop runtime', () => {
    window.xpodDesktop = { auth: { openEmbeddedAuthorization: vi.fn() } } as any

    render(<AppRuntime />)

    expect(solidSessionProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ restorePreviousSession: false }),
    )
  })

  it('disables persisted session restore in Electron desktop runtime', () => {
    window.xpodDesktop = { auth: { prepareLoopbackRedirect: vi.fn(), consumePendingRedirect: vi.fn() } } as any

    render(<AppRuntime />)

    expect(solidSessionProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ restorePreviousSession: false }),
    )
  })

  it('keeps the provider from restoring an Electron callback page through an iframe', () => {
    window.xpodDesktop = { auth: { prepareLoopbackRedirect: vi.fn(), consumePendingRedirect: vi.fn() } } as any
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=xyz')

    render(<AppRuntime />)

    expect(solidSessionProviderMock).toHaveBeenCalledWith(
      expect.objectContaining({ restorePreviousSession: false }),
    )
  })

  it('preserves /invite/:token?issuer=... as pending post-login path before session restore redirects', () => {
    window.sessionStorage.clear()
    const invitePath = '/invite/inv_abc123?issuer=https%3A%2F%2Fid.undefineds.co'
    window.history.replaceState({}, '', invitePath)

    render(<AppRuntime />)

    expect(window.sessionStorage.getItem('linx-post-login-path')).toBe(invitePath)
  })
})
