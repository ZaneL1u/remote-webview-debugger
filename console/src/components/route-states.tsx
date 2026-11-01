import { Link, type ErrorComponentProps } from '@tanstack/react-router'
import { CompassIcon, LockKeyholeIcon, TriangleAlertIcon } from 'lucide-react'

import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { errorMessage, isForbidden } from '@/lib/api'
import { roleLabels, useMe } from '@/lib/permissions'

export function NotFound() {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <EmptyState
        icon={<CompassIcon />}
        title="页面不存在"
        description="链接可能已失效，或者你没有访问权限。"
        action={<Button nativeButton={false} render={<Link to="/" />} variant="outline">返回设备列表</Button>}
      />
    </div>
  )
}

export function RouteError({ error, reset }: ErrorComponentProps) {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <EmptyState
        icon={<TriangleAlertIcon />}
        title="加载失败"
        description={errorMessage(error)}
        action={
          <Button variant="outline" onClick={() => (reset ? reset() : window.location.reload())}>
            重试
          </Button>
        }
      />
    </div>
  )
}

export function InlineError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (isForbidden(error)) return <Forbidden />
  return (
    <EmptyState
      icon={<TriangleAlertIcon />}
      title="加载失败"
      description={errorMessage(error)}
      action={
        onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            重试
          </Button>
        )
      }
    />
  )
}

/** Shown instead of content the signed-in member's role may not see (or when the API answers 403). */
export function Forbidden({ className, description }: { className?: string; description?: string }) {
  const me = useMe()
  return (
    <EmptyState
      className={className}
      icon={<LockKeyholeIcon />}
      title="没有权限"
      description={
        description ?? `你当前的角色是「${me ? roleLabels[me.role] : '成员'}」，无权查看这部分内容。如需权限，请联系项目所有者。`
      }
    />
  )
}
