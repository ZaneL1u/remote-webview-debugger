import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate } from '@tanstack/react-router'
import { LogOutIcon } from 'lucide-react'

import { Logo } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { configQuery } from '@/lib/queries'

export function AppShell() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const config = useQuery(configQuery)
  const logout = useMutation({
    mutationFn: api.logout,
    meta: { silent: true },
    onSettled: () => {
      queryClient.clear()
      void navigate({ to: '/login', replace: true })
    },
  })

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <Logo className="size-6" />
            <span>RWD 控制台</span>
          </Link>
          <nav className="ml-2 hidden items-center gap-1 text-sm sm:flex">
            <Link
              to="/"
              className="rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              activeProps={{ className: 'text-foreground' }}
              activeOptions={{ exact: false }}
            >
              项目
            </Link>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {config.data?.version && (
              <span className="hidden font-mono text-xs text-muted-foreground md:inline">网关 v{config.data.version}</span>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label="退出登录" onClick={() => logout.mutate()} />
                }
              >
                <LogOutIcon />
              </TooltipTrigger>
              <TooltipContent>退出登录</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-16 sm:px-6">
        <Outlet />
      </main>
    </div>
  )
}
