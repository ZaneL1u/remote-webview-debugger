import type { Level, MaskPattern, Policy } from './types'

// docs/protocol.md section 7. Defaults apply to any field the gateway omits.
export const DEFAULT_POLICY: Policy = {
  approval: 'prompt',
  maxLevel: 'interact',
  maskSelectors: [],
  maskPatterns: [],
  confirmSelectors: [],
  helpButton: 'all',
  helpUsers: [],
  agentIdleMinutes: 2,
  attachMaxMinutes: 60,
  maxOnlineDevices: 0,
  maxAgents: 0,
  eruda: { dock: false, load: false },
  devtools: 'on',
}

export function resolvePolicy(policy: Partial<Policy> | undefined): Policy {
  return { ...DEFAULT_POLICY, ...policy, eruda: { ...DEFAULT_POLICY.eruda, ...policy?.eruda } }
}

export const levels: Level[] = ['observe', 'interact', 'advanced']

export const levelMeta: Record<Level, { label: string; short: string; description: string }> = {
  observe: {
    label: '仅查看',
    short: 'observe',
    description: '快照、截图、console、网络请求列表、等待文本。不能改变页面。',
  },
  interact: {
    label: '可操作',
    short: 'interact',
    description: '在查看之外，可以点击、输入、选择、滚动、拖拽、跳转、后退、刷新。',
  },
  advanced: {
    label: '高级',
    short: 'advanced',
    description: '在操作之外，可以在页面里执行任意 JS、查看请求头和正文、读取 localStorage / Cookie。',
  },
}

export function levelRank(level: Level) {
  return levels.indexOf(level)
}

export const maskPresets: MaskPattern[] = [
  { name: '手机号', regex: '1[3-9]\\d{9}' },
  { name: '身份证号', regex: '\\d{17}[\\dXx]' },
  { name: '银行卡号', regex: '\\d{16,19}' },
  { name: '邮箱', regex: '[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+' },
]

/** Explains why a mask regex is unusable, or returns null when it is fine. */
export function regexProblem(regex: string): string | null {
  if (!regex) return '请填写正则'
  try {
    const re = new RegExp(regex)
    if (re.test('')) return '会匹配空字符串，会把所有文本都遮盖掉'
  } catch (err) {
    return `正则语法错误：${err instanceof Error ? err.message.replace(/^Invalid regular expression: /, '') : String(err)}`
  }
  // The gateway is written in Go (RE2), which has no lookaround or backreferences.
  if (/\(\?<?[=!]/.test(regex)) return '不支持环视（(?=、(?!、(?<=、(?<!），网关使用 RE2 语法'
  if (/\\[1-9]/.test(regex)) return '不支持反向引用（\\1 等），网关使用 RE2 语法'
  return null
}

/** Masks `text` with every valid pattern, the way the SDK will. */
export function previewMask(text: string, patterns: MaskPattern[]) {
  let out = text
  for (const p of patterns) {
    if (regexProblem(p.regex)) continue
    out = out.replace(new RegExp(p.regex, 'g'), '••••')
  }
  return out
}

/** Returns the entries that the browser cannot parse as CSS selectors. */
export function invalidSelectors(selectors: string[]): string[] {
  const probe = document.createDocumentFragment()
  return selectors.filter((s) => {
    try {
      probe.querySelector(s)
      return false
    } catch {
      return true
    }
  })
}

/** Splits a textarea into trimmed, de-duplicated, non-empty lines. */
export function parseLines(text: string): string[] {
  return Array.from(new Set(text.split('\n').map((s) => s.trim()).filter(Boolean)))
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

function isIPv6(s: string) {
  if (!/^[0-9a-f:.]+$/i.test(s) || !s.includes(':')) return false
  try {
    // The URL parser validates and normalizes IPv6 literals.
    new URL(`http://[${s}]/`)
    return true
  } catch {
    return false
  }
}

/** Normalizes an IP allowlist entry to CIDR (a bare address becomes /32 or /128); null when invalid. */
export function normalizeCidr(entry: string): string | null {
  const [ip, prefix, ...rest] = entry.split('/')
  if (rest.length) return null
  const v4 = IPV4.test(ip)
  const v6 = !v4 && isIPv6(ip)
  if (!v4 && !v6) return null
  const max = v4 ? 32 : 128
  if (prefix === undefined) return `${ip}/${max}`
  if (!/^\d{1,3}$/.test(prefix) || Number(prefix) > max) return null
  return `${ip}/${Number(prefix)}`
}

export function parseCidrs(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = []
  const invalid: string[] = []
  for (const entry of text.split(/[\n,，\s]+/).map((s) => s.trim()).filter(Boolean)) {
    const cidr = normalizeCidr(entry)
    if (cidr) {
      if (!valid.includes(cidr)) valid.push(cidr)
    } else invalid.push(entry)
  }
  return { valid, invalid }
}
