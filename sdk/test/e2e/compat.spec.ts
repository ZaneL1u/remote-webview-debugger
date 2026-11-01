import { test, expect, rpc, snapshot, refOf, waitOnline } from './fixtures'

test('coexists with eruda 3.4.3 and PageSpy 2.4.0 loaded first', async ({ page, gw, errors }) => {
  await page.goto('/test/compat.html')
  await expect.poll(() => page.evaluate(() => !!(window as any).eruda && !!(window as any).$pageSpy)).toBe(true)
  const s = await waitOnline(page, gw)
  const pageId = s.pageId!
  await expect(page.locator('#eruda')).toHaveCount(1)
  await expect(page.locator('#__pageSpy')).toHaveCount(1)

  // The snapshot shows the page only.
  const snap = await snapshot(gw, pageId)
  expect(snap).toContain('heading "共存测试"')
  expect(snap).not.toMatch(/eruda|PageSpy|pageSpy|远程调试|Remote Debugger/i)

  // The agent's clicks go through the tools' floating buttons.
  for (const [name, text] of [['按钮 A', '点了 A'], ['按钮 B', '点了 B']]) {
    await rpc(gw, pageId, 'rwd.click', { ref: refOf(snap, 'button', name) })
    await expect(page.locator('#out')).toHaveText(text)
  }

  // Console and fetch are hooked by all three tools; each sees it once.
  await page.evaluate(async () => {
    console.log('hello from page')
    await fetch('/v1/healthz')
  })
  const logs = await rpc(gw, pageId, 'rwd.console', {})
  expect(logs.messages.filter((m: any) => m.text === 'hello from page')).toHaveLength(1)
  const net = await rpc(gw, pageId, 'rwd.network', {})
  expect(net.requests.filter((r: any) => r.url.endsWith('/v1/healthz'))).toHaveLength(1)
  // Our own WebSocket and presence traffic never shows up.
  expect(net.requests.some((r: any) => r.url.includes('/v1/page'))).toBe(false)

  // Docked into eruda: a 「远程调试」 tab, and no floating pill while idle.
  await expect.poll(() => page.evaluate(() => !!(window as any).eruda.get('远程调试'))).toBe(true)
  await expect(page.locator('#__rwd .pill')).toBeHidden()
  await page.evaluate(() => (window as any).eruda.show('远程调试'))
  const tab = page.locator('#eruda .panel')
  await expect(tab).toContainText('Remote Debugger')
  await expect(tab).toContainText(s.deviceCode!)
  // An attached agent brings up the bottom bar (the user must be able to end it).
  gw.setControl(s.deviceId!, 'observe')
  await expect(page.locator('#__rwd .bar')).toContainText('AI 查看中')
  await expect(tab).toContainText('AI 正在查看这个页面')
  gw.setControl(s.deviceId!, 'none')
  await expect(page.locator('#__rwd .pill')).toBeHidden()

  const shot = await rpc(gw, pageId, 'rwd.screenshot', {})
  expect(shot.source).toBe('dom')
  expect(errors).toEqual([])
})
