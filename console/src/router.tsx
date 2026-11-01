import type { QueryClient } from '@tanstack/react-query'
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router'

import { AppShell } from '@/components/app-shell'
import { NotFound, RouteError } from '@/components/route-states'
import { ApiError } from '@/lib/api'
import { meQuery } from '@/lib/queries'
import { DeviceDetailPage } from '@/routes/device-detail'
import { LoginPage } from '@/routes/login'
import { ProjectDetailPage, type ProjectTab } from '@/routes/project-detail'
import { ProjectsPage } from '@/routes/projects'

type RouterContext = { queryClient: QueryClient }

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
})

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof search.redirect === 'string' && search.redirect.startsWith('/') ? search.redirect : undefined,
  }),
  beforeLoad: async ({ context, search }) => {
    // Already signed in: skip the login form.
    const me = await context.queryClient.fetchQuery(meQuery).catch(() => null)
    if (me?.admin) throw redirect({ to: search.redirect ?? '/', replace: true })
  },
  component: LoginPage,
})

const authRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'auth',
  beforeLoad: async ({ context, location }) => {
    try {
      await context.queryClient.ensureQueryData(meQuery)
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        throw redirect({ to: '/login', search: { redirect: location.href }, replace: true })
      }
      throw err
    }
  },
  component: AppShell,
  errorComponent: RouteError,
})

const projectsRoute = createRoute({
  getParentRoute: () => authRoute,
  path: '/',
  component: ProjectsPage,
})

const tabs: ProjectTab[] = ['integration', 'devices', 'keys', 'settings']

const projectRoute = createRoute({
  getParentRoute: () => authRoute,
  path: '/projects/$projectId',
  validateSearch: (search: Record<string, unknown>): { tab?: ProjectTab } => ({
    tab: tabs.includes(search.tab as ProjectTab) ? (search.tab as ProjectTab) : undefined,
  }),
  component: ProjectDetailPage,
})

const deviceRoute = createRoute({
  getParentRoute: () => authRoute,
  path: '/projects/$projectId/devices/$deviceId',
  component: DeviceDetailPage,
})

const routeTree = rootRoute.addChildren([loginRoute, authRoute.addChildren([projectsRoute, projectRoute, deviceRoute])])

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    scrollRestoration: true,
  })
}

