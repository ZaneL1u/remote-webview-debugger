import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { LoaderCircleIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { PolicyEditor } from '@/features/policy-editor'
import { api } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { projectsQuery } from '@/lib/queries'
import type { Project } from '@/lib/types'

export function SettingsTab({ project }: { project: Project }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState(project.name)
  const manage = useCan('project.manage')

  const applyUpdate = (updated: Project) =>
    queryClient.setQueryData<Project[]>(projectsQuery.queryKey, (old) => old?.map((p) => (p.id === updated.id ? updated : p)))

  const rename = useMutation({
    mutationFn: (newName: string) => api.updateProject(project.id, { name: newName }),
    onSuccess: (updated) => {
      applyUpdate(updated)
      toast.success('项目名称已保存')
    },
  })
  const toggle = useMutation({
    mutationFn: (disabled: boolean) => api.updateProject(project.id, { disabled }),
    onSuccess: (updated) => {
      applyUpdate(updated)
      toast.success(updated.disabled ? '项目已停用' : '项目已启用')
    },
  })
  const remove = useMutation({
    mutationFn: () => api.deleteProject(project.id),
    onSuccess: () => {
      queryClient.setQueryData<Project[]>(projectsQuery.queryKey, (old) => old?.filter((p) => p.id !== project.id))
      toast.success(`项目「${project.name}」已删除`)
      void navigate({ to: '/projects', replace: true })
    },
  })

  const trimmed = name.trim()

  return (
    <div className="max-w-3xl space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>基本信息</CardTitle>
          <CardDescription>创建于 {formatDate(project.createdAt)} · 项目 ID <span className="font-mono">{project.id}</span></CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault()
              if (trimmed && trimmed !== project.name) rename.mutate(trimmed)
            }}
          >
            <div className="flex-1 space-y-2">
              <Label htmlFor="settings-name">项目名称</Label>
              <Input
                id="settings-name"
                value={name}
                maxLength={64}
                disabled={!manage}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <Button type="submit" variant="outline" disabled={!manage || !trimmed || trimmed === project.name || rename.isPending}>
              {rename.isPending && <LoaderCircleIcon className="animate-spin" />}
              保存
            </Button>
          </form>
        </CardContent>
      </Card>

      <PolicyEditor project={project} />

      {manage && (
        <>
          <Card>
            <CardHeader>
              <CardTitle>停用项目</CardTitle>
              <CardDescription>停用后，使用该项目接入 Key 的页面无法上线；可以随时重新启用。</CardDescription>
            </CardHeader>
            <CardContent>
              <label className="flex items-center justify-between gap-4">
                <span className="text-sm">{project.disabled ? '已停用' : '正常运行中'}</span>
                <Switch
                  checked={project.disabled}
                  disabled={toggle.isPending}
                  onCheckedChange={(checked) => toggle.mutate(checked)}
                  aria-label="停用项目"
                />
              </label>
            </CardContent>
          </Card>

          <Card className="border-destructive/30">
            <CardHeader>
              <CardTitle className="text-destructive">删除项目</CardTitle>
              <CardDescription>删除后，接入 Key 和所有 API Key 立即失效，设备记录一并删除，无法恢复。</CardDescription>
            </CardHeader>
            <CardContent>
              <ConfirmDialog
                trigger={<Button variant="destructive" size="sm" />}
                title={`删除项目「${project.name}」？`}
                description="接入 Key、API Key 和设备记录都会被删除，正在进行的调试会话会立即断开。此操作无法撤销。"
                confirmLabel="删除项目"
                destructive
                onConfirm={() => remove.mutateAsync()}
              >
                <Trash2Icon />
                删除项目
              </ConfirmDialog>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
