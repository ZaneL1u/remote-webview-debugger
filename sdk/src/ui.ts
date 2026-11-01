import { read, write } from './ids'

// The SDK's on-page UI, all inside one shadow root whose host is
// `.__chobitsu-hide__` + aria-hidden and sits outside <body>: invisible to the
// agent's snapshot, DOM screenshots and hit testing.
//
//   pill      device code / state / buttons, translucent, draggable, snaps to
//             the edges; hidden while idle when docked into eruda
//   overlay   full-screen, transparent, swallows input in `agent` state
//   glow      breathing blue edge glow, only while the agent operates
//   cursor    the agent's pointer: glides to each target, presses, ripples
//   hl        brief outline around the element an agent action targets
//   dialog    approval / confirmation (attach request, sensitive action);
//             only trusted taps count, buttons arm after a short delay
//   panel     the 「远程调试」 tab inside eruda (its own shadow root)

export type ControlState = 'none' | 'observe' | 'agent' | 'user'
export type LinkView = 'connecting' | 'online' | 'offline'
export type CursorKind = 'click' | 'hover' | 'focus' | 'select' | 'scroll' | 'drag' | 'drop'

export const BRAND = 'Remote Debugger'

export interface UiOptions {
  helpButton: boolean
  onHelp(on: boolean): void
  onControl(action: 'takeover' | 'handback' | 'end'): void
}

export interface DialogSpec {
  title: string
  text: string
  hint?: string
  choices?: { value: string; label: string }[]
  /** Preselected choice. */
  choice?: string
  okText: string
  cancelText: string
  expiresAt: number
  /** ok: allowed (with the chosen value), or denied. */
  onDecide(ok: boolean, choice?: string): void
}

export interface DialogHandle {
  close(): void
}

const POS_KEY = 'rwd:pill'
const EDGE = 8
// A tap that started before the dialog appeared must not answer it.
const ARM_MS = 400
// After an action the label shows what was done, then the agent's name again.
const CURSOR_LABEL_MS = 2200
const CURSOR_KEY = 'rwd:cursor'
const FONT = `-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif`

const VERBS: { [kind in CursorKind]: string } = {
  click: '点击',
  hover: '指向',
  focus: '输入',
  select: '选择',
  scroll: '滚动',
  drag: '拖动',
  drop: '放到',
}

// The agent's pointer: a rounded navigation arrow in the brand gradient (the
// multiplayer-cursor look, not a mouse pointer), tip at (0, 0).
const ARROW = `<svg class="arrow" viewBox="0 0 26 26" aria-hidden="true">
<defs><linearGradient id="rwd-g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#9b8bff"/><stop offset=".5" stop-color="#5d5cf5"/><stop offset="1" stop-color="#2e6cff"/>
</linearGradient></defs>
<path d="M3.2 1.6 L23.4 9.4 Q24.8 10 23.4 10.7 L14.6 14.6 L10.7 23.4 Q10 24.8 9.4 23.4 L1.6 3.2 Q1.1 1.1 3.2 1.6 Z"
 fill="url(#rwd-g)" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/>
</svg>`

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.pill, .btn { font: 500 12px/16px ${FONT}; }
.pill {
  position: fixed; z-index: 3; top: 0; left: 0;
  display: flex; align-items: center; gap: 6px;
  max-width: calc(100vw - ${EDGE * 2}px); padding: 6px 8px 6px 10px; border-radius: 999px;
  background: rgba(22, 24, 32, .52); color: #fff; white-space: nowrap;
  border: 1px solid rgba(255, 255, 255, .14);
  box-shadow: 0 4px 16px rgba(0, 0, 0, .18);
  pointer-events: auto; touch-action: none; cursor: grab;
  user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
  -webkit-backdrop-filter: blur(14px) saturate(1.4); backdrop-filter: blur(14px) saturate(1.4);
  transition: opacity .2s ease;
}
.pill.none { opacity: .72; }
.pill.none:active, .pill.none:hover { opacity: 1; }
.pill.docked { display: none; }
.pill.snap { transition: left .2s ease, top .2s ease, opacity .2s ease; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #8e8e93; }
.online .dot { background: #34c759; }
.observe .dot { background: #6d8bff; }
.agent .dot { background: #4c8dff; box-shadow: 0 0 8px 2px rgba(76, 141, 255, .8); animation: rwd-breathe 1.8s ease-in-out infinite; }
.user .dot { background: #ff9f0a; }
.label { overflow: hidden; text-overflow: ellipsis; }
.brand { font-weight: 600; letter-spacing: .2px; }
.code { font-variant-numeric: tabular-nums; letter-spacing: .5px; opacity: .85; }
.btn {
  flex: none; margin: 0; padding: 4px 10px; border: 0; border-radius: 999px;
  background: #fff; color: #1d1d1f; cursor: pointer; pointer-events: auto;
  -webkit-tap-highlight-color: transparent;
}
.btn.secondary { background: rgba(255, 255, 255, .2); color: #fff; }
.btn.help { background: #ff9f0a; color: #fff; }
.btn.help.on { background: rgba(255, 159, 10, .25); color: #ffd28a; }
.overlay {
  position: fixed; z-index: 1; top: 0; right: 0; bottom: 0; left: 0;
  display: none; background: transparent; pointer-events: auto; touch-action: none;
}
.glow {
  position: fixed; z-index: 2; pointer-events: none; display: none; border-radius: 22px;
  top: 0; right: 0; bottom: 0; left: 0;
}
.agent .overlay { display: block; }
/* Only while the agent operates: a wide breathing halo, so the user sees at a
   glance that the AI is driving and their input is paused. */
.agent .glow {
  display: block;
  box-shadow:
    inset 0 0 0 4px rgba(86, 150, 255, .95),
    inset 0 0 28px 10px rgba(64, 140, 255, .65),
    inset 0 0 90px 36px rgba(93, 92, 245, .32);
  animation: rwd-glow 2.4s ease-in-out infinite;
}
.user .glow {
  display: block;
  box-shadow: inset 0 0 0 3px rgba(255, 159, 10, .9), inset 0 0 18px 4px rgba(255, 159, 10, .32);
}
.cursor {
  position: fixed; z-index: 3; top: 0; left: 0; width: 0; height: 0;
  pointer-events: none; opacity: 0; will-change: transform;
}
.cursor.on { opacity: 1; }
.cursor .arrow {
  position: absolute; left: -2px; top: -2px; width: 26px; height: 26px; overflow: visible;
  filter: drop-shadow(0 3px 6px rgba(40, 50, 160, .4)) drop-shadow(0 0 10px rgba(93, 92, 245, .35));
  transform-origin: 2px 2px; transition: transform .14s ease;
}
.cursor.press .arrow { transform: scale(.78); }
.cursor .tag {
  position: absolute; left: 20px; top: 22px; max-width: 220px; padding: 4px 10px; border-radius: 4px 12px 12px 12px;
  background: linear-gradient(135deg, rgba(143, 124, 255, .96), rgba(46, 108, 255, .96)); color: #fff;
  font: 600 12px/16px ${FONT}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  box-shadow: 0 6px 16px rgba(46, 108, 255, .35); transition: max-width .2s ease;
}
.cursor.flip-x .tag { left: auto; right: 4px; border-radius: 12px 4px 12px 12px; }
.cursor.flip-y .tag { top: auto; bottom: 6px; }
.ripple {
  position: fixed; z-index: 3; width: 46px; height: 46px; margin: -23px 0 0 -23px; border-radius: 50%;
  border: 2px solid rgba(86, 150, 255, .95); background: rgba(76, 141, 255, .18); pointer-events: none;
  animation: rwd-ripple .6s cubic-bezier(.2, .7, .3, 1) forwards;
}
.ripple.late { animation-delay: .14s; opacity: 0; }
.hl {
  position: fixed; z-index: 2; pointer-events: none; border-radius: 6px;
  outline: 2px solid rgba(76, 141, 255, .9); outline-offset: 2px; background: rgba(76, 141, 255, .1);
  transition: opacity .25s ease;
}
.scrim {
  position: fixed; z-index: 4; top: 0; right: 0; bottom: 0; left: 0;
  display: flex; align-items: center; justify-content: center; padding: 16px;
  background: rgba(0, 0, 0, .38); pointer-events: auto; touch-action: none;
}
.dlg {
  width: 100%; max-width: 320px; padding: 18px 16px 14px; border-radius: 14px;
  background: #fff; color: #1d1d1f; box-shadow: 0 10px 40px rgba(0, 0, 0, .3);
  font: 14px/20px ${FONT};
  user-select: none; -webkit-user-select: none;
}
.dlg h3 { margin: 0 0 6px; font-size: 16px; line-height: 22px; font-weight: 600; }
.dlg p { margin: 0; word-break: break-word; }
.dlg .hint, .dlg .count { margin-top: 4px; color: #6e6e73; font-size: 12px; line-height: 16px; }
.choices { display: flex; flex-direction: column; gap: 6px; margin-top: 12px; }
.dlg button {
  margin: 0; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent;
}
.choice { padding: 8px 10px; border: 1px solid #d2d2d7; border-radius: 10px; background: #fff; text-align: left; }
.choice.on { border-color: #4c8dff; background: rgba(76, 141, 255, .1); }
.acts { display: flex; gap: 8px; margin-top: 14px; }
.acts button { flex: 1; padding: 10px; border: 0; border-radius: 10px; font-weight: 600; }
.acts .deny { background: #f2f2f7; }
.acts .allow { background: #4c8dff; color: #fff; }
.dlg button[disabled] { opacity: .5; }
@keyframes rwd-breathe { 0%, 100% { opacity: .4; } 50% { opacity: 1; } }
@keyframes rwd-glow { 0%, 100% { opacity: .38; } 50% { opacity: 1; } }
@keyframes rwd-ripple { from { transform: scale(.2); opacity: 1; } to { transform: scale(1.7); opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .agent .glow, .agent .dot { animation: none; opacity: .9; }
  .pill.snap, .hl { transition: none; }
}
`

// The eruda tab. Colors follow eruda's light / dark theme through currentColor.
const PANEL_CSS = `
:host { all: initial; display: block; color: inherit; }
* { box-sizing: border-box; }
.panel { padding: 14px; font: 13px/18px ${FONT}; color: inherit; }
.head { display: flex; align-items: center; gap: 8px; }
.logo { width: 22px; height: 22px; border-radius: 6px; flex: none;
  background: linear-gradient(135deg, #8f7cff, #5d5cf5 55%, #2e6cff); }
.name { font-weight: 600; font-size: 14px; }
.status { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-size: 12px; opacity: .8; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #8e8e93; }
.online .dot { background: #34c759; }
.observe .dot { background: #6d8bff; }
.agent .dot { background: #4c8dff; box-shadow: 0 0 8px 2px rgba(76, 141, 255, .8); }
.user .dot { background: #ff9f0a; }
.card { margin-top: 12px; padding: 12px; border-radius: 10px;
  border: 1px solid rgba(127, 127, 127, .25); background: rgba(127, 127, 127, .08); }
.k { font-size: 12px; opacity: .65; }
.code { display: flex; align-items: center; gap: 10px; margin-top: 4px; }
.code b { font: 600 22px/28px ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 1px; }
.state { margin-top: 10px; font-size: 13px; }
.hint { margin-top: 8px; font-size: 12px; opacity: .65; }
.acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
button { margin: 0; padding: 7px 14px; border: 0; border-radius: 8px; font: 600 13px/18px ${FONT};
  cursor: pointer; -webkit-tap-highlight-color: transparent; }
.primary { background: #5d5cf5; color: #fff; }
.ghost { background: rgba(127, 127, 127, .16); color: inherit; }
.warn { background: #ff9f0a; color: #fff; }
.small { padding: 4px 10px; font-size: 12px; }
`

const STATE_TEXT: { [state in ControlState]: string } = {
  none: '空闲：没有 AI 接入',
  observe: 'AI 正在查看这个页面',
  agent: 'AI 正在操作，你的输入已暂停',
  user: '你已接管，AI 已暂停',
}

const LINK_TEXT: { [link in LinkView]: string } = {
  connecting: '连接中',
  online: '在线',
  offline: '离线',
}

export class Ui {
  readonly host: HTMLElement
  private root: ShadowRoot | HTMLElement
  private frame: HTMLElement
  private pill: HTMLElement
  private cursor: HTMLElement
  private cursorTag: HTMLElement
  private cursorAt: { x: number; y: number } | null = null
  private cursorLabel: ReturnType<typeof setTimeout> | undefined
  private agent = 'AI'
  private panel: HTMLElement | null = null
  private control: ControlState = 'none'
  private link: LinkView = 'connecting'
  private code = ''
  private help = false
  private dragged = false
  private dialogs: HTMLElement[] = []

  constructor(private opts: UiOptions) {
    const host = document.createElement('div')
    host.id = '__rwd'
    host.className = '__chobitsu-hide__'
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText =
      'all:initial;position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483647;pointer-events:none;'
    this.host = host
    this.root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host

    const style = document.createElement('style')
    style.textContent = CSS
    this.frame = document.createElement('div')
    this.frame.innerHTML =
      '<div class="overlay"></div><div class="glow"></div><div class="pill" role="status"></div>' +
      `<div class="cursor">${ARROW}<div class="tag"></div></div>`
    this.pill = this.frame.querySelector('.pill') as HTMLElement
    this.cursor = this.frame.querySelector('.cursor') as HTMLElement
    this.cursorTag = this.frame.querySelector('.tag') as HTMLElement
    this.root.appendChild(style)
    this.root.appendChild(this.frame)

    this.root.addEventListener('click', e => this.onClick(e))
    this.bindDrag()
    window.addEventListener('resize', () => this.place())
    this.render()
  }

  mount() {
    // Outside <body>: the snapshot walks <body> only. Available before <body>
    // exists, so the lock shows without a gap on navigation.
    if (!this.host.isConnected) document.documentElement.appendChild(this.host)
    this.place()
  }

  unmount() {
    this.host.remove()
  }

  /** Whether an event belongs to our pill, a dialog or the eruda tab (they must keep working). */
  isOwnControl(e: Event) {
    const path = e.composedPath ? e.composedPath() : []
    if (path.indexOf(this.pill) >= 0) return true
    if (this.panel && path.indexOf(this.panel) >= 0) return true
    for (const d of this.dialogs) if (path.indexOf(d) >= 0) return true
    return false
  }

  setHelpButton(on: boolean) {
    if (this.opts.helpButton === on) return
    this.opts.helpButton = on
    this.render()
  }

  /**
   * Render the 「远程调试」 tab into `container` (eruda's tool element). While
   * docked, the floating pill only shows when an agent is attached: the user
   * must always be able to take over or end.
   */
  dock(container: HTMLElement) {
    const host = document.createElement('div')
    host.className = '__chobitsu-hide__'
    const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host
    const style = document.createElement('style')
    style.textContent = PANEL_CSS
    const panel = document.createElement('div')
    panel.className = 'panel'
    root.appendChild(style)
    root.appendChild(panel)
    root.addEventListener('click', e => this.onClick(e))
    container.appendChild(host)
    this.panel = panel
    this.render()
  }

  undock() {
    if (this.panel) {
      const host = (this.panel.getRootNode() as ShadowRoot).host || this.panel
      if (host.parentNode) host.parentNode.removeChild(host)
    }
    this.panel = null
    this.render()
  }

  /** A modal question; the caller enforces the deadline and closes it. */
  dialog(spec: DialogSpec): DialogHandle {
    const scrim = document.createElement('div')
    scrim.className = 'scrim'
    const box = document.createElement('div')
    box.className = 'dlg'
    box.setAttribute('role', 'dialog')
    scrim.appendChild(box)
    const el = (tag: string, cls: string, text: string, parent: HTMLElement = box) => {
      const node = document.createElement(tag)
      if (cls) node.className = cls
      node.textContent = text
      parent.appendChild(node)
      return node
    }
    el('h3', '', spec.title)
    el('p', '', spec.text)
    if (spec.hint) el('p', 'hint', spec.hint)
    let choice = spec.choice
    const choiceButtons: HTMLElement[] = []
    if (spec.choices && spec.choices.length) {
      const list = el('div', 'choices', '')
      for (const c of spec.choices) {
        const b = el('button', 'choice', c.label, list) as HTMLButtonElement
        b.type = 'button'
        b.setAttribute('data-choice', c.value)
        choiceButtons.push(b)
      }
    }
    const count = el('p', 'count', '')
    const acts = el('div', 'acts', '')
    const deny = el('button', 'deny', spec.cancelText, acts) as HTMLButtonElement
    const allow = el('button', 'allow', spec.okText, acts) as HTMLButtonElement
    const buttons = [deny, allow].concat(choiceButtons as HTMLButtonElement[])
    for (const b of buttons) {
      b.type = 'button'
      b.disabled = true
    }
    const paint = () => {
      for (const b of choiceButtons) b.className = b.getAttribute('data-choice') === choice ? 'choice on' : 'choice'
      const left = Math.max(0, Math.ceil((spec.expiresAt - Date.now()) / 1000))
      count.textContent = `${left} 秒后自动拒绝`
    }
    paint()
    const ticker = setInterval(paint, 1000)
    const arm = setTimeout(() => {
      for (const b of buttons) b.disabled = false
    }, ARM_MS)

    let open = true
    const close = () => {
      if (!open) return
      open = false
      clearInterval(ticker)
      clearTimeout(arm)
      scrim.remove()
      const i = this.dialogs.indexOf(scrim)
      if (i >= 0) this.dialogs.splice(i, 1)
    }
    scrim.addEventListener('click', e => {
      e.stopPropagation()
      // Only real taps: the agent's synthesized clicks (and page scripts'
      // element.click()) are untrusted.
      if (!e.isTrusted || !open) return
      const target = e.target as Element
      const b = target && target.closest ? (target.closest('button') as HTMLButtonElement | null) : null
      if (!b || b.disabled) return
      if (b.hasAttribute('data-choice')) {
        choice = b.getAttribute('data-choice') || undefined
        paint()
        return
      }
      close()
      spec.onDecide(b === allow, choice)
    })
    this.dialogs.push(scrim)
    this.frame.appendChild(scrim)
    return { close }
  }

  setLink(link: LinkView, code?: string) {
    this.link = link
    if (code) this.code = code
    this.render()
  }

  setControl(state: ControlState, agent?: string) {
    if (agent) this.agent = agent
    this.control = state
    // The pointer stays on screen for as long as the agent operates.
    if (state === 'agent') this.showCursor()
    else this.hideCursor()
    this.render()
  }

  setHelp(on: boolean) {
    this.help = on
    this.render()
  }

  highlight(el: Element) {
    const r = el.getBoundingClientRect()
    if (!r.width && !r.height) return
    const box = document.createElement('div')
    box.className = 'hl'
    box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;`
    this.frame.appendChild(box)
    setTimeout(() => (box.style.opacity = '0'), 600)
    setTimeout(() => box.remove(), 900)
  }

  /**
   * Glide the agent's pointer to (x, y), then press (taps) or just rest
   * there. Resolves once it has arrived, so the real input follows the
   * pointer the user sees.
   */
  pointer(x: number, y: number, kind: CursorKind, name: string): Promise<void> {
    const c = this.cursor
    const vw = window.innerWidth
    const vh = window.innerHeight
    const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    let from = this.cursorAt
    if (!from || !c.classList.contains('on')) {
      // Enter from just below the target (or from where it last rested).
      from = from || { x: Math.min(vw - 24, x + 36), y: Math.min(vh - 12, y + 64) }
      this.placeCursor(from.x, from.y)
    }
    const distance = Math.sqrt((x - from.x) * (x - from.x) + (y - from.y) * (y - from.y))
    const ms = reduced ? 0 : Math.round(Math.min(460, Math.max(160, 120 + distance * 0.7)))

    const short = name.length > 14 ? `${name.slice(0, 14)}…` : name
    this.cursorTag.textContent = short ? `${VERBS[kind]}「${short}」` : VERBS[kind]
    if (this.cursorLabel) clearTimeout(this.cursorLabel)
    this.cursorLabel = setTimeout(() => (this.cursorTag.textContent = this.agent), CURSOR_LABEL_MS)
    this.flipCursor(x, y)
    c.style.transition = `transform ${ms}ms cubic-bezier(.22, .8, .24, 1), opacity .2s ease`
    c.style.transform = `translate3d(${x}px, ${y}px, 0)`
    c.classList.add('on')
    this.saveCursor(x, y)

    return new Promise(resolve => {
      setTimeout(() => {
        if (kind === 'click' || kind === 'focus' || kind === 'select' || kind === 'drop') this.tap(x, y)
        resolve()
      }, ms)
    })
  }

  private tap(x: number, y: number) {
    const c = this.cursor
    c.classList.add('press')
    setTimeout(() => c.classList.remove('press'), 140)
    for (const cls of ['ripple', 'ripple late']) {
      const r = document.createElement('div')
      r.className = cls
      r.style.left = `${x}px`
      r.style.top = `${y}px`
      this.frame.appendChild(r)
      setTimeout(() => r.remove(), 900)
    }
  }

  /** Show the resting pointer: where it last was (also on the previous page), else mid-screen. */
  private showCursor() {
    if (this.cursor.classList.contains('on')) return
    let at = this.cursorAt
    if (!at) {
      try {
        const saved = JSON.parse(read('sessionStorage', CURSOR_KEY) || 'null')
        if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') at = saved
      } catch (e) {
        // Ignore.
      }
    }
    const vw = window.innerWidth
    const vh = window.innerHeight
    at = at
      ? { x: Math.min(vw - 12, Math.max(12, at.x)), y: Math.min(vh - 12, Math.max(12, at.y)) }
      : { x: vw * 0.5, y: vh * 0.55 }
    this.placeCursor(at.x, at.y)
    this.cursorTag.textContent = this.agent
    this.cursor.classList.add('on')
    this.saveCursor(at.x, at.y)
  }

  private placeCursor(x: number, y: number) {
    const c = this.cursor
    c.style.transition = 'none'
    c.style.transform = `translate3d(${x}px, ${y}px, 0)`
    this.flipCursor(x, y)
    void c.offsetWidth
  }

  private flipCursor(x: number, y: number) {
    this.cursor.classList.toggle('flip-x', x > window.innerWidth - 170)
    this.cursor.classList.toggle('flip-y', y > window.innerHeight - 70)
  }

  private saveCursor(x: number, y: number) {
    this.cursorAt = { x, y }
    write('sessionStorage', CURSOR_KEY, JSON.stringify({ x: Math.round(x), y: Math.round(y) }))
  }

  private hideCursor() {
    if (this.cursorLabel) clearTimeout(this.cursorLabel)
    this.cursorLabel = undefined
    this.cursor.classList.remove('on')
  }

  private render() {
    this.frame.className = `${this.control} ${this.link}`
    const pill = this.pill
    pill.className = `pill ${this.control} ${this.link}${this.panel && this.control === 'none' ? ' docked' : ''}`
    while (pill.firstChild) pill.removeChild(pill.firstChild)

    const add = (tag: string, cls: string, text: string, action?: string, parent: HTMLElement = pill) => {
      const el = document.createElement(tag)
      el.className = cls
      el.textContent = text
      if (action) {
        el.setAttribute('data-action', action)
        ;(el as HTMLButtonElement).type = 'button'
      }
      parent.appendChild(el)
      return el
    }

    add('span', 'dot', '')
    switch (this.control) {
      case 'observe':
        add('span', 'label', 'AI 正在查看')
        break
      case 'agent':
        add('span', 'label', 'AI 操作中')
        add('button', 'btn', '接管', 'takeover')
        add('button', 'btn secondary', '结束', 'end')
        break
      case 'user':
        add('span', 'label', '你已接管')
        add('button', 'btn', '交还 AI', 'handback')
        add('button', 'btn secondary', '结束', 'end')
        break
      default:
        add('span', 'label brand', BRAND)
        add('span', 'code', this.code || (this.link === 'online' ? '' : '连接中…'))
        if (this.opts.helpButton) {
          add('button', this.help ? 'btn help on' : 'btn help', this.help ? '求助中…' : '求助', 'help')
        }
    }
    pill.setAttribute('aria-label', pill.textContent || '')
    this.renderPanel(add)
    this.place()
  }

  private renderPanel(add: (tag: string, cls: string, text: string, action?: string, parent?: HTMLElement) => HTMLElement) {
    const panel = this.panel
    if (!panel) return
    panel.className = `panel ${this.control} ${this.link}`
    while (panel.firstChild) panel.removeChild(panel.firstChild)
    const head = add('div', 'head', '', undefined, panel)
    add('span', 'logo', '', undefined, head)
    add('span', 'name', BRAND, undefined, head)
    const status = add('span', 'status', '', undefined, head)
    add('span', 'dot', '', undefined, status)
    add('span', '', LINK_TEXT[this.link], undefined, status)

    const card = add('div', 'card', '', undefined, panel)
    add('div', 'k', '设备码', undefined, card)
    const code = add('div', 'code', '', undefined, card)
    add('b', '', this.code || '—', undefined, code)
    if (this.code) add('button', 'ghost small', '复制', 'copy', code)
    add('div', 'state', STATE_TEXT[this.control], undefined, card)
    add('div', 'hint', '把设备码发给开发同学：AI 接入前会先征得你的同意，接入后你随时可以接管或结束。', undefined, card)

    const acts = add('div', 'acts', '', undefined, panel)
    if (this.control === 'agent') {
      add('button', 'primary', '接管', 'takeover', acts)
      add('button', 'ghost', '结束', 'end', acts)
    } else if (this.control === 'user') {
      add('button', 'primary', '交还 AI', 'handback', acts)
      add('button', 'ghost', '结束', 'end', acts)
    } else if (this.control === 'observe') {
      add('button', 'ghost', '结束', 'end', acts)
    }
    if (this.opts.helpButton && this.control === 'none') {
      add('button', this.help ? 'ghost' : 'warn', this.help ? '取消求助' : '求助', 'help', acts)
    }
  }

  private onClick(e: Event) {
    // Only real taps: the agent cannot press our buttons.
    if (!e.isTrusted || this.dragged) return
    const target = e.target as Element
    const button = target && target.closest ? target.closest('[data-action]') : null
    if (!button) return
    e.preventDefault()
    e.stopPropagation()
    const action = button.getAttribute('data-action')
    if (action === 'help') {
      this.opts.onHelp(!this.help)
    } else if (action === 'copy') {
      copyText(this.code)
      button.textContent = '已复制'
      setTimeout(() => (button.textContent = '复制'), 1500)
    } else if (action === 'takeover' || action === 'handback' || action === 'end') {
      this.opts.onControl(action)
    }
  }

  private savedPosition(): { side: 'left' | 'right'; top: number } {
    try {
      const saved = JSON.parse(read('localStorage', POS_KEY) || 'null')
      if (saved && (saved.side === 'left' || saved.side === 'right') && typeof saved.top === 'number') {
        return saved
      }
    } catch (e) {
      // Ignore.
    }
    return { side: 'right', top: 0.62 }
  }

  /** Put the pill at its saved edge and height, kept inside the viewport. */
  private place() {
    if (!this.host.isConnected) return
    const { side, top } = this.savedPosition()
    const w = this.pill.offsetWidth
    const h = this.pill.offsetHeight
    const maxTop = Math.max(EDGE, window.innerHeight - h - EDGE)
    const y = Math.min(maxTop, Math.max(EDGE, top * window.innerHeight))
    const x = side === 'left' ? EDGE : Math.max(EDGE, window.innerWidth - w - EDGE)
    this.pill.style.left = `${x}px`
    this.pill.style.top = `${y}px`
  }

  private bindDrag() {
    const pill = this.pill
    let start: { x: number; y: number; left: number; top: number; id: number } | null = null
    let moving = false

    pill.addEventListener('pointerdown', e => {
      if (!e.isTrusted || (e.target as Element).closest('[data-action]')) return
      const r = pill.getBoundingClientRect()
      start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, id: e.pointerId }
      moving = false
      this.dragged = false
      pill.classList.remove('snap')
      try {
        pill.setPointerCapture(e.pointerId)
      } catch (err) {
        // Old webview.
      }
    })
    pill.addEventListener('pointermove', e => {
      if (!start || e.pointerId !== start.id) return
      const dx = e.clientX - start.x
      const dy = e.clientY - start.y
      if (!moving && Math.abs(dx) + Math.abs(dy) < 6) return
      moving = true
      pill.style.left = `${start.left + dx}px`
      pill.style.top = `${start.top + dy}px`
    })
    const end = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return
      start = null
      if (!moving) return
      moving = false
      this.dragged = true
      // Swallow the click that ends the drag.
      setTimeout(() => (this.dragged = false), 0)
      const r = pill.getBoundingClientRect()
      const side = r.left + r.width / 2 < window.innerWidth / 2 ? 'left' : 'right'
      write('localStorage', POS_KEY, JSON.stringify({ side, top: r.top / window.innerHeight }))
      pill.classList.add('snap')
      this.place()
    }
    pill.addEventListener('pointerup', end)
    pill.addEventListener('pointercancel', end)
  }
}

function copyText(text: string) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => copyFallback(text))
      return
    }
  } catch (e) {
    // Fall through.
  }
  copyFallback(text)
}

// WebViews without the async clipboard API.
function copyFallback(text: string) {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:-1000px;opacity:0;'
  document.body.appendChild(area)
  area.select()
  try {
    document.execCommand('copy')
  } catch (e) {
    // Nothing more to try.
  }
  area.remove()
}

/**
 * Register the 「远程调试」 tool in eruda once eruda is initialized (it may
 * load after us). Gives up after a minute.
 */
export function dockIntoEruda(ui: Ui) {
  let tries = 0
  const timer = setInterval(() => {
    const eruda = (window as any).eruda
    if (++tries > 120) clearInterval(timer)
    if (!eruda || typeof eruda.add !== 'function' || !eruda._isInit) return
    clearInterval(timer)
    try {
      if (typeof eruda.get === 'function' && eruda.get('远程调试')) return
      eruda.add({
        name: '远程调试',
        init($el: any) {
          this._$el = $el
          const el = $el && typeof $el.get === 'function' ? $el.get(0) : $el && $el[0]
          if (el) ui.dock(el)
        },
        show() {
          if (this._$el) this._$el.show()
          return this
        },
        hide() {
          if (this._$el) this._$el.hide()
          return this
        },
        destroy() {
          ui.undock()
        },
      })
    } catch (e) {
      // eruda without tool support: keep the floating pill.
    }
  }, 500)
}
