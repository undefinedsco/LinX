import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isCapacitorNative,
  resolveNativeDeepLinkPath,
  syncNativeStatusBar,
  triggerNativeHaptic,
} from './capacitor-bridge'

describe('capacitor-bridge', () => {
  afterEach(() => {
    delete (window as Window & { Capacitor?: unknown }).Capacitor
  })

  it('resolves linx:// and trusted https:// deep links into safe relative paths', () => {
    expect(resolveNativeDeepLinkPath('linx://device?code=XK92-M4P1')).toBe('/device?code=XK92-M4P1')
    expect(resolveNativeDeepLinkPath('linx:///device?code=XK92-M4P1')).toBe('/device?code=XK92-M4P1')
    expect(resolveNativeDeepLinkPath('https://linx.undefineds.cn/device?code=AB12-CD34')).toBe('/device?code=AB12-CD34')
    expect(resolveNativeDeepLinkPath('https://linx.undefineds.cn/inbox')).toBe('/inbox')
  })

  it('rejects OIDC callbacks and untrusted external origins', () => {
    expect(resolveNativeDeepLinkPath('https://linx.undefineds.cn/auth/callback?code=1&state=2')).toBeNull()
    expect(resolveNativeDeepLinkPath('https://evil.example/device?code=AB12-CD34')).toBeNull()
    expect(resolveNativeDeepLinkPath('javascript:alert(1)')).toBeNull()
  })

  it('invokes StatusBar and Haptics only when Capacitor native runtime is active', () => {
    expect(isCapacitorNative()).toBe(false)
    triggerNativeHaptic('success')

    const setStyle = vi.fn()
    const setBackgroundColor = vi.fn()
    const notification = vi.fn()
    ;(window as Window & { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        StatusBar: { setStyle, setBackgroundColor },
        Haptics: { notification },
      },
    }

    expect(isCapacitorNative()).toBe(true)
    syncNativeStatusBar(true)
    expect(setStyle).toHaveBeenCalledWith({ style: 'DARK' })
    expect(setBackgroundColor).toHaveBeenCalledWith({ color: '#1D1B19' })

    syncNativeStatusBar(false)
    expect(setStyle).toHaveBeenCalledWith({ style: 'LIGHT' })
    expect(setBackgroundColor).toHaveBeenCalledWith({ color: '#F7F4ED' })

    triggerNativeHaptic('success')
    expect(notification).toHaveBeenCalledWith({ type: 'SUCCESS' })
  })
})
