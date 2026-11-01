import { cn } from '@/lib/utils'
import type { StreamStatus } from '@/lib/stream'

const meta: Record<StreamStatus, { label: string; title: string; dot: string }> = {
  live: { label: '实时', title: '已连接实时推送，设备变化会立即显示', dot: 'bg-success animate-pulse' },
  connecting: { label: '连接中…', title: '正在连接实时推送', dot: 'bg-muted-foreground/50' },
  down: { label: '每 2 秒轮询', title: '实时推送已断开，暂时每 2 秒刷新一次，恢复后自动切回', dot: 'bg-warning' },
}

export function LiveIndicator({ status, className }: { status: StreamStatus; className?: string }) {
  const m = meta[status]
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}
      title={m.title}
      data-stream={status}
      role="status"
    >
      <span className={cn('size-1.5 rounded-full', m.dot)} />
      {m.label}
    </span>
  )
}
