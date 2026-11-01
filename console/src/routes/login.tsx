import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { LoaderCircleIcon, LockKeyholeIcon } from 'lucide-react'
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
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  const login = useMutation({
    mutationFn: api.login,
    meta: { silent: true },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey })
      void navigate({ to: redirect ?? '/', replace: true })
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403) && err.code !== 'csrf') {
        setError('密码不正确')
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
            <CardTitle>管理员登录</CardTitle>
            <CardDescription>使用部署网关时配置的管理员密码登录。</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault()
                if (!password) return setError('请输入密码')
                setError(null)
                login.mutate(password)
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="password">密码</Label>
                <div className="relative">
                  <LockKeyholeIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    autoFocus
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
