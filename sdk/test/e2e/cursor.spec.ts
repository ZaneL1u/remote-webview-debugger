import { test, expect, openDemo, rpc, snapshot, refOf } from './fixtures'

test('agent cursor glides to the target, labels the action and taps; glow only while operating', async ({ page, gw }) => {
  const s = await openDemo(page, gw, 'detail.html?id=1&key=rwd_pk_test0000000000000000000', '')
  const pageId = s.pageId!
  const cursor = page.locator('#__rwd .cursor')

  gw.setControl(s.deviceId!, 'observe')
  await expect(page.locator('#__rwd .pill')).toContainText('AI 正在查看')
  await expect(page.locator('#__rwd .glow')).toBeHidden()
  await expect(cursor).not.toHaveClass(/\bon\b/)

  gw.setControl(s.deviceId!, 'agent')
  await expect(page.locator('#__rwd .glow')).toBeVisible()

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

  // The user takes over: pointer and breathing glow go away.
  gw.setControl(s.deviceId!, 'user')
  await expect(cursor).not.toHaveClass(/\bon\b/)
  await expect(page.locator('#__rwd .glow')).toBeVisible() // static amber, no breathing
  expect(await page.locator('#__rwd .glow').evaluate(el => getComputedStyle(el).animationName)).toBe('none')
})
