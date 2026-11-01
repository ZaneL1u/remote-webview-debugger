import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { LoaderCircleIcon, LockKeyholeIcon, MailIcon } from 'lucide-react'
import { useState } from 'react'

import { Logo } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ApiError, api, errorMessage } from '@/lib/api'
import { meQuery } from '@/lib/queries'

const route = getRouteApi('/login')

export function LoginPage() {
  const { redirect } = route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  const login = useMutation({
    mutationFn: ({ email, password }: { email: string; password: string }) => api.login(email, password),
    meta: { silent: true },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
      void navigate({ to: redirect ?? '/', replace: true })
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 401) {
        setError('邮箱或密码不正确')
      } else if (err instanceof ApiError && err.status === 403 && err.code !== 'csrf') {
        // e.g. a disabled member; the gateway explains why.
        setError(err.code === 'forbidden' ? '该账号无法登录，请联系项目所有者' : err.message)
      } else if (err instanceof ApiError && err.status === 429) {
        setError('尝试次数过多，请稍后再试')
      } else {
        setError(errorMessage(err))
      }
    },
  })

  return (
    <div className="flex min-h-dvh items-center justify-center bg-muted/40 px-4 py-10">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Logo className="size-10" />
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Remote WebView Debugger</h1>
            <p className="text-sm text-muted-foreground">让 AI agent 远程调试 App 内的 WebView</p>
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>登录</CardTitle>
            <CardDescription>使用成员邮箱和密码登录。首次部署时，所有者账号由网关的 RWD_ADMIN_EMAIL 和 RWD_ADMIN_PASSWORD 指定。</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault()
                if (!email.trim()) return setError('请输入邮箱')
                if (!password) return setError('请输入密码')
                setError(null)
                login.mutate({ email: email.trim(), password })
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="email">邮箱</Label>
                <div className="relative">
                  <MailIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  {/* Not type=email: the bootstrap owner defaults to the plain name "admin". */}
                  <Input
                    id="email"
                    type="text"
                    inputMode="email"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    autoFocus
                    className="pl-9"
                    placeholder="you@example.com"
                    value={email}
                    aria-invalid={!!error || undefined}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">密码</Label>
                <div className="relative">
                  <LockKeyholeIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    className="pl-9"
                    value={password}
                    aria-invalid={!!error || undefined}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                {error && <p className="text-sm text-destructive">{error}</p>}
              </div>
              <Button type="submit" className="w-full" disabled={login.isPending}>
                {login.isPending && <LoaderCircleIcon className="animate-spin" />}
                登录
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
