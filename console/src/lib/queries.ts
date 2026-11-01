import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'

import { api } from './api'
import { POLL_MS } from './query'
import type { AuditFilters, DeviceStatusFilter } from './types'

export const meQuery = queryOptions({ queryKey: ['me'], queryFn: api.me, staleTime: 60_000 })

export const configQuery = queryOptions({ queryKey: ['config'], queryFn: api.config, staleTime: 5 * 60_000 })

export const projectsQuery = queryOptions({ queryKey: ['projects'], queryFn: api.projects, refetchInterval: 5000 })

// `live` is true while the project's SSE stream (section 10.6) is connected: the stream keeps these
// caches fresh, and the 2 second polling only runs as a fallback while it is down.

export const integrationQuery = (projectId: string, live = false) =>
  queryOptions({
    queryKey: ['projects', projectId, 'integration'],
    queryFn: () => api.integration(projectId),
    refetchInterval: live ? false : POLL_MS,
  })

export const keysQuery = (projectId: string) =>
  queryOptions({ queryKey: ['projects', projectId, 'keys'], queryFn: () => api.keys(projectId) })

export const devicesQuery = (projectId: string, status: DeviceStatusFilter, live = false) =>
  queryOptions({
    queryKey: ['projects', projectId, 'devices', status],
    queryFn: () => api.devices(projectId, status),
    refetchInterval: live ? false : POLL_MS,
  })

export const deviceQuery = (deviceId: string, live = false) =>
  queryOptions({
    queryKey: ['devices', deviceId],
    queryFn: () => api.device(deviceId),
    refetchInterval: live ? false : POLL_MS,
  })

export const membersQuery = queryOptions({ queryKey: ['members'], queryFn: api.members })

export const deviceInvitesQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['projects', projectId, 'invites'],
    queryFn: () => api.deviceInvites(projectId),
    // Picks up "used" without a stream event of its own.
    refetchInterval: 10_000,
  })

export const auditQuery = (filters: AuditFilters) =>
  infiniteQueryOptions({
    queryKey: ['audit', filters],
    queryFn: ({ pageParam }) => api.audit(filters, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
    staleTime: 10_000,
  })
