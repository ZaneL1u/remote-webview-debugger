import type { ControlState } from './types'

export function relativeTime(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '—'
  const diff = Math.max(0, now - ms)
  const s = Math.floor(diff / 1000)
  if (s < 10) return '刚刚'
  if (s < 60) return `${s} 秒前`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前`
  return formatDate(ms)
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function formatClock(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export const controlLabels: Record<ControlState, string> = {
  none: '空闲',
  observe: 'AI 查看中',
  agent: 'AI 操作中',
  user: '用户接管',
}

export function platformLabel(platform: string): string {
  switch (platform) {
    case 'ios':
      return 'iOS'
    case 'android':
      return 'Android'
    case 'web':
      return 'Web'
    default:
      return platform || '未知'
  }
}

/** Short human summary of a user agent, e.g. "iPhone · iOS 18.1" or "Chrome 140 · macOS". */
export function summarizeUA(ua: string): string {
  if (!ua) return '未知设备'
  const ios = ua.match(/(iPhone|iPad).*?OS (\d+)[_.](\d+)/)
  if (ios) return `${ios[1]} · iOS ${ios[2]}.${ios[3]}`
  const android = ua.match(/Android (\d+(?:\.\d+)?);\s*([^;)]+?)(?: Build|\))/)
  if (android) return `${android[2].trim()} · Android ${android[1]}`
  const chrome = ua.match(/Chrome\/(\d+)/)
  const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  if (chrome) return `Chrome ${chrome[1]}${os ? ` · ${os}` : ''}`
  const safari = ua.match(/Version\/(\d+).*Safari/)
  if (safari) return `Safari ${safari[1]}${os ? ` · ${os}` : ''}`
  return ua.length > 48 ? `${ua.slice(0, 48)}…` : ua
}

/** Parses a textarea of origins (one per line or comma separated). */
export function parseOrigins(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[\n,]/)
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean),
    ),
  )
}

/** Returns the entries that do not look like an origin (scheme://host[:port], wildcard host allowed). */
export function invalidOrigins(origins: string[]): string[] {
  return origins.filter((o) => !/^https?:\/\/(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(o))
}

/** Client-side minimum for new passwords (the contract does not set one; the gateway may be stricter). */
export const MIN_PASSWORD = 8

/** "3 天后到期" style countdown; past timestamps read "已过期". */
export function untilTime(ms: number, now = Date.now()): string {
  const diff = ms - now
  if (diff <= 0) return '已过期'
  const m = Math.ceil(diff / 60_000)
  if (m < 60) return `${m} 分钟后`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} 小时后`
  return `${Math.round(h / 24)} 天后`
}

/** "3 天 4 小时" / "5 小时 12 分" / "8 分钟" / "40 秒". */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分钟`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h} 小时 ${m % 60} 分` : `${h} 小时`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} 天 ${h % 24} 小时` : `${d} 天`
}

/** Compact count, e.g. 1234 → "1,234". */
export function formatCount(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : n.toLocaleString('zh-CN')
}
