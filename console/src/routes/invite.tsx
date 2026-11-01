import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { LinkIcon, LoaderCircleIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { EmptyState } from '@/components/empty-state'
import { Logo } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ApiError, api, errorMessage } from '@/lib/api'
import { MIN_PASSWORD } from '@/lib/format'
import { meQuery } from '@/lib/queries'

const route = getRouteApi('/invite/$token')

export function AcceptInvitePage() {
  const { token } = route.useParams()
  const invite = useQuery({
    queryKey: ['member-invite', token],
    queryFn: () => api.memberInvite(token),
    retry: false,
    staleTime: Infinity,
  })

  return (
    <div className="flex min-h-dvh items-center justify-center bg-muted/40 px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Logo className="size-10" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Remote WebView Debugger</h1>
            <p className="text-sm text-muted-foreground">接受邀请，加入控制台</p>
          </div>
        </div>
        <Card>
          {invite.isPending ? (
            <CardContent className="space-y-4">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </CardContent>
          ) : invite.isError ? (
            <EmptyState
              icon={<LinkIcon />}
              title={invite.error instanceof ApiError && invite.error.status < 500 ? '邀请链接无效或已过期' : '加载失败'}
              description={
                invite.error instanceof ApiError && invite.error.status < 500
                  ? '邀请链接 7 天内有效，且只能使用一次。请联系项目所有者重新邀请。'
                  : errorMessage(invite.error)
              }
              action={
                <Button variant="outline" nativeButton={false} render={<Link to="/login" search={{}} />}>
                  去登录
                </Button>
              }
            />
          ) : (
            <AcceptForm token={token} email={invite.data.email} defaultName={invite.data.name} />
          )}
        </Card>
      </div>
    </div>
  )
}

function AcceptForm({ token, email, defaultName }: { token: string; email: string; defaultName: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [name, setName] = useState(defaultName)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)

  const accept = useMutation({
    mutationFn: () => api.acceptMemberInvite(token, { password, name: name.trim() || undefined }),
    meta: { silent: true },
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: meQuery.queryKey })
      await queryClient.fetchQuery(meQuery).catch(() => null)
      toast.success('欢迎加入，已为你登录')
      void navigate({ to: '/', replace: true })
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 404 || err.status === 410)) setError('邀请链接已失效，请联系项目所有者重新邀请')
      else setError(errorMessage(err))
    },
  })

  return (
    <>
      <CardHeader>
        <CardTitle>设置你的账号</CardTitle>
        <CardDescription>
          你被邀请以 <span className="font-medium text-foreground">{email}</span> 加入。设置密码后会自动登录。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return setError('请填写你的名字')
            if (password.length < MIN_PASSWORD) return setError(`密码至少 ${MIN_PASSWORD} 位`)
            if (password !== confirm) return setError('两次输入的密码不一致')
            setError(null)
            accept.mutate()
          }}
        >
          {/* Lets password managers save the right username. */}
          <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
          <div className="space-y-2">
            <Label htmlFor="invite-name">名字</Label>
            <Input id="invite-name" value={name} maxLength={64} autoComplete="name" onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="invite-password">密码</Label>
            <Input
              id="invite-password"
              type="password"
              autoComplete="new-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">至少 {MIN_PASSWORD} 位。</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="invite-confirm">确认密码</Label>
            <Input
              id="invite-confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button type="submit" className="w-full" disabled={accept.isPending}>
            {accept.isPending && <LoaderCircleIcon className="animate-spin" />}
            接受邀请并登录
          </Button>
        </form>
      </CardContent>
    </>
  )
}
