import { KeysPanel } from '@/features/keys-panel'

export function KeysPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[1.75rem]">API Key</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          给 agent 接入 MCP 用。Key 属于整个网关，不属于某个项目：一把 Key、一个 MCP 就能连所有设备。
        </p>
      </div>
      <KeysPanel />
    </div>
  )
}
