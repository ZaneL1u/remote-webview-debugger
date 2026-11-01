import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate } from '@tanstack/react-router'
import { ChevronDownIcon, FolderIcon, KeyRoundIcon, LogOutIcon, ScrollTextIcon, UsersIcon } from 'lucide-react'
import { useState } from 'react'

import { Logo } from '@/components/logo'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ChangePasswordDialog } from '@/features/change-password-dialog'
import { api } from '@/lib/api'
import { can, roleLabels, useMe } from '@/lib/permissions'
import { configQuery } from '@/lib/queries'

const navLink =
  'rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'

export function AppShell() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const config = useQuery(configQuery)
  const me = useMe()
  const [passwordOpen, setPasswordOpen] = useState(false)
  const logout = useMutation({
    mutationFn: api.logout,
    meta: { silent: true },
    onSettled: () => {
      queryClient.clear()
      void navigate({ to: '/login', replace: true })
    },
  })
  const showMembers = can(me, 'member.view')
  const showAudit = can(me, 'audit.org')
  const initial = (me?.name || me?.email || '?').slice(0, 1).toUpperCase()

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <Logo className="size-6" />
            <span>RWD 控制台</span>
          </Link>
          <nav className="ml-2 hidden items-center gap-1 text-sm sm:flex" aria-label="主导航">
            <Link
              to="/"
              className={navLink}
              activeProps={{ className: 'text-foreground' }}
              activeOptions={{ exact: false }}
            >
              项目
            </Link>
            {showMembers && (
              <Link to="/members" className={navLink} activeProps={{ className: 'text-foreground' }}>
                成员
              </Link>
            )}
            {showAudit && (
              <Link to="/audit" className={navLink} activeProps={{ className: 'text-foreground' }}>
                审计
              </Link>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {config.data?.version && (
              <span className="hidden font-mono text-xs text-muted-foreground md:inline">网关 v{config.data.version}</span>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="sm" className="gap-2 px-1.5" aria-label="账号菜单" />}
              >
                <span className="flex size-6 items-center justify-center rounded-full bg-brand-soft text-xs font-semibold text-brand">
                  {initial}
                </span>
                <span className="hidden max-w-32 truncate sm:inline">{me?.name || me?.email}</span>
                <ChevronDownIcon className="size-3.5 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-60">
                <div className="space-y-1 px-2 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{me?.name || '—'}</span>
                    {me && <Badge variant="secondary">{roleLabels[me.role]}</Badge>}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{me?.email}</p>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuGroup className="sm:hidden">
                  <DropdownMenuLabel>导航</DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => void navigate({ to: '/' })}>
                    <FolderIcon />
                    项目
                  </DropdownMenuItem>
                  {showMembers && (
                    <DropdownMenuItem onClick={() => void navigate({ to: '/members' })}>
                      <UsersIcon />
                      成员
                    </DropdownMenuItem>
                  )}
                  {showAudit && (
                    <DropdownMenuItem onClick={() => void navigate({ to: '/audit' })}>
                      <ScrollTextIcon />
                      审计
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                </DropdownMenuGroup>
                <DropdownMenuItem onClick={() => setPasswordOpen(true)}>
                  <KeyRoundIcon />
                  修改密码
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => logout.mutate()}>
                  <LogOutIcon />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-16 sm:px-6">
        <Outlet />
      </main>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} email={me?.email} />
    </div>
  )
}
