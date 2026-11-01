import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { BanIcon, KeyRoundIcon, LoaderCircleIcon, NetworkIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Callout } from '@/components/callout'
import { ChoiceCards } from '@/components/choice-cards'
import { CodeBlock } from '@/components/code-block'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { InlineError } from '@/components/route-states'
import { LevelBadge } from '@/components/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { api } from '@/lib/api'
import { formatDate, relativeTime, untilTime } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { levelMeta, levelRank, levels, parseCidrs, resolvePolicy } from '@/lib/policy'
import { configQuery, keysQuery } from '@/lib/queries'
import { hostedMcpCommand, localMcpCommand, mcpJsonConfig } from '@/lib/snippets'
import type { ApiKey, CreatedApiKey, Level, Project } from '@/lib/types'
import { cn } from '@/lib/utils'

const KEY_PLACEHOLDER = 'rwd_sk_live_…'

export function KeysTab({ project }: { project: Project }) {
  const keys = useQuery(keysQuery(project.id))
  const config = useQuery(configQuery)
  const gateway = config.data?.gatewayUrl
  const manage = useCan('key.manage')
  const [createOpen, setCreateOpen] = useState(false)

  const sorted = keys.data
    ? [...keys.data].sort((a, b) => keyRank(a) - keyRank(b) || b.createdAt - a.createdAt)
    : []

  return (
    <div className="space-y-5">
      <Card className="gap-0 overflow-hidden pb-0">
        <CardHeader className="pb-4">
          <CardTitle>API Key</CardTitle>
          <CardDescription>
            agent 通过 MCP 接入时使用，只能访问本项目的设备。请妥善保管，泄露后立即吊销。
            {!manage && ' 你的角色只能查看 Key，创建和吊销需要管理员。'}
          </CardDescription>
          {manage && (
            <CardAction>
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <PlusIcon />
                创建 Key
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <div className="border-t">
          {keys.isPending ? (
            <div className="divide-y">
              {Array.from({ length: 2 }, (_, i) => (
                <div key={i} className="flex items-center gap-4 px-5 py-3.5">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="ml-auto h-4 w-16" />
                </div>
              ))}
            </div>
          ) : keys.isError ? (
            <InlineError error={keys.error} onRetry={() => keys.refetch()} />
          ) : sorted.length === 0 ? (
            <EmptyState
              icon={<KeyRoundIcon />}
              title="还没有 API Key"
              description="创建一个 Key，复制 MCP 接入命令给 agent 使用。"
              action={
                manage && (
                  <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
                    <PlusIcon />
                    创建 Key
                  </Button>
                )
              }
            />
          ) : (
            <KeyList keys={sorted} projectId={project.id} manage={manage} />
          )}
        </div>
      </Card>

      <McpGuideCard gateway={gateway} />

      {manage && (
        <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} project={project} gateway={gateway} />
      )}
    </div>
  )
}

/** Valid keys first, then expired, then revoked. */
function keyRank(k: ApiKey) {
  return k.revokedAt ? 2 : isExpired(k) ? 1 : 0
}

function isExpired(k: ApiKey, now = Date.now()) {
  return !!k.expiresAt && k.expiresAt <= now
}

function KeyList({ keys, projectId, manage }: { keys: ApiKey[]; projectId: string; manage: boolean }) {
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5">名称</TableHead>
              <TableHead>Key</TableHead>
              <TableHead>级别</TableHead>
              <TableHead>有效期</TableHead>
              <TableHead>IP 白名单</TableHead>
              <TableHead>最近使用</TableHead>
              <TableHead>状态</TableHead>
              {manage && <TableHead className="pr-5 text-right">操作</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.map((k) => (
              <TableRow key={k.id} className={cn((k.revokedAt || isExpired(k)) && 'text-muted-foreground')}>
                <TableCell className="max-w-44 pl-5">
                  <p className="truncate font-medium">{k.name}</p>
                  <p className="text-xs text-muted-foreground">创建于 {formatDate(k.createdAt).slice(0, 10)}</p>
                </TableCell>
                <TableCell className="font-mono text-xs">{k.prefix}…</TableCell>
                <TableCell>{k.maxLevel ? <LevelBadge level={k.maxLevel} /> : <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell>
                  <KeyExpiry k={k} />
                </TableCell>
                <TableCell className="max-w-44">
                  <IpList ips={k.ipAllowlist} />
                </TableCell>
                <TableCell className="text-muted-foreground">{k.lastUsedAt ? relativeTime(k.lastUsedAt) : '从未使用'}</TableCell>
                <TableCell>
                  <KeyStatus k={k} />
                </TableCell>
                {manage && (
                  <TableCell className="pr-5 text-right">
                    {!k.revokedAt && <RevokeButton k={k} projectId={projectId} />}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y md:hidden">
        {keys.map((k) => (
          <li key={k.id} className="flex items-center gap-3 px-5 py-3">
            <div className={cn('min-w-0 flex-1 space-y-1.5', (k.revokedAt || isExpired(k)) && 'text-muted-foreground')}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate font-medium">{k.name}</span>
                <KeyStatus k={k} />
                {k.maxLevel && <LevelBadge level={k.maxLevel} />}
              </div>
              <p className="font-mono text-xs">{k.prefix}…</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <KeyExpiry k={k} />
                <IpList ips={k.ipAllowlist} />
              </div>
              <p className="text-xs text-muted-foreground">
                创建于 {formatDate(k.createdAt)} · {k.lastUsedAt ? `${relativeTime(k.lastUsedAt)}使用` : '从未使用'}
              </p>
            </div>
            {manage && !k.revokedAt && <RevokeButton k={k} projectId={projectId} />}
          </li>
        ))}
      </ul>
    </>
  )
}

function KeyExpiry({ k }: { k: ApiKey }) {
  if (k.expiresAt === undefined) return <span className="text-muted-foreground">—</span>
  if (k.expiresAt === null) return <span className="text-muted-foreground">永不过期</span>
  const left = k.expiresAt - Date.now()
  return (
    <span
      className={cn('text-xs', left <= 0 ? 'text-muted-foreground' : left < 7 * 86_400_000 ? 'text-warning' : 'text-muted-foreground')}
      title={`到期时间 ${formatDate(k.expiresAt)}`}
    >
      {left <= 0 ? `${formatDate(k.expiresAt).slice(0, 10)} 已到期` : `${untilTime(k.expiresAt)}到期`}
    </span>
  )
}

function IpList({ ips }: { ips?: string[] }) {
  if (!ips) return <span className="text-muted-foreground">—</span>
  if (!ips.length) return <span className="text-xs text-muted-foreground">不限 IP</span>
  return (
    <span className="flex min-w-0 items-center gap-1 font-mono text-xs" title={ips.join('\n')}>
      <NetworkIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{ips[0]}</span>
      {ips.length > 1 && <span className="shrink-0 text-muted-foreground">+{ips.length - 1}</span>}
    </span>
  )
}

function KeyStatus({ k }: { k: ApiKey }) {
  if (k.revokedAt) {
    return (
      <Badge variant="muted" title={`吊销于 ${formatDate(k.revokedAt)}`}>
        已吊销
      </Badge>
    )
  }
  if (isExpired(k)) {
    return (
      <Badge variant="destructive" title={`过期于 ${formatDate(k.expiresAt)}`}>
        已过期
      </Badge>
    )
  }
  return <Badge variant="success">有效</Badge>
}

function RevokeButton({ k, projectId }: { k: ApiKey; projectId: string }) {
  const queryClient = useQueryClient()
  const revoke = useMutation({
    mutationFn: () => api.revokeKey(k.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keysQuery(projectId).queryKey })
      toast.success(`已吊销「${k.name}」`)
    },
  })
  return (
    <ConfirmDialog
      trigger={<Button variant="ghost" size="xs" className="text-destructive hover:text-destructive" />}
      title={`吊销「${k.name}」？`}
      description={
        <p>
          吊销后，使用 <span className="font-mono">{k.prefix}…</span> 的 MCP 会话会立即失效，且无法恢复。
        </p>
      }
      confirmLabel="吊销"
      destructive
      onConfirm={() => revoke.mutateAsync()}
    >
      <BanIcon />
      吊销
    </ConfirmDialog>
  )
}

function McpCommands({ gateway, apiKey }: { gateway: string; apiKey: string }) {
  return (
    <Tabs defaultValue="hosted" className="gap-3">
      <TabsList>
        <TabsTrigger value="hosted">托管（零安装）</TabsTrigger>
        <TabsTrigger value="local">本地 stdio</TabsTrigger>
        <TabsTrigger value="json">JSON 配置</TabsTrigger>
      </TabsList>
      <TabsContent value="hosted" className="space-y-2">
        <p className="text-xs text-muted-foreground">Claude Code 直接连接网关的托管 MCP（Streamable HTTP）：</p>
        <CodeBlock lang="bash" code={hostedMcpCommand(gateway, apiKey)} wrap />
      </TabsContent>
      <TabsContent value="local" className="space-y-2">
        <p className="text-xs text-muted-foreground">
          需要本机安装 <code className="font-mono">rwd</code> 命令，它把 stdio 转发到托管的 /mcp：
        </p>
        <CodeBlock lang="bash" code={localMcpCommand(gateway, apiKey)} wrap />
      </TabsContent>
      <TabsContent value="json" className="space-y-2">
        <p className="text-xs text-muted-foreground">适用于支持 mcpServers 配置文件的其他客户端：</p>
        <CodeBlock lang="json" code={mcpJsonConfig(gateway, apiKey)} />
      </TabsContent>
    </Tabs>
  )
}

const expiryOptions: { days: number; label: string }[] = [
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: 0, label: '永不过期' },
]

function CreateKeyDialog({
  open,
  onOpenChange,
  project,
  gateway,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: Project
  gateway?: string
}) {
  const queryClient = useQueryClient()
  const projectMax = resolvePolicy(project.policy).maxLevel
  const [name, setName] = useState('')
  const [level, setLevel] = useState<Level>('interact')
  const [expiresInDays, setExpiresInDays] = useState(90)
  const [ipText, setIpText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedApiKey | null>(null)

  const create = useMutation({
    mutationFn: (input: Parameters<typeof api.createKey>[1]) => api.createKey(project.id, input),
    onSuccess: (key) => {
      setCreated(key)
      void queryClient.invalidateQueries({ queryKey: keysQuery(project.id).queryKey })
    },
  })

  const close = () => {
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Once the plaintext key is shown, only the explicit button closes the dialog.
        if (!next && created) return
        onOpenChange(next)
      }}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) {
          setName('')
          setLevel('interact')
          setExpiresInDays(90)
          setIpText('')
          setError(null)
          setCreated(null)
          create.reset()
        }
      }}
      disablePointerDismissal={!!created}
    >
      <DialogContent className="sm:max-w-2xl" showCloseButton={!created}>
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>API Key 已创建</DialogTitle>
              <DialogDescription>「{created.name}」</DialogDescription>
            </DialogHeader>
            <Callout tone="warning">
              <p>
                <span className="font-medium">这是唯一一次显示完整 Key。</span>
                关闭后无法再次查看，请立即复制并妥善保存；丢失只能吊销后重新创建。
              </p>
            </Callout>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {created.maxLevel && <LevelBadge level={created.maxLevel} prefix="最高 " />}
              <KeyExpiry k={created} />
              <IpList ips={created.ipAllowlist} />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">API Key</p>
              <CodeBlock code={created.key} wrap />
            </div>
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">MCP 接入命令（已填入 Key）</p>
              {gateway ? <McpCommands gateway={gateway} apiKey={created.key} /> : <Skeleton className="h-16 w-full" />}
            </div>
            <DialogFooter>
              <Button onClick={close}>我已保存，关闭</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>创建 API Key</DialogTitle>
              <DialogDescription>给 Key 起个名字，方便以后识别和吊销，例如使用它的 agent 或同事。</DialogDescription>
            </DialogHeader>
            <form
              id="create-key"
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault()
                const trimmed = name.trim()
                if (!trimmed) return setError('请填写名称')
                const { valid, invalid } = parseCidrs(ipText)
                if (invalid.length) return setError(`IP 白名单格式不正确：${invalid.join('、')}（应为 CIDR，例如 203.0.113.0/24）`)
                setError(null)
                create.mutate({ name: trimmed, maxLevel: level, expiresInDays, ipAllowlist: valid })
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="key-name">名称</Label>
                <Input
                  id="key-name"
                  value={name}
                  maxLength={64}
                  autoFocus
                  placeholder="例如：客服机器人"
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">最高权限级别</p>
                <ChoiceCards
                  name="key-level"
                  aria-label="最高权限级别"
                  value={level}
                  onChange={setLevel}
                  className="sm:grid-cols-3"
                  options={levels.map((l) => ({
                    value: l,
                    label: levelMeta[l].label,
                    description: levelMeta[l].description,
                    warning: l === 'advanced',
                  }))}
                />
                {level === 'advanced' && (
                  <Callout tone="warning">
                    <p>
                      <span className="font-medium">高级级别可以在用户页面里执行任意 JS、读取 Cookie 和请求正文</span>
                      ，相当于拿到了用户在该页面的登录态。只发给可信的 agent，并配合 IP 白名单和较短的有效期使用。
                    </p>
                  </Callout>
                )}
                {levelRank(level) > levelRank(projectMax) && (
                  <p className="text-xs text-muted-foreground">
                    本项目的最高级别是「{levelMeta[projectMax].label}」，超出的部分不会生效（可在「设置」中调整）。
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium" id="key-expiry-label">
                  有效期
                </p>
                <ToggleGroup
                  value={[String(expiresInDays)]}
                  onValueChange={(v) => v[0] !== undefined && setExpiresInDays(Number(v[0]))}
                  aria-labelledby="key-expiry-label"
                >
                  {expiryOptions.map((o) => (
                    <ToggleGroupItem key={o.days} value={String(o.days)}>
                      {o.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {expiresInDays === 0 ? (
                  <Callout tone="warning">
                    <p>永不过期的 Key 一旦泄露会一直有效，直到被手动吊销。建议设置有效期，到期前重新创建。</p>
                  </Callout>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    到期时间约为 {formatDate(Date.now() + expiresInDays * 86_400_000).slice(0, 10)}，过期后 MCP 返回 401。
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="key-ips">
                  IP 白名单 <span className="font-normal text-muted-foreground">（可选）</span>
                </Label>
                <Textarea
                  id="key-ips"
                  rows={2}
                  value={ipText}
                  className="font-mono text-xs md:text-xs"
                  placeholder={'203.0.113.0/24\n2001:db8::/32'}
                  onChange={(e) => setIpText(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  每行一个 CIDR，单个 IP 会按 /32（IPv6 为 /128）处理。留空表示不限制；配置后其他来源 IP 调用 MCP 返回 401。
                </p>
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
            </form>
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                取消
              </Button>
              <Button type="submit" form="create-key" disabled={create.isPending}>
                {create.isPending && <LoaderCircleIcon className="animate-spin" />}
                创建
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

const tools: [string, string][] = [
  ['list_devices', '按状态、userId、设备码筛选设备'],
  ['connect_device / wait_for_device', '用设备码接入设备；设备不在线时等待上线'],
  ['list_pages / select_page', '查看和切换设备上的页面（p1、p2…）'],
  ['take_snapshot / take_screenshot', '获取页面快照（带 ref）或截图'],
  ['click / fill / type_text / press_key …', '操作页面，首次操作时页面进入「AI 操作中」'],
  ['list_console_messages / list_network_requests', '查看 console、错误和网络请求'],
  ['get_session_timeline', '跨页面时间线，还原用户操作路径'],
  ['wait_for_control', '用户接管后，等待用户交还控制'],
]

function McpGuideCard({ gateway }: { gateway?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>在 agent 中使用</CardTitle>
        <CardDescription>
          把下面的命令里的 <span className="font-mono">{KEY_PLACEHOLDER}</span> 换成你的 API Key。每个 MCP 会话只能看到该 Key
          所属项目的设备。完整的工具列表、权限级别和审批流程见{' '}
          <Link to="/docs" hash="mcp" className="text-brand hover:underline">
            接入说明
          </Link>
          。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {gateway ? <McpCommands gateway={gateway} apiKey={KEY_PLACEHOLDER} /> : <Skeleton className="h-24 w-full" />}
        <div className="space-y-2">
          <p className="text-sm font-medium">常用工具</p>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            {tools.map(([name, desc]) => (
              <div key={name} className="contents">
                <dt className="font-mono text-xs leading-5 break-all text-foreground/90">{name}</dt>
                <dd className="-mt-1.5 text-muted-foreground sm:mt-0">{desc}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="rounded-lg bg-muted/50 p-3 text-sm">
          <p className="font-medium">试试这样对 agent 说</p>
          <p className="mt-1 text-muted-foreground">「列出在线设备，连上 GSJH-EV2J，看看结算页为什么合计显示 --」</p>
        </div>
      </CardContent>
    </Card>
  )
}
