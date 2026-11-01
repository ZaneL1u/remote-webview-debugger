// Must stay the first import: captures fetch / WebSocket before any hook.
import './native'
import {
  callMethod,
  INTERACTIVE_METHODS,
  RwdError,
  startObserving,
  toRpcError,
  type EventKind,
} from '@chobitsu/wdmcp/rwd'
import { ensureUniquePage, noteTap, read, resolveIdentity, write, type Identity } from './ids'
import { Transport, type LinkState } from './transport'
import { currentPage, watchPage } from './pageWatch'
import { Ui, type ControlState } from './ui'
import { createLock } from './lock'

// remote-webview-debugger page SDK.
//
//   <script src="https://rwd.example.com/v1/sdk.js"></script>
//   <script>RemoteWebviewDebugger.run("https://rwd.example.com/v1", "rwd_pk_…")</script>
//
// Loading the file starts collecting console / errors / network into bounded
// buffers, so an agent that joins later sees what happened before. run()
// brings the device online (device code, pill UI) and serves the agent's RPCs.

declare const __RWD_VERSION__: string
export const version: string = __RWD_VERSION__

export interface RunOptions {
  userId?: string | null
  deviceId?: string
  helpButton?: boolean
  app?: { name: string; version: string } | null
  /**
   * Secret chosen by a native host (iOS/Android) when it injects the SDK.
   * Enables nativeControl() so the app can offer its own takeover / handback /
   * end buttons. Page scripts never see it.
   */
  nativeKey?: string
}

export type Status = 'idle' | LinkState

export interface RunResult {
  deviceCode: string | null
  status: Status
}

const CODE_KEY = 'rwd:code'
const HELP_KEY = 'rwd:help'
const CONTROL_KEY = 'rwd:ctl'
const CONTROL_TTL = 2 * 60 * 1000
const RUN_WAIT_MS = 8000

interface Session {
  gatewayUrl: string
  appKey: string
  opts: RunOptions
  identity: Identity
  transport: Transport
  ui: Ui
  deviceCode: string | null
  label: string | null
  control: ControlState
  help: boolean
  waiters: ((r: RunResult) => void)[]
}

let session: Session | null = null
let pending: Promise<RunResult> | null = null

/* ---------------------------- always-on pieces ---------------------------- */

// Events wait here until a session is online (they are part of the timeline).
const recentEvents: { [key: string]: number } = {}
let eventBudget = { start: 0, count: 0 }

function emit(kind: EventKind, summary: string) {
  if (!summary) return
  const now = Date.now()
  // Same event within 2 s: once. At most 30 events per 10 s.
  const key = kind + '|' + summary
  if (recentEvents[key] && now - recentEvents[key] < 2000) return
  recentEvents[key] = now
  if (now - eventBudget.start > 10_000) eventBudget = { start: now, count: 0 }
  if (++eventBudget.count > 30) return
  for (const k in recentEvents) if (now - recentEvents[k] > 10_000) delete recentEvents[k]
  if (session) session.transport.send({ t: 'event', kind, summary, at: now }, true)
}

startObserving(emit)

let lockApi: ReturnType<typeof createLock> | null = null
let uiRef: Ui | null = null
function lock() {
  if (!lockApi) lockApi = createLock(e => !!uiRef && uiRef.isOwnControl(e))
  return lockApi
}
// Install the lock listeners now, before the page adds its own.
lock()

let pageWatcher: ReturnType<typeof watchPage> | null = null
function watch() {
  if (pageWatcher) return
  pageWatcher = watchPage({
    onChange: page => {
      if (session) session.transport.send({ t: 'page', ...page })
    },
    onNav: summary => emit('nav', summary),
    onTap: summary => {
      if (session) noteTap(session.identity.pageId)
      emit('user_tap', summary)
    },
  })
}

/* --------------------------------- helpers -------------------------------- */

function platform(): 'ios' | 'android' | 'web' {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios'
  if (/Android/.test(ua)) return 'android'
  return 'web'
}

function deviceInfo(opts: RunOptions) {
  return {
    ua: navigator.userAgent,
    platform: platform(),
    screen: {
      w: window.screen ? screen.width : window.innerWidth,
      h: window.screen ? screen.height : window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    },
    app: opts.app && opts.app.name ? { name: String(opts.app.name), version: String(opts.app.version || '') } : null,
  }
}

function endpoints(gatewayUrl: string, appKey: string) {
  const base = new URL(gatewayUrl.replace(/\/+$/, '') + '/', location.href)
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw new Error('gatewayUrl must be http(s)')
  const ws = new URL('page', base)
  ws.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
  ws.searchParams.set('key', appKey)
  return { wsUrl: ws.href, presenceUrl: new URL('presence', base).href }
}

function linkStatus(): Status {
  return session ? session.transport.state : 'idle'
}

function result(): RunResult {
  return { deviceCode: session ? session.deviceCode : null, status: linkStatus() }
}

function resolveWaiters() {
  if (!session) return
  const waiters = session.waiters
  session.waiters = []
  for (const w of waiters) w(result())
}

function storedControl(): ControlState {
  try {
    const saved = JSON.parse(read('localStorage', CONTROL_KEY) || 'null')
    if (saved && saved.s === 'agent' && Date.now() - saved.at < CONTROL_TTL) return 'agent'
  } catch (e) {
    // Ignore.
  }
  return 'none'
}

function applyControl(s: Session, state: ControlState) {
  s.control = state
  s.ui.setControl(state)
  lock().set(state === 'agent')
  write('localStorage', CONTROL_KEY, JSON.stringify({ s: state, at: Date.now() }))
}

function linkView(state: LinkState) {
  return state === 'online' ? 'online' : state === 'polling' ? 'offline' : 'connecting'
}

/* ---------------------------------- RPCs ---------------------------------- */

async function onRpc(s: Session, msg: { id: number; method: string; params?: any }) {
  let reply: object
  try {
    if (s.control === 'user' && INTERACTIVE_METHODS.indexOf(msg.method) >= 0) {
      throw new RwdError('takeover', '用户已接管控制，等待用户交还')
    }
    if (msg.method === 'rwd.click') noteTap(s.identity.pageId)
    const res = await callMethod(msg.method, msg.params, { highlight: el => s.ui.highlight(el) })
    reply = { id: msg.id, result: res === undefined ? {} : res }
  } catch (e) {
    reply = { id: msg.id, error: toRpcError(e) }
  }
  if (session === s) s.transport.send(reply)
}

function onMessage(s: Session, msg: any) {
  if (typeof msg.id === 'number' && typeof msg.method === 'string') {
    onRpc(s, msg)
    return
  }
  switch (msg.t) {
    case 'welcome':
      if (msg.deviceCode) {
        s.deviceCode = String(msg.deviceCode)
        write('localStorage', CODE_KEY, s.deviceCode)
      }
      s.label = msg.label || null
      s.ui.setLink('online', s.deviceCode || undefined)
      applyControl(s, (msg.control && msg.control.state) || 'none')
      storeHelp(s, !!msg.help)
      resolveWaiters()
      break
    case 'control':
      applyControl(s, msg.state || 'none')
      break
    case 'help':
      storeHelp(s, !!msg.on)
      break
  }
}

/* ------------------------------- public API ------------------------------- */

/**
 * Bring this page online for remote debugging. Resolves with the device code
 * once the gateway has answered (or after a few seconds with what is known).
 * Calling it again is harmless.
 */
export function run(gatewayUrl: string, appKey: string, opts: RunOptions = {}): Promise<RunResult> {
  if (pending) return pending
  if (typeof gatewayUrl !== 'string' || !gatewayUrl) return Promise.reject(new Error('RemoteWebviewDebugger.run: gatewayUrl is required'))
  if (typeof appKey !== 'string' || !appKey) return Promise.reject(new Error('RemoteWebviewDebugger.run: appKey is required'))
  let urls: { wsUrl: string; presenceUrl: string }
  try {
    urls = endpoints(gatewayUrl, appKey)
  } catch (e) {
    return Promise.reject(e)
  }

  watch()
  const identity = resolveIdentity(opts.deviceId)
  const ui = new Ui({
    helpButton: !!opts.helpButton,
    onHelp: on => setHelp(on),
    onControl: action => {
      if (session) session.transport.send({ t: 'control', action }, true)
    },
  })
  uiRef = ui

  const s: Session = {
    gatewayUrl,
    appKey,
    opts: { ...opts },
    identity,
    ui,
    deviceCode: read('localStorage', CODE_KEY),
    label: null,
    control: 'none',
    // Help is per device and survives navigation; the gateway has the last word.
    help: read('localStorage', HELP_KEY) === '1',
    waiters: [],
    transport: null as unknown as Transport,
  }
  s.transport = new Transport({
    wsUrl: urls.wsUrl,
    presenceUrl: urls.presenceUrl,
    hello: () => ({
      t: 'hello',
      v: 1,
      sdk: version,
      deviceId: s.identity.deviceId,
      pageId: s.identity.pageId,
      openerId: s.identity.openerId,
      userId: s.opts.userId == null ? null : String(s.opts.userId),
      page: currentPage(),
      device: deviceInfo(s.opts),
      help: s.help,
    }),
    presence: () => ({
      key: s.appKey,
      deviceId: s.identity.deviceId,
      pageId: s.identity.pageId,
      page: currentPage(),
      device: deviceInfo(s.opts),
      userId: s.opts.userId == null ? null : String(s.opts.userId),
      help: s.help,
    }),
    onMessage: msg => onMessage(s, msg),
    onState: state => {
      s.ui.setLink(linkView(state), s.deviceCode || undefined)
      if (state === 'polling' || state === 'stopped') {
        // No live gateway: no agent can be acting.
        if (s.control !== 'none') applyControl(s, 'none')
      }
      if (state === 'stopped') resolveWaiters()
    },
    onPresence: res => {
      if (res.deviceCode) {
        s.deviceCode = String(res.deviceCode)
        write('localStorage', CODE_KEY, s.deviceCode)
        s.ui.setLink('offline', s.deviceCode)
      }
      resolveWaiters()
    },
  })
  session = s

  ui.setLink('connecting', s.deviceCode || undefined)
  ui.setHelp(s.help)
  ui.mount()
  // The agent was in control a moment ago (we navigated): lock right away and
  // let the welcome confirm or release it.
  if (storedControl() === 'agent') {
    applyControl(s, 'agent')
    setTimeout(() => {
      if (session === s && s.control === 'agent' && !s.transport.isOnline()) applyControl(s, 'none')
    }, RUN_WAIT_MS)
  }

  pending = new Promise<RunResult>(resolve => {
    s.waiters.push(resolve)
    setTimeout(() => resolveWaiters(), RUN_WAIT_MS)
  })
  ensureUniquePage(identity).then(() => {
    if (session === s) s.transport.start()
  })
  return pending
}

function onPageHide(e: PageTransitionEvent) {
  if (!session) return
  // Close now: the gateway learns right away, and an open WebSocket would keep
  // the page out of the bfcache. Not stop(): that would also clear the stored
  // control state the next page needs to lock without a gap.
  void e
  session.transport.suspend()
}

function onPageShow(e: PageTransitionEvent) {
  if (session && e.persisted) session.transport.resume()
}

window.addEventListener('pagehide', onPageHide)
window.addEventListener('pageshow', onPageShow)

/** Current state: device code, link status, control state. */
export function getStatus() {
  const s = session
  return {
    deviceCode: s ? s.deviceCode : read('localStorage', CODE_KEY),
    status: linkStatus(),
    control: s ? s.control : ('none' as ControlState),
    help: s ? s.help : false,
    label: s ? s.label : null,
    deviceId: s ? s.identity.deviceId : null,
    pageId: s ? s.identity.pageId : null,
    version,
  }
}
export { getStatus as status }

/** Disconnect and remove the UI. Console / network collection continues (bounded). */
export function stop() {
  const s = session
  if (!s) return
  session = null
  pending = null
  uiRef = null
  s.transport.stop()
  s.ui.unmount()
  lock().set(false)
  resolveWaitersOf(s)
}

function resolveWaitersOf(s: Session) {
  const waiters = s.waiters
  s.waiters = []
  for (const w of waiters) w({ deviceCode: s.deviceCode, status: 'stopped' })
}

/** Set or change the signed-in user. The gateway learns it through a new hello. */
export function setUser(userId: string | null) {
  const s = session
  const value = userId == null || userId === '' ? null : String(userId)
  if (!s) return
  if ((s.opts.userId == null ? null : String(s.opts.userId)) === value) return
  s.opts.userId = value
  if (s.transport.state !== 'stopped') s.transport.restart()
}

function storeHelp(s: Session, on: boolean) {
  s.help = on
  s.ui.setHelp(on)
  write('localStorage', HELP_KEY, on ? '1' : null)
}

function setHelp(on: boolean) {
  const s = session
  if (!s) return
  storeHelp(s, !!on)
  // Offline: the next hello / presence call carries it.
  s.transport.send({ t: 'help', on: s.help }, false)
}

/** Ask for help (shows 求助中 and notifies the console / agents), or cancel. */
export function help(on = true) {
  setHelp(on)
}

/**
 * Take over, hand back or end from the native host's own UI. Requires the
 * nativeKey given to run(): page scripts, including an agent's
 * evaluate_script, cannot read it, so they cannot hand control to the agent.
 */
export function nativeControl(key: string, action: 'takeover' | 'handback' | 'end'): boolean {
  const s = session
  const expected = s && s.opts.nativeKey
  if (!s || !expected || typeof key !== 'string' || key.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ expected.charCodeAt(i)
  if (diff !== 0 || (action !== 'takeover' && action !== 'handback' && action !== 'end')) return false
  s.transport.send({ t: 'control', action }, true)
  return true
}
