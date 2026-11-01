import { CopyButton } from '@/components/copy-button'
import { cn } from '@/lib/utils'

type Props = {
  code: string
  title?: string
  className?: string
  maxHeight?: string
  wrap?: boolean
}

export function CodeBlock({ code, title, className, maxHeight, wrap }: Props) {
  return (
    <div className={cn('group relative overflow-hidden rounded-lg border bg-code', className)}>
      {title ? (
        <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
          <span className="text-xs font-medium text-muted-foreground">{title}</span>
          <CopyButton value={code} label="复制" variant="ghost" />
        </div>
      ) : (
        <CopyButton value={code} variant="outline" className="absolute top-2 right-2 z-10 bg-card/90 backdrop-blur" />
      )}
      <pre
        className={cn(
          'overflow-auto p-3 font-mono text-[12.5px] leading-relaxed',
          wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre',
          !title && 'pr-12',
        )}
        style={maxHeight ? { maxHeight } : undefined}
      >
        <code>{code}</code>
      </pre>
    </div>
  )
}
