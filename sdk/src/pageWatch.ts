import { closestComposed, describeForAgent, isDebugUi, isMasked, MASK, scrub, tagOf } from '@chobitsu/wdmcp/rwd'

// Page state for the gateway: url / title / visibility changes (`page`
// messages) and timeline events: in-page navigations and the user's taps.

export interface PageState {
  url: string
  title: string
  visibility: 'visible' | 'hidden'
}

export function currentPage(): PageState {
  return {
    url: location.href,
    title: document.title,
    visibility: document.visibilityState === 'hidden' ? 'hidden' : 'visible',
  }
}

export function shortLocation(url: string) {
  try {
    const u = new URL(url)
    // No query string: it may carry tokens.
    return u.pathname + u.hash
  } catch (e) {
    return url.split('?')[0]
  }
}

export interface PageWatchOptions {
  onChange(page: PageState): void
  onNav(summary: string): void
  onTap(summary: string, target: Element): void
}

const ROLE_LABELS: { [role: string]: string } = {
  button: '按钮',
  link: '链接',
  textbox: '输入框',
  searchbox: '搜索框',
  checkbox: '复选框',
  radio: '单选框',
  switch: '开关',
  combobox: '下拉框',
  listbox: '列表',
  option: '选项',
  tab: '标签页',
  menuitem: '菜单项',
  img: '图片',
  heading: '标题',
  cell: '单元格',
  row: '行',
  listitem: '列表项',
}

const TAP_TARGETS =
  'a, button, input, select, textarea, label, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=radio], [role=switch], [role=option], [onclick]'

/** "点击了按钮「提交订单」": role and accessible name, never a field's value. */
export function tapSummary(target: Element): string {
  const el = closestComposed(target, TAP_TARGETS) || target
  const { role, name } = describeForAgent(el)
  let text = name
  if (!text && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
    text = isMasked(el) ? MASK : scrub((el.textContent || '').replace(/\s+/g, ' ').trim())
  }
  if (text.length > 30) text = text.slice(0, 30) + '…'
  const label = ROLE_LABELS[role] || '元素'
  return text ? `点击了${label}「${text}」` : `点击了${label} ${tagOf(el)}`
}

export function watchPage(opts: PageWatchOptions) {
  let last = currentPage()
  let timer: ReturnType<typeof setTimeout> | undefined

  const check = () => {
    timer = undefined
    const page = currentPage()
    if (page.url === last.url && page.title === last.title && page.visibility === last.visibility) return
    const prev = last
    last = page
    if (page.url !== prev.url) {
      opts.onNav(`页面内跳转：${shortLocation(prev.url)} → ${shortLocation(page.url)}`)
    }
    opts.onChange(page)
  }
  const schedule = () => {
    if (!timer) timer = setTimeout(check, 50)
  }

  for (const name of ['pushState', 'replaceState'] as const) {
    const orig = history[name]
    if (typeof orig !== 'function') continue
    history[name] = function (this: History) {
      const result = orig.apply(this, arguments as any)
      schedule()
      return result
    }
  }
  window.addEventListener('popstate', schedule)
  window.addEventListener('hashchange', schedule)
  document.addEventListener('visibilitychange', check)

  // <title> changes. The SDK runs in <head>, so <head> exists.
  try {
    new MutationObserver(schedule).observe(document.head || document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  } catch (e) {
    // No MutationObserver: url changes still re-read the title.
  }

  // The user's taps, for the timeline. Untrusted clicks are the agent's own.
  window.addEventListener(
    'click',
    e => {
      if (!e.isTrusted) return
      const target = (e.composedPath ? e.composedPath()[0] : e.target) as Element
      if (!target || target.nodeType !== 1 || isDebugUi(target)) return
      try {
        opts.onTap(tapSummary(target), target)
      } catch (err) {
        // Timeline only.
      }
    },
    true
  )

  return { check }
}
