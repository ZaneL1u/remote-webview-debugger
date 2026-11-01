import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRightIcon, FolderPlusIcon, LoaderCircleIcon, PlusIcon, SmartphoneIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { EmptyState } from '@/components/empty-state'
import { InlineError } from '@/components/route-states'
import { OnlineDot } from '@/components/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { formatDate, invalidOrigins, parseOrigins } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { projectsQuery } from '@/lib/queries'
import type { Project } from '@/lib/types'

export function ProjectsPage() {
  const projects = useQuery(projectsQuery)
  const manage = useCan('project.manage')
  const [open, setOpen] = useState(false)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">项目</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">每个项目对应一个 App 或站点，拥有独立的接入 Key、API Key、接入策略和邀请。设备在「设备」页统一查看。</p>
        </div>
        {manage && (
          <Button onClick={() => setOpen(true)}>
            <PlusIcon />
            新建项目
          </Button>
        )}
      </div>

      {projects.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Card key={i} className="gap-4 px-5">
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/3" />
            </Card>
          ))}
        </div>
      ) : projects.isError ? (
        <Card>
          <InlineError error={projects.error} onRetry={() => projects.refetch()} />
        </Card>
      ) : projects.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={<FolderPlusIcon />}
            title="还没有项目"
            description={
              manage
                ? '创建一个项目，拿到接入 Key 和现成的接入代码，几分钟就能让第一台设备上线。'
                : '管理员创建项目后，你会在这里看到它。'
            }
            action={
              manage && (
                <Button onClick={() => setOpen(true)}>
                  <PlusIcon />
                  新建项目
                </Button>
              )
            }
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.data.map((p) => (
            <ProjectCard key={p.id} project={p} />
          ))}
        </div>
      )}

      {manage && <CreateProjectDialog open={open} onOpenChange={setOpen} />}
    </div>
  )
}

function ProjectCard({ project: p }: { project: Project }) {
  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId: p.id }}
      className="group rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
    >
      <Card className="h-full gap-4 px-5 transition-colors group-hover:border-foreground/20">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate font-medium">{p.name}</h2>
              {p.disabled && <Badge variant="muted">已停用</Badge>}
            </div>
            <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{p.appKey}</p>
          </div>
          <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </div>
        <div className="flex items-center justify-between gap-3 text-sm">
          <div className="flex items-center gap-2">
            <OnlineDot online={p.onlineDevices > 0} />
            <span>
              <span className="font-medium tabular-nums">{p.onlineDevices}</span>
              <span className="text-muted-foreground"> 在线 / {p.totalDevices} 台设备</span>
            </span>
          </div>
          <span className="text-xs text-muted-foreground">{formatDate(p.createdAt).slice(0, 10)}</span>
        </div>
      </Card>
    </Link>
  )
}

function CreateProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [origins, setOrigins] = useState('')
  const [error, setError] = useState<string | null>(null)

  const create = useMutation({
    mutationFn: api.createProject,
    onSuccess: (project) => {
      queryClient.setQueryData<Project[]>(projectsQuery.queryKey, (old) => (old ? [...old, project] : [project]))
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey })
      toast.success(`项目「${project.name}」已创建`)
      onOpenChange(false)
      void navigate({ to: '/projects/$projectId', params: { projectId: project.id }, search: { tab: 'integration' } })
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) {
          setName('')
          setOrigins('')
          setError(null)
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新建项目</DialogTitle>
          <DialogDescription>创建后会生成接入 Key（rwd_pk_…）和接入代码。</DialogDescription>
        </DialogHeader>
        <form
          id="create-project"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            const trimmed = name.trim()
            if (!trimmed) return setError('请填写项目名称')
            const list = parseOrigins(origins)
            const bad = invalidOrigins(list)
            if (bad.length) return setError(`域名格式不正确：${bad.join('、')}`)
            setError(null)
            create.mutate({ name: trimmed, allowedOrigins: list })
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="project-name">项目名称</Label>
            <Input
              id="project-name"
              placeholder="例如：商城 App"
              value={name}
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="project-origins">
              允许的域名 <span className="font-normal text-muted-foreground">（可选）</span>
            </Label>
            <Textarea
              id="project-origins"
              placeholder={'https://m.example.com\nhttps://*.example.com'}
              value={origins}
              rows={3}
              className="font-mono text-xs md:text-xs"
              onChange={(e) => setOrigins(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">每行一个，留空表示不限制。配置后只有这些来源的页面能上线。</p>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="create-project" disabled={create.isPending}>
            {create.isPending ? <LoaderCircleIcon className="animate-spin" /> : <SmartphoneIcon />}
            创建
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
