import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The copy bundled with the browser client, as patched in patches/.
const core = path.resolve(__dirname, '../../../../node_modules/@inrupt/solid-client-authn-browser/node_modules/@inrupt/solid-client-authn-core/dist/index.mjs')

async function sessionFetch(refresh: () => Promise<unknown>) {
  const { buildAuthenticatedFetch } = await import(/* @vite-ignore */ pathToFileURL(core).href)
  const sent: Array<string | null> = []
  const events = new EventEmitter()
  const authFetch = buildAuthenticatedFetch('first', {
    expiresIn: 3600,
    eventEmitter: events,
    refreshOptions: { sessionId: 's', refreshToken: 'r', tokenRefresher: { refresh } },
    fetch: async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get('Authorization'))
      return new Response('ok')
    },
  }) as typeof fetch
  return { authFetch, sent, events }
}

describe('token renewal after the device slept', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // A sleeping phone advances the clock without firing timers.
  const sleep = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

  it('renews once before the first requests go out', async () => {
    const refresh = vi.fn(async () => ({ accessToken: 'second', refreshToken: 'r2', expiresIn: 3600 }))
    const { authFetch, sent } = await sessionFetch(refresh)
    await authFetch('https://pod.example/a')
    sleep(2 * 3600)
    await Promise.all([authFetch('https://pod.example/b'), authFetch('https://pod.example/c')])
    await authFetch('https://pod.example/d')
    expect(sent).toEqual(['Bearer first', 'Bearer second', 'Bearer second', 'Bearer second'])
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('tries again with the next request when the network was still down', async () => {
    const refresh = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ accessToken: 'second', expiresIn: 3600 })
    const { authFetch, sent } = await sessionFetch(refresh)
    sleep(2 * 3600)
    await authFetch('https://pod.example/a')
    await authFetch('https://pod.example/b')
    expect(sent).toEqual(['Bearer first', 'Bearer second'])
  })

  it('still renews on the timer while the page is awake', async () => {
    const refresh = vi.fn(async () => ({ accessToken: 'second', expiresIn: 3600 }))
    const { authFetch, sent } = await sessionFetch(refresh)
    await vi.advanceTimersByTimeAsync(3596 * 1000)
    await authFetch('https://pod.example/a')
    expect(sent).toEqual(['Bearer second'])
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
