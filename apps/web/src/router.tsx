import { Suspense, lazy, useCallback, useEffect, useMemo } from 'react'
import { createRouter, createRootRoute, createRoute, Outlet, redirect, createHashHistory } from '@tanstack/react-router'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { PrimaryLayout } from './modules/layout/PrimaryLayout'
import {
  defaultMicroAppId,
  isValidMicroAppId,
  MicroAppId,
  type MicroAppNavigationIntent,
} from './modules/layout/micro-app-registry'
import { normalizeLegacyMicroAppId, rememberLastMicroApp, resolveStartupMicroAppId } from './lib/micro-apps/startup'
import { SolidLoginOverlay } from './modules/login'
import { AppUpdateBanner } from './components/AppUpdateBanner'
import { formatLoginErrorForUser } from './modules/login/error-messages'
import {
  resolveAndConsumePostLoginTarget,
  setPendingPostLoginMicroAppId,
} from './modules/login/login-utils'
import { useSession } from './providers/solid-session-context'
import {
  validateFilesRouteSearch,
  withStructuredSubjectRouteSearch,
  type FilesStructuredSubjectRouteState,
  type FilesRouteSearch,
} from './modules/files/route-state'
import { FilesRouteBridgeProvider } from './modules/files/app/FilesRouteContext'
import { useCardDialog } from './lib/card-dialog'
import { useFilesStore } from './modules/files/app/store'

const LazyCardDialogHost = lazy(() =>
  import('./modules/files/features/card-dialog/CardDialogHost').then((mod) => ({ default: mod.CardDialogHost })),
)

function ConditionalCardDialogHost() {
  const isOpen = useCardDialog((state) => Boolean(state.request))
  if (!isOpen) return null
  return (
    <Suspense fallback={null}>
      <LazyCardDialogHost />
    </Suspense>
  )
}

const SolidAuthCallback = lazy(() => import('./components/AuthCallback'))
const DebugSearchableSelect = lazy(() =>
  import('./components/debug/DebugSearchableSelect').then((mod) => ({ default: mod.DebugSearchableSelect })),
)
const DebugChatPage = lazy(() =>
  import('./components/debug/DebugChatPage').then((mod) => ({ default: mod.DebugChatPage })),
)
const InruptTest = lazy(() => import('./pages/InruptTest'))
const InruptSimpleTest = lazy(() => import('./pages/InruptSimpleTest'))
const SolidUiReactTest = lazy(() => import('./app/test/solid-ui-react'))
const SetupView = lazy(() =>
  import('./modules/settings').then((mod) => ({ default: mod.SetupView })),
)
const DeviceApprovePage = lazy(() =>
  import('./modules/device/DeviceApprovePage').then((mod) => ({ default: mod.DeviceApprovePage })),
)
const InviteLandingPage = lazy(() =>
  import('./modules/chat/features/invite/InviteLandingPage').then((mod) => ({ default: mod.InviteLandingPage })),
)

function RouteFallback() {
  return <div className="min-h-app-viewport bg-background" />
}

// Root route component
const RootComponent = () => {
  return (
    <div className="min-h-app-viewport bg-background text-foreground">
      <Outlet />
      <SolidLoginOverlay />
      <AppUpdateBanner />
    </div>
  )
}

function RouteErrorComponent({ error }: { error: unknown }) {
  const message = formatLoginErrorForUser(error, '页面加载失败。请刷新页面，或重新进入 LinX。')

  return (
    <div className="min-h-app-viewport bg-background p-4 text-sm text-destructive">
      <div className="mx-auto mt-16 max-w-sm rounded-2xl border border-destructive/20 bg-destructive/5 p-4">
        <p className="font-medium">页面暂时无法打开</p>
        <p className="mt-2 leading-relaxed text-muted-foreground">{message}</p>
      </div>
    </div>
  )
}

// Not Found component
const NotFoundComponent = () => {
  return (
    <div className="min-h-app-viewport flex items-center justify-center bg-background text-foreground">
      <div className="text-center">
        <h1 className="text-4xl font-bold mb-4">404</h1>
        <p className="text-muted-foreground mb-4">页面未找到</p>
        <a href="/" className="text-primary hover:underline">
          返回首页
        </a>
      </div>
    </div>
  )
}

// Define the root route
const rootRoute = createRootRoute({
  component: RootComponent,
  errorComponent: RouteErrorComponent,
  notFoundComponent: NotFoundComponent,
})

// Debug route
const debugSearchSelectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/debug/search-select',
  component: () => (
    <Suspense fallback={<RouteFallback />}>
      <DebugSearchableSelect />
    </Suspense>
  ),
})

const debugChatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/debug/chat',
  component: () => (
    <Suspense fallback={<RouteFallback />}>
      <DebugChatPage />
    </Suspense>
  ),
})

// Inrupt 测试路由
const inruptTestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/inrupt-test',
  component: () => (
    <Suspense fallback={<RouteFallback />}>
      <InruptTest />
    </Suspense>
  ),
})

// solid-ui-react 测试路由
const solidUiReactTestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/test/solid-ui-react',
  component: () => (
    <Suspense fallback={<RouteFallback />}>
      <SolidUiReactTest />
    </Suspense>
  ),
})

// Inrupt Simple 测试路由 (本地模块)
const inruptSimpleTestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/test/inrupt-simple',
  component: () => (
    <Suspense fallback={<RouteFallback />}>
      <InruptSimpleTest />
    </Suspense>
  ),
})

const devOnlyRoutes = import.meta.env.DEV
  ? [debugSearchSelectRoute, debugChatRoute, inruptTestRoute, solidUiReactTestRoute, inruptSimpleTestRoute]
  : []

// Setup route for LinX Service configuration
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: () => (
    <Suspense fallback={<RouteFallback />}>
      <SetupView />
    </Suspense>
  ),
})

// Headless device pairing / QR code approval route (/device?code=XXXX-YYYY)
const deviceApproveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/device',
  validateSearch: (search: Record<string, unknown>): { code?: string } => {
    const raw = typeof search.code === 'string'
      ? search.code
      : typeof search.user_code === 'string'
        ? search.user_code
        : ''
    return { code: raw.trim() ? raw.trim() : undefined }
  },
  component: function DeviceApproveRouteComponent() {
    const { code } = useSearch({ from: deviceApproveRoute.id })
    return (
      <Suspense fallback={<RouteFallback />}>
        <DeviceApprovePage initialCode={code} />
      </Suspense>
    )
  },
})

// Public group invite landing route (/invite/<token>?issuer=<encodedIssuerOrigin>)
const inviteLandingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  validateSearch: (search: Record<string, unknown>): { issuer?: string } => {
    const raw = typeof search.issuer === 'string' ? search.issuer.trim() : ''
    return raw ? { issuer: raw } : {}
  },
  component: function InviteLandingRouteComponent() {
    const { token } = useParams({ from: inviteLandingRoute.id })
    const { issuer } = useSearch({ from: inviteLandingRoute.id })
    return (
      <Suspense fallback={<RouteFallback />}>
        <InviteLandingPage token={token} issuer={issuer} />
      </Suspense>
    )
  },
})

function AuthCallbackRouteComponent() {
  const navigate = useNavigate()
  const { session } = useSession()

  const handleSuccess = useCallback(() => {
    const target = resolveAndConsumePostLoginTarget(session.info.sessionId)
    if (target.kind === 'path') {
      void navigate({
        to: target.pathname as never,
        search: target.search as never,
        replace: true,
      })
      return
    }
    void navigate({ to: '/$microAppId', params: { microAppId: target.microAppId }, replace: true })
  }, [navigate, session])

  const handleError = useCallback(() => {
    void navigate({ to: '/$microAppId', params: { microAppId: defaultMicroAppId }, replace: true })
  }, [navigate])

  return (
    <Suspense fallback={<RouteFallback />}>
      <SolidAuthCallback
        onSuccess={handleSuccess}
        onError={handleError}
      />
    </Suspense>
  )
}

// Auth callback route
const callbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/auth/callback',
  component: AuthCallbackRouteComponent,
})

const microAppRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$microAppId',
  validateSearch: validateFilesRouteSearch,
  beforeLoad: ({ params }) => {
    const normalized = normalizeLegacyMicroAppId(params.microAppId)
    if (normalized !== params.microAppId && isValidMicroAppId(normalized)) {
      throw redirect({
        to: '/$microAppId',
        params: { microAppId: normalized },
        replace: true,
      })
    }
    if (!isValidMicroAppId(params.microAppId)) {
      throw redirect({
        to: '/$microAppId',
        params: { microAppId: defaultMicroAppId },
      })
    }
  },
  component: function MicroAppRouteComponent() {
    const { microAppId: routeMicroAppId } = useParams({ from: microAppRoute.id })
    const microAppId = isValidMicroAppId(routeMicroAppId) ? routeMicroAppId : defaultMicroAppId
    const navigate = useNavigate({ from: microAppRoute.id })
    const search = useSearch({ from: microAppRoute.id }) as FilesRouteSearch
    useEffect(() => {
      setPendingPostLoginMicroAppId(microAppId)
      rememberLastMicroApp(microAppId)
    }, [microAppId])

    const filesRouteBridge = useMemo(() => ({
      search,
      pushStructuredSubjectRoute: (route: FilesStructuredSubjectRouteState) => {
        void navigate({
          search: (current) => withStructuredSubjectRouteSearch(current as Record<string, unknown>, route),
        })
      },
      clearStructuredSubjectRoute: () => {
        void navigate({
          replace: true,
          search: (current) => withStructuredSubjectRouteSearch(current as Record<string, unknown>, null),
        })
      },
    }), [navigate, search])

    const handleMicroAppNavigation = useCallback((id: MicroAppId, intent: MicroAppNavigationIntent) => {
      if (id !== 'files') return
      if (intent === 'chat-files') {
        useFilesStore.getState().openChatFilesScope()
        return
      }
      useFilesStore.getState().openAllFilesScope()
    }, [])

    return (
      <FilesRouteBridgeProvider bridge={filesRouteBridge}>
        <PrimaryLayout microAppId={microAppId as MicroAppId} onNavigate={handleMicroAppNavigation} />
        <ConditionalCardDialogHost />
      </FilesRouteBridgeProvider>
    )
  },
})

const homeRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    const startupId = resolveStartupMicroAppId(isValidMicroAppId)
    throw redirect({
      to: '/$microAppId',
      params: { microAppId: (startupId as MicroAppId | null) ?? defaultMicroAppId },
    })
  },
  component: () => null,
})

const prefixedMicroAppRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app/$microAppId',
  beforeLoad: ({ params }) => {
    const normalized = normalizeLegacyMicroAppId(params.microAppId)
    throw redirect({
      to: '/$microAppId',
      params: { microAppId: isValidMicroAppId(normalized) ? (normalized as MicroAppId) : defaultMicroAppId },
      replace: true,
    })
  },
  component: () => null,
})

const appDemoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app/demo',
  beforeLoad: () => {
    throw redirect({
      to: '/$microAppId',
      params: { microAppId: defaultMicroAppId },
    })
  },
  component: () => null,
})

// 干净的Layout示例
// Create the route tree
const routeTree = rootRoute.addChildren([
  ...devOnlyRoutes,
  setupRoute,
  deviceApproveRoute,
  inviteLandingRoute,
  callbackRoute,
  homeRedirectRoute,
  microAppRoute,
  prefixedMicroAppRoute,
  appDemoRoute,
])

// Create and export the router
const history = typeof window !== 'undefined' && window.location.protocol === 'file:'
  ? createHashHistory()
  : undefined

export const router = createRouter({ 
  routeTree,
  defaultPreload: 'intent',
  history,
})

// Register router for type safety
declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
