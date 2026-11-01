import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'

import type { Device, DeviceDetail, DeviceStatusFilter, Integration, TimelineEvent } from './types'

// Live updates over SSE (docs/protocol.md section 10.6). One EventSource per project, shared by every
// mounted subscriber, writing straight into the React Query caches. While it is down the device
// queries fall back to polling (see `live` in queries.ts).

export type StreamStatus = 'connecting' | 'live' | 'down'

const SILENCE_MS = 60_000 // the gateway pings every 25 seconds
const RETRY_MIN_MS = 2_000
const RETRY_MAX_MS = 30_000
const LINGER_MS = 5_000 // keep the connection across project -> device navigation

class ProjectStream {
  status: StreamStatus = 'connecting'
  private listeners = new Set<() => void>()
  private source: EventSource | null = null
  private retryMs = RETRY_MIN_MS
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private silenceTimer: ReturnType<typeof setTimeout> | undefined
  private lingerTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly projectId: string,
    private readonly queryClient: QueryClient,
  ) {}

  subscribe(listener: () => void) {
    clearTimeout(this.lingerTimer)
    this.listeners.add(listener)
    if (!this.source && this.retryTimer === undefined) this.connect()
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.lingerTimer = setTimeout(() => this.close(), LINGER_MS)
    }
  }

  private setStatus(status: StreamStatus) {
    if (status === this.status) return
    this.status = status
    this.listeners.forEach((l) => l())
  }

  private connect() {
    this.retryTimer = undefined
    if (typeof EventSource === 'undefined') return this.setStatus('down')
    const source = new EventSource(`/v1/api/stream?project=${encodeURIComponent(this.projectId)}`, {
      withCredentials: true,
    })
    this.source = source
    source.addEventListener('open', () => {
      this.retryMs = RETRY_MIN_MS
      this.alive()
      this.setStatus('live')
      // Catch up on whatever changed while there was no stream (including before the first connect).
      void this.queryClient.invalidateQueries({ queryKey: ['projects', this.projectId, 'devices'] })
      void this.queryClient.invalidateQueries({ queryKey: ['projects', this.projectId, 'integration'] })
      void this.queryClient.invalidateQueries({ queryKey: ['devices'] })
    })
    source.addEventListener('ping', () => this.alive())
    source.addEventListener('device', (e) => {
      this.alive()
      const device = parse<Device>(e)
      if (device) applyDevice(this.queryClient, this.projectId, device)
    })
    source.addEventListener('timeline', (e) => {
      this.alive()
      const data = parse<{ deviceId: string; event: TimelineEvent }>(e)
      if (data?.deviceId && data.event) applyTimeline(this.queryClient, data.deviceId, data.event)
    })
    source.addEventListener('error', () => {
      this.setStatus('down')
      // CONNECTING: the browser retries by itself. CLOSED (HTTP error, wrong content type): we retry.
      if (source.readyState === EventSource.CLOSED) this.reconnectLater()
    })
  }

  private alive() {
    clearTimeout(this.silenceTimer)
    this.silenceTimer = setTimeout(() => {
      this.setStatus('down')
      this.reconnectLater()
    }, SILENCE_MS)
  }

  private reconnectLater() {
    this.teardown()
    this.retryTimer = setTimeout(() => this.connect(), this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS)
  }

  private teardown() {
    clearTimeout(this.silenceTimer)
    this.source?.close()
    this.source = null
  }

  private close() {
    this.teardown()
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.retryMs = RETRY_MIN_MS
    this.status = 'connecting'
  }
}

function parse<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent<string>).data) as T
  } catch {
    return null
  }
}

function matches(status: DeviceStatusFilter, d: Device) {
  return status === 'all' || (status === 'online' ? d.online : d.help)
}

function applyDevice(queryClient: QueryClient, projectId: string, device: Device) {
  for (const [key, list] of queryClient.getQueriesData<Device[]>({ queryKey: ['projects', projectId, 'devices'] })) {
    if (!list) continue
    const status = key[3] as DeviceStatusFilter
    const rest = list.filter((d) => d.id !== device.id)
    queryClient.setQueryData<Device[]>(key, matches(status, device) ? [device, ...rest] : rest)
  }

  const detailKey = ['devices', device.id]
  const detail = queryClient.getQueryData<DeviceDetail>(detailKey)
  if (detail) {
    const { pages, ...fields } = device
    queryClient.setQueryData<DeviceDetail>(detailKey, { ...detail, ...fields })
    // The event only carries a page count; fetch the page list when it may have changed.
    const cur = device.currentPage
    if (pages !== detail.pages.length || cur?.label !== detail.currentPage?.label || cur?.url !== detail.currentPage?.url) {
      void queryClient.invalidateQueries({ queryKey: detailKey, exact: true })
    }
  }

  const integrationKey = ['projects', projectId, 'integration']
  const integration = queryClient.getQueryData<Integration>(integrationKey)
  if (integration) {
    if (integration.lastDevice?.id === device.id && integration.lastDevice.online === device.online) {
      queryClient.setQueryData<Integration>(integrationKey, { ...integration, lastDevice: device })
    } else {
      void queryClient.invalidateQueries({ queryKey: integrationKey, exact: true })
    }
  }
}

function applyTimeline(queryClient: QueryClient, deviceId: string, event: TimelineEvent) {
  queryClient.setQueryData<DeviceDetail>(['devices', deviceId], (old) => {
    if (!old) return old
    const dup = old.timeline
      .slice(-20)
      .some((e) => e.at === event.at && e.kind === event.kind && e.summary === event.summary)
    return dup ? old : { ...old, timeline: [...old.timeline, event].slice(-100) }
  })
}

const streams = new Map<string, ProjectStream>()

/** Connects (or joins) the project's SSE stream while the calling component is mounted. */
export function useProjectStream(projectId: string): StreamStatus {
  const queryClient = useQueryClient()
  const get = useCallback(() => {
    let stream = streams.get(projectId)
    if (!stream) {
      stream = new ProjectStream(projectId, queryClient)
      streams.set(projectId, stream)
    }
    return stream
  }, [projectId, queryClient])
  const subscribe = useCallback((listener: () => void) => get().subscribe(listener), [get])
  return useSyncExternalStore(subscribe, () => get().status)
}
