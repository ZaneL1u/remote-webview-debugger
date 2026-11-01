import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  CheckIcon,
  ChevronRightIcon,
  GlobeIcon,
  LoaderCircleIcon,
  PencilIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ZapIcon,
} from 'lucide-react'
import type * as React from 'react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { CodeBlock } from '@/components/code-block'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { OnlineBadge } from '@/components/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { TestResultView } from '@/features/test-result'
import { api } from '@/lib/api'
import { formatDate, invalidOrigins, parseOrigins, platformLabel, relativeTime, summarizeUA } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { configQuery, integrationQuery, projectsQuery } from '@/lib/queries'
import { androidSnippet, h5PinnedSnippet, h5Snippet, iosSnippet, pinnedSdkUrl } from '@/lib/snippets'
import { useProjectStream } from '@/lib/stream'
import type { GatewayConfig, Integration, Project } from '@/lib/types'
import { cn } from '@/lib/utils'

export function IntegrationTab({ project }: { project: Project }) {
  const config = useQuery(configQuery)
  const stream = useProjectStream(project.id)
  const integration = useQuery(integrationQuery(project.id, stream === 'live'))
  const gateway = config.data?.gatewayUrl ?? integration.data?.gatewayUrl
  const appKey = project.appKey
  const queryClient = useQueryClient()
  const online = integration.data?.onlineDevices

  // Keep the header's online/total counters in step with the faster integration polling.
  useEffect(() => {
    if (online !== undefined && online !== project.onlineDevices) {
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey })
    }
  }, [online, project.onlineDevices, queryClient])

  return (
    <div className="grid gap-5 lg:grid-cols-5">
      <div className="min-w-0 space-y-5 lg:col-span-3">
        <KeyCard project={project} gateway={gateway} sdkUrl={integration.data?.sdkUrl} config={config.data} />
        <SnippetCard gateway={gateway} appKey={appKey} origins={project.allowedOrigins} config={config.data} />
        <OriginsCard project={project} />
      </div>
      <div className="min-w-0 space-y-5 max-lg:order-first lg:col-span-2">
        <VerifyCard project={project} integration={integration.data} loading={integration.isPending} />
        <TroubleshootCard />
      </div>
    </div>
  )
}

function Field({ label, value, mono = true }: { label: string; value?: string; mono?: boolean }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      {value ? (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 py-1 pr-1 pl-3">
          <span className={cn('min-w-0 flex-1 truncate text-sm', mono && 'font-mono')} title={value}>
            {value}
          </span>
          <CopyButton value={value} variant="ghost" />
        </div>
      ) : (
        <Skeleton className="h-9 w-full" />
      )}
    </div>
  )
}

function KeyCard({
  project,
  gateway,
  sdkUrl,
  config,
}: {
  project: Project
  gateway?: string
  sdkUrl?: string
  config?: GatewayConfig
}) {
  const queryClient = useQueryClient()
  const manage = useCan('project.manage')
  const rotate = useMutation({
    mutationFn: () => api.rotateAppKey(project.id),
    onSuccess: (updated) => {
      queryClient.setQueryData<Project[]>(projectsQuery.queryKey, (old) =>
        old?.map((p) => (p.id === updated.id ? updated : p)),
      )
      void queryClient.invalidateQueries({ queryKey: ['projects', project.id] })
      toast.success('接入 Key 已轮换，请尽快更新页面里的接入代码')
    },
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>接入信息</CardTitle>
        <CardDescription>接入 Key 会出现在页面源码里，本身是公开的：只能让设备上线，不能控制设备。</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field label="网关地址" value={gateway} />
        <div className="space-y-1.5">
          <Field label="接入 Key（AppKey）" value={project.appKey} />
          <div className={cn('flex justify-end', !manage && 'hidden')}>
            <ConfirmDialog
              trigger={<Button variant="ghost" size="xs" className="text-muted-foreground" />}
              title="轮换接入 Key？"
              description={
                <div className="space-y-2">
                  <p>会生成一个新的接入 Key，旧 Key 立即失效。</p>
                  <p>已经集成旧 Key 的页面将无法上线，直到更新为新 Key。仅在 Key 被滥用时使用。</p>
                </div>
              }
              confirmLabel="确认轮换"
              destructive
              onConfirm={() => rotate.mutateAsync()}
            >
              <RefreshCwIcon />
              轮换 Key
            </ConfirmDialog>
          </div>
        </div>
        {sdkUrl && <Field label="SDK 地址（最新版）" value={sdkUrl} />}
        {gateway && config?.sdkVersion && (
          <Field label={`SDK 地址（固定版本 ${config.sdkVersion}）`} value={pinnedSdkUrl(gateway, config.sdkVersion)} />
        )}
      </CardContent>
    </Card>
  )
}

function SnippetCard({
  gateway,
  appKey,
  origins,
  config,
}: {
  gateway?: string
  appKey: string
  origins: string[]
  config?: GatewayConfig
}) {
  const [variant, setVariant] = useState<'latest' | 'pinned'>('latest')
  const pinnable = !!(config?.sdkVersion && config.sdkIntegrity)
  const pinned = pinnable && variant === 'pinned'
  return (
    <Card>
      <CardHeader>
        <CardTitle>接入代码</CardTitle>
        <CardDescription>
          已经填好当前项目的网关地址和接入 Key，复制即可使用。原生审批、截图桥、设备令牌等完整做法见{' '}
          <Link to="/docs" hash="native" className="text-brand hover:underline">
            接入说明
          </Link>
          。
        </CardDescription>
      </CardHeader>
      <CardContent>
        {gateway ? (
          <Tabs defaultValue="h5" className="gap-3">
            <TabsList>
              <TabsTrigger value="h5">H5 页面</TabsTrigger>
              <TabsTrigger value="ios">iOS（Swift）</TabsTrigger>
              <TabsTrigger value="android">Android（Kotlin）</TabsTrigger>
            </TabsList>
            <TabsContent value="h5" className="space-y-3">
              {pinnable && (
                <div className="space-y-2">
                  <ToggleGroup
                    value={[variant]}
                    onValueChange={(v) => v[0] && setVariant(v[0] as 'latest' | 'pinned')}
                    aria-label="SDK 版本"
                  >
                    <ToggleGroupItem value="latest">最新版</ToggleGroupItem>
                    <ToggleGroupItem value="pinned">固定版本 {config?.sdkVersion}（SRI）</ToggleGroupItem>
                  </ToggleGroup>
                  <p className="text-xs text-muted-foreground">
                    {pinned
                      ? '加载固定版本，浏览器用 integrity 校验文件内容，适合对安全要求高、页面有 CSP 的场景。网关升级后需要手动更新版本号和 integrity。'
                      : '始终加载网关上的最新 SDK，网关升级后自动生效，无需改动页面。'}
                  </p>
                </div>
              )}
              <p className="text-sm text-muted-foreground">
                在页面 <code className="font-mono text-xs">&lt;head&gt;</code> 里尽早加入：
              </p>
              <CodeBlock
                lang="html"
                code={
                  pinned && config?.sdkVersion && config.sdkIntegrity
                    ? h5PinnedSnippet(gateway, appKey, config.sdkVersion, config.sdkIntegrity)
                    : h5Snippet(gateway, appKey)
                }
              />
            </TabsContent>
            <TabsContent value="ios" className="space-y-2">
              <p className="text-sm text-muted-foreground">
                不改 H5 代码，由 App 用 <code className="font-mono text-xs">WKUserScript</code> 在 documentStart 注入：
              </p>
              <CodeBlock lang="swift" code={iosSnippet(gateway, appKey)} maxHeight="26rem" />
            </TabsContent>
            <TabsContent value="android" className="space-y-2">
              <p className="text-sm text-muted-foreground">
                不改 H5 代码，由 App 用 <code className="font-mono text-xs">WebViewCompat.addDocumentStartJavaScript</code>{' '}
                注入：
              </p>
              <CodeBlock lang="kotlin" code={androidSnippet(gateway, appKey, origins)} maxHeight="26rem" />
            </TabsContent>
          </Tabs>
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function OriginsCard({ project }: { project: Project }) {
  const queryClient = useQueryClient()
  const manage = useCan('project.manage')
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: (allowedOrigins: string[]) => api.updateProject(project.id, { allowedOrigins }),
    onSuccess: (updated) => {
      queryClient.setQueryData<Project[]>(projectsQuery.queryKey, (old) =>
        old?.map((p) => (p.id === updated.id ? updated : p)),
      )
      toast.success('允许的域名已保存')
      setEditing(false)
    },
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>允许的域名</CardTitle>
        <CardDescription>配置后，只有这些来源（Origin）的页面能用接入 Key 上线。留空表示不限制。</CardDescription>
        {!editing && manage && (
          <CardAction>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setText(project.allowedOrigins.join('\n'))
                setError(null)
                setEditing(true)
              }}
            >
              <PencilIcon />
              编辑
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {editing ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              const list = parseOrigins(text)
              const bad = invalidOrigins(list)
              if (bad.length) return setError(`格式不正确：${bad.join('、')}（应为 https://host[:port]，可用 *. 通配子域名）`)
              setError(null)
              save.mutate(list)
            }}
          >
            <Textarea
              value={text}
              rows={4}
              autoFocus
              aria-label="允许的域名"
              className="font-mono text-xs md:text-xs"
              placeholder={'https://m.example.com\nhttps://*.example.com'}
              onChange={(e) => setText(e.target.value)}
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)}>
                取消
              </Button>
              <Button type="submit" size="sm" disabled={save.isPending}>
                {save.isPending && <LoaderCircleIcon className="animate-spin" />}
                保存
              </Button>
            </div>
          </form>
        ) : project.allowedOrigins.length ? (
          <div className="flex flex-wrap gap-2">
            {project.allowedOrigins.map((o) => (
              <Badge key={o} variant="secondary" className="font-mono">
                <GlobeIcon />
                {o}
              </Badge>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">未限制：任何来源的页面都可以上线。</p>
        )}
      </CardContent>
    </Card>
  )
}

type StepState = 'done' | 'active' | 'pending'

function Step({
  index,
  title,
  state,
  last,
  children,
}: {
  index: number
  title: string
  state: StepState
  last?: boolean
  children?: React.ReactNode
}) {
  return (
    <li className="relative flex gap-3">
      {!last && (
        <span
          className={cn('absolute top-7 bottom-0 left-[13px] w-px', state === 'done' ? 'bg-success/50' : 'bg-border')}
          aria-hidden
        />
      )}
      <span
        className={cn(
          'relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
          state === 'done' && 'border-success bg-success text-white dark:text-background',
          state === 'active' && 'border-brand bg-brand-soft text-brand',
          state === 'pending' && 'bg-card text-muted-foreground',
        )}
      >
        {state === 'done' ? <CheckIcon className="size-4" /> : index}
      </span>
      <div className={cn('min-w-0 flex-1 pb-6', last && 'pb-0')}>
        <p className={cn('pt-1 text-sm font-medium', state === 'pending' && 'text-muted-foreground')}>{title}</p>
        {children && <div className="mt-2">{children}</div>}
      </div>
    </li>
  )
}

function VerifyCard({
  project,
  integration,
  loading,
}: {
  project: Project
  integration?: Integration
  loading: boolean
}) {
  const device = integration?.lastDevice ?? null
  const focused = device?.currentPage ?? null
  const test = useMutation({ mutationFn: (id: string) => api.testDevice(id), meta: { silent: true } })

  const seen = !!integration?.firstSeenAt
  const step1: StepState = seen ? 'done' : 'active'
  const step2: StepState = device ? (device.online ? 'done' : 'active') : 'pending'
  const step3: StepState = test.data?.ok ? 'done' : device?.online ? 'active' : 'pending'

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          接入验证
          {!seen && !loading && <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />}
        </CardTitle>
        <CardDescription>实时检查设备是否上线、agent 能否真正操作页面。</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="space-y-4">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-7 w-1/2" />
            <Skeleton className="h-7 w-3/5" />
          </div>
        ) : (
          <ol>
            <Step index={1} title={seen ? '已收到设备上线' : '等待第一台设备上线'} state={step1}>
              {seen ? (
                <p className="text-xs text-muted-foreground">
                  首次上线于 {formatDate(integration?.firstSeenAt)}，当前在线 {integration?.onlineDevices ?? 0} 台
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  把接入代码加到页面，然后在 App 或浏览器里打开该页面。设备上线后这里会自动更新。
                  {project.disabled && <span className="mt-1 block text-destructive">项目已停用，设备无法上线。</span>}
                </p>
              )}
            </Step>
            <Step index={2} title={device ? (device.online ? '设备在线' : '设备已离线') : '设备在线'} state={step2}>
              {device && (
                <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-base font-semibold tracking-wider">{device.code}</span>
                    <OnlineBadge online={device.online} />
                  </div>
                  <dl className="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">平台</dt>
                    <dd className="truncate" title={device.ua}>
                      {platformLabel(device.platform)} · {summarizeUA(device.ua)}
                    </dd>
                    <dt className="text-muted-foreground">App 版本</dt>
                    <dd className="truncate">{device.app ? `${device.app.name} ${device.app.version}` : '—（H5 页面）'}</dd>
                    <dt className="text-muted-foreground">当前页面</dt>
                    <dd className="truncate" title={focused?.url}>
                      {focused ? (
                        <>
                          <span className="font-medium">{focused.title || '（无标题）'}</span>
                          <span className="block truncate font-mono text-muted-foreground">{focused.url}</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </dd>
                    <dt className="text-muted-foreground">SDK 版本</dt>
                    <dd className="font-mono">{device.sdk || '—'}</dd>
                    {!device.online && (
                      <>
                        <dt className="text-muted-foreground">最近在线</dt>
                        <dd>{relativeTime(device.lastSeenAt)}</dd>
                      </>
                    )}
                  </dl>
                  <Link
                    to="/devices/$deviceId"
                    params={{ deviceId: device.id }}
                    search={{ from: project.id }}
                    className="inline-flex items-center gap-0.5 text-xs text-brand hover:underline"
                  >
                    查看设备详情
                    <ChevronRightIcon className="size-3" />
                  </Link>
                </div>
              )}
            </Step>
            <Step index={3} title="测试连接" state={step3} last>
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  网关会给设备发一次快照请求，显示往返耗时和快照内容，证明 agent 能操作这台设备。
                </p>
                <Button
                  variant="brand"
                  size="sm"
                  disabled={!device?.online || test.isPending}
                  onClick={() => device && test.mutate(device.id)}
                >
                  {test.isPending ? <LoaderCircleIcon className="animate-spin" /> : <ZapIcon />}
                  {test.isPending ? '测试中…' : '测试连接'}
                </Button>
                {(test.data || test.error) && !test.isPending && (
                  <TestResultView result={test.data} error={test.error} />
                )}
              </div>
            </Step>
          </ol>
        )}
      </CardContent>
    </Card>
  )
}

const troubleshooting: { title: string; body: React.ReactNode }[] = [
  {
    title: 'Key 无效或项目已停用',
    body: '页面 WS 握手返回 401。核对接入代码里的 Key 是否与上方一致（轮换后旧 Key 立即失效），并确认项目未停用。',
  },
  {
    title: '域名不在白名单',
    body: '握手返回 403。把页面的 Origin（协议 + 域名 + 端口）加入「允许的域名」，或清空列表取消限制。',
  },
  {
    title: '页面 CSP 拦截了连接',
    body: (
      <>
        浏览器控制台出现 <code className="font-mono">Refused to connect</code>。在 CSP 的{' '}
        <code className="font-mono">script-src</code> 加上网关域名，<code className="font-mono">connect-src</code> 加上网关的{' '}
        <code className="font-mono">https://</code> 和 <code className="font-mono">wss://</code> 地址。
      </>
    ),
  },
  {
    title: 'SDK 版本过旧',
    body: '固定版本的 SDK 可能与网关协议不兼容。改用最新版地址 /v1/sdk.js，或升级到网关支持的版本。',
  },
  {
    title: '设备在线但测试超时',
    body: 'App 切到后台后 WebView 的 JS 会被暂停。让用户把 App 切回前台、停留在接入了 SDK 的页面再试。',
  },
]

function TroubleshootCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldAlertIcon className="size-4 text-muted-foreground" />
          设备没上线？
        </CardTitle>
        <CardDescription>
          按下面的顺序排查最常见的原因，更多见{' '}
          <Link to="/docs" hash="troubleshoot" className="text-brand hover:underline">
            排障指南
          </Link>
          。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {troubleshooting.map((item) => (
            <li key={item.title} className="py-2.5 first:pt-0 last:pb-0">
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                  {item.title}
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                </summary>
                <p className="mt-1.5 text-sm text-muted-foreground">{item.body}</p>
              </details>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
