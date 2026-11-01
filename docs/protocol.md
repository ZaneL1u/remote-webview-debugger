# RWD 协议 v1（一期）

本文是网关（`gateway/`，Go）、页面 SDK（`sdk/`）、控制台（`console/`）之间的契约。三方都以本文为准，改协议先改本文。

所有地址都挂在网关地址 `GATEWAY = https://<host>/v1` 之下。

| 路径 | 说明 |
|---|---|
| `GET  /v1/sdk.js` | SDK（IIFE，全局 `RemoteWebviewDebugger`） |
| `GET  /v1/healthz` | `{"ok":true,"version":"…"}` |
| `WS   /v1/page?key=<appKey>` | 页面连接 |
| `POST /v1/presence` | 页面轮询兜底（WS 连不上时每 60 秒一次） |
| `*    /v1/api/…` | 控制台 REST |
| `*    /v1/mcp` | 托管 MCP（Streamable HTTP，`Authorization: Bearer rwd_sk_…`） |
| `GET  /`（其他路径） | 控制台 SPA |

## 1. 标识

| 名称 | 格式 | 来源 |
|---|---|---|
| AppKey（接入 Key） | `rwd_pk_` + 24 位 base62 | 控制台创建项目时生成，公开 |
| API Key | `rwd_sk_live_` + 32 位 base62 | 控制台创建，只展示一次，服务端存 HMAC-SHA256 |
| deviceId | UUID v4 | SDK 生成并存 localStorage（键 `rwd:device`）；原生注入时由原生传入 |
| 设备码 deviceCode | `XXXX-XXXX`，字符集 `23456789ABCDEFGHJKMNPQRSTUVWXYZ` | 网关在第一次见到 deviceId 时分配，永久不变 |
| pageId | 12 位 base62 | SDK 生成并存 sessionStorage（键 `rwd:page`），同一标签页刷新和跳转保持不变 |
| 页面标签 label | `p1`、`p2`… | 网关按设备分配，页面重连时保持 |
| ref | `e12` 等 | 快照里元素的引用，只在该页面最近一次快照后有效 |

## 2. 页面 WS `/v1/page?key=<appKey>`

- 文本帧，每帧一个 JSON 对象。
- 网关校验 `key` 对应的项目存在且未停用；项目配置了 `allowedOrigins` 时校验 `Origin`。失败直接拒绝握手（401 / 403）。
- 连接后页面必须在 5 秒内发 `hello`，否则网关关闭连接。
- 网关每 25 秒发一次 `{"t":"hb"}`；页面 60 秒收不到任何消息就重连（指数退避 1s→30s + 随机抖动）。

### 2.1 页面 → 网关

```jsonc
{"t":"hello","v":1,"sdk":"0.1.0",
 "deviceId":"…","pageId":"…","openerId":"<pageId|null>",
 "userId":"<string|null>",
 "page":{"url":"…","title":"…","visibility":"visible|hidden"},
 "device":{"ua":"…","platform":"ios|android|web","screen":{"w":393,"h":852,"dpr":3},
           "app":{"name":"…","version":"…"}|null},
 "help":false}

{"t":"page","url":"…","title":"…","visibility":"visible|hidden"}   // 有变化时发
{"t":"event","kind":"nav|error|net_fail|user_tap|console_error","summary":"…","at":1730000000000}
{"t":"help","on":true}                                              // 用户点求助 / 取消
{"t":"control","action":"takeover|handback|end"}                    // 用户点接管 / 交还 / 结束
{"id":17,"result":{…}}                                              // RPC 成功
{"id":17,"error":{"code":"not_found","message":"…"}}                // RPC 失败
```

`event.summary` 是给 agent 看的一句话，不含敏感值。例如 `TypeError: Cannot read properties of undefined (reading 'orderId')`、`POST /api/order → 405`、`点击了按钮「提交订单」`。

### 2.2 网关 → 页面

```jsonc
{"t":"welcome","deviceCode":"K7Q2-9M4X","label":"p1",
 "control":{"state":"none","agent":null},"help":false}
{"t":"control","state":"none|observe|agent|user","agent":{"name":"客服机器人"}|null}
{"t":"help","on":false}                     // 求助状态被网关清除（agent 已接入）
{"t":"hb"}
{"t":"reconnect","afterMs":1000}
{"id":17,"method":"rwd.snapshot","params":{}}
```

控制状态 `control.state`：

| 状态 | 含义 | 页面 UI |
|---|---|---|
| `none` | 没有 agent 接入 | 胶囊收起，只显示设备码（`helpButton` 打开时显示求助浮标） |
| `observe` | agent 已接入，只在查看 | 胶囊「AI 正在查看」 |
| `agent` | agent 正在操作 | 全屏透明遮罩拦截用户输入 + 边缘蓝色呼吸光圈；按钮「接管」「结束」 |
| `user` | 用户接管 | 无遮罩，静止橙色光圈；按钮「交还 AI」「结束」 |

状态迁移由网关决定：agent 接入 → `observe`；agent 调用交互类 RPC（click、fill、type、press、select、hover、scroll、drag、navigate、back、reload）前，若为 `observe` 则先切到 `agent`；若为 `user`，网关直接返回错误 `takeover`，不下发给页面；agent 2 分钟没有交互 → `observe`；页面 `takeover` → `user`；`handback` → `agent`；`end` → `none` 并断开 agent；agent 断开 → `none`。网关把状态广播给该设备的所有页面。

### 2.3 RPC 方法（网关 → 页面）

所有方法都作用于收到消息的那个页面，默认超时 15 秒。错误码：`not_found`（ref 失效或元素不存在）、`not_interactable`（不可见、被禁用、被遮挡、一直不稳定）、`timeout`、`takeover`、`bad_request`、`internal`。

| 方法 | params | result |
|---|---|---|
| `rwd.ping` | `{}` | `{"at":<ms>}` |
| `rwd.snapshot` | `{}` | `{"url","title","snapshot":"<Playwright AI 模式 YAML，元素带 [ref=eN]>"}` |
| `rwd.click` | `{"ref","button"?:"left","clickCount"?:1}` | `{}` |
| `rwd.fill` | `{"ref","value"}` | `{}` |
| `rwd.type` | `{"ref"?,"text","submit"?:false}` | `{}` |
| `rwd.press` | `{"key":"Enter"}`（Playwright 键名，支持 `Control+A` 组合） | `{}` |
| `rwd.select` | `{"ref","values":["…"]}` | `{"selected":["…"]}` |
| `rwd.hover` | `{"ref"}` | `{}` |
| `rwd.scroll` | `{"ref"?,"dx":0,"dy":600}` | `{}` |
| `rwd.drag` | `{"fromRef","toRef"}` | `{}` |
| `rwd.navigate` | `{"url"}` | `{}`（页面随后会断开重连） |
| `rwd.back` / `rwd.reload` | `{}` | `{}` |
| `rwd.waitFor` | `{"text"?,"textGone"?,"timeMs"?,"timeoutMs"?:10000}` | `{}` |
| `rwd.screenshot` | `{"format"?:"jpeg","quality"?:80,"fullPage"?:false,"ref"?}` | `{"data":"<base64>","mimeType","source":"native|dom","width","height"}` |
| `rwd.console` | `{"sinceId"?,"limit"?:100,"types"?:["error","warn"]}` | `{"messages":[{"id","type","text","at","source"?}],"dropped":0}` |
| `rwd.network` | `{"sinceId"?,"limit"?:100,"failedOnly"?:false}` | `{"requests":[{"id","method","url","status","type","durationMs","size","error"?,"at"}],"dropped":0}` |
| `rwd.networkDetail` | `{"id"}` | `{"request":{"headers","body"?},"response":{"headers","body"?}}`（Cookie、Authorization、Set-Cookie 头脱敏，正文最多 64KB） |
| `rwd.evaluate` | `{"function":"() => …","args"?:[]}` | `{"value":<JSON>}` |

页面内的约定：

- 交互类方法在页面内完成可操作性检查：元素已连接、可见、两次 rAF 位置稳定、未禁用、滚动到视口内、命中测试命中自己或后代（命中测试跳过 `.__chobitsu-hide__, #eruda, #__pageSpy, #__vconsole`）；最多等 5 秒。
- 合成事件序列：`pointerover/enter → pointerdown → mousedown → focus → pointerup → mouseup → click`；触屏设备同时派发 touch 事件。
- `fill` 用原生 value setter 写值，再派发 `input`、`change`，兼容 React、Vue 的受控组件。
- 快照、截图、`rwd.console` 的文本里，`input[type=password]` 和带 `data-rwd-mask` 的元素的值替换为 `••••`。
- console 和网络记录在页面内用有上限的环形缓冲保存：各最多 500 条，满了先丢普通日志，error 和 warn 尽量保留，`dropped` 返回丢弃数量。响应体缓存总量不超过 5MB。

### 2.4 SDK 实现细节（一期实测后补充）

- `setUser(userId)`：协议没有单独的更新消息，SDK 断开后用新的 `hello` 重连。
- `hello.help` 取自 localStorage 记住的求助状态；之后以网关的 `welcome` 和 `help` 消息为准，页面跳转不会丢失求助状态。
- 页面在用户接管期间收到交互类 RPC 时，自己也会返回 `takeover`，作为网关检查之外的兜底。
- `rwd.console` / `rwd.network`：带 `sinceId` 时从旧到新返回前 `limit` 条，不带时返回最新的 `limit` 条。进行中的请求 `status:0`、`durationMs:null`；`type` 取值 `xhr`、`fetch`、`websocket`、`beacon`、`eventsource`。
- 快照的根节点是 `<body>`；SDK 自己的界面挂在 `<html>` 下、`<body>` 之外，eruda、PageSpy、vConsole 的节点在快照生成后剔除。

## 3. 轮询兜底 `POST /v1/presence`

页面 WS 连续失败 3 次后，改为每 60 秒调用一次（SDK 发送 `Content-Type: text/plain`、正文为 JSON，避免跨域预检；网关按 JSON 解析并返回 `Access-Control-Allow-Origin: *`；轮询期间每第 5 次也会主动重试 WS）：

```jsonc
// 请求
{"key":"rwd_pk_…","deviceId":"…","pageId":"…","page":{…},"device":{…},"userId":null,"help":false}
// 响应
{"deviceCode":"K7Q2-9M4X","connect":false}   // connect=true 时页面立即重试 WS
```

网关在 agent 对该设备调用 `connect_device` 或 `wait_for_device` 时，把下一次轮询的 `connect` 置为 true。

## 4. 控制台 REST `/v1/api`

- 登录后使用 HttpOnly cookie `rwd_session`（`SameSite=Lax`，HTTPS 下 `Secure`）。
- 所有修改类请求（POST、PATCH、DELETE）必须带请求头 `X-RWD-CSRF: 1`，否则返回 403。
- 错误统一为 `{"error":{"code":"…","message":"…"}}`，配合 4xx/5xx 状态码。时间字段统一为毫秒时间戳。

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/auth/login` | `{"password"}` | `{"ok":true}` |
| POST | `/auth/logout` | — | `{"ok":true}` |
| GET | `/me` | — | `{"admin":true}`；未登录 401 |
| GET | `/config` | — | `{"gatewayUrl":"https://…/v1","version":"…"}` |
| GET | `/projects` | — | `{"projects":[Project]}` |
| GET | `/projects/:id` | — | `Project` |
| POST | `/projects` | `{"name","allowedOrigins":[]}` | `Project` |
| PATCH | `/projects/:id` | `{"name"?,"allowedOrigins"?,"disabled"?}` | `Project` |
| DELETE | `/projects/:id` | — | `{"ok":true}` |
| POST | `/projects/:id/rotate-app-key` | — | `Project` |
| GET | `/projects/:id/integration` | — | `Integration` |
| GET | `/projects/:id/keys` | — | `{"keys":[ApiKey]}` |
| POST | `/projects/:id/keys` | `{"name"}` | `ApiKey & {"key":"rwd_sk_live_…"}`（明文只在这里返回一次） |
| DELETE | `/keys/:id` | — | `{"ok":true}`（吊销，用该 Key 的 MCP 会话立即失效） |
| GET | `/projects/:id/devices` | `?status=online|waiting|all` | `{"devices":[Device]}`，求助中优先，其次在线，再按最近在线时间。`waiting` 指求助中（`help=true`）的设备 |
| GET | `/devices/:id` | — | `DeviceDetail` |
| POST | `/devices/:id/test` | — | 始终返回 200：`{"ok","latencyMs"?,"page"?:{"label","url","title"},"snapshot"?:"<前 4000 字符>","error"?:{"code","message"}}`。错误码：`device_offline`、`no_page`（页面正在重连）、`timeout`、`takeover`、`internal` 以及页面 RPC 的错误码 |
| POST | `/devices/:id/end` | — | `{"ok":true}`（断开 agent，控制状态回到 none） |

```ts
type Project = { id: string; name: string; appKey: string; allowedOrigins: string[]; disabled: boolean;
                 createdAt: number; onlineDevices: number; totalDevices: number }
type ApiKey = { id: string; projectId: string; name: string; prefix: string /* rwd_sk_live_ab12 */;
                createdAt: number; lastUsedAt: number | null; revokedAt: number | null }
type Integration = { appKey: string; gatewayUrl: string; sdkUrl: string;
                     firstSeenAt: number | null; onlineDevices: number;
                     lastDevice: Device | null }
type Device = { id: string /* deviceId */; code: string; projectId: string; userId: string | null;
                platform: string; ua: string; app: { name: string; version: string } | null;
                online: boolean; help: boolean; control: 'none' | 'observe' | 'agent' | 'user';
                agent: string | null; pages: number;
                sdk: string /* 页面上报的 SDK 版本 */;
                currentPage: { label: string; url: string; title: string } | null /* 用户正在看的页面 */;
                firstSeenAt: number; lastSeenAt: number }
type Page = { id: string; label: string; url: string; title: string; visibility: 'visible' | 'hidden';
              focused: boolean  /* 用户最可能正在看的页面：已连接、前台、最近活跃 */;
              selected: boolean /* agent 当前操作的页面 */;
              openerLabel: string | null; connectedAt: number }
type TimelineEvent = { at: number; page: string | null /* label */; kind: string; summary: string }
type DeviceDetail = Device & { pages: Page[]; timeline: TimelineEvent[] /* 最近 100 条，新的在后 */ }
```

注意 `DeviceDetail.pages` 是数组，覆盖了 `Device.pages` 的数量字段。

`TimelineEvent.kind` 的取值：

| kind | 含义 |
|---|---|
| `opened` / `closed` | 页面打开 / 关闭（断开超过 2 分钟宽限期） |
| `navigated` / `reloaded` | 页面跳转到新地址 / 原地址重新加载 |
| `focus` | 页面回到前台 |
| `error` / `console_error` / `net_fail` / `user_tap` | 页面上报的事件（见 §2.1） |
| `help` | 用户请求或取消协助 |
| `agent` | agent 接入 |
| `control` | 控制状态变化（摘要里说明原因，如用户接管、AI 空闲回到仅查看、用户结束） |
| `offline` | 有 agent 时设备的最后一个页面断开 |

其他约定：

- 登录：密码错误返回 401 `bad_password`；尝试过多返回 429 `rate_limited`（每 IP 每分钟 10 次）。
- `GET /config` 不需要登录。
- `allowedOrigins` 每项是完整的来源，例如 `https://m.example.com`；支持一个前导通配符 `https://*.example.com`（匹配任意子域名，不匹配 `example.com` 本身）。为空表示不限制。
- API Key 一期只有名称，没有权限范围；权限分级（observe / interact / advanced）在二期加入。

## 5. MCP 工具（`/v1/mcp`）

每个 MCP 会话绑定一个 API Key，只能看到该 Key 所属项目的设备。每个工具的返回末尾附带会话变化（自上次调用以来的时间线增量），格式：

```
[会话变化]
- p3「结算页」打开（由 p2 打开），现在在前台
- p3 错误：TypeError: Cannot read properties of undefined (reading 'orderId')
- 用户接管了控制
```

| 工具 | 参数 | 说明 |
|---|---|---|
| `list_devices` | `status?: online|waiting|all`、`userId?`、`deviceCode?` | 设备列表 |
| `connect_device` | `device`（设备码或 deviceId）、`follow?: true` | 接入设备，选中前台页面 |
| `disconnect_device` | — | 离开 |
| `wait_for_device` | `device`、`timeoutSec?: 60` | 等待设备上线（同时触发轮询设备立即重连） |
| `list_pages` | — | 当前设备的页面（label、URL、标题、前台/后台、打开者、当前选中） |
| `select_page` | `page`（label） | 切换当前页面 |
| `take_snapshot` | — | 当前页面快照 |
| `take_screenshot` | `fullPage?`、`format?` | 返回图片 |
| `click` / `hover` | `ref` | |
| `fill` | `ref`、`value` | |
| `type_text` | `text`、`ref?`、`submit?` | |
| `press_key` | `key` | |
| `select_option` | `ref`、`values` | |
| `scroll` | `ref?`、`dx?`、`dy?` | |
| `drag` | `fromRef`、`toRef` | |
| `navigate_page` | `url` | |
| `go_back` / `reload_page` | — | |
| `wait_for` | `text?`、`textGone?`、`timeSec?` | |
| `list_console_messages` | `scope?: page|session`、`types?`、`limit?` | session 范围时每条带页面标签 |
| `list_network_requests` | `scope?`、`failedOnly?`、`limit?` | 同上 |
| `get_network_request` | `id`、`page?` | |
| `get_session_timeline` | `limit?` | 跨页面时间线 |
| `wait_for_page` | `urlContains?`、`titleContains?`、`timeoutSec?` | 等待新页面出现 |
| `wait_for_control` | `timeoutSec?: 120` | 用户接管后等待交还 |
| `evaluate_script` | `function`、`args?` | 在当前页面执行 JS |

`follow` 为 true 时（默认），agent 的操作导致新页面打开，或用户切到另一个页面，网关自动把当前页面切过去，并在会话变化里说明。

本地 stdio 用法：`rwd mcp --gateway https://<host>/v1`（环境变量 `RWD_API_KEY`），它只是把 stdio 转发到托管的 `/v1/mcp`。


## 6. 原生宿主接口（App 注入 SDK 时）

App 在 WebView 页面开始加载时注入 SDK，并调用：

```js
RemoteWebviewDebugger.run(gatewayUrl, appKey, {
  deviceId,            // App 自己保存的设备 id，跨 WebView、跨域名不变
  userId, app: { name, version },
  helpButton: false,   // 用 App 自己的求助入口时关闭
  nativeKey,           // App 随机生成的密钥，只在注入脚本里出现
})
```

| 接口 | 说明 |
|---|---|
| `RemoteWebviewDebugger.status()` | `{deviceCode, status, control, help, label, deviceId, pageId, version}`；App 轮询它驱动原生界面（状态条、锁定返回键） |
| `RemoteWebviewDebugger.help(on)` | 原生「求助」按钮 |
| `RemoteWebviewDebugger.nativeControl(nativeKey, 'takeover' \| 'handback' \| 'end')` | 原生「接管 / 交还 / 结束」按钮。密钥不匹配返回 `false`；页面脚本（包括 agent 的 `evaluate_script`）读不到密钥，所以无法替用户交还控制权 |
| `webkit.messageHandlers.wdmcpScreenshot`（iOS） / `window.WdmcpAndroid.screenshot()`（Android） / `window.WdmcpNativeScreenshot()` | 原生截图桥，返回 PNG/JPEG 的 data URL 或 base64 |

参考实现：`examples/mock-app/Sources/RWDMockApp/RWDNative.swift`（iOS 与 macOS 通用）。
