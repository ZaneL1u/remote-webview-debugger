import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link } from '@tanstack/react-router'
import {
  AppWindowIcon,
  ArrowDownIcon,
  BotIcon,
  ChevronLeftIcon,
  CircleDotIcon,
  CircleXIcon,
  CompassIcon,
  CrosshairIcon,
  HandIcon,
  HourglassIcon,
  LifeBuoyIcon,
  LoaderCircleIcon,
  MousePointerClickIcon,
  PlugIcon,
  PowerIcon,
  QrCodeIcon,
  ShieldCheckIcon,
  ShieldXIcon,
  SmartphoneIcon,
  SquareTerminalIcon,
  UnplugIcon,
  WifiOffIcon,
  WrenchIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react'
import type * as React from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Callout } from '@/components/callout'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { LiveIndicator } from '@/components/live-indicator'
import { DeviceSystemLabel, OsIcon, osKind } from '@/components/os-icon'
import { InlineError } from '@/components/route-states'
import {
  ControlBadge,
  HelpBadge,
  InvitedBadge,
  LevelBadge,
  OnlineBadge,
  PendingBadge,
  pendingAgentName,
} from '@/components/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { TestResultView } from '@/features/test-result'
import { ApiError, api } from '@/lib/api'
import { formatClock, formatDate, relativeTime } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { levelMeta } from '@/lib/policy'
import { deviceQuery, projectsQuery } from '@/lib/queries'
import { type StreamStatus, useOrgStream } from '@/lib/stream'
import type { DeviceDetail, PendingApproval, TimelineEvent } from '@/lib/types'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { lastDevicesSearch } from '@/routes/devices'

const route = getRouteApi('/auth/devices/$deviceId')

export function DeviceDetailPage() {
  const { deviceId } = route.useParams()
  const { from } = route.useSearch()
  const stream = useOrgStream()
  const device = useQuery(deviceQuery(deviceId, stream === 'live'))
  const projects = useQuery(projectsQuery)
  const fromProject = from ? projects.data?.find((p) => p.id === from) : undefined

  const backClass = 'inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground'
  const back = from ? (
    <Link to="/projects/$projectId" params={{ projectId: from }} search={{ tab: 'devices' }} className={backClass}>
      <ChevronLeftIcon className="size-4" />
      {fromProject ? `${fromProject.name} · 设备` : '项目设备'}
    </Link>
  ) : (
    <Link to="/" search={lastDevicesSearch} className={backClass}>
      <ChevronLeftIcon className="size-4" />
      全部设备
    </Link>
  )

  if (device.isPending) {
    return (
      <div className="space-y-5">
        {back}
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-16 w-full" />
        <div className="grid gap-5 lg:grid-cols-5">
          <Skeleton className="h-72 lg:col-span-2" />
          <Skeleton className="h-72 lg:col-span-3" />
        </div>
      </div>
    )
  }
  if (device.isError) {
    const notFound = device.error instanceof ApiError && device.error.status === 404
    return (
      <div className="space-y-5">
        {back}
        <Card>
          {notFound ? (
            <EmptyState icon={<SmartphoneIcon />} title="设备不存在" description="设备记录可能已被删除。" />
          ) : (
            <InlineError error={device.error} onRetry={() => device.refetch()} />
          )}
        </Card>
      </div>
    )
  }

  const d = device.data
  return (
    <div className="space-y-5">
      {back}
      <DeviceHeader device={d} stream={stream} />
      {d.pending && <PendingCallout pending={d.pending} />}
      <div className="grid gap-5 lg:grid-cols-5">
        <PagesCard device={d} className="lg:col-span-2" />
        <TimelineCard events={d.timeline} className="lg:col-span-3" />
      </div>
    </div>
  )
}

function PendingCallout({ pending }: { pending: PendingApproval }) {
  const now = useNow(1000)
  const left = Math.max(0, Math.ceil((pending.expiresAt - now) / 1000))
  const agent = pendingAgentName(pending)
  const requested = pending.levels.at(-1)
  return (
    <Callout tone="warning">
      <p className="font-medium">
        {pending.kind === 'confirm'
          ? `等待用户确认 ${agent} 的操作`
          : pending.purpose === 'devtools'
            ? `${agent} 申请打开调试工具，等待用户在设备上确认`
            : `${agent} 申请接入，等待用户在设备上确认`}
      </p>
      <p className="text-muted-foreground">
        {requested && pending.kind !== 'confirm' && pending.purpose !== 'devtools' && (
          <>
            申请级别：<span className="font-medium text-foreground">{levelMeta[requested].label}</span>（{requested}）。
          </>
        )}
        {left > 0 ? `还剩 ${left} 秒，超时视为拒绝。` : '已超时，视为拒绝。'}
        用户需要在设备上亲手点击「允许」，控制台无法代替用户确认。
      </p>
    </Callout>
  )
}

function DeviceHeader({ device: d, stream }: { device: DeviceDetail; stream: StreamStatus }) {
  const queryClient = useQueryClient()
  const projects = useQuery(projectsQuery)
  const projectIds = d.projects?.length ? d.projects : [d.projectId]
  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? id
  const [testOpen, setTestOpen] = useState(false)
  const test = useMutation({ mutationFn: () => api.testDevice(d.id), meta: { silent: true } })
  const end = useMutation({
    mutationFn: () => api.endDevice(d.id),
    onSuccess: () => {
      toast.success('已结束调试，agent 已断开')
      void queryClient.invalidateQueries({ queryKey: deviceQuery(d.id).queryKey })
    },
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <OsIcon kind={osKind(d.system, d.platform)} className="size-7 rounded-lg [&_svg]:size-[18px]" />
            <h1 className="font-mono text-2xl font-semibold tracking-wider">{d.code}</h1>
            <CopyButton value={d.code} variant="ghost" ariaLabel="复制设备码" toastLabel="设备码已复制" />
            <OnlineBadge online={d.online} />
            {d.pending ? <PendingBadge pending={d.pending} /> : <ControlBadge state={d.control} agent={d.agent} />}
            {d.help && <HelpBadge />}
            {d.invited && <InvitedBadge />}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {!!d.devtools?.length && (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <WrenchIcon className="size-4" />
                调试工具：
                <span className="text-foreground">{d.devtools.map((w) => `${w.member}（${w.page}）`).join('、')}</span>
              </p>
            )}
            {d.agent && d.control !== 'none' && (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <BotIcon className="size-4" />
                接入方：<span className="text-foreground">{d.agent}</span>
                {d.level && <LevelBadge level={d.level} />}
              </p>
            )}
            <LiveIndicator status={stream} />
          </div>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <Button
            variant="outline"
            className="flex-1 sm:flex-none"
            disabled={!d.online}
            onClick={() => {
              setTestOpen(true)
              test.mutate()
            }}
          >
            <ZapIcon />
            测试连接
          </Button>
          <ConfirmDialog
            trigger={<Button variant="outline" className="flex-1 text-destructive hover:text-destructive sm:flex-none" />}
            disabled={d.control === 'none' && !d.devtools?.length}
            title="结束调试？"
            description="会立即断开当前接入的 agent、关闭所有调试工具窗口并收回授权，设备的控制状态回到「空闲」。页面本身不受影响。"
            confirmLabel="结束调试"
            destructive
            onConfirm={() => end.mutateAsync()}
          >
            <PowerIcon />
            结束调试
          </ConfirmDialog>
        </div>
      </div>

      <Card className="py-4">
        <CardContent>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm md:grid-cols-4">
            <div className="col-span-2 min-w-0">
              <dt className="text-xs text-muted-foreground">设备 ID</dt>
              <dd className="mt-0.5 flex items-center gap-1">
                <span className="truncate font-mono text-[13px]" title={d.id}>
                  {d.id}
                </span>
                <CopyButton value={d.id} variant="ghost" ariaLabel="复制设备 ID" toastLabel="设备 ID 已复制" />
              </dd>
            </div>
            <div className="col-span-2 min-w-0">
              <dt className="text-xs text-muted-foreground">系统</dt>
              <dd className="mt-1">
                <DeviceSystemLabel device={d} className="max-w-full" />
              </dd>
            </div>
            <Meta label="用户 ID" value={d.userId ?? '—'} mono={!!d.userId} />
            <Meta label="App" value={d.app ? `${d.app.name} ${d.app.version}` : 'H5 页面'} />
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">项目</dt>
              <dd className="mt-0.5 flex flex-wrap gap-x-2">
                {projectIds.map((id) => (
                  <Link key={id} to="/projects/$projectId" params={{ projectId: id }} className="truncate hover:text-brand hover:underline">
                    {projectName(id)}
                  </Link>
                ))}
              </dd>
            </div>
            <Meta
              label="接入级别"
              value={d.level && d.control !== 'none' ? `${levelMeta[d.level].label}（${d.level}）` : '未接入'}
            />
            <Meta
              label={d.online ? '本次上线' : '最近在线'}
              value={d.online ? (d.onlineSince ? relativeTime(d.onlineSince) : '在线') : relativeTime(d.lastSeenAt)}
              title={formatDate(d.online ? (d.onlineSince ?? d.lastSeenAt) : d.lastSeenAt)}
            />
            <Meta label="首次上线" value={formatDate(d.firstSeenAt)} />
            <Meta label="SDK 版本" value={d.sdk || '—'} mono />
            <Meta label="页面" value={`${d.pages.length} 个`} />
          </dl>
        </CardContent>
      </Card>

      <Dialog open={testOpen} onOpenChange={setTestOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>测试连接 · {d.code}</DialogTitle>
            <DialogDescription>网关给设备的当前页面发送一次快照请求。</DialogDescription>
          </DialogHeader>
          {test.isPending ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <LoaderCircleIcon className="size-4 animate-spin" />
              正在等待设备响应…
            </div>
          ) : (
            <TestResultView result={test.data} error={test.error} />
          )}
          {!test.isPending && (
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => test.mutate()} disabled={!d.online}>
                再测一次
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Meta({ label, value, mono, title }: { label: string; value: string; mono?: boolean; title?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 truncate', mono && 'font-mono')} title={title ?? value}>
        {value}
      </dd>
    </div>
  )
}

function PagesCard({ device, className }: { device: DeviceDetail; className?: string }) {
  const { pages, online } = device
  const canDevtools = useCan('devtools.open')
  const sorted = [...pages].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
  return (
    <Card className={cn('gap-0 pb-0', className)}>
      <CardHeader className="pb-4">
        <CardTitle>页面</CardTitle>
        <CardDescription>同一台设备上打开的页面组成一个调试会话。</CardDescription>
      </CardHeader>
      {sorted.length === 0 ? (
        <EmptyState
          className="border-t py-10"
          icon={<AppWindowIcon />}
          title={online ? '没有页面连接' : '设备离线'}
          description={online ? undefined : '设备重新打开接入了 SDK 的页面后，页面会出现在这里。'}
        />
      ) : (
        <ul className="divide-y border-t">
          {sorted.map((p) => (
            <li key={p.id} className={cn('space-y-1.5 px-5 py-3', p.selected && 'bg-brand-soft/50')}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono">
                  {p.label}
                </Badge>
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={p.title}>
                  {p.title || '（无标题）'}
                </span>
                {p.selected && (
                  <Badge variant="brand" title="agent 当前选中的页面">
                    <CrosshairIcon />
                    AI 当前页面
                  </Badge>
                )}
                {p.focused && (
                  <Badge variant="outline" title="用户最可能正在看的页面">
                    用户正在看
                  </Badge>
                )}
                <Badge variant={p.visibility === 'visible' ? 'success' : 'muted'}>
                  {p.visibility === 'visible' ? '前台' : '后台'}
                </Badge>
                {canDevtools && (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={p.connected === false}
                    title="用 Chrome DevTools 调试这个页面：元素、控制台、网络、存储"
                    nativeButton={false}
                    render={<Link to="/devices/$deviceId/devtools" params={{ deviceId: device.id }} search={{ page: p.label }} />}
                  >
                    <WrenchIcon />
                    DevTools
                  </Button>
                )}
              </div>
              <p className="truncate font-mono text-xs text-muted-foreground" title={p.url}>
                {p.url}
              </p>
              <p className="text-xs text-muted-foreground">
                {p.openerLabel ? `由 ${p.openerLabel} 打开 · ` : ''}连接于 {relativeTime(p.connectedAt)}
                {device.devtools?.some((w) => w.page === p.label) &&
                  ` · 调试中：${device.devtools
                    .filter((w) => w.page === p.label)
                    .map((w) => w.member)
                    .join('、')}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

const kindMeta: Record<string, { icon: React.ReactNode; tone: string; label: string }> = {
  nav: { icon: <CompassIcon />, tone: 'text-brand', label: '跳转' },
  navigated: { icon: <CompassIcon />, tone: 'text-brand', label: '跳转' },
  reloaded: { icon: <CompassIcon />, tone: 'text-muted-foreground', label: '重新加载' },
  opened: { icon: <AppWindowIcon />, tone: 'text-success', label: '打开页面' },
  closed: { icon: <XIcon />, tone: 'text-muted-foreground', label: '关闭页面' },
  focus: { icon: <AppWindowIcon />, tone: 'text-foreground', label: '回到前台' },
  agent: { icon: <PlugIcon />, tone: 'text-brand', label: 'agent 接入' },
  devtools: { icon: <WrenchIcon />, tone: 'text-brand', label: '调试工具' },
  offline: { icon: <UnplugIcon />, tone: 'text-muted-foreground', label: '设备离线' },
  error: { icon: <CircleXIcon />, tone: 'text-destructive', label: '错误' },
  console_error: { icon: <SquareTerminalIcon />, tone: 'text-destructive', label: 'console 错误' },
  net_fail: { icon: <WifiOffIcon />, tone: 'text-warning', label: '请求失败' },
  user_tap: { icon: <MousePointerClickIcon />, tone: 'text-foreground', label: '用户点击' },
  page_open: { icon: <AppWindowIcon />, tone: 'text-success', label: '打开页面' },
  page_close: { icon: <XIcon />, tone: 'text-muted-foreground', label: '关闭页面' },
  help: { icon: <LifeBuoyIcon />, tone: 'text-destructive', label: '求助' },
  control: { icon: <HandIcon />, tone: 'text-warning', label: '控制' },
  agent_connect: { icon: <PlugIcon />, tone: 'text-brand', label: 'agent 接入' },
  agent_disconnect: { icon: <UnplugIcon />, tone: 'text-muted-foreground', label: 'agent 断开' },
  agent_action: { icon: <BotIcon />, tone: 'text-brand', label: 'agent 操作' },
  connect: { icon: <PlugIcon />, tone: 'text-success', label: '设备上线' },
  disconnect: { icon: <UnplugIcon />, tone: 'text-muted-foreground', label: '设备离线' },
  test: { icon: <ZapIcon />, tone: 'text-brand', label: '测试连接' },
  // Phase 2 (sections 9.1-9.3). The contract does not list these kinds; unknown kinds still render generically.
  invite: { icon: <QrCodeIcon />, tone: 'text-brand', label: '邀请接入' },
  attach_request: { icon: <HourglassIcon />, tone: 'text-warning', label: '申请接入' },
  approval: { icon: <ShieldCheckIcon />, tone: 'text-success', label: '用户批准' },
  confirm: { icon: <ShieldCheckIcon />, tone: 'text-warning', label: '敏感操作确认' },
  denied: { icon: <ShieldXIcon />, tone: 'text-destructive', label: '被拒绝' },
}

function TimelineCard({ events, className }: { events: TimelineEvent[]; className?: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [unseen, setUnseen] = useState(0)
  const prevCount = useRef(0)
  const last = events.at(-1)
  const signature = `${events.length}:${last?.at ?? 0}`

  // Keep the newest event in view unless the user has scrolled up to read older ones.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const added = Math.max(0, events.length - prevCount.current)
    prevCount.current = events.length
    if (stick.current) {
      el.scrollTop = el.scrollHeight
      setUnseen(0)
    } else if (added) {
      setUnseen((n) => n + added)
    }
  }, [signature])

  const jumpToBottom = () => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    stick.current = true
    setUnseen(0)
  }

  return (
    <Card className={cn('gap-0 pb-0', className)}>
      <CardHeader className="pb-4">
        <CardTitle>时间线</CardTitle>
        <CardDescription>最近 100 条跳转、错误、失败请求和用户操作，跨页面按时间排序。</CardDescription>
      </CardHeader>
      <div className="relative border-t">
        {events.length === 0 ? (
          <EmptyState className="py-10" icon={<CircleDotIcon />} title="暂无事件" description="页面发生跳转、报错或用户操作时会记录在这里。" />
        ) : (
          <div
            ref={scroller}
            className="h-[26rem] overflow-y-auto overscroll-contain px-2 py-2 lg:h-[32rem]"
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
              if (stick.current && unseen) setUnseen(0)
            }}
          >
            <ol className="space-y-0.5">
              {events.map((ev, i) => {
                const meta = kindMeta[ev.kind] ?? { icon: <CircleDotIcon />, tone: 'text-muted-foreground', label: ev.kind }
                return (
                  <li
                    key={`${ev.at}-${i}`}
                    className="flex items-start gap-2.5 rounded-md px-3 py-1.5 text-sm hover:bg-muted/50"
                  >
                    <span className="w-16 shrink-0 pt-0.5 font-mono text-xs text-muted-foreground tabular-nums" title={formatDate(ev.at)}>
                      {formatClock(ev.at)}
                    </span>
                    <span className={cn('mt-0.5 shrink-0 [&_svg]:size-4', meta.tone)} title={meta.label}>
                      {meta.icon}
                    </span>
                    {ev.page && (
                      <Badge variant="outline" className="mt-px shrink-0 px-1.5 font-mono text-[11px]">
                        {ev.page}
                      </Badge>
                    )}
                    <span
                      className={cn(
                        'min-w-0 flex-1 break-words',
                        (ev.kind === 'error' || ev.kind === 'console_error') && 'font-mono text-xs leading-5 text-destructive',
                      )}
                    >
                      {ev.summary}
                    </span>
                  </li>
                )
              })}
            </ol>
          </div>
        )}
        {unseen > 0 && (
          <Button
            size="xs"
            variant="brand"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-md"
            onClick={jumpToBottom}
          >
            <ArrowDownIcon />
            {unseen} 条新事件
          </Button>
        )}
      </div>
    </Card>
  )
}
