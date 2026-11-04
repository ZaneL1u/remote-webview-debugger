import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LoaderCircleIcon, PlusIcon, RotateCcwIcon, XIcon } from 'lucide-react'
import type * as React from 'react'
import { useEffect, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'

import { Callout } from '@/components/callout'
import { ChoiceCards } from '@/components/choice-cards'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { api } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import {
  DEFAULT_POLICY,
  invalidSelectors,
  levelMeta,
  levels,
  maskPresets,
  parseLines,
  previewMask,
  regexProblem,
  resolvePolicy,
} from '@/lib/policy'
import { projectsQuery } from '@/lib/queries'
import type { HelpButtonMode, Policy, Project } from '@/lib/types'
import { cn } from '@/lib/utils'

// Project policy editor (docs/protocol.md section 7) plus the device invite URL (section 10.4).

type Draft = {
  approval: Policy['approval']
  maxLevel: Policy['maxLevel']
  maskSelectors: string
  maskPatterns: { id: number; name: string; regex: string }[]
  confirmSelectors: string
  helpButton: HelpButtonMode
  helpUsers: string
  agentIdleMinutes: string
  attachMaxMinutes: string
  maxOnlineDevices: string
  maxAgents: string
  erudaDock: boolean
  erudaLoad: boolean
  devtools: boolean
  inviteUrl: string
}

let rowId = 0

function toDraft(project: Project): Draft {
  const p = resolvePolicy(project.policy)
  return {
    approval: p.approval,
    maxLevel: p.maxLevel,
    maskSelectors: p.maskSelectors.join('\n'),
    maskPatterns: p.maskPatterns.map((m) => ({ id: ++rowId, ...m })),
    confirmSelectors: p.confirmSelectors.join('\n'),
    helpButton: p.helpButton,
    helpUsers: p.helpUsers.join('\n'),
    agentIdleMinutes: String(p.agentIdleMinutes),
    attachMaxMinutes: String(p.attachMaxMinutes),
    maxOnlineDevices: String(p.maxOnlineDevices),
    maxAgents: String(p.maxAgents),
    erudaDock: p.eruda.dock,
    erudaLoad: p.eruda.load,
    devtools: p.devtools !== 'off',
    inviteUrl: project.inviteUrl ?? '',
  }
}

type Parsed = { policy: Policy; inviteUrl: string; errors: Partial<Record<keyof Draft, string>>; patternErrors: Record<number, string> }

const numberRules: { key: 'agentIdleMinutes' | 'attachMaxMinutes' | 'maxOnlineDevices' | 'maxAgents'; min: number; max: number }[] = [
  { key: 'agentIdleMinutes', min: 1, max: 120 },
  { key: 'attachMaxMinutes', min: 1, max: 1440 },
  { key: 'maxOnlineDevices', min: 0, max: 1_000_000 },
  { key: 'maxAgents', min: 0, max: 10_000 },
]

function parseDraft(d: Draft): Parsed {
  const errors: Parsed['errors'] = {}
  const patternErrors: Record<number, string> = {}
  const maskSelectors = parseLines(d.maskSelectors)
  const confirmSelectors = parseLines(d.confirmSelectors)
  const badMask = invalidSelectors(maskSelectors)
  if (badMask.length) errors.maskSelectors = `不是合法的 CSS 选择器：${badMask.join('、')}`
  const badConfirm = invalidSelectors(confirmSelectors)
  if (badConfirm.length) errors.confirmSelectors = `不是合法的 CSS 选择器：${badConfirm.join('、')}`

  const names = new Set<string>()
  for (const row of d.maskPatterns) {
    const name = row.name.trim()
    const problem = !name ? '请填写名称' : names.has(name) ? '名称重复' : regexProblem(row.regex)
    if (problem) patternErrors[row.id] = problem
    names.add(name)
  }

  const nums = {} as Record<(typeof numberRules)[number]['key'], number>
  for (const { key, min, max } of numberRules) {
    const n = Number(d[key])
    if (d[key].trim() === '' || !Number.isInteger(n) || n < min || n > max) {
      errors[key] = `请输入 ${min}–${max} 之间的整数`
      nums[key] = DEFAULT_POLICY[key]
    } else nums[key] = n
  }

  const inviteUrl = d.inviteUrl.trim()
  if (inviteUrl && !/^https?:\/\/[^\s/]+/i.test(inviteUrl)) errors.inviteUrl = '应以 http:// 或 https:// 开头'

  return {
    policy: {
      approval: d.approval,
      maxLevel: d.maxLevel,
      maskSelectors,
      maskPatterns: d.maskPatterns.map((m) => ({ name: m.name.trim(), regex: m.regex })),
      confirmSelectors,
      helpButton: d.helpButton,
      helpUsers: parseLines(d.helpUsers),
      ...nums,
      eruda: { dock: d.erudaDock, load: d.erudaLoad },
      devtools: d.devtools ? 'on' : 'off',
    },
    inviteUrl,
    errors,
    patternErrors,
  }
}

/** Only the fields that changed, so concurrent edits of other fields are not overwritten. */
function diffPolicy(before: Policy, after: Policy): Partial<Policy> {
  const patch: Partial<Policy> = {}
  for (const key of Object.keys(after) as (keyof Policy)[]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) (patch as Record<string, unknown>)[key] = after[key]
  }
  return patch
}

export function PolicyEditor({ project }: { project: Project }) {
  const queryClient = useQueryClient()
  const manage = useCan('policy.manage')
  // The draft is edited against `origin`, the project as it was when editing started.
  const [origin, setOrigin] = useState(project)
  const [draft, setDraft] = useState(() => toDraft(project))
  const [showErrors, setShowErrors] = useState(false)
  const baseline = useMemo(() => parseDraft(toDraft(origin)), [origin])
  const parsed = useMemo(() => parseDraft(draft), [draft])
  const policyPatch = diffPolicy(baseline.policy, parsed.policy)
  const inviteChanged = parsed.inviteUrl !== baseline.inviteUrl
  const dirty = Object.keys(policyPatch).length > 0 || inviteChanged
  const invalid = Object.keys(parsed.errors).length > 0 || Object.keys(parsed.patternErrors).length > 0
  const serverKey = JSON.stringify([project.policy, project.inviteUrl])
  const originKey = JSON.stringify([origin.policy, origin.inviteUrl])

  // Follow server-side changes (e.g. another admin) while there is nothing unsaved.
  useEffect(() => {
    if (serverKey !== originKey && !dirty) {
      setOrigin(project)
      setDraft(toDraft(project))
    }
  }, [serverKey, originKey, dirty, project])

  const save = useMutation({
    mutationFn: () =>
      api.updateProject(project.id, {
        ...(Object.keys(policyPatch).length ? { policy: policyPatch } : {}),
        ...(inviteChanged ? { inviteUrl: parsed.inviteUrl } : {}),
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData<Project[]>(projectsQuery.queryKey, (old) => old?.map((p) => (p.id === updated.id ? updated : p)))
      setOrigin(updated)
      setDraft(toDraft(updated))
      setShowErrors(false)
      toast.success('接入策略已保存，新连接的页面立即生效')
    },
  })

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }))
  const err = (key: keyof Draft) => (showErrors || key === 'maskSelectors' || key === 'confirmSelectors' ? parsed.errors[key] : undefined)

  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-5">
        <CardTitle>接入策略</CardTitle>
        <CardDescription>控制 agent 能不能接入、能做什么、看到什么。修改后对新接入立即生效，已经接入的会话保持原级别。</CardDescription>
      </CardHeader>
      <CardContent className="pb-5">
        {!manage && (
          <Callout className="mb-5">
            <p>你的角色只能查看接入策略，修改需要管理员或所有者。</p>
          </Callout>
        )}
        <form
          id="policy-form"
          onSubmit={(e) => {
            e.preventDefault()
            setShowErrors(true)
            if (invalid) return toast.error('有设置不正确，请检查标红的项目')
            if (dirty) save.mutate()
          }}
        >
          <fieldset disabled={!manage} className="space-y-6">
            <Section
              title="接入审批"
              description="agent 用设备码接入时，是否需要用户在设备上亲手确认。确认框只响应用户的真实点击，agent 无法代替用户点击。"
            >
              <ChoiceCards
                name="approval"
                aria-label="接入审批"
                value={draft.approval}
                onChange={(v) => set('approval', v)}
                className="sm:grid-cols-2"
                options={[
                  {
                    value: 'prompt',
                    label: '需要用户确认（推荐）',
                    description: '设备前台页面弹出确认框，用户选择允许的级别后才能接入；30 秒无响应视为拒绝。同一个 Key 连续被拒 3 次，10 分钟内不再弹出。',
                  },
                  {
                    value: 'none',
                    label: '无需确认',
                    description: 'agent 知道设备码就能直接接入。只建议用于内部测试环境。',
                    warning: true,
                  },
                ]}
              />
            </Section>

            <Separator />

            <Section
              title="最高权限级别"
              description="本项目允许的最高级别。一次接入的实际级别取 agent 申请的、API Key 允许的、这里设置的、用户批准的四者中最低的一个。"
            >
              <ChoiceCards
                name="maxLevel"
                aria-label="最高权限级别"
                value={draft.maxLevel}
                onChange={(v) => set('maxLevel', v)}
                className="sm:grid-cols-3"
                options={levels.map((l) => ({
                  value: l,
                  label: (
                    <>
                      {levelMeta[l].label}
                      <span className="font-mono text-xs font-normal text-muted-foreground">{l}</span>
                    </>
                  ),
                  description: levelMeta[l].description,
                  warning: l === 'advanced',
                }))}
              />
              {draft.maxLevel === 'advanced' && (
                <Callout tone="warning">
                  <p>高级级别允许 agent 执行任意 JS、读取 Cookie 和请求正文，等同于用户在页面上的登录态。请只在确有需要时开启。</p>
                </Callout>
              )}
            </Section>

            <Separator />

            <Section
              title="隐私遮盖"
              description="快照、截图、console 和网络记录里，密码框和带 data-rwd-mask 属性的元素始终显示为 ••••。这里可以追加遮盖规则。"
            >
              <Field label="遮盖元素（CSS 选择器）" hint="每行一个，例如 .user-phone、#id-card。" error={err('maskSelectors')}>
                {(id) => (
                  <Textarea
                    id={id}
                    rows={3}
                    value={draft.maskSelectors}
                    className="font-mono text-xs md:text-xs"
                    placeholder={'.user-phone\n[name="idCard"]'}
                    aria-invalid={!!err('maskSelectors') || undefined}
                    onChange={(e) => set('maskSelectors', e.target.value)}
                  />
                )}
              </Field>
              <MaskPatterns
                rows={draft.maskPatterns}
                errors={parsed.patternErrors}
                onChange={(rows) => set('maskPatterns', rows)}
              />
            </Section>

            <Separator />

            <Section
              title="敏感操作确认"
              description="agent 点击这些元素（或在其所在表单里按回车）前，页面会弹框请用户确认；30 秒未确认视为拒绝。带 data-rwd-confirm 属性的元素始终需要确认。"
            >
              <Field label="需要确认的元素（CSS 选择器）" hint="每行一个，例如支付、删除、提交订单按钮。" error={err('confirmSelectors')}>
                {(id) => (
                  <Textarea
                    id={id}
                    rows={3}
                    value={draft.confirmSelectors}
                    className="font-mono text-xs md:text-xs"
                    placeholder={'#submit-order\n.btn-pay'}
                    aria-invalid={!!err('confirmSelectors') || undefined}
                    onChange={(e) => set('confirmSelectors', e.target.value)}
                  />
                )}
              </Field>
            </Section>

            <Separator />

            <Section title="求助入口" description="页面右下角的求助浮标。用户点击后设备会被标记为「求助中」，排在设备列表最前面。">
              <ChoiceCards
                name="helpButton"
                aria-label="求助入口"
                value={draft.helpButton}
                onChange={(v) => set('helpButton', v)}
                className="sm:grid-cols-3"
                options={[
                  { value: 'all', label: '所有用户', description: '所有接入 SDK 的页面都显示求助浮标。' },
                  { value: 'listed', label: '指定用户', description: '只对下面名单里的 userId 显示，适合灰度或内测。' },
                  { value: 'off', label: '关闭', description: '不显示浮标。App 可以用自己的求助入口调用 help()。' },
                ]}
              />
              {draft.helpButton === 'listed' && (
                <Field
                  label="允许的 userId"
                  hint={parseLines(draft.helpUsers).length ? '每行一个，对应 run() / setUser() 传入的 userId。' : '名单为空时没有人能看到求助浮标。'}
                >
                  {(id) => (
                    <Textarea
                      id={id}
                      rows={3}
                      value={draft.helpUsers}
                      className="font-mono text-xs md:text-xs"
                      placeholder={'u_20391\nu_77812'}
                      onChange={(e) => set('helpUsers', e.target.value)}
                    />
                  )}
                </Field>
              )}
            </Section>

            <Separator />

            <Section
              title="调试工具（DevTools）"
              description="管理员可以在设备详情里对在线页面打开 Chrome DevTools：元素、控制台、网络、存储，并能执行脚本。"
            >
              <label className="flex items-start justify-between gap-4 rounded-lg border p-3">
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium">允许打开调试工具</span>
                  <span className="block text-xs text-muted-foreground">
                    只有所有者和管理员能打开；「接入审批」为需要确认时，用户在设备上同意后才会连上，同意一次在接入最长时长内有效，用户随时能结束。调试工具能看到页面的原始内容，遮盖规则对它不生效。
                  </span>
                </span>
                <Switch checked={draft.devtools} onCheckedChange={(v) => set('devtools', v)} aria-label="允许打开调试工具" />
              </label>
            </Section>

            <Separator />

            <Section
              title="eruda 联动"
              description="页面里的 eruda 调试面板和 Remote Debugger 怎么配合。页面代码里 run({ eruda }) 的设置优先于这里。"
            >
              <div className="divide-y rounded-lg border">
                <label className="flex items-start justify-between gap-4 p-3">
                  <span className="space-y-0.5">
                    <span className="block text-sm font-medium">收进 eruda</span>
                    <span className="block text-xs text-muted-foreground">
                      在 eruda 里加一个「Remote Debugger」tab，不再显示悬浮窗。AI 接入时底部操作条照常出现，用户随时能接管或结束。
                    </span>
                  </span>
                  <Switch checked={draft.erudaDock} onCheckedChange={(v) => set('erudaDock', v)} aria-label="收进 eruda" />
                </label>
                <label className="flex items-start justify-between gap-4 p-3">
                  <span className="space-y-0.5">
                    <span className="block text-sm font-medium">自动加载最新版 eruda</span>
                    <span className="block text-xs text-muted-foreground">
                      页面没有 eruda 时，从 jsDelivr 加载最新版并初始化，方便开发者看 console、网络和源码。建议只在测试环境的项目打开。
                    </span>
                  </span>
                  <Switch checked={draft.erudaLoad} onCheckedChange={(v) => set('erudaLoad', v)} aria-label="自动加载最新版 eruda" />
                </label>
              </div>
            </Section>

            <Separator />

            <Section title="时长与配额">
              <div className="grid gap-4 sm:grid-cols-2">
                <NumberField
                  label="AI 空闲回到仅查看"
                  unit="分钟"
                  hint="AI 操作中无动作这么久后，页面回到「AI 正在查看」，解除遮罩。默认 2。"
                  value={draft.agentIdleMinutes}
                  error={err('agentIdleMinutes')}
                  onChange={(v) => set('agentIdleMinutes', v)}
                />
                <NumberField
                  label="单次接入最长"
                  unit="分钟"
                  hint="到时自动断开 agent，避免忘记结束。默认 60。"
                  value={draft.attachMaxMinutes}
                  error={err('attachMaxMinutes')}
                  onChange={(v) => set('attachMaxMinutes', v)}
                />
                <NumberField
                  label="在线设备上限"
                  unit="台"
                  hint="超出时新设备被拒绝上线（关闭码 4429）。0 表示不限。"
                  value={draft.maxOnlineDevices}
                  error={err('maxOnlineDevices')}
                  onChange={(v) => set('maxOnlineDevices', v)}
                />
                <NumberField
                  label="同时接入的 agent 上限"
                  unit="个"
                  hint="整个项目同时接入设备的 agent 数。0 表示不限。"
                  value={draft.maxAgents}
                  error={err('maxAgents')}
                  onChange={(v) => set('maxAgents', v)}
                />
              </div>
            </Section>

            <Separator />

            <Section title="邀请地址" description="「邀请用户接入」生成的链接默认打开这个页面（会自动带上 rwd_invite 参数）。页面需要接入 SDK。">
              <Field label="邀请链接打开的 H5 地址" hint="留空则每次创建邀请时手动填写。" error={err('inviteUrl')}>
                {(id) => (
                  <Input
                    id={id}
                    value={draft.inviteUrl}
                    inputMode="url"
                    className="font-mono text-xs md:text-xs"
                    placeholder="https://m.example.com/help"
                    aria-invalid={!!err('inviteUrl') || undefined}
                    onChange={(e) => set('inviteUrl', e.target.value)}
                  />
                )}
              </Field>
            </Section>
          </fieldset>
        </form>
      </CardContent>
      {manage && (
        <div
          className={cn(
            'z-10 flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t bg-card/95 px-5 py-3 backdrop-blur',
            // Only follows the viewport while there is something to save.
            dirty && 'sticky bottom-0 shadow-[0_-6px_16px_-12px_rgb(0_0_0/0.35)]',
          )}
        >
          <span className="mr-auto text-xs text-muted-foreground">{dirty ? '有未保存的更改' : '所有更改已保存'}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!dirty || save.isPending}
            onClick={() => {
              setOrigin(project)
              setDraft(toDraft(project))
              setShowErrors(false)
            }}
          >
            <RotateCcwIcon />
            撤销
          </Button>
          <Button type="submit" form="policy-form" size="sm" disabled={!dirty || save.isPending}>
            {save.isPending && <LoaderCircleIcon className="animate-spin" />}
            保存策略
          </Button>
        </div>
      )}
    </Card>
  )
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: string
  error?: string
  children: (id: string) => React.ReactNode
}) {
  const id = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
      {error ? <p className="text-xs text-destructive">{error}</p> : hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function NumberField({
  label,
  unit,
  hint,
  value,
  error,
  onChange,
}: {
  label: string
  unit: string
  hint: string
  value: string
  error?: string
  onChange: (value: string) => void
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id) => (
        <div className="relative">
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={value}
            className="[appearance:textfield] pr-12 tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            aria-invalid={!!error || undefined}
            onChange={(e) => onChange(e.target.value)}
          />
          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">{unit}</span>
        </div>
      )}
    </Field>
  )
}

const SAMPLE = '张三 13812345678 zhangsan@example.com 身份证 11010119900307123X'

function MaskPatterns({
  rows,
  errors,
  onChange,
}: {
  rows: Draft['maskPatterns']
  errors: Record<number, string>
  onChange: (rows: Draft['maskPatterns']) => void
}) {
  const [sample, setSample] = useState(SAMPLE)
  const valid = rows.filter((r) => !errors[r.id])
  const preview = previewMask(sample, valid)

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="text-sm font-medium">按正则遮盖文本</p>
        <p className="text-xs text-muted-foreground">
          匹配到的文本在快照、console 和网络 URL 里替换为 ••••，适合手机号、身份证号这类出现在普通文本里的信息。语法为 RE2（不支持环视和反向引用）。
        </p>
      </div>
      {rows.length > 0 && (
        <ul className="space-y-2" aria-label="遮盖正则">
          {rows.map((row, i) => (
            <li key={row.id} className="space-y-1">
              <div className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[9rem_1fr_auto]">
                <Input
                  aria-label={`第 ${i + 1} 条规则名称`}
                  value={row.name}
                  maxLength={32}
                  placeholder="名称"
                  className="max-sm:col-span-2"
                  onChange={(e) => onChange(rows.map((r) => (r.id === row.id ? { ...r, name: e.target.value } : r)))}
                />
                <Input
                  aria-label={`第 ${i + 1} 条规则正则`}
                  value={row.regex}
                  placeholder="正则，例如 1[3-9]\d{9}"
                  className="font-mono text-xs md:text-xs"
                  aria-invalid={!!errors[row.id] || undefined}
                  onChange={(e) => onChange(rows.map((r) => (r.id === row.id ? { ...r, regex: e.target.value } : r)))}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`删除第 ${i + 1} 条规则`}
                  onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                >
                  <XIcon />
                </Button>
              </div>
              {errors[row.id] && <p className="text-xs text-destructive">{errors[row.id]}</p>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="xs" onClick={() => onChange([...rows, { id: ++rowId, name: '', regex: '' }])}>
          <PlusIcon />
          添加规则
        </Button>
        <span className="text-xs text-muted-foreground">常用：</span>
        {maskPresets.map((p) => {
          const exists = rows.some((r) => r.regex === p.regex)
          return (
            <Button
              key={p.name}
              type="button"
              variant="secondary"
              size="xs"
              disabled={exists}
              onClick={() => onChange([...rows, { id: ++rowId, ...p }])}
            >
              <PlusIcon />
              {p.name}
            </Button>
          )
        })}
      </div>
      {rows.length > 0 && (
        <div className="space-y-2 rounded-lg bg-muted/50 p-3">
          <Label htmlFor="mask-sample" className="text-xs text-muted-foreground">
            试一试：输入示例文本，看看遮盖效果
          </Label>
          <Input id="mask-sample" value={sample} className="bg-card text-xs md:text-xs" onChange={(e) => setSample(e.target.value)} />
          <p className="font-mono text-xs break-all" data-testid="mask-preview">
            {preview}
          </p>
        </div>
      )}
    </div>
  )
}
