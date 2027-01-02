import { describe, expect, it, vi } from 'vitest'
import {
  consumePendingPostLoginPath,
  normalizeSafeRelativePath,
  setPendingPostLoginPath,
} from '@/modules/login/login-utils'
import { detectMobilePlatform, registerLinxServiceWorker, shouldBypassServiceWorkerUrl } from './pwa-runtime'

describe('PWA runtime & OIDC safety helpers', () => {
  it('detects HarmonyOS NEXT, iOS, Android, and desktop user agents', () => {
    expect(detectMobilePlatform('Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 ArkWeb/4.1')).toBe('harmonyos')
    expect(detectMobilePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15')).toBe('ios')
    expect(detectMobilePlatform('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36')).toBe('android')
    expect(detectMobilePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0')).toBe('desktop')
  })

  it('bypasses Service Worker cache for OIDC callbacks, auth queries, APIs, and cross-origin Pods', () => {
    const origin = 'https://linx.undefineds.cn'
    expect(shouldBypassServiceWorkerUrl('/auth/callback?code=abc&state=123', origin)).toBe(true)
    expect(shouldBypassServiceWorkerUrl('/chat?code=xyz', origin)).toBe(true)
    expect(shouldBypassServiceWorkerUrl('/.oidc/token', origin)).toBe(true)
    expect(shouldBypassServiceWorkerUrl('/api/device/approve', origin)).toBe(true)
    expect(shouldBypassServiceWorkerUrl('/sw.js', origin)).toBe(true)
    expect(shouldBypassServiceWorkerUrl('https://alice.pod.example/docs/readme.md', origin)).toBe(true)

    expect(shouldBypassServiceWorkerUrl('/', origin)).toBe(false)
    expect(shouldBypassServiceWorkerUrl('/assets/index-abc123.js', origin)).toBe(false)
    expect(shouldBypassServiceWorkerUrl('/manifest.webmanifest', origin)).toBe(false)
  })

  it('only allows safe same-origin relative post-login return paths', () => {
    expect(normalizeSafeRelativePath('/device?code=AB12-CD34')).toBe('/device?code=AB12-CD34')
    expect(normalizeSafeRelativePath('https://evil.example/phish')).toBeNull()
    expect(normalizeSafeRelativePath('//evil.example/phish')).toBeNull()
    expect(normalizeSafeRelativePath('/auth/callback?code=1')).toBeNull()

    setPendingPostLoginPath('/device?code=AB12-CD34')
    expect(consumePendingPostLoginPath()).toBe('/device?code=AB12-CD34')
    expect(consumePendingPostLoginPath()).toBeNull()
  })

  it('registers the Service Worker with updateViaCache: none so nginx/browser cache never pins stale sw.js', () => {
    const register = vi.fn().mockResolvedValue({})
    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register },
    })
    try {
      registerLinxServiceWorker()
      expect(register).toHaveBeenCalledWith(
        expect.stringMatching(/sw\.js$/),
        expect.objectContaining({ updateViaCache: 'none' }),
      )
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, 'serviceWorker', originalDescriptor)
      } else {
        delete (navigator as { serviceWorker?: unknown }).serviceWorker
      }
    }
  })
})
