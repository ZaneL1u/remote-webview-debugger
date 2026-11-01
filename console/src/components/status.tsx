import { BotIcon, EyeIcon, HandIcon, LifeBuoyIcon, MoonIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { controlLabels } from '@/lib/format'
import type { ControlState } from '@/lib/types'
import { cn } from '@/lib/utils'

export function OnlineDot({ online, className }: { online: boolean; className?: string }) {
  return (
    <span className={cn('relative inline-flex size-2 shrink-0', className)} aria-hidden>
      {online && <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-50" />}
      <span className={cn('relative inline-flex size-2 rounded-full', online ? 'bg-success' : 'bg-muted-foreground/40')} />
    </span>
  )
}

export function OnlineBadge({ online }: { online: boolean }) {
  return (
    <Badge variant={online ? 'success' : 'muted'}>
      <OnlineDot online={online} className="size-1.5 [&>span]:size-1.5" />
      {online ? '在线' : '离线'}
    </Badge>
  )
}

export function ControlBadge({ state, agent }: { state: ControlState; agent?: string | null }) {
  const label = controlLabels[state] ?? state
  const title = agent && state !== 'none' ? `${label}（${agent}）` : label
  switch (state) {
    case 'observe':
      return (
        <Badge variant="brand" title={title}>
          <EyeIcon />
          {label}
        </Badge>
      )
    case 'agent':
      return (
        <Badge variant="default" className="bg-brand text-brand-foreground" title={title}>
          <BotIcon />
          {label}
        </Badge>
      )
    case 'user':
      return (
        <Badge variant="warning" title={title}>
          <HandIcon />
          {label}
        </Badge>
      )
    default:
      return (
        <Badge variant="muted" title={title}>
          <MoonIcon />
          {label}
        </Badge>
      )
  }
}

export function HelpBadge() {
  return (
    <Badge variant="destructive" className="animate-pulse">
      <LifeBuoyIcon />
      求助中
    </Badge>
  )
}
