import { CircleAlertIcon, CircleCheckIcon, TimerIcon } from 'lucide-react'

import { CodeBlock } from '@/components/code-block'
import { Badge } from '@/components/ui/badge'
import { ApiError } from '@/lib/api'
import type { TestResult } from '@/lib/types'

const testErrors: Record<string, string> = {
  device_offline: '设备当前不在线。请让用户把 App 切到前台并打开接入了 SDK 的页面后再试。',
  offline: '设备当前不在线。请让用户把 App 切到前台并打开接入了 SDK 的页面后再试。',
  not_online: '设备当前不在线。请让用户把 App 切到前台并打开接入了 SDK 的页面后再试。',
  no_page: '设备在线，但没有可用的页面连接。请确认页面已加载完成。',
  timeout: '设备在 15 秒内没有响应。App 可能已切到后台（WebView 的 JS 会被暂停），或页面卡住了。',
  takeover: '用户已接管控制，暂时无法测试。',
  not_found: '设备不存在，或已不属于这个项目。',
  bad_request: '请求参数有误。',
  internal: '页面内部处理出错。请检查 SDK 版本是否过旧，或在页面控制台查看报错。',
  network: '无法连接到网关，请检查网络。',
}

/** Turns a test-connection failure (HTTP error or `ok: false` body) into a friendly sentence. */
export function describeTestError(source: unknown): string {
  let code: string | undefined
  let message: string | undefined
  if (source instanceof ApiError) {
    code = source.code
    message = source.message
  } else if (typeof source === 'string') {
    code = source
    message = source
  } else if (source && typeof source === 'object') {
    const o = source as { code?: string; message?: string }
    code = o.code
    message = o.message
  }
  if (code && testErrors[code]) return testErrors[code]
  return message || '测试失败，原因未知。'
}

export function TestResultView({ result, error }: { result?: TestResult; error?: unknown }) {
  if (error || (result && !result.ok)) {
    const text = describeTestError(error ?? result?.error)
    return (
      <div className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive-soft p-3 text-sm">
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="space-y-1">
          <p className="font-medium text-destructive">测试失败</p>
          <p className="text-foreground/80">{text}</p>
        </div>
      </div>
    )
  }
  if (!result) return null
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <CircleCheckIcon className="size-4 text-success" />
        <span className="font-medium">连接正常，agent 可以操作这台设备</span>
        {typeof result.latencyMs === 'number' && (
          <Badge variant={result.latencyMs > 1500 ? 'warning' : 'success'}>
            <TimerIcon />
            往返 {result.latencyMs} ms
          </Badge>
        )}
      </div>
      {result.page && (
        <div className="min-w-0 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono">
              {result.page.label}
            </Badge>
            <span className="truncate font-medium">{result.page.title || '（无标题）'}</span>
          </div>
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={result.page.url}>
            {result.page.url}
          </p>
        </div>
      )}
      {result.snapshot !== undefined && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">快照预览（前 4000 字符）</p>
          <CodeBlock code={result.snapshot || '（空快照）'} maxHeight="18rem" />
        </div>
      )}
    </div>
  )
}
