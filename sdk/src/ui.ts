import { read, write } from './ids'

// The SDK's on-page UI, all inside one shadow root whose host is
// `.__chobitsu-hide__` + aria-hidden and sits outside <body>: invisible to the
// agent's snapshot, DOM screenshots and hit testing.
//
//   pill      device code / state / buttons, draggable, snaps to the edges
//   overlay   full-screen, transparent, swallows input in `agent` state
//   glow      edge glow: breathing blue (agent), static amber (user)
//   hl        brief outline around the element an agent action targets
//   dialog    approval / confirmation (attach request, sensitive action);
//             only trusted taps count, buttons arm after a short delay

export type ControlState = 'none' | 'observe' | 'agent' | 'user'
export type LinkView = 'connecting' | 'online' | 'offline'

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

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.pill, .btn { font: 500 12px/16px -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif; }
.pill {
  position: fixed; z-index: 3; top: 0; left: 0;
  display: flex; align-items: center; gap: 6px;
  max-width: calc(100vw - ${EDGE * 2}px); padding: 6px 8px 6px 10px; border-radius: 999px;
  background: rgba(24, 26, 31, .86); color: #fff; white-space: nowrap;
  box-shadow: 0 2px 12px rgba(0, 0, 0, .28);
  pointer-events: auto; touch-action: none; cursor: grab;
  user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
  -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
}
.pill.snap { transition: left .2s ease, top .2s ease; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #8e8e93; }
.online .dot { background: #34c759; }
.observe .dot { background: #4c8dff; }
.agent .dot { background: #4c8dff; animation: rwd-breathe 2s ease-in-out infinite; }
.user .dot { background: #ff9f0a; }
.label { overflow: hidden; text-overflow: ellipsis; }
.code { font-variant-numeric: tabular-nums; letter-spacing: .5px; opacity: .85; }
.btn {
  flex: none; margin: 0; padding: 4px 10px; border: 0; border-radius: 999px;
  background: #fff; color: #1d1d1f; cursor: pointer; pointer-events: auto;
  -webkit-tap-highlight-color: transparent;
}
.btn.secondary { background: rgba(255, 255, 255, .18); color: #fff; }
.btn.help { background: #ff9f0a; color: #fff; }
.btn.help.on { background: rgba(255, 159, 10, .25); color: #ffd28a; }
.overlay {
  position: fixed; z-index: 1; top: 0; right: 0; bottom: 0; left: 0;
  display: none; background: transparent; pointer-events: auto; touch-action: none;
}
.glow {
  position: fixed; z-index: 2; pointer-events: none; display: none; border-radius: 12px;
  top: env(safe-area-inset-top, 0px); right: env(safe-area-inset-right, 0px);
  bottom: env(safe-area-inset-bottom, 0px); left: env(safe-area-inset-left, 0px);
}
.agent .overlay { display: block; }
.agent .glow {
  display: block;
  box-shadow: inset 0 0 0 3px rgba(64, 140, 255, .95), inset 0 0 22px 6px rgba(64, 140, 255, .55);
  animation: rwd-breathe 2s ease-in-out infinite;
}
.user .glow {
  display: block;
  box-shadow: inset 0 0 0 3px rgba(255, 159, 10, .95), inset 0 0 16px 4px rgba(255, 159, 10, .4);
}
.hl {
  position: fixed; z-index: 2; pointer-events: none; border-radius: 4px;
  outline: 2px solid #4c8dff; outline-offset: 1px; background: rgba(76, 141, 255, .14);
  transition: opacity .2s ease;
}
.scrim {
  position: fixed; z-index: 4; top: 0; right: 0; bottom: 0; left: 0;
  display: flex; align-items: center; justify-content: center; padding: 16px;
  background: rgba(0, 0, 0, .38); pointer-events: auto; touch-action: none;
}
.dlg {
  width: 100%; max-width: 320px; padding: 18px 16px 14px; border-radius: 14px;
  background: #fff; color: #1d1d1f; box-shadow: 0 10px 40px rgba(0, 0, 0, .3);
  font: 14px/20px -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", "Microsoft YaHei", sans-serif;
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
@keyframes rwd-breathe { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .agent .glow, .agent .dot { animation: none; opacity: .9; }
  .pill.snap, .hl { transition: none; }
}
`

export class Ui {
  readonly host: HTMLElement
  private root: ShadowRoot | HTMLElement
  private frame: HTMLElement
  private pill: HTMLElement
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
    this.frame.innerHTML = '<div class="overlay"></div><div class="glow"></div><div class="pill" role="status"></div>'
    this.pill = this.frame.querySelector('.pill') as HTMLElement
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

  /** Whether an event belongs to our pill or a dialog (they must keep working). */
  isOwnControl(e: Event) {
    const path = e.composedPath ? e.composedPath() : []
    if (path.indexOf(this.pill) >= 0) return true
    for (const d of this.dialogs) if (path.indexOf(d) >= 0) return true
    return false
  }

  setHelpButton(on: boolean) {
    if (this.opts.helpButton === on) return
    this.opts.helpButton = on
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

  setControl(state: ControlState) {
    this.control = state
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
    setTimeout(() => box.remove(), 850)
  }

  private render() {
    this.frame.className = `${this.control} ${this.link}`
    const pill = this.pill
    pill.className = `pill ${this.control} ${this.link}`
    while (pill.firstChild) pill.removeChild(pill.firstChild)

    const add = (tag: string, cls: string, text: string, action?: string) => {
      const el = document.createElement(tag)
      el.className = cls
      el.textContent = text
      if (action) {
        el.setAttribute('data-action', action)
        ;(el as HTMLButtonElement).type = 'button'
      }
      pill.appendChild(el)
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
        add('span', 'label', '远程调试')
        add('span', 'code', this.code || (this.link === 'online' ? '' : '连接中…'))
        if (this.opts.helpButton) {
          add('button', this.help ? 'btn help on' : 'btn help', this.help ? '求助中…' : '求助', 'help')
        }
    }
    pill.setAttribute('aria-label', pill.textContent || '')
    this.place()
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
