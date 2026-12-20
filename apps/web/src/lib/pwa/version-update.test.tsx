import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppUpdateBanner } from '@/components/AppUpdateBanner'
import {
  VERSION_POLL_INTERVAL_MS,
  fetchDeployedVersion,
  hasNewDeployedVersion,
  parseVersionInfo,
  shouldRunVersionPolling,
} from './version-update'

describe('version-update', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    delete (window as Window & { xpodDesktop?: unknown }).xpodDesktop
    delete (window as Window & { Capacitor?: unknown }).Capacitor
    window.history.replaceState({}, '', '/')
  })

  it('parses valid version.json payloads and detects version or sourceSha changes', () => {
    expect(parseVersionInfo({ version: '0.3.48-rc.1', sourceSha: 'aaa' })).toEqual({
      version: '0.3.48-rc.1',
      sourceSha: 'aaa',
    })
    expect(parseVersionInfo({ version: '  ' })).toBeNull()
    expect(parseVersionInfo('<html>not json</html>')).toBeNull()

    expect(
      hasNewDeployedVersion(
        { version: '0.3.48', sourceSha: 'aaa' },
        { version: '0.3.48', sourceSha: 'aaa' },
      ),
    ).toBe(false)
    expect(
      hasNewDeployedVersion(
        { version: '0.3.48', sourceSha: 'aaa' },
        { version: '0.3.49', sourceSha: 'aaa' },
      ),
    ).toBe(true)
    expect(
      hasNewDeployedVersion(
        { version: '0.3.48', sourceSha: 'aaa' },
        { version: '0.3.48', sourceSha: 'bbb' },
      ),
    ).toBe(true)
    expect(hasNewDeployedVersion(null, { version: '0.3.48', sourceSha: 'aaa' })).toBe(false)
  })

  it('disables polling in dev mode or desktop Electron runtime', () => {
    expect(shouldRunVersionPolling({ isDev: true })).toBe(false)
    expect(shouldRunVersionPolling({ isDev: false })).toBe(true)

    ;(window as Window & { xpodDesktop?: unknown }).xpodDesktop = {}
    expect(shouldRunVersionPolling({ isDev: false })).toBe(false)
  })

  it('ignores non-JSON or failed /version.json responses cleanly', async () => {
    const htmlFetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'text/html' }),
      json: async () => ({ version: '0.3.48' }),
    })
    expect(await fetchDeployedVersion(htmlFetch as unknown as typeof fetch, '/')).toBeNull()

    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ version: '0.3.48-rc.1', sourceSha: 'abc123' }),
    })
    expect(await fetchDeployedVersion(okFetch as unknown as typeof fetch, '/')).toEqual({
      version: '0.3.48-rc.1',
      sourceSha: 'abc123',
    })
  })

  it('polls every 5 minutes, shows banner on new version, supports dismiss & reload, and re-notifies on newer release', async () => {
    const responses = [
      { version: '0.3.47-rc.75', sourceSha: 'sha-1' },
      { version: '0.3.47-rc.75', sourceSha: 'sha-1' },
      { version: '0.3.48-rc.76', sourceSha: 'sha-2' },
      { version: '0.3.48-rc.76', sourceSha: 'sha-2' },
      { version: '0.3.49-rc.77', sourceSha: 'sha-3' },
    ]
    let callIdx = 0
    const fetchVersion = vi.fn(async () => responses[Math.min(callIdx++, responses.length - 1)])
    const reloadPage = vi.fn()

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        reloadPage={reloadPage}
        currentVersion="0.3.47-rc.75"
      />,
    )

    // Initial baseline check on mount
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    // First 5-minute tick: same version -> still hidden
    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    // Second 5-minute tick: new version arrives -> banner appears
    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(3)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
    expect(screen.getByText('发现新版本')).toBeInTheDocument()

    // Dismiss hides this version and does not nag again on next tick
    fireEvent.click(screen.getByRole('button', { name: '稍后提醒' }))
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(4)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    // Even newer version arrives -> banner re-appears and clicking refresh calls reloadPage
    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(5)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '立即刷新' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('skips polling while hidden and immediately checks when returning to foreground after 5 minutes', async () => {
    const fetchVersion = vi
      .fn()
      .mockResolvedValueOnce({ version: '0.3.47', sourceSha: 'sha-1' })
      .mockResolvedValueOnce({ version: '0.3.48', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="0.3.47"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)

    // App goes to background
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS * 2)
    })
    // No background fetches occurred
    expect(fetchVersion).toHaveBeenCalledTimes(1)

    // App returns to foreground -> checks immediately
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
  })

  it('skips checks while on /auth/callback', async () => {
    window.history.replaceState({}, '', '/auth/callback?code=abc&state=123')
    const fetchVersion = vi.fn().mockResolvedValue({ version: '0.3.48', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="0.3.48"
      />,
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).not.toHaveBeenCalled()
  })

  it('prompts immediately on the first check when the deployed version differs from the page build', async () => {
    const fetchVersion = vi.fn().mockResolvedValue({ version: '0.3.49', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="0.3.48"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
  })

  it('prompts when the first check fails and a later check reads a newer version', async () => {
    const fetchVersion = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ version: '0.3.49', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="0.3.48"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
  })

  it('does not prompt when versions match, including when either side has a leading v', async () => {
    const fetchVersion = vi.fn().mockResolvedValue({ version: 'v0.3.48', sourceSha: 'sha-1' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion=" 0.3.48 "
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()
  })

  it('does not prompt for a v-prefixed page build matching a bare deployed version', async () => {
    const fetchVersion = vi.fn().mockResolvedValue({ version: '0.3.48', sourceSha: 'sha-1' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="V0.3.48"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()
  })

  it('prompts when the version is unchanged but sourceSha changes after the first same-version read', async () => {
    const fetchVersion = vi
      .fn()
      .mockResolvedValueOnce({ version: '0.3.48', sourceSha: 'sha-1' })
      .mockResolvedValueOnce({ version: '0.3.48', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="0.3.48"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
  })

  it('after dismiss, stays quiet for the same version but prompts again for a newer version', async () => {
    const fetchVersion = vi
      .fn()
      .mockResolvedValueOnce({ version: '0.3.49', sourceSha: 'sha-1' })
      .mockResolvedValueOnce({ version: '0.3.49', sourceSha: 'sha-1' })
      .mockResolvedValueOnce({ version: '0.3.50', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion="0.3.48"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '稍后提醒' }))
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(3)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
  })

  it('falls back to first-response baseline when currentVersion is an empty string', async () => {
    const fetchVersion = vi
      .fn()
      .mockResolvedValueOnce({ version: '0.3.48', sourceSha: 'sha-1' })
      .mockResolvedValueOnce({ version: '0.3.48', sourceSha: 'sha-1' })
      .mockResolvedValueOnce({ version: '0.3.49', sourceSha: 'sha-2' })

    render(
      <AppUpdateBanner
        enabled
        intervalMs={VERSION_POLL_INTERVAL_MS}
        fetchVersion={fetchVersion}
        currentVersion=""
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchVersion).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('app-update-banner')).toBeNull()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VERSION_POLL_INTERVAL_MS)
    })
    expect(fetchVersion).toHaveBeenCalledTimes(3)
    expect(screen.getByTestId('app-update-banner')).toBeInTheDocument()
  })
})
