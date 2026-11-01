import { test, expect, openDemo, rpc, snapshot, refOf } from './fixtures'

test('agent cursor: on screen while operating, glides quickly to each target and taps', async ({ page, gw }) => {
  const s = await openDemo(page, gw, 'detail.html?id=1&key=rwd_pk_test0000000000000000000', '')
  const pageId = s.pageId!
  const cursor = page.locator('#__rwd .cursor')

  gw.setControl(s.deviceId!, 'observe')
  await expect(page.locator('#__rwd .bar')).toContainText('AI 查看中')
  await expect(page.locator('#__rwd .glow')).toBeHidden()
  await expect(cursor).not.toHaveClass(/\bon\b/)

  gw.setControl(s.deviceId!, 'agent')
  await expect(page.locator('#__rwd .glow')).toBeVisible()
  await expect(cursor).toHaveClass(/\bon\b/)

  const snap = await snapshot(gw, pageId)
  const box = (await page.locator('#plus').boundingBox())!
  const started = Date.now()
  await rpc(gw, pageId, 'rwd.click', { ref: refOf(snap, 'button', '增加数量') })
  const took = Date.now() - started
  expect(took).toBeGreaterThanOrEqual(80)
  expect(took).toBeLessThan(1500)
  await expect(page.locator('#qty')).toHaveValue('2')
  const at = await cursor.evaluate(el => new DOMMatrix(getComputedStyle(el).transform))
  expect(Math.abs(at.e - (box.x + box.width / 2))).toBeLessThan(3)
  expect(Math.abs(at.f - (box.y + box.height / 2))).toBeLessThan(3)
  await expect(page.locator('#__rwd .ripple')).not.toHaveCount(0)
  // No text on the pointer; it stays between actions.
  await expect(page.locator('#__rwd .cursor .tag')).toHaveCount(0)
  await page.waitForTimeout(1200)
  await expect(cursor).toHaveClass(/\bon\b/)

  gw.setControl(s.deviceId!, 'user')
  await expect(cursor).not.toHaveClass(/\bon\b/)
  await expect(page.locator('#__rwd .bar')).toContainText('你在操作')
  expect(await page.locator('#__rwd .glow').evaluate(el => getComputedStyle(el).animationName)).toBe('none')
})

test('task card at the top while an agent is attached; bottom bar centered', async ({ page, gw }) => {
  const s = await openDemo(page, gw)
  const card = page.locator('#__rwd .task')
  gw.setControl(s.deviceId!, 'agent')
  await expect(card).toBeHidden()
  gw.setTask(s.deviceId!, {
    title: '周数据与反馈排查',
    steps: ['找到周切换的功能', '切换到上一周', '读取完整周进度信息', '查找吐槽与建议'],
    current: 1,
    agent: 'Claude',
  })
  await expect(card).toBeVisible()
  await expect(card.locator('.title')).toHaveText('周数据与反馈排查')
  await expect(card.locator('.count')).toHaveText('2/4')
  await expect(card.locator('li.done')).toHaveText('找到周切换的功能')
  await expect(card.locator('li.now')).toHaveText('切换到上一周')
  await expect(card.locator('li:not(.done):not(.now)')).toHaveCount(2)

  // The bottom bar sits centered at the bottom.
  const bar = (await page.locator('#__rwd .bar').boundingBox())!
  const vp = page.viewportSize()!
  expect(Math.abs(bar.x + bar.width / 2 - vp.width / 2)).toBeLessThan(2)
  expect(vp.height - (bar.y + bar.height)).toBeLessThan(60)

  // A tap folds the card to the title and current step.
  await card.tap()
  await expect(card).toHaveClass(/\bmin\b/)
  await expect(card.locator('ol')).toBeHidden()

  // The agent leaving clears it.
  gw.setControl(s.deviceId!, 'none')
  await expect(card).toBeHidden()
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
