import { BotIcon, ShieldCheckIcon, SmartphoneIcon } from 'lucide-react'
import type * as React from 'react'

import { BRAND, Logo } from '@/components/logo'

const points: { icon: React.ReactNode; title: string; body: string }[] = [
  { icon: <SmartphoneIcon />, title: '设备即开即连', body: 'App WebView 或 H5 加载 SDK 后自动上线，一个设备码找到用户的手机。' },
  { icon: <BotIcon />, title: 'AI 直接动手排查', body: 'Claude Code 等 agent 通过 MCP 快照、看日志、点按钮，复现问题。' },
  { icon: <ShieldCheckIcon />, title: '用户始终可控', body: '接入要用户批准，随时接管或结束；敏感信息遮盖，全程审计。' },
]

/** Login / accept-invite frame: brand panel on wide screens, the form on the right. */
export function AuthLayout({ subtitle, children }: { subtitle: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <aside className="bg-brand-gradient relative hidden overflow-hidden text-white lg:flex lg:flex-col lg:justify-between lg:p-12 xl:p-16">
        <div
          className="pointer-events-none absolute inset-0 opacity-30 [mask-image:radial-gradient(ellipse_at_top_left,black,transparent_75%)]"
          style={{
            backgroundImage: 'radial-gradient(rgb(255 255 255 / 0.35) 1px, transparent 1px)',
            backgroundSize: '22px 22px',
          }}
        />
        <div className="pointer-events-none absolute -right-32 -bottom-32 size-[28rem] rounded-full bg-white/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <Logo className="size-10 rounded-[10px] ring-1 ring-white/30" />
          <span className="text-lg font-semibold tracking-tight">{BRAND.name}</span>
        </div>
        <div className="relative max-w-md space-y-8">
          <h2 className="text-3xl leading-tight font-semibold tracking-tight xl:text-4xl">
            让 AI 远程调试
            <br />
            App 里的每一个 WebView
          </h2>
          <ul className="space-y-5">
            {points.map((p) => (
              <li key={p.title} className="flex gap-3.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/15 ring-1 ring-white/20 [&_svg]:size-[18px]">
                  {p.icon}
                </span>
                <div>
                  <p className="font-medium">{p.title}</p>
                  <p className="text-sm leading-relaxed text-white/75">{p.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/60">设备 · 网关 · MCP，一条链路调试 App 内的 WebView</p>
      </aside>
      <div className="flex items-center justify-center bg-background px-4 py-10 sm:px-8">
        <div className="w-full max-w-sm space-y-7">
          <div className="flex flex-col items-center gap-3 text-center lg:items-start lg:text-left">
            <Logo className="size-11 lg:hidden" />
            <div className="space-y-1">
              <h1 className="text-xl font-semibold tracking-tight lg:text-2xl">
                <span className="lg:hidden">{BRAND.name}</span>
                <span className="hidden lg:inline">{subtitle}</span>
              </h1>
              <p className="text-sm text-muted-foreground">{BRAND.tagline}</p>
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  )
}
