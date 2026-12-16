import { describe, expect, it } from 'vitest'
import { resolveIncomingRedirectHandling } from './solid-session-provider'

describe('resolveIncomingRedirectHandling', () => {
  it('passes full href for OIDC silent session restores returning to /chat', () => {
    const href = 'https://linx.sealosgzg.site/chat?code=oidc123&state=state456'
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.sealosgzg.site',
      pathname: '/chat',
      search: '?code=oidc123&state=state456',
      href,
    })).toEqual({
      isDevicePairingUrl: false,
      redirectHandleUrl: href,
    })
  })

  it('passes full href for /auth/callback OIDC redirects', () => {
    const href = 'https://linx.undefineds.cn/auth/callback?code=abc&state=xyz'
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.undefineds.cn',
      pathname: '/auth/callback',
      search: '?code=abc&state=xyz',
      href,
    })).toEqual({
      isDevicePairingUrl: false,
      redirectHandleUrl: href,
    })
  })

  it('strips ?code= only for non-OIDC /device pairing URLs without state', () => {
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.undefineds.cn',
      pathname: '/device',
      search: '?code=XK92-M4P1',
      href: 'https://linx.undefineds.cn/device?code=XK92-M4P1',
    })).toEqual({
      isDevicePairingUrl: true,
      redirectHandleUrl: 'https://linx.undefineds.cn/device',
    })
  })

  it('passes full href if /device itself receives an OIDC silent restore with state', () => {
    const href = 'https://linx.undefineds.cn/device?code=oidc123&state=state456'
    expect(resolveIncomingRedirectHandling({
      origin: 'https://linx.undefineds.cn',
      pathname: '/device',
      search: '?code=oidc123&state=state456',
      href,
    })).toEqual({
      isDevicePairingUrl: false,
      redirectHandleUrl: href,
    })
  })
})
