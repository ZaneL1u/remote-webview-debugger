# RWD 页面 SDK（`sdk/`）

App WebView / H5 页面加载的一个 JS 文件，让 AI agent 通过 RWD 网关（`gateway/`）和 MCP 查看、操作页面。协议见 [`docs/protocol.md`](../docs/protocol.md)，产品与架构见 [`docs/platform.md`](../docs/platform.md) A3、A5、B7、B13。

```html
<script src="https://rwd.example.com/v1/sdk.js"></script>
<script>
  RemoteWebviewDebugger.run("https://rwd.example.com/v1", "rwd_pk_xxxxxxxx", {
    userId: "u-42",              // 可选
    deviceId: "…",               // 可选，原生注入时由原生传入
    helpButton: true,            // 可选，显示「求助」按钮
    app: { name: "商城", version: "3.2.0" },
  }).then(({ deviceCode, status }) => console.log(deviceCode, status))
</script>
```

| API | 说明 |
|---|---|
| `run(gatewayUrl, appKey, opts?)` | 上线（设备码、胶囊），返回 `Promise<{deviceCode, status}>`；重复调用无副作用。原生宿主另可传 `nativeKey`、`deviceToken`、`nativeApproval`；`lockScreen: false` 让 AI 操作时默认不锁屏（用户可在悬浮窗里改）；`eruda: true \| { dock, load, src, name }` 收进 eruda 的「Remote Debugger」tab、按需加载最新版 eruda（默认关闭，项目策略可远程打开，本地选项逐项优先） |
| `status()` | `{deviceCode, status, control, help, label, deviceId, pageId, version, deviceToken, level, config, pending}`，`status` 为 `idle / connecting / online / polling / stopped / rejected / quota` |
| `stop()` | 断开并移除界面（console / 网络采集继续，有上限） |
| `setUser(userId)` | 更新用户；会用新的 `hello` 重连一次 |
| `help(on)` | 发起 / 取消求助 |
| `nativeControl(nativeKey, action)` | 原生的接管 / 交还 / 结束 |
| `nativeDecide(nativeKey, requestId, value)` | `nativeApproval` 时回答 `status().pending`：接入审批传级别或 `null`，敏感操作确认传 `'allow'` 或 `null` |

二期（协议 §7–§9）在页面内的行为：

- 权限级别：按 `welcome.level` / `control.level` 拦截 RPC（`forbidden`「需要 … 权限」）；有 agent 但网关没给级别时按 `interact`，没有 agent 时不额外限制。
- 设备令牌存 localStorage `rwd:dtoken`，resume 存 sessionStorage `rwd:resume`（绑定 pageId）。关闭码 4401：令牌在此期间变了（同设备另一个标签页刚拿到）就立即重试一次，否则 `rejected`，约 10 分钟后再试；4409：换新 pageId 重连；4429：`quota`，约 5 分钟后再试。
- 地址栏 `rwd_invite` 在 `run()` 时移出（`history.replaceState`），随 hello 发送直到收到 welcome。
- `welcome.config`：`helpButton`（与 `run()` 的选项取或）、`maskSelectors`、`maskPatterns`（快照、console、网络 URL、存储值、时间线摘要）、`confirmSelectors`；上一次的配置记在 localStorage `rwd:cfg`，welcome 之前先用。
- 接入审批和敏感操作确认（`[data-rwd-confirm]`、`confirmSelectors`，含表单内回车提交）的对话框在 Shadow DOM 里，只认可信点击，按钮出现 0.4 秒后才可点；同源多个标签页之间用 BroadcastChannel 同步已处理的审批。

加载即开始采集 console、未捕获错误和网络（XHR、fetch、WebSocket、sendBeacon、EventSource），各最多 500 条，满了先丢普通日志 / 成功请求；响应体缓存总计不超过 5MB、单条 64KB。所以要在 `<head>` 里尽早同步加载。

## 结构

- `src/index.ts`：对外 API、会话、RPC 分发、控制状态。
- `src/transport.ts`：页面 WS（原生 WebSocket 构造器）、心跳超时、指数退避重连、连续 3 次失败后每 60 秒 `POST /v1/presence`。
- `src/ids.ts`：deviceId / pageId / openerId。
- `src/pageWatch.ts`：`page` 消息（url、标题、可见性）和时间线事件（页面内跳转、用户点击摘要）。
- `src/ui.ts`、`src/lock.ts`：Shadow DOM 里的胶囊、求助按钮、遮罩、光圈、操作高亮、确认对话框；agent 操作时拦截用户的可信输入。
- `src/approval.ts`：接入审批、敏感操作确认（页面对话框或原生宿主 `nativeDecide`）。
- agent 引擎在 chobitsu fork 里：`packages/chobitsu/src/wdmcp/rwd/`（快照、`rwd.query`、可操作性检查、合成输入、键盘、console / 网络缓冲、截图、`rwd.storage`、级别与确认规则 `policy.ts`），快照用的 Playwright 源码在 `packages/chobitsu/src/wdmcp/vendor/playwright/`。构建时从源码打包进 `dist/sdk.js`。

## 构建与测试

```sh
cd sdk
npm ci
npm run build        # dist/sdk.js（IIFE，全局 RemoteWebviewDebugger，ES2017）
npm run typecheck
npm test             # Playwright：WebKit（iPhone 15）+ Chromium（Pixel 7）
npm run gateway      # 本地 mock 网关：http://localhost:8787/demo/platform/?key=rwd_pk_demo
```

测试用 `test/mock-gateway.mjs`（实现协议的页面侧：welcome、控制状态、RPC、presence，二期的令牌、关闭码、级别、远程配置、接入审批，并提供 `/v1/sdk.js` 和演示站；它不检查级别，以便测到页面自己的拦截），用例在 `test/e2e/`。共存测试会从 jsdelivr 加载 eruda 3.4.3 和 PageSpy 2.4.0，需要能访问外网。
