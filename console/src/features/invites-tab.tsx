import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRightIcon, LoaderCircleIcon, PlusIcon, QrCodeIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Callout } from '@/components/callout'
import { CodeBlock } from '@/components/code-block'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { QrCode } from '@/components/qr-code'
import { InlineError } from '@/components/route-states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { api } from '@/lib/api'
import { formatDate, relativeTime, untilTime } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { deviceInvitesQuery } from '@/lib/queries'
import type { DeviceInvite, Project } from '@/lib/types'
import { cn } from '@/lib/utils'

// Device invites (docs/protocol.md section 10.4): a link carrying `rwd_invite=<token>`. When a user opens
// it, the SDK reports the token, the device is marked as asking for help and the invite is used up.

const expiryOptions: { minutes: number; label: string }[] = [
  { minutes: 30, label: '30 分钟' },
  { minutes: 120, label: '2 小时' },
  { minutes: 1440, label: '1 天' },
  { minutes: 10080, label: '7 天' },
]

type InviteState = 'active' | 'used' | 'expired'

function inviteState(inv: DeviceInvite, now = Date.now()): InviteState {
  if (inv.usedAt) return 'used'
  return inv.expiresAt <= now ? 'expired' : 'active'
}

const stateRank: Record<InviteState, number> = { active: 0, used: 1, expired: 2 }

export function InvitesTab({ project }: { project: Project }) {
  const invites = useQuery(deviceInvitesQuery(project.id))
  const manage = useCan('invite.manage')
  const [createOpen, setCreateOpen] = useState(false)
  const [shown, setShown] = useState<DeviceInvite | null>(null)

  const sorted = invites.data
    ? [...invites.data].sort(
        (a, b) => stateRank[inviteState(a)] - stateRank[inviteState(b)] || b.expiresAt - a.expiresAt,
      )
    : []

  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <Card className="gap-0 overflow-hidden pb-0 lg:col-span-2">
        <CardHeader className="pb-4">
          <CardTitle>邀请用户接入</CardTitle>
          <CardDescription>
            生成一个带邀请令牌的链接或二维码发给用户。用户打开后设备会自动上线并标记为「求助中」，客服不用再问设备码。
          </CardDescription>
          {manage && (
            <CardAction>
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <PlusIcon />
                创建邀请
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <div className="border-t">
          {invites.isPending ? (
            <div className="divide-y">
              {Array.from({ length: 2 }, (_, i) => (
                <div key={i} className="flex items-center gap-4 px-5 py-3.5">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="ml-auto h-4 w-16" />
                </div>
              ))}
            </div>
          ) : invites.isError ? (
            <InlineError error={invites.error} onRetry={() => invites.refetch()} />
          ) : sorted.length === 0 ? (
            <EmptyState
              icon={<QrCodeIcon />}
              title="还没有邀请"
              description="遇到说不清问题的用户时，创建一个邀请发给他，扫码即可接入。"
              action={
                manage && (
                  <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
                    <PlusIcon />
                    创建邀请
                  </Button>
                )
              }
            />
          ) : (
            <ul className="divide-y">
              {sorted.map((inv) => (
                <InviteRow key={inv.id} invite={inv} project={project} manage={manage} onShow={() => setShown(inv)} />
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Card className="h-fit">
        <CardHeader>
          <CardTitle>怎么用</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-2 pl-4 text-sm text-muted-foreground marker:text-foreground/60">
            <li>创建邀请，备注写上工单号或用户描述，方便在设备列表里认出来。</li>
            <li>把二维码或链接发给用户。链接打开的是「设置」里配置的邀请地址，也可以每次单独指定。</li>
            <li>用户打开后，设备出现在「设备」列表顶部，带「邀请接入」标记；把设备码交给 agent 即可。</li>
            <li>每个邀请只能用一次，过期或用过后自动失效。</li>
          </ol>
          {!project.inviteUrl && (
            <Callout tone="warning" className="mt-4">
              <p>
                还没有配置默认邀请地址，每次创建邀请都需要填写链接。可以在
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: project.id }}
                  search={{ tab: 'settings' }}
                  className="mx-0.5 text-brand hover:underline"
                >
                  设置
                </Link>
                里配置。
              </p>
            </Callout>
          )}
        </CardContent>
      </Card>

      {manage && (
        <CreateInviteDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          project={project}
          onCreated={(inv) => setShown(inv)}
        />
      )}
      <InviteQrDialog invite={shown} onOpenChange={(open) => !open && setShown(null)} />
    </div>
  )
}

function InviteStatus({ invite }: { invite: DeviceInvite }) {
  const state = inviteState(invite)
  if (state === 'used') return <Badge variant="success">已使用</Badge>
  if (state === 'expired') return <Badge variant="muted">已过期</Badge>
  return <Badge variant="brand">待使用</Badge>
}

function InviteRow({
  invite: inv,
  project,
  manage,
  onShow,
}: {
  invite: DeviceInvite
  project: Project
  manage: boolean
  onShow: () => void
}) {
  const queryClient = useQueryClient()
  const state = inviteState(inv)
  const remove = useMutation({
    mutationFn: () => api.deleteDeviceInvite(inv.id),
    onSuccess: () => {
      queryClient.setQueryData<DeviceInvite[]>(deviceInvitesQuery(project.id).queryKey, (old) => old?.filter((x) => x.id !== inv.id))
      toast.success('邀请已删除')
    },
  })

  return (
    <li className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3', state !== 'active' && 'text-muted-foreground')}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate font-medium">{inv.note || '（无备注）'}</span>
          <InviteStatus invite={inv} />
        </div>
        <p className="truncate font-mono text-xs text-muted-foreground" title={inv.link}>
          {inv.link}
        </p>
        <p className="text-xs text-muted-foreground">
          {inv.createdBy && `${inv.createdBy} 创建 · `}
          {state === 'used' ? (
            <>
              {relativeTime(inv.usedAt)}被使用
              {inv.deviceId && (
                <>
                  {' · '}
                  <Link
                    to="/devices/$deviceId"
                    params={{ deviceId: inv.deviceId }}
                    search={{ from: project.id }}
                    className="inline-flex items-center text-brand hover:underline"
                  >
                    查看设备
                    <ChevronRightIcon className="size-3" />
                  </Link>
                </>
              )}
            </>
          ) : state === 'expired' ? (
            `${formatDate(inv.expiresAt)} 过期`
          ) : (
            <span title={formatDate(inv.expiresAt)}>{untilTime(inv.expiresAt)}过期</span>
          )}
        </p>
      </div>
      <div className="flex items-center gap-1">
        {state === 'active' && (
          <>
            <Button variant="outline" size="xs" onClick={onShow}>
              <QrCodeIcon />
              二维码
            </Button>
            <CopyButton value={inv.link} variant="ghost" toastLabel="邀请链接已复制" />
          </>
        )}
        {manage && (
          <ConfirmDialog
            trigger={<Button variant="ghost" size="icon-xs" className="text-muted-foreground hover:text-destructive" aria-label="删除邀请" />}
            title="删除这个邀请？"
            description={state === 'active' ? '链接会立即失效，用户再打开时不会被标记为求助中。' : '只删除这条记录，不影响已经接入的设备。'}
            confirmLabel="删除"
            destructive
            onConfirm={() => remove.mutateAsync()}
          >
            <Trash2Icon />
          </ConfirmDialog>
        )}
      </div>
    </li>
  )
}

function CreateInviteDialog({
  open,
  onOpenChange,
  project,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: Project
  onCreated: (invite: DeviceInvite) => void
}) {
  const queryClient = useQueryClient()
  const [note, setNote] = useState('')
  const [url, setUrl] = useState('')
  const [minutes, setMinutes] = useState(30)
  const [error, setError] = useState<string | null>(null)
  const defaultUrl = project.inviteUrl ?? ''

  const create = useMutation({
    mutationFn: (input: Parameters<typeof api.createDeviceInvite>[1]) => api.createDeviceInvite(project.id, input),
    onSuccess: (invite) => {
      void queryClient.invalidateQueries({ queryKey: deviceInvitesQuery(project.id).queryKey })
      onOpenChange(false)
      onCreated(invite)
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) {
          setNote('')
          setUrl('')
          setMinutes(30)
          setError(null)
          create.reset()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>创建邀请</DialogTitle>
          <DialogDescription>生成一次性的接入链接，用户打开后设备自动标记为求助中。</DialogDescription>
        </DialogHeader>
        <form
          id="create-invite"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            const trimmed = note.trim()
            if (!trimmed) return setError('请填写备注')
            const link = url.trim()
            if (link && !/^https?:\/\/[^\s/]+/i.test(link)) return setError('链接地址应以 http:// 或 https:// 开头')
            if (!link && !defaultUrl) return setError('项目没有配置默认邀请地址，请填写链接地址')
            setError(null)
            create.mutate({ note: trimmed, url: link || undefined, expiresInMinutes: minutes })
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="invite-note">备注</Label>
            <Input
              id="invite-note"
              value={note}
              maxLength={100}
              autoFocus
              placeholder="例如：工单 #4821 支付失败"
              onChange={(e) => setNote(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">会出现在设备时间线和审计里，不要填写用户隐私。</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="invite-url">
              链接地址 <span className="font-normal text-muted-foreground">（可选）</span>
            </Label>
            <Input
              id="invite-url"
              value={url}
              inputMode="url"
              className="font-mono text-xs md:text-xs"
              placeholder={defaultUrl || 'https://m.example.com/help'}
              onChange={(e) => setUrl(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {defaultUrl ? '留空使用项目默认的邀请地址。' : '项目还没有默认邀请地址，需要填写。'}页面必须接入了 SDK。
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium" id="invite-expiry-label">
              有效期
            </p>
            <ToggleGroup
              value={[String(minutes)]}
              onValueChange={(v) => v[0] !== undefined && setMinutes(Number(v[0]))}
              aria-labelledby="invite-expiry-label"
            >
              {expiryOptions.map((o) => (
                <ToggleGroupItem key={o.minutes} value={String(o.minutes)}>
                  {o.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="create-invite" disabled={create.isPending}>
            {create.isPending && <LoaderCircleIcon className="animate-spin" />}
            生成邀请
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function InviteQrDialog({ invite, onOpenChange }: { invite: DeviceInvite | null; onOpenChange: (open: boolean) => void }) {
  // Keep the last invite while the closing animation runs.
  const [last, setLast] = useState<DeviceInvite | null>(invite)
  if (invite && invite !== last) setLast(invite)
  const inv = invite ?? last

  return (
    <Dialog open={!!invite} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {inv && (
          <>
            <DialogHeader>
              <DialogTitle>邀请二维码</DialogTitle>
              <DialogDescription>「{inv.note}」· {untilTime(inv.expiresAt)}过期，只能使用一次</DialogDescription>
            </DialogHeader>
            <QrCode value={inv.link} size={208} className="py-1" downloadName={`rwd-invite-${inv.id}`} />
            <p className="text-center text-sm text-muted-foreground">让用户用手机相机或 App 内扫一扫打开</p>
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">或者把链接发给用户</p>
              <CodeBlock code={inv.link} wrap />
            </div>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>完成</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
