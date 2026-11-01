#!/usr/bin/env node
// Drives the built console against the mock API with Playwright, screenshots every page at
// desktop and mobile widths (plus a few in dark mode) and fails on unexpected console errors.
//
//   npm run build && npm run test:e2e
//
// Screenshots land in mock/screenshots/.

import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

import { startServer } from './server.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = join(here, 'screenshots')
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const server = await startServer({ port: 0 })
const base = `http://localhost:${server.address().port}`
const browser = await chromium.launch()

const problems = []
const shots = []

const viewports = [
  { name: 'desktop', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { name: 'mobile', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
]

// 401s on /me (before login) and on a deliberately wrong password are expected.
function isExpected(msg) {
  const url = msg.location()?.url ?? ''
  return /status of 401/.test(msg.text()) && (/\/v1\/api\/me$/.test(url) || /\/v1\/api\/auth\/login$/.test(url))
}

async function newPage(vp, colorScheme = 'light') {
  const ctx = await browser.newContext({ ...vp, colorScheme, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
  const page = await ctx.newPage()
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !isExpected(msg)) problems.push(`[${vp.name}/${colorScheme}] console: ${msg.text()} @ ${msg.location()?.url}`)
  })
  page.on('pageerror', (err) => problems.push(`[${vp.name}/${colorScheme}] pageerror: ${err.message}`))
  return { ctx, page }
}

async function shot(page, name, { fullPage = true } = {}) {
  // let toasts / transitions settle
  await page.waitForTimeout(350)
  const file = join(outDir, `${name}.png`)
  await page.screenshot({ path: file, fullPage })
  shots.push(file)
}

async function login(page) {
  await page.goto(`${base}/`)
  await page.waitForURL(/\/login/)
  await page.getByLabel('密码').fill('admin')
  await page.getByRole('button', { name: '登录' }).click()
  await page.waitForURL(`${base}/`)
  await page.getByRole('heading', { name: '项目' }).waitFor()
}

async function run(vp) {
  const n = vp.name
  const { ctx, page } = await newPage(vp)

  // 1. login (wrong password first)
  await page.goto(`${base}/projects/whatever`)
  await page.waitForURL(/\/login\?redirect=/)
  await page.getByLabel('密码').waitFor()
  await shot(page, `${n}-01-login`)
  await page.getByLabel('密码').fill('wrong')
  await page.getByRole('button', { name: '登录' }).click()
  await page.getByText('密码不正确').waitFor()
  await shot(page, `${n}-02-login-error`)
  await page.goto(`${base}/`)
  await login(page)

  // 2. project list
  await page.getByText('商城 App').waitFor()
  await shot(page, `${n}-03-projects`)

  // 3. create project dialog
  await page.getByRole('button', { name: '新建项目' }).first().click()
  await page.getByLabel('项目名称').fill(`测试项目 ${n}`)
  await page.getByLabel(/允许的域名/).fill('https://m.test.example.com')
  await shot(page, `${n}-04-create-project`, { fullPage: false })
  await page.getByRole('button', { name: '创建' }).click()
  await page.waitForURL(/\/projects\/prj_[^/?]+\?tab=integration/)
  const newProjectUrl = page.url().split('?')[0]

  // 4. empty device list for the brand-new project, before any integration polling
  await page.goto(`${newProjectUrl}?tab=devices`)
  await page.getByText('还没有设备上线过').or(page.getByText('暂无在线设备')).filter({ visible: true }).first().waitFor()
  await shot(page, `${n}-05-devices-empty`)

  // 5. integration: waiting -> online -> test
  await page.goto(`${newProjectUrl}?tab=integration`)
  await page.getByText('等待第一台设备上线').waitFor()
  await shot(page, `${n}-06-integration-waiting`)
  await page.getByText('设备在线', { exact: true }).waitFor({ timeout: 15_000 })
  await page.getByText('当前页面').filter({ visible: true }).first().waitFor()
  await page.waitForTimeout(500)
  await shot(page, `${n}-07-integration-online`)
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.getByText('连接正常').waitFor()
  await shot(page, `${n}-08-integration-tested`)

  // iOS / Android snippet tabs
  await page.getByRole('tab', { name: 'iOS（Swift）' }).click()
  await page.getByText('WKUserScript(source').waitFor()
  await shot(page, `${n}-09-integration-ios`)
  await page.getByRole('tab', { name: 'Android（Kotlin）' }).click()
  await page.getByText('addDocumentStartJavaScript(webView').waitFor()

  // copy to clipboard toast
  await page.getByRole('button', { name: '复制' }).first().click()
  await page.getByText('已复制到剪贴板').filter({ visible: true }).first().waitFor()

  // rotate app key confirm
  await page.getByRole('button', { name: '轮换 Key' }).click()
  await page.getByText('轮换接入 Key？').waitFor()
  await shot(page, `${n}-10-rotate-confirm`, { fullPage: false })
  await page.getByRole('button', { name: '确认轮换' }).click()
  await page.getByText('接入 Key 已轮换').filter({ visible: true }).first().waitFor()

  // edit allowed origins
  await page.getByRole('button', { name: '编辑' }).click()
  await page.getByLabel('允许的域名').fill('https://m.test.example.com\nnot a url')
  await page.getByRole('button', { name: '保存' }).click()
  await page.getByText(/格式不正确/).waitFor()
  await page.getByLabel('允许的域名').fill('https://m.test.example.com\nhttps://*.test.example.com')
  await page.getByRole('button', { name: '保存' }).click()
  await page.getByText('允许的域名已保存').filter({ visible: true }).first().waitFor()

  // 6. demo project devices
  await page.goto(`${base}/`)
  await page.getByText('商城 App').click()
  await page.getByRole('tab', { name: '设备' }).waitFor()
  await page.getByText('求助中').filter({ visible: true }).first().waitFor()
  await shot(page, `${n}-11-devices`)
  await page.getByRole('radio', { name: '全部' }).or(page.getByRole('button', { name: '全部' })).first().click()
  await page.waitForTimeout(600)
  await shot(page, `${n}-12-devices-all`)

  // 7. API keys
  await page.getByRole('tab', { name: 'API Key' }).click()
  await page.getByText('客服机器人').filter({ visible: true }).first().waitFor()
  await shot(page, `${n}-13-keys`)
  await page.getByRole('button', { name: '创建 Key' }).first().click()
  await page.getByLabel('名称').fill('排障 agent')
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await page.getByText('这是唯一一次显示完整 Key').waitFor()
  await shot(page, `${n}-14-key-created`, { fullPage: false })
  // pressing Escape must not close the dialog while the plaintext key is shown
  await page.keyboard.press('Escape')
  await page.getByText('这是唯一一次显示完整 Key').waitFor()
  await page.getByRole('button', { name: '我已保存，关闭' }).click()
  await page.getByText('这是唯一一次显示完整 Key').waitFor({ state: 'detached' })
  // revoke
  const revoke = page.getByRole('button', { name: '吊销' }).first()
  await revoke.click()
  await page.getByText(/MCP 会话会立即失效/).waitFor()
  await shot(page, `${n}-15-revoke-confirm`, { fullPage: false })
  await page.getByRole('alertdialog').getByRole('button', { name: '吊销' }).click()
  await page.getByText(/已吊销「/).filter({ visible: true }).first().waitFor()

  // 8. settings
  await page.getByRole('tab', { name: '设置' }).click()
  await page.getByText('删除项目').filter({ visible: true }).first().waitFor()
  await shot(page, `${n}-16-settings`)

  // 9. device detail (the device asking for help)
  await page.getByRole('tab', { name: '设备' }).click()
  await page.getByText('求助中').filter({ visible: true }).first().waitFor()
  if (n === 'desktop') {
    await page.locator('tr', { hasText: '求助中' }).first().click()
  } else {
    await page.locator('li a', { hasText: '求助中' }).first().click()
  }
  await page.waitForURL(/\/devices\//)
  await page.getByText('时间线').waitFor()
  await shot(page, `${n}-17-device-detail`)
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.getByText('连接正常').waitFor()
  await shot(page, `${n}-18-device-test`, { fullPage: false })
  await page.keyboard.press('Escape')

  // device under agent control -> end debugging
  await page.goBack()
  await page.getByText('AI 操作中').or(page.getByText('AI 查看中')).filter({ visible: true }).first().waitFor()
  if (n === 'desktop') {
    await page.locator('tr', { hasText: /AI 操作中|AI 查看中/ }).first().click()
  } else {
    await page.locator('li a', { hasText: /AI 操作中|AI 查看中/ }).first().click()
  }
  await page.waitForURL(/\/devices\//)
  await page.getByText('接入方').waitFor()
  await shot(page, `${n}-19-device-agent`)
  await page.getByRole('button', { name: '结束调试' }).click()
  await page.getByText('会立即断开当前接入的 agent').waitFor()
  await page.getByRole('alertdialog').getByRole('button', { name: '结束调试' }).click()
  await page.getByText('已结束调试').filter({ visible: true }).first().waitFor()

  // 10. unknown route
  await page.goto(`${base}/nope`)
  await page.getByText('页面不存在').waitFor()
  await shot(page, `${n}-20-not-found`, { fullPage: false })

  // 11. logout -> back to login, protected page redirects
  await page.goto(`${base}/`)
  await page.getByRole('button', { name: '退出登录' }).click()
  await page.waitForURL(/\/login/)

  await ctx.close()
}

async function runDark(vp) {
  const { ctx, page } = await newPage(vp, 'dark')
  await login(page)
  await shot(page, `${vp.name}-dark-projects`)
  await page.getByText('商城 App').click()
  await page.getByText('求助中').filter({ visible: true }).first().waitFor()
  await shot(page, `${vp.name}-dark-devices`)
  await page.getByRole('tab', { name: '接入' }).click()
  await page.getByText('设备在线').or(page.getByText('设备已离线')).filter({ visible: true }).first().waitFor()
  await shot(page, `${vp.name}-dark-integration`)
  await page.getByRole('tab', { name: '设备' }).click()
  await page.getByText('求助中').filter({ visible: true }).first().waitFor()
  await (vp.name === 'desktop' ? page.locator('tr', { hasText: '求助中' }) : page.locator('li a', { hasText: '求助中' })).first().click()
  await page.getByText('时间线').waitFor()
  await shot(page, `${vp.name}-dark-device-detail`)
  await ctx.close()
}

let failed = false
try {
  for (const vp of viewports) {
    await run(vp)
    await runDark(vp)
  }
} catch (err) {
  failed = true
  console.error('E2E step failed:', err)
} finally {
  await browser.close()
  server.close()
  // the simulation interval keeps the process alive otherwise
}

console.log(`\n${shots.length} screenshots in ${outDir}`)
if (problems.length) {
  console.error(`\n${problems.length} unexpected console error(s):`)
  for (const p of problems) console.error('  ' + p)
}
process.exit(failed || problems.length ? 1 : 0)
