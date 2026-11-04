import type { AuditEvent } from './types'

// Readable labels for docs/protocol.md section 10.5 actions, grouped for the filter.
export const actionGroups: { label: string; actions: [string, string][] }[] = [
  {
    label: '登录与成员',
    actions: [
      ['auth.login', '登录'],
      ['auth.login_failed', '登录失败'],
      ['member.invite', '邀请成员'],
      ['member.accept', '接受成员邀请'],
      ['member.update', '修改成员'],
      ['member.delete', '删除成员'],
    ],
  },
  {
    label: '项目与 Key',
    actions: [
      ['project.create', '创建项目'],
      ['project.update', '修改项目'],
      ['project.delete', '删除项目'],
      ['project.rotate_app_key', '轮换接入 Key'],
      ['key.create', '创建 API Key'],
      ['key.revoke', '吊销 API Key'],
    ],
  },
  {
    label: '邀请用户',
    actions: [
      ['invite.create', '创建接入邀请'],
      ['invite.delete', '删除接入邀请'],
      ['invite.use', '用户通过邀请接入'],
    ],
  },
  {
    label: '接入',
    actions: [
      ['attach.request', '申请接入'],
      ['attach.approve', '用户批准接入'],
      ['attach.deny', '用户拒绝接入'],
      ['attach.timeout', '接入确认超时'],
      ['attach.start', '开始接入'],
      ['attach.end', '结束接入'],
    ],
  },
  {
    label: '调试工具',
    actions: [
      ['devtools.request', '申请打开调试工具'],
      ['devtools.approve', '用户允许调试工具'],
      ['devtools.deny', '用户拒绝调试工具'],
      ['devtools.timeout', '调试工具确认超时'],
      ['devtools.open', '打开调试工具'],
      ['devtools.close', '关闭调试工具'],
    ],
  },
  {
    label: '操作与控制',
    actions: [
      ['rpc', '页面操作'],
      ['policy.denied', '权限不足被拦截'],
      ['control.takeover', '用户接管'],
      ['control.handback', '用户交还控制'],
      ['control.end', '用户结束调试'],
      ['device.end', '控制台结束调试'],
    ],
  },
]

const actionLabels = new Map(actionGroups.flatMap((g) => g.actions))

export function actionLabel(action: string) {
  return actionLabels.get(action) ?? action
}

export const actorTypeLabels: Record<AuditEvent['actorType'], string> = {
  member: '成员',
  apikey: 'API Key',
  device: '设备',
  system: '系统',
}

export const resultLabels: Record<AuditEvent['result'], string> = { ok: '成功', denied: '已拒绝', error: '失败' }

// RPC methods as agents see them (section 2.3), for the one-line summary of `rpc` events.
const rpcLabels: Record<string, string> = {
  'rwd.ping': 'ping',
  'rwd.snapshot': '快照',
  'rwd.screenshot': '截图',
  'rwd.console': '读取 console',
  'rwd.network': '读取网络请求',
  'rwd.networkDetail': '读取请求详情',
  'rwd.click': '点击',
  'rwd.fill': '填写',
  'rwd.type': '输入',
  'rwd.press': '按键',
  'rwd.select': '选择',
  'rwd.hover': '悬停',
  'rwd.scroll': '滚动',
  'rwd.drag': '拖拽',
  'rwd.navigate': '跳转',
  'rwd.back': '后退',
  'rwd.reload': '刷新',
  'rwd.waitFor': '等待',
  'rwd.evaluate': '执行 JS',
  'rwd.storage': '读取 storage',
  'rwd.query': '查询',
}

/** A short human summary of the interesting detail fields, or null. */
export function detailSummary(e: AuditEvent): string | null {
  const d = e.detail ?? {}
  const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null)
  if (e.action === 'rpc' || e.action === 'policy.denied') {
    const method = str(d.method)
    const parts = [method ? `${rpcLabels[method] ?? method}（${method}）` : null]
    if (str(d.page)) parts.push(`页面 ${d.page}`)
    if (typeof d.latencyMs === 'number') parts.push(`${d.latencyMs} ms`)
    if (str(d.error)) parts.push(`错误 ${d.error}`)
    if (str(d.required)) parts.push(`需要 ${d.required}`)
    return parts.filter(Boolean).join(' · ') || null
  }
  if (str(d.level)) return `级别 ${d.level}`
  if (str(d.note)) return `备注：${d.note}`
  if (str(d.reason)) return String(d.reason)
  return null
}
