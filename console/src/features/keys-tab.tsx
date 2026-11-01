import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BanIcon, KeyRoundIcon, LoaderCircleIcon, PlusIcon, TriangleAlertIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { CodeBlock } from '@/components/code-block'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { InlineError } from '@/components/route-states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api } from '@/lib/api'
import { formatDate, relativeTime } from '@/lib/format'
import { configQuery, keysQuery } from '@/lib/queries'
import { hostedMcpCommand, localMcpCommand, mcpJsonConfig } from '@/lib/snippets'
import type { ApiKey, CreatedApiKey, Project } from '@/lib/types'
import { cn } from '@/lib/utils'

const KEY_PLACEHOLDER = 'rwd_sk_live_…'

export function KeysTab({ project }: { project: Project }) {
  const keys = useQuery(keysQuery(project.id))
  const config = useQuery(configQuery)
  const gateway = config.data?.gatewayUrl
  const [createOpen, setCreateOpen] = useState(false)

  const sorted = keys.data
    ? [...keys.data].sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt) || b.createdAt - a.createdAt)
    : []

  return (
    <div className="space-y-5">
      <Card className="gap-0 overflow-hidden pb-0">
        <CardHeader className="pb-4">
          <CardTitle>API Key</CardTitle>
          <CardDescription>
            agent 通过 MCP 接入时使用，只能访问本项目的设备。请妥善保管，泄露后立即吊销。
          </CardDescription>
          <CardAction>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <PlusIcon />
              创建 Key
            </Button>
          </CardAction>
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
                <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
                  <PlusIcon />
                  创建 Key
                </Button>
              }
            />
          ) : (
            <KeyList keys={sorted} projectId={project.id} />
          )}
        </div>
      </Card>

      <McpGuideCard gateway={gateway} />

      <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} projectId={project.id} gateway={gateway} />
    </div>
  )
}

function KeyList({ keys, projectId }: { keys: ApiKey[]; projectId: string }) {
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5">名称</TableHead>
              <TableHead>Key</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead>最近使用</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="pr-5 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.map((k) => (
              <TableRow key={k.id} className={cn(k.revokedAt && 'text-muted-foreground')}>
                <TableCell className="max-w-48 truncate pl-5 font-medium">{k.name}</TableCell>
                <TableCell className="font-mono text-xs">{k.prefix}…</TableCell>
                <TableCell className="text-muted-foreground">{formatDate(k.createdAt)}</TableCell>
                <TableCell className="text-muted-foreground">{k.lastUsedAt ? relativeTime(k.lastUsedAt) : '从未使用'}</TableCell>
                <TableCell>
                  <KeyStatus k={k} />
                </TableCell>
                <TableCell className="pr-5 text-right">
                  {!k.revokedAt && <RevokeButton k={k} projectId={projectId} />}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y md:hidden">
        {keys.map((k) => (
          <li key={k.id} className="flex items-center gap-3 px-5 py-3">
            <div className={cn('min-w-0 flex-1 space-y-1', k.revokedAt && 'text-muted-foreground')}>
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{k.name}</span>
                <KeyStatus k={k} />
              </div>
              <p className="font-mono text-xs">{k.prefix}…</p>
              <p className="text-xs text-muted-foreground">
                创建于 {formatDate(k.createdAt)} · {k.lastUsedAt ? `${relativeTime(k.lastUsedAt)}使用` : '从未使用'}
              </p>
            </div>
            {!k.revokedAt && <RevokeButton k={k} projectId={projectId} />}
          </li>
        ))}
      </ul>
    </>
  )
}

function KeyStatus({ k }: { k: ApiKey }) {
  return k.revokedAt ? (
    <Badge variant="muted" title={`吊销于 ${formatDate(k.revokedAt)}`}>
      已吊销
    </Badge>
  ) : (
    <Badge variant="success">有效</Badge>
  )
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
        <CodeBlock code={hostedMcpCommand(gateway, apiKey)} wrap />
      </TabsContent>
      <TabsContent value="local" className="space-y-2">
        <p className="text-xs text-muted-foreground">
          需要本机安装 <code className="font-mono">rwd</code> 命令，它把 stdio 转发到托管的 /mcp：
        </p>
        <CodeBlock code={localMcpCommand(gateway, apiKey)} wrap />
      </TabsContent>
      <TabsContent value="json" className="space-y-2">
        <p className="text-xs text-muted-foreground">适用于支持 mcpServers 配置文件的其他客户端：</p>
        <CodeBlock code={mcpJsonConfig(gateway, apiKey)} />
      </TabsContent>
    </Tabs>
  )
}

function CreateKeyDialog({
  open,
  onOpenChange,
  projectId,
  gateway,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  gateway?: string
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedApiKey | null>(null)

  const create = useMutation({
    mutationFn: (keyName: string) => api.createKey(projectId, keyName),
    onSuccess: (key) => {
      setCreated(key)
      void queryClient.invalidateQueries({ queryKey: keysQuery(projectId).queryKey })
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
          setError(null)
          setCreated(null)
          create.reset()
        }
      }}
      disablePointerDismissal={!!created}
    >
      <DialogContent className={cn(created && 'sm:max-w-2xl')} showCloseButton={!created}>
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>API Key 已创建</DialogTitle>
              <DialogDescription>「{created.name}」</DialogDescription>
            </DialogHeader>
            <div className="flex gap-2.5 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
              <p>
                <span className="font-medium">这是唯一一次显示完整 Key。</span>
                关闭后无法再次查看，请立即复制并妥善保存；丢失只能吊销后重新创建。
              </p>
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
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault()
                const trimmed = name.trim()
                if (!trimmed) return setError('请填写名称')
                setError(null)
                create.mutate(trimmed)
              }}
            >
              <Label htmlFor="key-name">名称</Label>
              <Input
                id="key-name"
                value={name}
                maxLength={64}
                autoFocus
                placeholder="例如：客服机器人"
                onChange={(e) => setName(e.target.value)}
              />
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
          所属项目的设备。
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
          <p className="mt-1 text-muted-foreground">「连接设备 K7Q2-9M4X，看看用户点「提交订单」为什么没反应。」</p>
        </div>
      </CardContent>
    </Card>
  )
}
