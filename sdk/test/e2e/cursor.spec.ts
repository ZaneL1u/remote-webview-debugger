import { test, expect, openDemo, rpc, snapshot, refOf } from './fixtures'

test('agent cursor: shown while operating, glides to each target, labels the action and taps', async ({ page, gw }) => {
  const s = await openDemo(page, gw, 'detail.html?id=1&key=rwd_pk_test0000000000000000000', '')
  const pageId = s.pageId!
  const cursor = page.locator('#__rwd .cursor')

  gw.setControl(s.deviceId!, 'observe')
  await expect(page.locator('#__rwd .pill')).toContainText('AI 正在查看')
  await expect(page.locator('#__rwd .glow')).toBeHidden()
  await expect(cursor).not.toHaveClass(/\bon\b/)

  gw.setControl(s.deviceId!, 'agent')
  await expect(page.locator('#__rwd .glow')).toBeVisible()
  // On screen as soon as the agent operates, labelled with its name.
  await expect(cursor).toHaveClass(/\bon\b/)
  await expect(page.locator('#__rwd .cursor .tag')).toHaveText('测试 Agent')

  const snap = await snapshot(gw, pageId)
  const plus = page.locator('#plus')
  const box = (await plus.boundingBox())!
  const started = Date.now()
  await rpc(gw, pageId, 'rwd.click', { ref: refOf(snap, 'button', '增加数量') })
  // The click waited for the pointer to arrive (a visible glide, kept short).
  expect(Date.now() - started).toBeGreaterThanOrEqual(150)
  await expect(page.locator('#qty')).toHaveValue('2')

  await expect(cursor).toHaveClass(/\bon\b/)
  await expect(page.locator('#__rwd .cursor .tag')).toHaveText('点击「增加数量」')
  const at = await cursor.evaluate(el => new DOMMatrix(getComputedStyle(el).transform))
  expect(Math.abs(at.e - (box.x + box.width / 2))).toBeLessThan(3)
  expect(Math.abs(at.f - (box.y + box.height / 2))).toBeLessThan(3)
  await expect(page.locator('#__rwd .ripple')).not.toHaveCount(0)

  // Filling a field moves the pointer there with an 输入 label.
  await rpc(gw, pageId, 'rwd.fill', { ref: refOf(snap, 'spinbutton', '数量'), value: '5' })
  await expect(page.locator('#__rwd .cursor .tag')).toHaveText('输入「数量」')
  // Between actions it stays where it is and shows the agent again.
  await expect(page.locator('#__rwd .cursor .tag')).toHaveText('测试 Agent', { timeout: 4000 })
  await expect(cursor).toHaveClass(/\bon\b/)

  // The user takes over: pointer and breathing glow go away.
  gw.setControl(s.deviceId!, 'user')
  await expect(cursor).not.toHaveClass(/\bon\b/)
  await expect(page.locator('#__rwd .glow')).toBeVisible() // static amber, no breathing
  expect(await page.locator('#__rwd .glow').evaluate(el => getComputedStyle(el).animationName)).toBe('none')
})

test('a click reaches the listener on a child of the ref element', async ({ page, gw }) => {
  const s = await openDemo(page, gw)
  // The ref names the wrapper; the listener sits on the inner link (as with
  // Vue components that pass @click to their root's child).
  await page.evaluate(() => {
    const wrap = document.createElement('div')
    wrap.style.cssText = 'padding:24px;text-align:center'
    wrap.setAttribute('role', 'group')
    wrap.setAttribute('aria-label', '反馈入口')
    const a = document.createElement('a')
    a.textContent = '吐槽及建议'
    a.addEventListener('click', () => (document.title = 'clicked'))
    wrap.appendChild(a)
    document.body.prepend(wrap)
  })
  const snap = await snapshot(gw, s.pageId!)
  await rpc(gw, s.pageId!, 'rwd.click', { ref: refOf(snap, 'group', '反馈入口') })
  await expect(page).toHaveTitle('clicked')
})
