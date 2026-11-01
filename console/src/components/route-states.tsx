import { Link, type ErrorComponentProps } from '@tanstack/react-router'
import { CompassIcon, TriangleAlertIcon } from 'lucide-react'

import { EmptyState } from '@/components/empty-state'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/lib/api'

export function NotFound() {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <EmptyState
        icon={<CompassIcon />}
        title="页面不存在"
        description="链接可能已失效，或者你没有访问权限。"
        action={<Button render={<Link to="/" />} variant="outline">返回项目列表</Button>}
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
