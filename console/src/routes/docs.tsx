import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowDownIcon,
  ArrowLeftRightIcon,
  ArrowRightIcon,
  BotIcon,
  BrainCircuitIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  ClipboardCheckIcon,
  CodeIcon,
  CompassIcon,
  EyeIcon,
  FlaskConicalIcon,
  HandIcon,
  HashIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  ListTreeIcon,
  MousePointerClickIcon,
  PlugZapIcon,
  ServerIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  TerminalIcon,
  WrenchIcon,
} from 'lucide-react'
import type * as React from 'react'
import { useEffect, useMemo, useState } from 'react'

import { Callout } from '@/components/callout'
import { CodeBlock } from '@/components/code-block'
import { CopyButton } from '@/components/copy-button'
import { BRAND, Logo } from '@/components/logo'
import { LevelBadge } from '@/components/status'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { levelMeta } from '@/lib/policy'
import { configQuery, projectsQuery } from '@/lib/queries'
import {
  cspSnippet,
  cursorMcpConfig,
  h5FullSnippet,
  h5PinnedSnippet,
  hostedMcpCommand,
  jsApiSnippet,
  kotlinNativeSnippet,
  localMcpCommand,
  maskSnippet,
  mcpJsonConfig,
  stdioMcpConfig,
  swiftNativeSnippet,
} from '@/lib/snippets'
import type { Level } from '@/lib/types'
import { cn } from '@/lib/utils'

const KEY_PLACEHOLDER = 'rwd_sk_live_…'
const APP_KEY_PLACEHOLDER = 'rwd_pk_…'
const PROJECT_KEY = 'rwd:docs-project'

const toc: { id: string; title: string; icon: React.ReactNode }[] = [
  { id: 'overview', title: '工作原理', icon: <CompassIcon /> },
  { id: 'concepts', title: '核心概念', icon: <ListTreeIcon /> },
  { id: 'quickstart', title: '五步上手', icon: <SparklesIcon /> },
  { id: 'h5', title: 'H5 页面接入', icon: <CodeIcon /> },
  { id: 'native', title: 'App 原生接入', icon: <SmartphoneIcon /> },
  { id: 'mcp', title: '让 AI agent 接入（MCP）', icon: <BotIcon /> },
  { id: 'tools', title: 'MCP 工具一览', icon: <WrenchIcon /> },
  { id: 'approval', title: '审批、接管与确认', icon: <ShieldCheckIcon /> },
  { id: 'verify', title: '验证清单', icon: <ClipboardCheckIcon /> },
  { id: 'troubleshoot', title: '排障', icon: <CircleHelpIcon /> },
]

export function DocsPage() {
  const config = useQuery(configQuery)
  const projects = useQuery(projectsQuery)
  const [projectId, setProjectId] = useState<string>(() => {
    try {
      return localStorage.getItem(PROJECT_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const project = projects.data?.find((p) => p.id === projectId) ?? projects.data?.find((p) => !p.disabled) ?? projects.data?.[0]
  const gateway = config.data?.gatewayUrl ?? `${window.location.origin}/v1`
  const appKey = project?.appKey ?? APP_KEY_PLACEHOLDER
  const active = useScrollSpy(toc.map((t) => t.id))

  // Jump to the anchor once the lazily loaded page has rendered.
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (id) requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView())
  }, [])

  const choose = (id: string) => {
    setProjectId(id)
    try {
      localStorage.setItem(PROJECT_KEY, id)
    } catch {
      // per-viewer convenience only
    }
  }

  const ctx: DocCtx = {
    gateway,
    appKey,
    origins: project?.allowedOrigins ?? [],
    projectId: project?.id,
    sdkVersion: config.data?.sdkVersion,
    sdkIntegrity: config.data?.sdkIntegrity,
  }

  return (
    <div className="space-y-8">
      <DocsHero />

      <Personalize
        gateway={config.data?.gatewayUrl}
        projects={projects.data}
        loading={projects.isPending}
        project={project}
        onProject={choose}
      />

      <div className="grid gap-10 lg:grid-cols-[13.5rem_minmax(0,1fr)] xl:gap-14">
        <aside className="hidden lg:block">
          <nav className="sticky top-20 space-y-0.5" aria-label="目录">
            <p className="mb-2 px-2.5 text-xs font-medium tracking-wide text-muted-foreground">目录</p>
            {toc.map((t) => (
              <a
                key={t.id}
                href={`#${t.id}`}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0',
                  active === t.id && 'bg-brand-soft font-medium text-brand hover:bg-brand-soft hover:text-brand',
                )}
                aria-current={active === t.id ? 'location' : undefined}
              >
                {t.icon}
                {t.title}
              </a>
            ))}
          </nav>
        </aside>

        <div className="min-w-0 max-w-4xl space-y-14">
          <MobileToc />
          <Overview />
          <Concepts />
          <Quickstart ctx={ctx} />
          <H5Section ctx={ctx} />
          <NativeSection ctx={ctx} />
          <McpSection ctx={ctx} />
          <ToolsSection />
          <ApprovalSection />
          <VerifySection ctx={ctx} />
          <TroubleshootSection />
        </div>
      </div>
    </div>
  )
}

type DocCtx = {
  gateway: string
  appKey: string
  origins: string[]
  projectId?: string
  sdkVersion?: string
  sdkIntegrity?: string
}

function useScrollSpy(ids: string[]) {
  const [active, setActive] = useState(ids[0])
  useEffect(() => {
    let frame = 0
    // The current section is the last one whose heading has scrolled under the sticky header.
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        let current = ids[0]
        for (const id of ids) {
          const el = document.getElementById(id)
          if (el && el.getBoundingClientRect().top <= 140) current = id
        }
        const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4
        setActive(atEnd ? ids[ids.length - 1] : current)
      })
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [ids.join()])
  return active
}

// ---------- building blocks ----------

function Section({ id, title, lead, children }: { id: string; title: string; lead?: React.ReactNode; children: React.ReactNode }) {
  const icon = toc.find((t) => t.id === id)?.icon
  return (
    <section id={id} className="space-y-5" aria-labelledby={`${id}-title`}>
      <div className="space-y-2">
        <h2 id={`${id}-title`} className="group flex items-center gap-2.5 text-xl font-semibold tracking-tight">
          <span className="flex size-8 items-center justify-center rounded-lg bg-brand-soft text-brand [&_svg]:size-4">{icon}</span>
          {title}
          <a
            href={`#${id}`}
            className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={`链接到「${title}」`}
          >
            <HashIcon className="size-4" />
          </a>
        </h2>
        {lead && <p className="leading-relaxed text-muted-foreground">{lead}</p>}
      </div>
      {children}
    </section>
  )
}

function H3({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <h3 id={id} className="pt-2 text-base font-semibold">
      {children}
    </h3>
  )
}

function P({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn('text-[15px] leading-7 text-foreground/90', className)}>{children}</p>
}

function C({ children }: { children: React.ReactNode }) {
  return <code className="rounded-[5px] border bg-muted px-1 py-px font-mono text-[0.85em] break-words">{children}</code>
}

function Ul({ children }: { children: React.ReactNode }) {
  return <ul className="space-y-2 pl-5 text-[15px] leading-7 text-foreground/90 marker:text-muted-foreground [&>li]:list-disc">{children}</ul>
}

function DocTable({ head, rows, className }: { head: string[]; rows: React.ReactNode[][]; className?: string }) {
  return (
    <div className={cn('overflow-x-auto rounded-xl border bg-card', className)}>
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3.5 py-2.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r, i) => (
            <tr key={i} className="align-top">
              {r.map((c, j) => (
                <td key={j} className={cn('px-3.5 py-2.5 leading-6', j === 0 && 'whitespace-nowrap')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="relative space-y-6 [counter-reset:step]">{children}</ol>
}

function Step({ title, children }: { title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="relative pl-11 [counter-increment:step] before:absolute before:top-0 before:left-0 before:flex before:size-7 before:items-center before:justify-center before:rounded-full before:bg-brand before:text-xs before:font-semibold before:text-brand-foreground before:content-[counter(step)] after:absolute after:top-8 after:bottom-[-1.25rem] after:left-[13px] after:w-px after:bg-border last:after:hidden">
      <p className="pt-0.5 font-medium">{title}</p>
      {children && <div className="mt-2 space-y-3 text-[15px] leading-7 text-foreground/90">{children}</div>}
    </li>
  )
}

// ---------- hero & personalization ----------

function DocsHero() {
  return (
    <div className="relative overflow-hidden rounded-2xl border bg-card px-5 py-6 shadow-xs sm:px-8 sm:py-10">
      <div className="bg-dots pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_top_right,black,transparent_70%)]" />
      <div className="bg-brand-gradient pointer-events-none absolute -top-24 -right-24 size-72 rounded-full opacity-[0.12] blur-3xl" />
      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
        <Logo className="size-11 drop-shadow-[0_8px_18px_rgb(93_92_245/0.35)] sm:size-16" />
        <div className="space-y-2">
          <p className="text-xs font-medium tracking-wide text-brand">接入说明 · {BRAND.name}</p>
          <h1 className="text-[1.375rem] leading-snug font-semibold tracking-tight sm:text-3xl">从一行脚本，到 AI 调试用户手机上的页面</h1>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground sm:text-base">
            这里是完整流程：页面或 App 接入 SDK、设备上线、创建 API Key、把网关加进 Claude Code 等 MCP 客户端，再到审批、接管和排障。
            代码已按你的网关地址填好，选一个项目即可带上它的接入 Key。
          </p>
        </div>
      </div>
    </div>
  )
}

function Personalize({
  gateway,
  projects,
  loading,
  project,
  onProject,
}: {
  gateway?: string
  projects?: { id: string; name: string; appKey: string; disabled: boolean }[]
  loading: boolean
  project?: { id: string; name: string; appKey: string }
  onProject: (id: string) => void
}) {
  return (
    <div className="grid gap-3 rounded-2xl border bg-card p-4 shadow-xs sm:grid-cols-3 sm:p-5">
      <Field label="网关地址" hint="代码里的 GATEWAY">
        {gateway ? <Value value={gateway} /> : <Skeleton className="h-9 w-full" />}
      </Field>
      <Field label="项目" hint="决定代码里的接入 Key">
        {loading ? (
          <Skeleton className="h-9 w-full" />
        ) : projects?.length ? (
          <NativeSelect value={project?.id ?? ''} onChange={(e) => onProject(e.target.value)} aria-label="选择项目">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.disabled ? '（已停用）' : ''}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Button variant="outline" size="sm" className="h-9 w-full" nativeButton={false} render={<Link to="/projects" />}>
            还没有项目，去新建
          </Button>
        )}
      </Field>
      <Field label="接入 Key（App Key）" hint="公开，只能让设备上线">
        {project ? <Value value={project.appKey} /> : <Value value={APP_KEY_PLACEHOLDER} muted />}
      </Field>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium">{label}</span>
        <span className="truncate text-muted-foreground">{hint}</span>
      </p>
      {children}
    </div>
  )
}

function Value({ value, muted }: { value: string; muted?: boolean }) {
  return (
    <div className="flex h-9 items-center gap-1 rounded-md border bg-muted/40 pr-1 pl-3">
      <span className={cn('min-w-0 flex-1 truncate font-mono text-[13px]', muted && 'text-muted-foreground')} title={value}>
        {value}
      </span>
      {!muted && <CopyButton value={value} variant="ghost" />}
    </div>
  )
}

function MobileToc() {
  return (
    <details className="group rounded-xl border bg-card lg:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        目录
        <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <nav className="grid grid-cols-2 gap-1 border-t p-2" aria-label="目录">
        {toc.map((t) => (
          <a
            key={t.id}
            href={`#${t.id}`}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-4"
          >
            {t.icon}
            {t.title}
          </a>
        ))}
      </nav>
    </details>
  )
}

// ---------- sections ----------

function Node({ icon, title, sub, className }: { icon: React.ReactNode; title: string; sub: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-1 items-center gap-3 rounded-xl border bg-card p-3.5 shadow-xs', className)}>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand [&_svg]:size-5">{icon}</span>
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <p className="text-xs leading-5 text-muted-foreground">{sub}</p>
      </div>
    </div>
  )
}

function Link2({ label }: { label: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center gap-1 px-1 text-[11px] text-muted-foreground md:w-14">
      <ArrowLeftRightIcon className="hidden size-4 md:block" />
      <ArrowDownIcon className="size-4 md:hidden" />
      <span className="font-mono">{label}</span>
    </div>
  )
}

function Overview() {
  return (
    <Section
      id="overview"
      title="工作原理"
      lead="页面里的 SDK 主动连上网关；AI agent 通过网关的 MCP 接口看到设备、接入设备、操作页面。用户始终能看到 AI 在做什么，并且可以随时接管或结束。"
    >
      <div className="rounded-2xl border bg-muted/30 p-3 sm:p-4">
        <div className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
          <Node icon={<SmartphoneIcon />} title="设备" sub="App WebView / H5 页面 + SDK" />
          <Link2 label="WSS" />
          <Node icon={<ServerIcon />} title="Remote Debugger 网关" sub="在线、审批、权限、审计" className="border-brand/40 ring-2 ring-brand/10" />
          <Link2 label="MCP" />
          <Node icon={<BrainCircuitIcon />} title="AI agent" sub="Claude Code、Cursor 等" />
        </div>
        <div className="mt-2 flex justify-center">
          <div className="flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-xs">
            <LayoutDashboardIcon className="size-3.5 text-brand" />
            控制台（你在这里）：查看设备、管理项目和 Key、配置策略、查审计
          </div>
        </div>
      </div>
      <Ul>
        <li>页面不需要开放任何端口：SDK 用 WebSocket 连出到网关，连不上时退回每 60 秒一次的 HTTP 轮询。</li>
        <li>
          一把 API Key 能看到网关上的所有设备，一个 MCP 就够；接入时（默认）要用户在设备上点「允许」，并按权限级别限制它能做什么。
        </li>
        <li>密码框和标记了遮盖的内容在快照、截图、日志里都显示为 <C>••••</C>，原文不会离开页面。</li>
      </Ul>
    </Section>
  )
}

function Concepts() {
  return (
    <Section id="concepts" title="核心概念">
      <DocTable
        head={['名称', '是什么', '格式 / 例子']}
        rows={[
          ['网关', '部署在你服务器上的 Remote Debugger 服务，所有地址都在它的 /v1 下', <C key="g">https://host/v1</C>],
          ['项目', '一个接入来源（App、站点或其中一个 H5 工程）。拥有自己的接入 Key 和策略；设备和 API Key 不属于项目', '商城 App'],
          ['接入 Key（App Key）', '写在页面里，让设备上线。公开的，不能控制设备', <C key="pk">rwd_pk_ + 24 位</C>],
          [
            'API Key',
            '给 AI agent 用，通过 MCP 接入设备，属于整个网关、不分项目。只显示一次，可设级别、有效期、IP 白名单',
            <C key="sk">rwd_sk_live_ + 32 位</C>,
          ],
          ['设备', '一台手机（一个 deviceId）。同一台设备上的多个页面组成一个调试会话，页面可以来自不同项目', 'UUID'],
          ['设备码', '网关给设备分配的短码，永久不变，用户报给客服、你说给 agent', <C key="dc">GSJH-EV2J</C>],
          ['页面', '设备上一个接入了 SDK 的页面或 WebView，按打开顺序编号', <C key="p">p1、p2…</C>],
          ['审批', '设备上任一页面所属项目开启后，agent 接入前要用户在设备上确认，并选择给多大权限', '仅查看 / 可操作 / 高级'],
          ['权限级别', '一次接入实际能做的事，取 agent 申请、Key 上限、设备上各页面所属项目的上限、用户批准中最小的', <C key="lv">observe / interact / advanced</C>],
        ]}
      />
    </Section>
  )
}

function Quickstart({ ctx }: { ctx: DocCtx }) {
  return (
    <Section id="quickstart" title="五步上手" lead="第一次接入，按这个顺序走一遍大约 5 分钟。">
      <Steps>
        <Step title="新建项目，拿到接入 Key">
          <P>
            在 <Link to="/projects" className="text-brand hover:underline">项目</Link> 页新建，例如「商城 App」。可以先不填允许的域名。
          </P>
        </Step>
        <Step title="把 SDK 加进页面">
          <P>H5 页面在 &lt;head&gt; 里尽早加入下面两行；App 内的 WebView 推荐由原生注入（见「App 原生接入」）。</P>
          <CodeBlock lang="html" code={`<script src="${ctx.gateway}/sdk.js"></script>\n<script>RemoteWebviewDebugger.run(${JSON.stringify(ctx.gateway)}, ${JSON.stringify(ctx.appKey)})</script>`} />
        </Step>
        <Step title="打开页面，确认设备上线">
          <P>
            页面右下角出现半透明的设备码胶囊（页面装了 eruda 时收进 eruda 的「远程调试」tab），控制台 <Link to="/" className="text-brand hover:underline">设备</Link> 页能搜到它。点进设备，用「测试连接」确认网关能拿到页面快照。
          </P>
        </Step>
        <Step title="创建 API Key">
          <P>
            顶部导航 <Link to="/keys" className="text-brand hover:underline">API Key</Link> → 创建。选级别（排查问题一般「可操作」）和有效期，复制只显示一次的 <C>{KEY_PLACEHOLDER}</C>。
          </P>
        </Step>
        <Step title="把网关加进 Claude Code，然后直接说需求">
          <CodeBlock lang="bash" code={hostedMcpCommand(ctx.gateway, KEY_PLACEHOLDER)} wrap />
          <P>例如：「列出在线设备，连上 GSJH-EV2J，看看结算页为什么合计显示 --」。</P>
        </Step>
      </Steps>
    </Section>
  )
}

function H5Section({ ctx }: { ctx: DocCtx }) {
  const pinnable = !!(ctx.sdkVersion && ctx.sdkIntegrity)
  return (
    <Section
      id="h5"
      title="H5 页面接入"
      lead="适合独立的 H5 页面，或者你能改到页面代码的 WebView。SDK 从加载那一刻开始缓存 console 和网络记录，所以要在 <head> 里尽早同步加载。"
    >
      <H3>加载 SDK 并启动</H3>
      <Tabs defaultValue="latest" className="gap-3">
        <TabsList>
          <TabsTrigger value="latest">最新版</TabsTrigger>
          <TabsTrigger value="pinned" disabled={!pinnable}>
            固定版本 + SRI{ctx.sdkVersion ? ` ${ctx.sdkVersion}` : ''}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="latest" className="space-y-3">
          <P>始终加载网关上的最新 SDK，网关升级后自动生效。</P>
          <CodeBlock lang="html" code={h5FullSnippet(ctx.gateway, ctx.appKey)} />
        </TabsContent>
        <TabsContent value="pinned" className="space-y-3">
          <P>
            加载固定版本，浏览器用 <C>integrity</C>（sha384）校验文件内容，适合安全要求高的页面。版本号和 integrity 来自{' '}
            <C>GET /v1/api/config</C> 的 <C>sdkVersion</C>、<C>sdkIntegrity</C>，网关升级后需要同步更新。
          </P>
          {pinnable && (
            <CodeBlock lang="html" code={h5PinnedSnippet(ctx.gateway, ctx.appKey, ctx.sdkVersion!, ctx.sdkIntegrity!)} />
          )}
        </TabsContent>
      </Tabs>

      <H3>run() 的选项</H3>
      <P>
        <C>RemoteWebviewDebugger.run(gatewayUrl, appKey, options?)</C> 返回 <C>{'Promise<{deviceCode, status}>'}</C>，重复调用没有副作用。
      </P>
      <DocTable
        head={['选项', '说明']}
        rows={[
          [<C key="1">userId</C>, '当前登录用户。控制台和 agent 可以按用户查找设备；登录状态变化后用 setUser() 更新'],
          [<C key="2">helpButton</C>, '显示「求助」浮标，用户点了之后设备在控制台标为「求助中」。与项目策略的求助入口取或'],
          [<C key="3">app</C>, <>宿主 App 信息 <C>{'{ name, version }'}</C>，显示在设备列表里</>],
          [<C key="4">deviceId</C>, '原生注入时由 App 传入，保证跨 WebView、跨域名是同一台设备。H5 不传时 SDK 自己生成并存在 localStorage'],
          [<C key="5">nativeKey</C>, 'App 随机生成的密钥，只出现在注入脚本里。nativeControl / nativeDecide 必须带上它'],
          [<C key="6">deviceToken</C>, '网关签发的设备令牌。localStorage 按域名隔离，所以 App 要保存并在每个页面传回（见下文）'],
          [<C key="7">nativeApproval</C>, '为 true 时 SDK 不画审批 / 确认对话框，改由 App 读 status().pending 弹原生窗口'],
          [
            <C key="9">lockScreen</C>,
            'AI 操作时是否锁定页面（默认 true）。用户也可以在悬浮窗里自己开关；悬浮窗里还能开启「自动允许 AI 接入」，开启前会弹窗说明并选择权限',
          ],
          [
            <C key="8">eruda</C>,
            '和 eruda 联动，默认关闭。true 或 { dock: true }：在 eruda 里加「Remote Debugger」tab，不再显示悬浮窗；{ load: true }：页面没有 eruda 时自动加载最新版并初始化；另可传 src（eruda 地址）、name（tab 名）。项目「设置 → eruda 联动」可以远程打开，这里的设置逐项优先',
          ],
        ]}
      />

      <H3>JS API</H3>
      <CodeBlock lang="js" code={jsApiSnippet()} />
      <P className="text-sm text-muted-foreground">
        <C>status().status</C> 取值：<C>idle</C>、<C>connecting</C>、<C>online</C>、<C>polling</C>（WebSocket 连不上，60 秒轮询一次）、
        <C>stopped</C>、<C>rejected</C>（设备令牌不符）、<C>quota</C>（超过在线设备配额）。另有 <C>nativeControl()</C>、<C>nativeDecide()</C>
        给原生宿主使用。
      </P>

      <H3>允许的域名</H3>
      <P>
        项目设置了允许的域名后，网关会校验页面的 Origin，不在列表里的页面握手直接被拒（403）。每项写完整来源，例如{' '}
        <C>https://m.example.com</C>；可以用一个前导通配符 <C>https://*.example.com</C>（匹配子域名，不含 example.com 本身）。留空表示不限制。
      </P>

      <H3>CSP</H3>
      <P>页面有 Content-Security-Policy 时，要放行网关的脚本和连接（WebSocket 用 wss://）：</P>
      <CodeBlock lang="bash" code={cspSnippet(ctx.gateway)} />

      <H3>遮盖敏感信息与敏感操作确认</H3>
      <P>
        <C>input[type=password]</C> 和带 <C>data-rwd-mask</C> 的元素，在快照、截图和 console 里显示为 <C>••••</C>。项目「设置」里还能加遮盖选择器（
        <C>maskSelectors</C>）和按正则遮盖的文本规则（<C>maskPatterns</C>，例如手机号、身份证号）。agent 点击带{' '}
        <C>data-rwd-confirm</C> 的元素（或命中项目的 <C>confirmSelectors</C>）前，设备上会弹窗让用户确认。
      </P>
      <CodeBlock lang="html" code={maskSnippet()} />
    </Section>
  )
}

function NativeSection({ ctx }: { ctx: DocCtx }) {
  return (
    <Section
      id="native"
      title="App 原生接入"
      lead="不改 H5 代码，由 App 在每个 WebView 开始加载时注入 SDK。这样 App 内的所有页面（包括第三方域名）都能被调试，还能用原生的审批弹窗、截图和接管按钮。"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {[
          ['在 document start 注入', 'iOS 用 WKUserScript(.atDocumentStart)，Android 用 addDocumentStartJavaScript，页面脚本运行前就开始采集。'],
          ['固定的 deviceId', '每次安装一个，存在 App 里，所有 WebView 和域名共用，设备码才不会变。'],
          ['nativeKey', 'App 生成的随机密钥，只写在注入脚本里。agent 的 evaluate_script 读不到，所以不能冒充用户交还控制权或批准接入。'],
          ['保存 deviceToken', '首次连上后从 status().deviceToken 取出并保存，之后注入到每个 WebView。缺了会被网关以 4401 拒绝。'],
          ['原生审批与确认', 'nativeApproval: true，轮询 status().pending，弹原生窗口，再用 nativeDecide 回答。'],
          ['原生截图与按钮', '提供截图桥，agent 拿到真实像素；状态条上的「接管 / 交还 AI / 结束」调 nativeControl。'],
        ].map(([t, d]) => (
          <div key={t} className="rounded-xl border bg-card p-3.5">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <CheckIcon className="size-4 text-success" />
              {t}
            </p>
            <p className="mt-1 text-[13px] leading-6 text-muted-foreground">{d}</p>
          </div>
        ))}
      </div>

      <Tabs defaultValue="ios" className="gap-3">
        <TabsList>
          <TabsTrigger value="ios">iOS（Swift）</TabsTrigger>
          <TabsTrigger value="android">Android（Kotlin，参考）</TabsTrigger>
        </TabsList>
        <TabsContent value="ios" className="space-y-3">
          <P>
            基于仓库里可运行的 <C>examples/mock-app/Sources/RWDMockApp/RWDNative.swift</C> 精简而来（模拟 App 用的就是同一套接口）：
          </P>
          <CodeBlock lang="swift" code={swiftNativeSnippet(ctx.gateway, ctx.appKey)} maxHeight="34rem" />
        </TabsContent>
        <TabsContent value="android" className="space-y-3">
          <Callout tone="warning">
            <p>这是参考实现，没有在真实的 Android 工程里编译验证过；接口语义与 iOS 版一致，按你的工程结构调整。</p>
          </Callout>
          <CodeBlock lang="kotlin" code={kotlinNativeSnippet(ctx.gateway, ctx.appKey, ctx.origins)} maxHeight="34rem" />
        </TabsContent>
      </Tabs>

      <H3>原生需要处理的事件</H3>
      <DocTable
        head={['场景', '怎么做']}
        rows={[
          ['显示状态条', <>轮询 <C>status()</C>：<C>control</C> 为 observe 显示「AI 正在查看」，agent 显示「AI 操作中」并锁住返回键，user 显示「你已接管」</>],
          ['接入审批', <><C>pending.kind === &apos;attach&apos;</C>：列出 <C>pending.levels</C>（最后一个是 agent 申请的），用户选级别后 <C>nativeDecide(key, requestId, level)</C>，拒绝传 null</>],
          ['敏感操作确认', <><C>pending.kind === &apos;confirm&apos;</C>：显示 <C>pending.action</C>（如「点击『提交订单』」），允许传 <C>&apos;allow&apos;</C>，拒绝传 null</>],
          ['接管 / 交还 / 结束', <><C>nativeControl(key, &apos;takeover&apos; | &apos;handback&apos; | &apos;end&apos;)</C>，密钥不对返回 false</>],
          ['截图', <>iOS 注册 <C>webkit.messageHandlers.wdmcpScreenshot</C>（带回复），Android 提供 <C>window.WdmcpAndroid.screenshot()</C>，返回 JPEG/PNG 的 data URL</>],
          ['求助', <>App 自己的「求助」入口调 <C>help(true)</C>；项目策略可以按 userId 控制谁能看到</>],
        ]}
      />
    </Section>
  )
}

function McpSection({ ctx }: { ctx: DocCtx }) {
  return (
    <Section
      id="mcp"
      title="让 AI agent 接入（MCP）"
      lead="网关自带托管的 MCP 服务（Streamable HTTP），地址是网关地址加 /mcp。每个 MCP 会话绑定一个 API Key，能看到网关上的所有设备：配一个 MCP 就够，不用按项目分。"
    >
      <H3 id="mcp-key">1. 创建 API Key</H3>
      <P>
        在 <Link to="/keys" className="text-brand hover:underline">API Key</Link> 页创建。完整的 Key 只显示一次，请立即保存；丢了只能吊销后重建。
      </P>
      <DocTable
        head={['设置', '说明']}
        rows={[
          [
            '最高级别',
            <span key="l" className="flex flex-wrap items-center gap-1.5">
              <LevelBadge level="observe" /> 只读排查 <LevelBadge level="interact" /> 复现问题（默认） <LevelBadge level="advanced" /> 执行脚本、读请求体和存储
            </span>,
          ],
          ['有效期', '默认 90 天，可选 7 / 30 / 90 天或永不过期。过期后 MCP 返回 401'],
          ['IP 白名单', '可选，每行一个 CIDR。配置后只有这些出口 IP 能用这个 Key'],
        ]}
      />

      <H3 id="mcp-claude">2. 加到 Claude Code</H3>
      <P>托管模式，零安装（推荐）：</P>
      <CodeBlock lang="bash" code={hostedMcpCommand(ctx.gateway, KEY_PLACEHOLDER)} wrap />
      <P>
        把 <C>{KEY_PLACEHOLDER}</C> 换成你的 Key。加 <C>--scope project</C> 会写进项目的 <C>.mcp.json</C> 与同事共享（注意不要把 Key 提交进仓库）。等价的{' '}
        <C>.mcp.json</C>：
      </P>
      <CodeBlock lang="json" code={mcpJsonConfig(ctx.gateway, KEY_PLACEHOLDER)} />

      <H3 id="mcp-clients">3. 其他客户端</H3>
      <Tabs defaultValue="cursor" className="gap-3">
        <TabsList>
          <TabsTrigger value="cursor">Cursor</TabsTrigger>
          <TabsTrigger value="stdio">只支持 stdio 的客户端</TabsTrigger>
          <TabsTrigger value="local">本地 stdio 桥</TabsTrigger>
        </TabsList>
        <TabsContent value="cursor" className="space-y-3">
          <P>
            写进 <C>~/.cursor/mcp.json</C>（全局）或项目里的 <C>.cursor/mcp.json</C>，支持远程 MCP 的客户端大多是这个格式：
          </P>
          <CodeBlock lang="json" code={cursorMcpConfig(ctx.gateway, KEY_PLACEHOLDER)} />
        </TabsContent>
        <TabsContent value="stdio" className="space-y-3">
          <P>
            只能启动本地命令的客户端（例如 Claude Desktop 的 <C>claude_desktop_config.json</C>），用 <C>rwd mcp</C> 桥接：
          </P>
          <CodeBlock lang="json" code={stdioMcpConfig(ctx.gateway, KEY_PLACEHOLDER)} />
        </TabsContent>
        <TabsContent value="local" className="space-y-3">
          <P>
            <C>rwd</C> 就是网关的那个二进制（<C>rwd mcp</C> 子命令），它只把 stdio 转发到托管的 <C>/mcp</C>，Key 从环境变量 <C>RWD_API_KEY</C> 读取：
          </P>
          <CodeBlock lang="bash" code={localMcpCommand(ctx.gateway, KEY_PLACEHOLDER)} wrap />
        </TabsContent>
      </Tabs>

      <H3 id="mcp-check">4. 确认已连上</H3>
      <CodeBlock lang="bash" code={'claude mcp list\n# rwd: ' + ctx.gateway + '/mcp (HTTP) - ✓ Connected'} />

      <H3 id="mcp-prompts">5. 直接说需求</H3>
      <P>agent 会自己选工具：先 list_devices 找设备，connect_device 接入（等用户批准），再快照、看日志、操作页面。可以这样说：</P>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {[
          '列出在线设备，连上 GSJH-EV2J，看看结算页为什么合计显示 --',
          '用户 u_20391 正在求助，连上他的设备，复现「提交订单没反应」并找出根因',
          '只用仅查看权限连上 K7Q2-9M4X，把当前页面的 console 错误和失败请求整理给我',
          '在商品详情页选礼盒装后下单，复现问题；需要我接管时告诉我',
          '等 GSJH-EV2J 上线后连上它，打开活动页领一张优惠券，再回到列表页',
          '看一下这台设备过去 10 分钟的时间线，还原用户是怎么走到空白页的',
        ].map((t) => (
          <div key={t} className="group relative rounded-xl border bg-card p-3.5 pr-11 text-sm leading-6 shadow-xs">
            <SparklesIcon className="mb-1.5 size-4 text-brand" />
            {t}
            <CopyButton value={t} variant="ghost" ariaLabel="复制这句话" className="absolute top-2 right-2 opacity-60 group-hover:opacity-100" />
          </div>
        ))}
      </div>
    </Section>
  )
}

type Tool = { name: string; args: string; desc: string; level: Level | null }

const toolGroups: { title: string; icon: React.ReactNode; tools: Tool[] }[] = [
  {
    title: '设备与连接',
    icon: <PlugZapIcon />,
    tools: [
      { name: 'list_devices', args: 'status?, userId?, deviceCode?', desc: '列出设备，求助中的在前', level: null },
      { name: 'connect_device', args: 'device, level?, follow?', desc: '用设备码或 deviceId 接入；开启审批时等用户在设备上确认（最长约 35 秒）', level: null },
      { name: 'disconnect_device', args: '—', desc: '离开设备，用户页面恢复空闲', level: null },
      { name: 'wait_for_device', args: 'device, timeoutSec?', desc: '等设备上线，轮询中的设备会被要求立即重连', level: null },
      { name: 'list_pages', args: '—', desc: '设备上的页面：标签、标题、URL、前后台、打开关系', level: null },
      { name: 'select_page', args: 'page', desc: '切换后续工具操作的页面（如 p2）', level: null },
      { name: 'wait_for_page', args: 'urlContains?, titleContains?, timeoutSec?', desc: '等新页面打开或跳转到目标地址', level: null },
      { name: 'wait_for_control', args: 'timeoutSec?', desc: '用户接管后，等用户交还控制', level: null },
      { name: 'wait_for_event', args: 'kind?, page?, timeoutSec?', desc: '等下一条匹配的时间线事件（跳转、错误、请求失败…）', level: null },
      { name: 'get_session_timeline', args: 'limit?', desc: '跨页面的时间线，还原用户的操作路径', level: null },
    ],
  },
  {
    title: '观察',
    icon: <EyeIcon />,
    tools: [
      { name: 'take_snapshot', args: '—', desc: '页面无障碍快照（YAML），元素带 ref，供 click / fill 使用', level: 'observe' },
      { name: 'take_screenshot', args: 'fullPage?, format?', desc: '截图；App 提供截图桥时是真实像素', level: 'observe' },
      { name: 'find_elements', args: 'text?, role?, name?, limit?', desc: '按文字、角色找元素并返回 ref，比整份快照省', level: 'observe' },
      { name: 'list_console_messages', args: 'scope?, types?, limit?', desc: 'console 日志和未捕获错误；scope=session 汇总所有页面', level: 'observe' },
      { name: 'list_network_requests', args: 'scope?, failedOnly?, limit?', desc: 'fetch / XHR / WebSocket 等请求', level: 'observe' },
      { name: 'wait_for', args: 'text?, textGone?, timeSec?', desc: '等文字出现、消失，或等几秒', level: 'observe' },
    ],
  },
  {
    title: '交互',
    icon: <MousePointerClickIcon />,
    tools: [
      { name: 'click / hover', args: 'ref', desc: '点击 / 悬停。第一次交互时页面进入「AI 操作中」', level: 'interact' },
      { name: 'fill', args: 'ref, value', desc: '清空并填入，兼容 React / Vue 受控组件', level: 'interact' },
      { name: 'type_text', args: 'text, ref?, submit?', desc: '逐字输入，触发键盘事件', level: 'interact' },
      { name: 'press_key', args: 'key', desc: '按键，支持 Control+A 这类组合', level: 'interact' },
      { name: 'select_option', args: 'ref, values', desc: '下拉框选择', level: 'interact' },
      { name: 'scroll / drag', args: 'ref?, dx?, dy? / fromRef, toRef', desc: '滚动页面或元素 / 拖拽', level: 'interact' },
      { name: 'navigate_page / go_back / reload_page', args: 'url / — / —', desc: '跳转、后退、刷新', level: 'interact' },
      { name: 'batch_actions', args: 'actions, stopOnError?', desc: '按顺序执行多个交互，一次返回，减少往返', level: 'interact' },
    ],
  },
  {
    title: '高级',
    icon: <FlaskConicalIcon />,
    tools: [
      { name: 'evaluate_script', args: 'function, args?', desc: '在页面里执行 JS 并返回 JSON', level: 'advanced' },
      { name: 'get_network_request', args: 'id, page?', desc: '请求头、响应头和正文（敏感头已脱敏，正文最多 64KB）', level: 'advanced' },
      { name: 'get_storage', args: 'area', desc: '读 localStorage、sessionStorage 或非 HttpOnly 的 cookie（已遮盖）', level: 'advanced' },
    ],
  },
]

function ToolsSection() {
  return (
    <Section
      id="tools"
      title="MCP 工具一览"
      lead="每个工具的返回末尾都附带「会话变化」：自上次调用以来新开的页面、错误、用户接管等，agent 不会错过设备上发生的事。级别不足的工具直接返回错误，并记入审计。"
    >
      <div className="space-y-5">
        {toolGroups.map((g) => (
          <div key={g.title} className="overflow-hidden rounded-xl border bg-card">
            <div className="flex items-center gap-2 border-b bg-muted/40 px-3.5 py-2.5 text-sm font-medium [&_svg]:size-4 [&_svg]:text-brand">
              {g.icon}
              {g.title}
            </div>
            <ul className="divide-y">
              {g.tools.map((t) => (
                <li key={t.name} className="grid gap-x-4 gap-y-1 px-3.5 py-2.5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto] sm:items-center">
                  <div className="min-w-0">
                    <p className="font-mono text-[13px] font-medium break-words">{t.name}</p>
                    <p className="font-mono text-[11px] break-words text-muted-foreground">{t.args}</p>
                  </div>
                  <p className="text-[13px] leading-6 text-muted-foreground">{t.desc}</p>
                  <div className="sm:justify-self-end">
                    {t.level ? (
                      <LevelBadge level={t.level} />
                    ) : (
                      <Badge variant="muted" title="任何级别都可用">
                        任意级别
                      </Badge>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <P className="text-sm text-muted-foreground">
        一次接入的生效级别 = min(agent 申请的 <C>level</C>, API Key 最高级别, 设备上各页面所属项目的最高级别, 用户批准的级别)。网关和页面里的 SDK 各检查一次。
      </P>
    </Section>
  )
}

function ApprovalSection() {
  return (
    <Section
      id="approval"
      title="审批、接管与确认"
      lead="从用户的角度看，AI 做的每件事都看得见，也随时停得下来。新项目默认开启审批。"
    >
      <Steps>
        <Step title="AI 申请接入">
          <P>
            agent 调 <C>connect_device</C> 后，设备前台页面弹出：「客服机器人 想要查看并操作这个页面」，用户在{' '}
            {(['observe', 'interact', 'advanced'] as Level[]).map((l, i) => (
              <span key={l}>
                {i > 0 && ' / '}「{levelMeta[l].label}」
              </span>
            ))}{' '}
            中选择（只列出 Key 和项目允许的级别）。同一台设备上开着多个项目的页面时，按其中最严的项目策略来：任一项目要审批就要审批，级别、空闲回落和最长接入时长取最小。对话框只认用户亲手点击，agent 合成的点击无效。
          </P>
          <Callout tone="info">
            <p>
              30 秒不回应视为拒绝。同一个 API Key 对同一台设备<span className="font-medium">连续被拒 3 次后，10 分钟内不再发起审批</span>，直接返回错误。
            </p>
          </Callout>
        </Step>
        <Step title="AI 查看中 → AI 操作中">
          <P>
            批准后胶囊显示「AI 正在查看」。agent 第一次点击、输入等交互时进入「AI 操作中」：页面边缘亮起大范围的蓝色呼吸光晕，并盖上透明遮罩，用户的输入被拦住，只能点「接管」或「结束」。每次操作前，屏幕上会出现 AI 的光标：平滑移到目标、标出动作（如「点击『提交订单』」），点按时有涟漪。agent 2 分钟没动作会回到「仅查看」（项目可调）；一次接入最长 60 分钟（项目可调）。
          </P>
        </Step>
        <Step title={<span className="inline-flex items-center gap-1.5"><HandIcon className="size-4 text-warning" />用户接管与交还</span>}>
          <P>
            用户点「接管」后光圈变成静止的橙色，agent 的交互工具会返回 <C>takeover</C> 错误；agent 应调用 <C>wait_for_control</C> 等待。用户点「交还 AI」后 agent 继续（建议先重新快照，并看看时间线里用户做了什么）。点「结束」则断开 agent。
          </P>
        </Step>
        <Step title="敏感操作确认">
          <P>
            agent 点击带 <C>data-rwd-confirm</C> 或命中项目 <C>confirmSelectors</C> 的元素（以及在这类表单里按回车提交）前，设备弹窗：「AI 想要点击『提交订单』，允许吗？」拒绝时工具返回「用户拒绝了该操作」。确认期间该次调用超时延长到 40 秒。
          </P>
        </Step>
      </Steps>
      <P className="text-sm text-muted-foreground">
        控制台里随时可以在设备详情页点「结束调试」断开 agent。所有接入、审批、操作都记在 <Link to="/audit" className="text-brand hover:underline">审计日志</Link> 里（不含页面内容和参数值）。
      </P>
    </Section>
  )
}

function VerifySection({ ctx }: { ctx: DocCtx }) {
  const items: { title: string; body: React.ReactNode }[] = useMemo(
    () => [
      { title: '网关可访问', body: <CodeBlock lang="bash" code={`curl ${ctx.gateway}/healthz\n# {"ok":true,"version":"…"}`} /> },
      {
        title: '页面里 SDK 已上线',
        body: (
          <P>
            在页面的开发者工具里执行 <C>RemoteWebviewDebugger.status().status</C>，应为 <C>&quot;online&quot;</C>（或 <C>&quot;polling&quot;</C>：WebSocket 被拦，功能可用但慢）。
          </P>
        ),
      },
      {
        title: '控制台能找到设备',
        body: (
          <P>
            在 <Link to="/" className="text-brand hover:underline">设备</Link> 页搜索设备码或 userId，状态为在线、系统和 App 版本正确。
          </P>
        ),
      },
      { title: '测试连接成功', body: <P>打开设备详情，点「测试连接」，显示「连接正常」和页面快照。</P> },
      { title: 'MCP 已连上', body: <P><C>claude mcp list</C> 里 rwd 显示 Connected。</P> },
      { title: 'agent 能接入', body: <P>让 agent「列出在线设备并连上 XXXX-XXXX」，设备上弹出审批，允许后 agent 能拿到快照。</P> },
    ],
    [ctx.gateway],
  )
  return (
    <Section id="verify" title="验证清单" lead="上线前按顺序过一遍，每一步都通过，说明整条链路是通的。">
      <ol className="space-y-3">
        {items.map((it, i) => (
          <li key={it.title} className="rounded-xl border bg-card p-4">
            <p className="flex items-center gap-2.5 font-medium">
              <span className="flex size-6 items-center justify-center rounded-full bg-success/12 text-xs font-semibold text-success tabular-nums">
                {i + 1}
              </span>
              {it.title}
            </p>
            <div className="mt-2.5 pl-8.5">{it.body}</div>
          </li>
        ))}
      </ol>
    </Section>
  )
}

function TroubleshootSection() {
  return (
    <Section id="troubleshoot" title="排障" lead="设备不上线、agent 连不上，绝大多数是下面几种原因。">
      <H3>设备一直不上线</H3>
      <DocTable
        head={['现象', '原因与处理']}
        rows={[
          ['握手 401', '接入 Key 错了，或项目已停用。轮换 Key 后旧 Key 立即失效，记得更新页面 / App 里的 Key'],
          ['握手 403', '页面的 Origin 不在「允许的域名」里。加上协议 + 域名 + 端口，或清空列表取消限制'],
          [<>控制台报 <C key="c">Refused to connect</C></>, <>页面 CSP 拦截。按上文在 <C key="s">script-src</C>、<C key="cs">connect-src</C> 加网关的 https:// 和 wss:// 地址</>],
          [<><C key="u">RemoteWebviewDebugger</C> 未定义</>, 'SDK 没加载：地址错、被内容拦截器拦、或者原生注入时 SDK 还没下载完就 load 了页面'],
          [<>status 一直是 <C key="p">polling</C></>, '网络或代理拦截了 WebSocket。设备仍能上线（60 秒轮询），agent 接入时网关会让它立即重试 WebSocket'],
          ['SDK 版本过旧', '固定版本的 SDK 可能与网关不兼容。改用 /v1/sdk.js 或更新版本号和 integrity'],
          ['在线但测试超时', 'App 切到后台后 WebView 的 JS 会被暂停。让用户回到前台、停在接入了 SDK 的页面再试'],
        ]}
      />

      <H3>WebSocket 关闭码</H3>
      <DocTable
        head={['关闭码', '含义', '处理']}
        rows={[
          [<C key="1">4401</C>, '设备令牌（deviceToken）缺失或不匹配', 'App 要保存 status().deviceToken 并在每个 WebView 的 run() 里传回；SDK 进入 rejected，约 10 分钟后重试'],
          [<C key="2">4409</C>, 'resume 不匹配（有人拿同一个 pageId 连接）', 'SDK 自动换新 pageId 重连，偶发无需处理；频繁出现说明 sessionStorage 被复制'],
          [<C key="3">4429</C>, '超过项目的在线设备配额', '在项目「设置」里调大「最多在线设备」；SDK 进入 quota，约 5 分钟后重试'],
        ]}
      />

      <H3>agent 那边的错误</H3>
      <DocTable
        head={['错误', '原因与处理']}
        rows={[
          ['MCP 返回 401', 'Key 写错、已吊销、已过期，或出口 IP 不在白名单里'],
          ['需要 advanced 权限…', '工具超出了本次接入的级别。用更高级别的 Key 和 connect_device(level) 重新申请，用户也要批准该级别'],
          ['用户拒绝了 / 审批超时', '用户在设备上拒绝或 30 秒没回应；连续 3 次后锁 10 分钟'],
          [<C key="t">takeover</C>, '用户接管了控制，调 wait_for_control 等交还'],
          [<C key="n">not_found</C>, 'ref 失效（页面变了），重新 take_snapshot 或 find_elements'],
          [<C key="i">not_interactable</C>, '元素不可见、被禁用或被遮挡，先滚动或关闭弹层'],
        ]}
      />

      <Callout tone="info">
        <p className="font-medium">用「测试连接」定位是哪一段出了问题</p>
        <p className="text-muted-foreground">
          设备详情页和项目「接入」页都有「测试连接」：网关给设备当前页面发一次快照请求。能成功说明设备 ↔ 网关正常，问题在 MCP 或 Key；失败时看错误码：
          <C>device_offline</C>、<C>no_page</C>（页面在重连）、<C>timeout</C>、<C>takeover</C>。
        </p>
      </Callout>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-muted/30 p-4 text-sm">
        <TerminalIcon className="size-4 text-muted-foreground" />
        <span className="text-muted-foreground">还没接通？</span>
        <Link to="/projects" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
          打开项目的「接入」页实时验证
          <ArrowRightIcon className="size-3.5" />
        </Link>
        <span className="text-muted-foreground">·</span>
        <Link to="/" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
          查看在线设备
          <ArrowRightIcon className="size-3.5" />
        </Link>
        <KeyRoundIcon className="ml-auto hidden size-4 text-muted-foreground sm:block" />
      </div>
    </Section>
  )
}
