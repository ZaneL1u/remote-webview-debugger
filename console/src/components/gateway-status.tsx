import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ActivityIcon,
  BookOpenIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  UnplugIcon,
} from 'lucide-react'
import type * as React from 'react'

import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { ApiError, errorMessage } from '@/lib/api'
import { formatCount, formatDuration, relativeTime } from '@/lib/format'
import { configQuery, STATUS_POLL_MS, statusQuery } from '@/lib/queries'
import { type StreamState, useStreamState } from '@/lib/stream'
import type { MeasuredStatus } from '@/lib/types'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'

export type GatewayHealth = 'checking' | 'connected' | 'degraded' | 'disconnected'

const SLOW_MS = 1500

const healthMeta: Record<GatewayHealth, { label: string; dot: string; text: string }> = {
  checking: { label: '检查中', dot: 'bg-muted-foreground/50', text: 'text-muted-foreground' },
  connected: { label: '已连接', dot: 'bg-success', text: 'text-foreground' },
  degraded: { label: '部分可用', dot: 'bg-warning', text: 'text-warning' },
  disconnected: { label: '已断开', dot: 'bg-destructive', text: 'text-destructive' },
}

function useGatewayHealth() {
  const status = useQuery(statusQuery)
  const stream = useStreamState()
  // A gateway older than section 10.7 has no /status: report what we can.
  const legacy = status.error instanceof ApiError && status.error.status === 404
  const failing = status.isError && !legacy && status.errorUpdatedAt >= status.dataUpdatedAt
  const data = failing ? undefined : status.data

  let health: GatewayHealth
  const reasons: string[] = []
  if (failing) {
    health = 'disconnected'
  } else if (!data && !legacy) {
    health = 'checking'
  } else {
    health = 'connected'
    if (data && !data.ok) reasons.push('网关自检未通过')
    if (data && data.rttMs > SLOW_MS) reasons.push(`响应较慢（${data.rttMs} ms）`)
    if (stream.status === 'down') reasons.push('实时推送已断开，暂时轮询刷新')
    if (reasons.length) health = 'degraded'
  }
  return { status, data, legacy, health, reasons, stream }
}

function rttQuality(ms: number) {
  if (ms < 150) return { label: '良好', className: 'text-success' }
  if (ms < SLOW_MS) return { label: '一般', className: 'text-warning' }
  return { label: '较慢', className: 'text-destructive' }
}

/** Header pill: connection state + latency, with a details popover. */
export function GatewayStatus({ className }: { className?: string }) {
  const { status, data, legacy, health, reasons, stream } = useGatewayHealth()
  const m = healthMeta[health]

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className={cn('gap-2 px-2 font-normal text-muted-foreground hover:text-foreground', className)}
            aria-label={`网关状态：${m.label}`}
            data-gateway={health}
          />
        }
      >
        <span className="relative flex size-2">
          {health === 'connected' && stream.status === 'live' && (
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-40 [animation-duration:2.4s]" />
          )}
          <span className={cn('relative inline-flex size-2 rounded-full', m.dot)} />
        </span>
        <span className={cn('hidden text-xs font-medium lg:inline', m.text)}>{m.label}</span>
        {data && (
          <span className="hidden w-12 text-left font-mono text-[11px] text-muted-foreground tabular-nums md:inline">
            {data.rttMs} ms
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-[22rem] p-0">
        <StatusDetails
          health={health}
          reasons={reasons}
          data={data}
          legacy={legacy}
          stream={stream}
          error={status.error}
          fetching={status.isFetching}
          refetch={() => void status.refetch()}
          lastOkAt={status.data?.checkedAt}
        />
      </PopoverContent>
    </Popover>
  )
}

function StatusDetails({
  health,
  reasons,
  data,
  legacy,
  stream,
  error,
  fetching,
  refetch,
  lastOkAt,
}: {
  health: GatewayHealth
  reasons: string[]
  data?: MeasuredStatus
  legacy: boolean
  stream: StreamState
  error: unknown
  fetching: boolean
  refetch: () => void
  lastOkAt?: number
}) {
  const now = useNow(1000)
  const config = useQuery(configQuery)
  const gatewayUrl = data?.gatewayUrl ?? config.data?.gatewayUrl
  const m = healthMeta[health]
  const icon =
    health === 'connected' ? (
      <CircleCheckIcon className="text-success" />
    ) : health === 'degraded' ? (
      <CircleAlertIcon className="text-warning" />
    ) : health === 'disconnected' ? (
      <UnplugIcon className="text-destructive" />
    ) : (
      <LoaderCircleIcon className="animate-spin text-muted-foreground" />
    )
  const summary =
    health === 'disconnected'
      ? `无法连接网关：${errorMessage(error)}。每 ${STATUS_POLL_MS / 1000} 秒自动重试。`
      : health === 'degraded'
        ? reasons.join('；') + '。'
        : health === 'checking'
          ? '正在检查网关…'
          : legacy
            ? '网关可用。这个版本的网关没有状态接口，详细指标不可用。'
            : '网关运行正常，设备变化实时推送到控制台。'
  const uptime = data ? data.uptimeSec + Math.max(0, Math.floor((now - data.checkedAt) / 1000)) : null

  return (
    <div className="divide-y" data-testid="gateway-status-details">
      <div className="flex gap-3 p-4">
        <span className="mt-0.5 [&_svg]:size-5">{icon}</span>
        <div className="min-w-0 flex-1 space-y-1">
          <PopoverTitle className={cn('font-semibold', m.text)}>网关{m.label}</PopoverTitle>
          <p className="text-xs leading-relaxed text-muted-foreground">{summary}</p>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-px bg-border">
        <Stat label="延迟">
          {data ? (
            <>
              <span className="font-mono tabular-nums">{data.rttMs} ms</span>
              <span className={cn('ml-1.5 text-xs', rttQuality(data.rttMs).className)}>{rttQuality(data.rttMs).label}</span>
            </>
          ) : (
            '—'
          )}
        </Stat>
        <Stat label="实时推送">
          <span className="inline-flex items-center gap-1.5" data-stream-detail={stream.status}>
            <span
              className={cn(
                'size-1.5 rounded-full',
                stream.status === 'live' ? 'bg-success' : stream.status === 'down' ? 'bg-warning' : 'bg-muted-foreground/50',
              )}
            />
            {stream.status === 'live' ? 'SSE 实时' : stream.status === 'down' ? '轮询中' : '连接中…'}
          </span>
        </Stat>
        <Stat label="在线设备">
          <span className="tabular-nums">{formatCount(data?.onlineDevices)}</span>
          {data && <span className="text-xs text-muted-foreground"> / {formatCount(data.totalDevices)}</span>}
        </Stat>
        <Stat label="AI 接入">
          <span className="tabular-nums">{formatCount(data?.attachedAgents)}</span>
        </Stat>
        <Stat label="页面连接">
          <span className="tabular-nums">{formatCount(data?.connectedPages)}</span>
          {data && <span className="text-xs text-muted-foreground"> · WS {formatCount(data.wsConnections)}</span>}
        </Stat>
        <Stat label="项目">
          <span className="tabular-nums">{formatCount(data?.projects)}</span>
        </Stat>
        <Stat label="网关版本">
          <span className="font-mono text-xs">{data?.version ?? config.data?.version ?? '—'}</span>
        </Stat>
        <Stat label="SDK 版本">
          <span className="font-mono text-xs">{data?.sdkVersion ?? config.data?.sdkVersion ?? '—'}</span>
        </Stat>
        <Stat label="运行时长">{uptime !== null ? formatDuration(uptime) : '—'}</Stat>
        <Stat label="数据库">{data?.db ? dbLabel(data.db) : '—'}</Stat>
      </dl>

      {gatewayUrl && (
        <div className="space-y-1 px-4 py-3">
          <p className="text-xs text-muted-foreground">网关地址</p>
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={gatewayUrl}>
              {gatewayUrl}
            </span>
            <CopyButton value={gatewayUrl} variant="ghost" toastLabel="网关地址已复制" />
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ActivityIcon className="size-3.5" />
          {data
            ? `${relativeTime(data.checkedAt, now)}检查`
            : lastOkAt
              ? `上次正常：${relativeTime(lastOkAt, now)}`
              : '尚未连通'}
          {stream.status === 'live' && stream.since
            ? now - stream.since < 60_000
              ? ' · 推送刚连上'
              : ` · 推送已连 ${formatDuration((now - stream.since) / 1000)}`
            : ''}
        </span>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={refetch} disabled={fetching}>
            <RefreshCwIcon className={cn(fetching && 'animate-spin')} />
            检查
          </Button>
          <Button variant="ghost" size="xs" nativeButton={false} render={<Link to="/docs" hash="troubleshoot" />}>
            <BookOpenIcon />
            排障
          </Button>
        </div>
      </div>
    </div>
  )
}

function dbLabel(db: string) {
  const d = db.toLowerCase()
  if (d.includes('postgres')) return 'PostgreSQL'
  if (d.includes('sqlite')) return 'SQLite'
  return db
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-popover px-4 py-2.5">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-sm">{children}</dd>
    </div>
  )
}
