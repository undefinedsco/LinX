/* LinX lightweight PWA Service Worker
 *
 * Scope:
 * - Cache immutable hashed static assets (/assets/*) and brand icons.
 * - Network-first for HTML navigations with app-shell offline fallback.
 * - NEVER intercept OIDC callbacks, auth endpoints, API routes, or cross-origin Solid Pods.
 * - Handle W3C Web Push notifications and deep-link clicks back into LinX.
 */

const CACHE_NAME = 'linx-shell-v1'
const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/linx-logo.png',
  '/linx-logo.svg',
]

function shouldBypassRequest(request) {
  if (request.method !== 'GET') return true
  const url = new URL(request.url)

  // Never touch cross-origin traffic (Solid Pods, OIDC issuers, external AI APIs).
  if (url.origin !== self.location.origin) return true

  // Never intercept OIDC callbacks or auth/API endpoints.
  if (
    url.pathname.startsWith('/auth/callback')
    || url.pathname.startsWith('/.oidc')
    || url.pathname.startsWith('/.well-known')
    || url.pathname.startsWith('/api/')
    || url.pathname.startsWith('/v1/')
    || url.pathname === '/sw.js'
  ) {
    return true
  }

  // OAuth / OIDC redirect query parameters must always hit the network cleanly.
  if (url.searchParams.has('code') || url.searchParams.has('state') || url.searchParams.has('error')) {
    return true
  }

  return false
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith('/assets/')
    || pathname === '/manifest.webmanifest'
    || pathname === '/apple-touch-icon.png'
    || pathname === '/icon-192.png'
    || pathname === '/icon-512.png'
    || pathname === '/linx-logo.png'
    || pathname === '/linx-logo.svg'
  )
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS).catch(() => undefined))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (shouldBypassRequest(request)) return

  const url = new URL(request.url)

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && url.pathname === '/') {
            const copy = response.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => undefined)
          }
          return response
        })
        .catch(() => caches.match('/').then((cached) => cached || Response.error())),
    )
    return
  }

  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached
        return fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined)
          }
          return response
        })
      }),
    )
  }
})

self.addEventListener('push', (event) => {
  let payload = {
    title: 'LinX',
    body: '有一项新的进度或审批等你查看',
    url: '/inbox',
    tag: 'linx-notification',
  }

  if (event.data) {
    try {
      const parsed = event.data.json()
      payload = {
        title: typeof parsed.title === 'string' && parsed.title ? parsed.title : payload.title,
        body: typeof parsed.body === 'string' && parsed.body ? parsed.body : payload.body,
        url: typeof parsed.url === 'string' && parsed.url.startsWith('/') ? parsed.url : payload.url,
        tag: typeof parsed.tag === 'string' && parsed.tag ? parsed.tag : payload.tag,
      }
    } catch {
      const text = event.data.text()
      if (text) payload.body = text
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: payload.tag,
      data: { url: payload.url },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const rawUrl = event.notification.data && typeof event.notification.data.url === 'string'
    ? event.notification.data.url
    : '/inbox'
  const targetUrl = rawUrl.startsWith('/') ? new URL(rawUrl, self.location.origin).href : new URL('/inbox', self.location.origin).href

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          if ('navigate' in client && client.url !== targetUrl) {
            return client.navigate(targetUrl).then((navigated) => (navigated || client).focus())
          }
          return client.focus()
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl)
      }
      return undefined
    }),
  )
})
