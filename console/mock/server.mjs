#!/usr/bin/env node
// In-memory mock of the RWD console REST API (docs/protocol.md section 4).
// Also serves ../dist with SPA fallback, so the built console can be exercised without the Go gateway.
//
//   node mock/server.mjs                 # http://localhost:4180, password "admin"
//   PORT=8080 node mock/server.mjs       # stand in for the gateway behind `npm run dev`
//
// Fake devices change state every 2 seconds. A project with no devices gets its first device
// ~6 seconds after its integration endpoint is first polled, to exercise the 接入验证 flow.

import { randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PASSWORD = process.env.RWD_ADMIN_PASSWORD ?? 'admin'
const VERSION = '0.1.0-mock'

// ---------- helpers ----------

let seed = 20261101
function rand() {
  // mulberry32: deterministic so screenshots are reproducible
  seed |= 0
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = (arr) => arr[Math.floor(rand() * arr.length)]
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const base62 = (n) => Array.from(randomBytes(n), (b) => B62[b % 62]).join('')
const CODE = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const deviceCode = () => {
  const c = () => Array.from({ length: 4 }, () => CODE[Math.floor(rand() * CODE.length)]).join('')
  return `${c()}-${c()}`
}
const now = () => Date.now()

// ---------- state ----------

const sessions = new Set()
const projects = new Map()
const keys = new Map()
const devices = new Map()
const integrationFirstPoll = new Map()

const UAS = {
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  android:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A.250105.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.7339.51 Mobile Safari/537.36',
  web: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
}

const SITE = 'https://m.shop.example.com'
const PAGES = [
  { path: '/', title: '首页' },
  { path: '/list?cat=audio', title: '商品列表' },
  { path: '/item/8812', title: '无线耳机 Pro' },
  { path: '/cart', title: '购物车' },
  { path: '/checkout', title: '确认订单' },
  { path: '/pay/result', title: '支付结果' },
]

function createProject({ name, allowedOrigins = [], createdAt = now() }) {
  const p = {
    id: `prj_${base62(10)}`,
    name,
    appKey: `rwd_pk_${base62(24)}`,
    allowedOrigins,
    disabled: false,
    createdAt,
  }
  projects.set(p.id, p)
  return p
}

function createKey(projectId, name, extra = {}) {
  const secret = `rwd_sk_live_${base62(32)}`
  const k = {
    id: `key_${base62(10)}`,
    projectId,
    name,
    prefix: secret.slice(0, 16),
    createdAt: now(),
    lastUsedAt: null,
    revokedAt: null,
    ...extra,
  }
  keys.set(k.id, k)
  return { ...k, key: secret }
}

function makePage(dev, index, { opener = null, visibility = 'visible', focused = false } = {}) {
  const tpl = PAGES[index % PAGES.length]
  dev._labelSeq += 1
  return {
    id: base62(12),
    label: `p${dev._labelSeq}`,
    url: SITE + tpl.path,
    title: tpl.title,
    visibility,
    focused,
    openerLabel: opener,
    connectedAt: now() - Math.floor(rand() * 600_000),
  }
}

function createDevice(projectId, opts = {}) {
  const platform = opts.platform ?? pick(['ios', 'android', 'ios', 'android', 'web'])
  const t = now()
  const dev = {
    id: randomUUID(),
    code: deviceCode(),
    projectId,
    userId: opts.userId === undefined ? (rand() < 0.75 ? `u_${10000 + Math.floor(rand() * 89999)}` : null) : opts.userId,
    platform,
    ua: UAS[platform],
    app: platform === 'web' ? null : { name: '商城', version: pick(['5.12.0', '5.12.1', '5.11.3']) },
    online: opts.online ?? true,
    help: opts.help ?? false,
    control: opts.control ?? 'none',
    agent: opts.control && opts.control !== 'none' ? '客服机器人' : null,
    firstSeenAt: t - (opts.age ?? Math.floor(rand() * 86_400_000 * 5)),
    lastSeenAt: opts.online === false ? t - (opts.offlineFor ?? Math.floor(rand() * 7_200_000)) : t,
    pages: [],
    timeline: [],
    _labelSeq: 0,
    _cursor: Math.floor(rand() * 3),
  }
  if (dev.online) {
    const n = opts.pages ?? 1 + Math.floor(rand() * 3)
    for (let i = 0; i < n; i++) {
      const last = dev.pages.at(-1)
      if (last) last.visibility = 'hidden'
      dev.pages.push(makePage(dev, dev._cursor + i, { opener: last?.label ?? null }))
    }
    if (dev.control !== 'none') dev.pages.at(-1).focused = true
  }
  // backfill a timeline
  let at = t - 15 * 60_000
  const count = opts.events ?? 14
  for (let i = 0; i < count; i++) {
    at += Math.floor(rand() * 60_000)
    dev.timeline.push(randomEvent(dev, at))
  }
  if (dev.help) dev.timeline.push({ at: t - 30_000, page: dev.pages.at(-1)?.label ?? null, kind: 'help', summary: '用户点击了求助' })
  if (dev.control !== 'none') {
    dev.timeline.push({ at: t - 20_000, page: null, kind: 'agent_connect', summary: '客服机器人 接入了设备' })
  }
  if (dev.control === 'user') dev.timeline.push({ at: t - 5_000, page: null, kind: 'control', summary: '用户接管了控制' })
  dev.timeline.sort((a, b) => a.at - b.at)
  devices.set(dev.id, dev)
  return dev
}

function randomEvent(dev, at = now()) {
  const page = dev.pages.length ? pick(dev.pages).label : 'p1'
  const r = rand()
  if (r < 0.3) {
    const tpl = pick(PAGES)
    return { at, page, kind: 'nav', summary: `跳转到 ${tpl.path}「${tpl.title}」` }
  }
  if (r < 0.6) {
    return { at, page, kind: 'user_tap', summary: `点击了按钮「${pick(['加入购物车', '去结算', '提交订单', '选择优惠券', '返回'])}」` }
  }
  if (r < 0.75) {
    return { at, page, kind: 'net_fail', summary: pick(['POST /api/order → 405', 'GET /api/coupon/list → 502', 'GET /api/user/address → 网络错误']) }
  }
  if (r < 0.88) {
    return {
      at,
      page,
      kind: 'error',
      summary: pick([
        "TypeError: Cannot read properties of undefined (reading 'orderId')",
        'ReferenceError: wx is not defined',
        'Unhandled promise rejection: Error: timeout of 10000ms exceeded',
      ]),
    }
  }
  return { at, page, kind: 'console_error', summary: pick(['[pay] sign failed: invalid nonce', 'Warning: Each child in a list should have a unique "key" prop.']) }
}

function pushEvent(dev, ev) {
  dev.timeline.push(ev)
  if (dev.timeline.length > 100) dev.timeline.splice(0, dev.timeline.length - 100)
}

// seed data
{
  const demo = createProject({
    name: '商城 App',
    allowedOrigins: ['https://m.shop.example.com', 'https://*.shop.example.com'],
    createdAt: now() - 12 * 86_400_000,
  })
  createDevice(demo.id, { platform: 'ios', help: true, pages: 3, userId: 'u_20391', events: 18 })
  createDevice(demo.id, { platform: 'android', control: 'agent', pages: 2, userId: 'u_77812' })
  createDevice(demo.id, { platform: 'ios', control: 'user', pages: 1, userId: 'u_13002' })
  createDevice(demo.id, { platform: 'android', control: 'observe', pages: 2 })
  createDevice(demo.id, { platform: 'web', pages: 1, userId: null })
  createDevice(demo.id, { platform: 'android', online: false, offlineFor: 25 * 60_000 })
  createDevice(demo.id, { platform: 'ios', online: false, offlineFor: 3 * 3_600_000 })
  createDevice(demo.id, { platform: 'android', online: false, offlineFor: 2 * 86_400_000 })
  createKey(demo.id, '客服机器人', { createdAt: now() - 10 * 86_400_000, lastUsedAt: now() - 4 * 60_000 })
  createKey(demo.id, 'Zane 本地调试', { createdAt: now() - 6 * 86_400_000, lastUsedAt: now() - 2 * 86_400_000 })
  createKey(demo.id, '旧 CI Key', { createdAt: now() - 30 * 86_400_000, lastUsedAt: now() - 20 * 86_400_000, revokedAt: now() - 9 * 86_400_000 })

  const ops = createProject({ name: '运营活动 H5', allowedOrigins: [], createdAt: now() - 3 * 86_400_000 })
  createDevice(ops.id, { platform: 'web', online: false, offlineFor: 26 * 3_600_000, pages: 0 })
}

// ---------- simulation ----------

setInterval(() => {
  const t = now()
  for (const dev of devices.values()) {
    const project = projects.get(dev.projectId)
    if (!project || project.disabled) {
      if (dev.online) setOffline(dev)
      continue
    }
    if (!dev.online) {
      if (rand() < 0.01 && dev.timeline.length) setOnline(dev)
      continue
    }
    dev.lastSeenAt = t
    const r = rand()
    if (r < 0.25) {
      pushEvent(dev, randomEvent(dev, t))
    } else if (r < 0.3 && dev.pages.length < 4) {
      const opener = dev.pages.find((p) => p.visibility === 'visible') ?? dev.pages.at(-1)
      dev.pages.forEach((p) => (p.visibility = 'hidden'))
      const page = makePage(dev, ++dev._cursor, { opener: opener?.label ?? null })
      page.connectedAt = t
      if (dev.control !== 'none') {
        dev.pages.forEach((p) => (p.focused = false))
        page.focused = true
      }
      dev.pages.push(page)
      pushEvent(dev, {
        at: t,
        page: page.label,
        kind: 'page_open',
        summary: `${page.label}「${page.title}」打开${opener ? `（由 ${opener.label} 打开）` : ''}，现在在前台`,
      })
    } else if (r < 0.33 && dev.pages.length > 1) {
      const closed = dev.pages.pop()
      dev.pages.at(-1).visibility = 'visible'
      if (closed.focused) dev.pages.at(-1).focused = true
      pushEvent(dev, { at: t, page: closed.label, kind: 'page_close', summary: `${closed.label}「${closed.title}」关闭` })
    } else if (r < 0.34 && dev.control === 'agent') {
      dev.control = 'observe'
      pushEvent(dev, { at: t, page: null, kind: 'control', summary: 'agent 2 分钟没有操作，回到仅查看' })
    } else if (r < 0.35 && dev.control === 'observe') {
      dev.control = 'agent'
      pushEvent(dev, { at: t, page: focusedLabel(dev), kind: 'agent_action', summary: '客服机器人 点击了「提交订单」' })
    } else if (r < 0.355 && !dev.help && dev.control === 'none') {
      dev.help = true
      pushEvent(dev, { at: t, page: focusedLabel(dev), kind: 'help', summary: '用户点击了求助' })
    } else if (r < 0.36 && dev.control === 'none' && !dev.help) {
      setOffline(dev)
    }
  }
}, 2000)

function focusedLabel(dev) {
  return (dev.pages.find((p) => p.focused) ?? dev.pages.find((p) => p.visibility === 'visible'))?.label ?? null
}

function setOffline(dev) {
  dev.online = false
  dev.pages = []
  dev.help = false
  if (dev.control !== 'none') pushEvent(dev, { at: now(), page: null, kind: 'agent_disconnect', summary: '设备离线，agent 已断开' })
  dev.control = 'none'
  dev.agent = null
  pushEvent(dev, { at: now(), page: null, kind: 'disconnect', summary: '设备离线' })
}

function setOnline(dev) {
  dev.online = true
  dev.lastSeenAt = now()
  const page = makePage(dev, ++dev._cursor)
  page.connectedAt = now()
  dev.pages = [page]
  pushEvent(dev, { at: now(), page: page.label, kind: 'page_open', summary: `${page.label}「${page.title}」打开，现在在前台` })
}

// ---------- serializers ----------

function projectOut(p) {
  const list = [...devices.values()].filter((d) => d.projectId === p.id)
  return { ...p, onlineDevices: list.filter((d) => d.online).length, totalDevices: list.length }
}

function deviceOut(d) {
  const { pages, timeline, _labelSeq, _cursor, ...rest } = d
  const cur = pages.find((p) => p.focused) ?? pages.find((p) => p.visibility === 'visible') ?? null
  return { ...rest, pages: pages.length, sdk: '0.1.0', currentPage: cur && { label: cur.label, url: cur.url, title: cur.title } }
}

function deviceDetailOut(d) {
  const { _labelSeq, _cursor, ...rest } = d
  return { ...rest, sdk: '0.1.0', pages: d.pages.map((p) => ({ ...p, selected: p.focused && d.control !== 'none' })), timeline: d.timeline.slice(-100) }
}

const sortDevices = (a, b) =>
  Number(b.help) - Number(a.help) || Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt

function snapshotFor(page) {
  return `- generic [ref=e1]:
  - banner [ref=e2]:
    - button "返回" [ref=e3]
    - heading "${page.title}" [level=1] [ref=e4]
  - main [ref=e5]:
    - region "收货地址" [ref=e6]:
      - text: 张** 138****0000
      - text: 上海市浦东新区 ********
      - button "修改" [ref=e7]
    - list "商品" [ref=e8]:
      - listitem [ref=e9]:
        - img "无线耳机 Pro" [ref=e10]
        - text: 无线耳机 Pro × 1
        - text: ¥899.00
      - listitem [ref=e11]:
        - img "耳机保护套" [ref=e12]
        - text: 耳机保护套 × 2
        - text: ¥58.00
    - group "优惠券" [ref=e13]:
      - combobox "选择优惠券" [ref=e14]:
        - option "满 500 减 50" [selected]
        - option "不使用优惠券"
    - textbox "订单备注" [ref=e15]:
    - textbox "支付密码" [ref=e16]: ••••
  - contentinfo [ref=e17]:
    - text: 合计 ¥907.00
    - button "提交订单" [ref=e18]
`.slice(0, 4000)
}

// ---------- http ----------

function send(res, status, body, headers = {}) {
  const data = body === undefined ? '' : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(data)
}
const fail = (res, status, code, message) => send(res, status, { error: { code, message } })

function readBody(req) {
  return new Promise((resolve) => {
    let s = ''
    req.on('data', (c) => (s += c))
    req.on('end', () => {
      try {
        resolve(s ? JSON.parse(s) : {})
      } catch {
        resolve(null)
      }
    })
  })
}

function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .filter(([k]) => k)
      .map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]),
  )
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function handleApi(req, res, url) {
  const path = url.pathname.slice('/v1/api'.length) || '/'
  const method = req.method
  if (method !== 'GET' && req.headers['x-rwd-csrf'] !== '1') return fail(res, 403, 'csrf', '缺少 X-RWD-CSRF 请求头')

  if (method === 'POST' && path === '/auth/login') {
    const body = await readBody(req)
    await sleep(250)
    if (!body || body.password !== PASSWORD) return fail(res, 401, 'invalid_password', '密码错误')
    const token = base62(32)
    sessions.add(token)
    return send(res, 200, { ok: true }, { 'Set-Cookie': `rwd_session=${token}; Path=/; HttpOnly; SameSite=Lax` })
  }

  const token = cookies(req).rwd_session
  const authed = token && sessions.has(token)
  if (method === 'POST' && path === '/auth/logout') {
    if (token) sessions.delete(token)
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'rwd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' })
  }
  if (!authed) return fail(res, 401, 'unauthorized', '未登录')

  await sleep(60 + Math.floor(Math.random() * 120))
  let m

  if (method === 'GET' && path === '/me') return send(res, 200, { admin: true })
  if (method === 'GET' && path === '/config') return send(res, 200, { gatewayUrl: `http://${req.headers.host}/v1`, version: VERSION })

  if (path === '/projects') {
    if (method === 'GET') return send(res, 200, { projects: [...projects.values()].map(projectOut) })
    if (method === 'POST') {
      const body = await readBody(req)
      if (!body?.name?.trim()) return fail(res, 400, 'bad_request', '项目名称不能为空')
      const p = createProject({ name: body.name.trim(), allowedOrigins: body.allowedOrigins ?? [] })
      return send(res, 200, projectOut(p))
    }
  }

  if ((m = path.match(/^\/projects\/([^/]+)(\/.*)?$/))) {
    const p = projects.get(m[1])
    if (!p) return fail(res, 404, 'not_found', '项目不存在')
    const sub = m[2] ?? ''
    if (sub === '' && method === 'PATCH') {
      const body = (await readBody(req)) ?? {}
      if (typeof body.name === 'string') p.name = body.name
      if (Array.isArray(body.allowedOrigins)) p.allowedOrigins = body.allowedOrigins
      if (typeof body.disabled === 'boolean') p.disabled = body.disabled
      return send(res, 200, projectOut(p))
    }
    if (sub === '' && method === 'DELETE') {
      projects.delete(p.id)
      for (const [id, d] of devices) if (d.projectId === p.id) devices.delete(id)
      for (const [id, k] of keys) if (k.projectId === p.id) keys.delete(id)
      return send(res, 200, { ok: true })
    }
    if (sub === '/rotate-app-key' && method === 'POST') {
      p.appKey = `rwd_pk_${base62(24)}`
      return send(res, 200, projectOut(p))
    }
    if (sub === '/integration' && method === 'GET') {
      const list = [...devices.values()].filter((d) => d.projectId === p.id)
      if (!list.length && !p.disabled) {
        if (!integrationFirstPoll.has(p.id)) integrationFirstPoll.set(p.id, now())
        if (now() - integrationFirstPoll.get(p.id) > 6000) {
          const dev = createDevice(p.id, { platform: 'ios', pages: 1, events: 2, age: 0, userId: 'u_demo' })
          dev.firstSeenAt = now()
          list.push(dev)
        }
      }
      const sorted = [...list].sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      const gatewayUrl = `http://${req.headers.host}/v1`
      return send(res, 200, {
        appKey: p.appKey,
        gatewayUrl,
        sdkUrl: `${gatewayUrl}/sdk.js`,
        firstSeenAt: list.length ? Math.min(...list.map((d) => d.firstSeenAt)) : null,
        onlineDevices: list.filter((d) => d.online).length,
        lastDevice: sorted[0] ? deviceOut(sorted[0]) : null,
      })
    }
    if (sub === '/keys' && method === 'GET') {
      return send(res, 200, { keys: [...keys.values()].filter((k) => k.projectId === p.id) })
    }
    if (sub === '/keys' && method === 'POST') {
      const body = await readBody(req)
      if (!body?.name?.trim()) return fail(res, 400, 'bad_request', '名称不能为空')
      return send(res, 200, createKey(p.id, body.name.trim()))
    }
    if (sub === '/devices' && method === 'GET') {
      const status = url.searchParams.get('status') ?? 'online'
      let list = [...devices.values()].filter((d) => d.projectId === p.id)
      if (status === 'online') list = list.filter((d) => d.online)
      else if (status === 'waiting') list = list.filter((d) => d.help)
      return send(res, 200, { devices: list.sort(sortDevices).map(deviceOut) })
    }
  }

  if ((m = path.match(/^\/keys\/([^/]+)$/)) && method === 'DELETE') {
    const k = keys.get(m[1])
    if (!k) return fail(res, 404, 'not_found', 'Key 不存在')
    k.revokedAt ??= now()
    return send(res, 200, { ok: true })
  }

  if ((m = path.match(/^\/devices\/([^/]+)(\/.*)?$/))) {
    const d = devices.get(m[1])
    if (!d) return fail(res, 404, 'not_found', '设备不存在')
    const sub = m[2] ?? ''
    if (sub === '' && method === 'GET') return send(res, 200, deviceDetailOut(d))
    if (sub === '/test' && method === 'POST') {
      if (!d.online) return fail(res, 409, 'device_offline', '设备不在线')
      const latency = 80 + Math.floor(Math.random() * 260)
      await sleep(latency)
      const page = d.pages.find((p) => p.focused) ?? d.pages.find((p) => p.visibility === 'visible') ?? d.pages[0]
      if (!page) return send(res, 200, { ok: false, error: { code: 'no_page', message: '没有可用页面' } })
      if (d.control === 'user') return send(res, 200, { ok: false, error: { code: 'takeover', message: '用户已接管' } })
      pushEvent(d, { at: now(), page: page.label, kind: 'test', summary: '控制台测试连接：快照成功' })
      return send(res, 200, {
        ok: true,
        latencyMs: latency,
        page: { label: page.label, url: page.url, title: page.title },
        snapshot: snapshotFor(page),
      })
    }
    if (sub === '/end' && method === 'POST') {
      if (d.control !== 'none') pushEvent(d, { at: now(), page: null, kind: 'agent_disconnect', summary: '管理员结束了调试，agent 已断开' })
      d.control = 'none'
      d.agent = null
      d.help = false
      d.pages.forEach((p) => (p.focused = false))
      return send(res, 200, { ok: true })
    }
  }

  return fail(res, 404, 'not_found', `未知接口 ${method} ${path}`)
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

function serveStatic(req, res, url, distDir) {
  const index = join(distDir, 'index.html')
  if (!existsSync(index)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
    return res.end('dist/ not found — run `npm run build` first.')
  }
  let file = normalize(join(distDir, decodeURIComponent(url.pathname)))
  if (!file.startsWith(distDir) || !existsSync(file) || statSync(file).isDirectory()) file = index
  const immutable = file.includes(`${join(distDir, 'assets')}`)
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  createReadStream(file).pipe(res)
}

export function startServer({ port = Number(process.env.PORT ?? 4180), distDir = join(here, '..', 'dist') } = {}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      if (url.pathname.startsWith('/v1/api/') || url.pathname === '/v1/api') return await handleApi(req, res, url)
      if (url.pathname === '/v1/healthz') return send(res, 200, { ok: true, version: VERSION })
      if (url.pathname === '/v1/sdk.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        return res.end('/* RWD SDK mock */ window.RemoteWebviewDebugger={run:function(){return Promise.resolve({deviceCode:"MOCK-0000",status:"online"})}};')
      }
      if (url.pathname.startsWith('/v1/')) return fail(res, 404, 'not_found', 'mock 不支持该地址')
      return serveStatic(req, res, url, distDir)
    } catch (err) {
      console.error(err)
      fail(res, 500, 'internal', String(err))
    }
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const server = await startServer()
  const { port } = server.address()
  console.log(`RWD mock gateway on http://localhost:${port}  (password: ${PASSWORD})`)
}
