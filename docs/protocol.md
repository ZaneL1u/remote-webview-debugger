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
| GET | `/keys` | — | `{"keys":[ApiKey]}`（Key 属于整个网关；旧路径 `/projects/:id/keys` 仍可用，效果相同） |
| POST | `/keys` | `{"name"}` | `ApiKey & {"key":"rwd_sk_live_…"}`（明文只在这里返回一次） |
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
              connected: boolean; connectedSince: number /* §13 */;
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

每个 MCP 会话绑定一个 API Key，能看到网关上的所有设备。设备按 SDK 的 deviceId 区分、不分项目：同一台手机打开不同项目（不同接入 Key）的页面，仍是同一台设备、同一个设备码，页面列表里会同时出现这些页面。接入时的审批和级别上限取设备上各页面所属项目里最严的那个。每个工具的返回末尾附带会话变化（自上次调用以来的时间线增量），格式：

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
  eruda,               // 可选：true | { dock, load, src, name }，和 eruda 联动（默认关闭）
  lockScreen,          // 可选：AI 操作时是否锁定页面，默认 true；用户可在悬浮窗里改（以及开启「自动允许 AI 接入」）
})
```

| 接口 | 说明 |
|---|---|
| `RemoteWebviewDebugger.status()` | `{deviceCode, status, control, help, label, deviceId, pageId, version}`；App 轮询它驱动原生界面（状态条、锁定返回键） |
| `RemoteWebviewDebugger.help(on)` | 原生「求助」按钮 |
| `RemoteWebviewDebugger.nativeControl(nativeKey, 'takeover' \| 'handback' \| 'end')` | 原生「接管 / 交还 / 结束」按钮。密钥不匹配返回 `false`；页面脚本（包括 agent 的 `evaluate_script`）读不到密钥，所以无法替用户交还控制权 |
| `webkit.messageHandlers.wdmcpScreenshot`（iOS） / `window.WdmcpAndroid.screenshot()`（Android） / `window.WdmcpNativeScreenshot()` | 原生截图桥，返回 PNG/JPEG 的 data URL 或 base64 |

参考实现：`examples/mock-app/Sources/RWDMockApp/RWDNative.swift`（iOS 与 macOS 通用）。

---

# 二期（v1.1）

二期在一期之上增加：接入审批、权限分级、设备令牌、敏感操作确认、可配置遮盖、远程配置、邀请、成员与角色、审计、配额、SSE、指标、Postgres。**所有新增字段都可选**，一期的页面 SDK 连二期网关时按「不需要审批、interact 级别」工作（项目策略 `approval` 为 `none` 时）。

## 7. 项目策略 `Project.policy`

```ts
type Level = 'observe' | 'interact' | 'advanced'
type Policy = {
  approval: 'none' | 'prompt'      // prompt：agent 接入需要用户在设备上确认。新项目默认 prompt
  maxLevel: Level                  // 本项目允许的最高级别，默认 interact
  maskSelectors: string[]          // 额外遮盖的 CSS 选择器（在 password 与 [data-rwd-mask] 之外）
  maskPatterns: { name: string; regex: string }[]  // 快照、console、网络 URL 文本里按正则遮盖，例如手机号、身份证
  confirmSelectors: string[]       // agent 点击这些元素前需要用户确认（在 [data-rwd-confirm] 之外）
  helpButton: 'off' | 'all' | 'listed'   // 远程控制求助入口
  helpUsers: string[]              // helpButton=listed 时允许的 userId
  agentIdleMinutes: number         // AI 操作中无动作多久回到仅查看，默认 2
  attachMaxMinutes: number         // 一次接入最长时长，到时自动断开，默认 60
  maxOnlineDevices: number         // 0 = 不限
  maxAgents: number                // 同时接入的 agent 数，0 = 不限
  eruda: { dock: boolean, load: boolean } // 收进 eruda 的「Remote Debugger」tab / 页面没有 eruda 时加载最新版；随 welcome.config 下发，run({ eruda }) 逐项优先
  devtools: 'on' | 'off'           // 管理员能否在控制台对本项目的页面打开 DevTools（§13），默认 on
}
```

`Project` 增加 `policy: Policy`、`inviteUrl: string`（邀请链接打开的 H5 地址，可空）。`PATCH /projects/:id` 接受 `{policy?: Partial<Policy>, inviteUrl?}`。

## 8. 权限级别

| 级别 | 允许的 RPC |
|---|---|
| `observe` | `rwd.ping`、`rwd.snapshot`、`rwd.screenshot`、`rwd.console`、`rwd.network`、`rwd.waitFor`、`rwd.query` |
| `interact` | observe + `rwd.click`、`rwd.fill`、`rwd.type`、`rwd.press`、`rwd.select`、`rwd.hover`、`rwd.scroll`、`rwd.drag`、`rwd.navigate`、`rwd.back`、`rwd.reload` |
| `advanced` | interact + `rwd.evaluate`、`rwd.networkDetail`、`rwd.storage` |

一次接入的生效级别 = min(agent 申请的级别, API Key 的 `maxLevel`, 项目 `maxLevel`, 用户批准的级别)。**网关和 SDK 都检查**：网关先拦一次，SDK 在页面内再拦一次（返回错误码 `forbidden`）。

新增 RPC `rwd.storage`：`{area:'local'|'session'|'cookie'}` → `{entries:[{key,value}]}`，值按遮盖规则处理，cookie 只能读到非 HttpOnly 的。

## 9. 页面协议新增

### 9.1 设备令牌与恢复令牌

```jsonc
// hello 新增
{"t":"hello", ..., "deviceToken":"<首次为空>", "resume":"<本页面上次拿到的 resume，可空>", "invite":"<邀请令牌，可空>"}
// welcome 新增
{"t":"welcome", ..., "deviceToken":"<新签发时才有>", "resume":"<本页面新的 resume>",
 "level":null, "config":{"helpButton":true,"maskSelectors":[],"maskPatterns":[],"confirmSelectors":[]}}
```

- **deviceToken**：网关第一次见到某个 deviceId 时签发（32 字节随机，服务端只存哈希）。之后该设备的所有页面在 hello 里都必须带上；缺失或不匹配时，网关以关闭码 **4401** 拒绝。SDK 把它存在 localStorage（`rwd:dtoken`），并通过 `status().deviceToken` 暴露给原生宿主；原生注入时用 `run()` 的 `deviceToken` 选项传回（跨域名时 localStorage 不共享）。二期 SDK 的 hello **总是**带 `deviceToken` 字段（没有时为 `null`）；没有这个字段的 hello 来自一期 SDK，网关不给它签发（它存不住，签发了反而会把这台设备之后的页面锁在外面），但设备一旦有了令牌，无论哪一期 SDK 都必须出示。
- **resume**：每次 welcome 签发新的（轮换）。同一个 pageId 已存在且带有 resume 时，hello 必须带上上一次的值，否则以 **4409** 拒绝；SDK 收到 4409 时重新生成 pageId 再连。目的：知道 pageId 的人不能冒充页面。
- **invite**：页面 URL 带 `rwd_invite=<token>` 时，SDK 在 hello 里带上（并从地址栏移除这个参数）。网关校验后把设备置为「求助中」，时间线记录「通过邀请 #note 接入」，邀请作废。

### 9.2 接入审批

项目 `approval=prompt` 时，agent 调用 `connect_device` 后，网关向设备**前台页面**发送：

```jsonc
← {"t":"attach_request","requestId":"…","agent":{"name":"客服机器人","keyHint":"…a91f"},
   "levels":["observe","interact"],          // 可选的级别（按 Key、项目上限裁剪），最后一个是 agent 申请的
   "expiresInSec":30}
→ {"t":"attach_decision","requestId":"…","level":"interact"}   // 或 "level": null 表示拒绝
← {"t":"attach_cancel","requestId":"…"}                          // 超时或 agent 放弃
```

- 页面上的确认框**只响应可信点击**（`isTrusted`），agent 合成的点击无效。
- 原生宿主可以接管确认框：`run()` 传 `nativeApproval:true` 时 SDK 不渲染，改为 `status().pending = {kind:'attach', requestId, agent, levels, expiresAt}`，由原生弹窗后调用 `RemoteWebviewDebugger.nativeDecide(nativeKey, requestId, level|null)`。
- 30 秒无响应视为拒绝。同一个 API Key 对同一台设备连续被拒 3 次后，10 分钟内不再发起审批（直接返回错误）。
- 批准后网关广播 `{"t":"control","state":"observe","agent":{"name":…},"level":"interact"}`（`control` 消息新增 `level`），SDK 按级别拦截 RPC。

### 9.3 敏感操作确认

agent 对匹配 `[data-rwd-confirm]` 或 `config.confirmSelectors` 的元素调用 `rwd.click`（以及在这类表单里 `rwd.press Enter`）时，SDK 先在页面上弹确认：「AI 想要点击『提交订单』，允许吗？」，只响应可信点击，30 秒超时视为拒绝；拒绝时 RPC 返回 `{"code":"forbidden","message":"用户拒绝了该操作"}`。`nativeApproval:true` 时同样走 `status().pending = {kind:'confirm', requestId, action:'点击「提交订单」', expiresAt}` + `nativeDecide(nativeKey, requestId, 'allow'|null)`。确认期间 RPC 超时延长到 40 秒。

### 9.4 配额与关闭码

| 关闭码 | 含义 |
|---|---|
| 4401 | deviceToken 缺失或不匹配 |
| 4409 | resume 不匹配（SDK 换新 pageId 重连） |
| 4429 | 超过项目在线设备配额 |

## 10. REST 新增与变更（`/v1/api`）

### 10.1 成员与登录

- `POST /auth/login` 改为 `{"email","password"}`。首次启动时用 `RWD_ADMIN_EMAIL`（默认 `admin`）+ `RWD_ADMIN_PASSWORD` 建立 owner；一期已有的管理员密码自动迁移为 owner `admin`。
- `GET /me` → `{"id","email","name","role"}`。
- 角色：`owner`（全部，含成员管理）、`admin`（项目、Key、策略、设备、审计）、`member`（只读项目和设备、测试连接、结束调试、查看审计）。无权限返回 403 `forbidden`。

| 方法 | 路径 | 请求 | 响应 | 角色 |
|---|---|---|---|---|
| GET | `/members` | — | `{"members":[Member]}` | owner, admin |
| POST | `/members` | `{"email","name","role"}` | `Member & {"inviteUrl":"https://host/invite/<token>"}`（7 天有效） | owner |
| PATCH | `/members/:id` | `{"role"?,"disabled"?,"name"?}` | `Member` | owner |
| DELETE | `/members/:id` | — | `{"ok":true}` | owner |
| GET | `/invites/:token` | — | `{"email","name"}`（无需登录） | — |
| POST | `/invites/:token/accept` | `{"password","name"?}` | `{"ok":true}` 并登录 | — |
| POST | `/me/password` | `{"oldPassword","newPassword"}` | `{"ok":true}` | 任意 |

```ts
type Member = { id: string; email: string; name: string; role: 'owner'|'admin'|'member';
                disabled: boolean; pending: boolean /* 尚未接受邀请 */; createdAt: number; lastLoginAt: number | null }
```

控制台路由 `/invite/:token`：设置密码并接受邀请。

### 10.2 API Key

`POST /keys` 请求 `{"name","maxLevel"?: Level /* 默认 interact */,"expiresInDays"?: number /* 默认 90，0 = 永不过期 */,"ipAllowlist"?: string[] /* CIDR，空 = 不限 */}`。`ApiKey` 增加 `maxLevel`、`expiresAt: number|null`、`ipAllowlist: string[]`。过期或来源 IP 不在白名单时，MCP 返回 401。

### 10.3 设备

`Device` 增加 `level: Level|null`（当前接入的生效级别）、`pending: {kind, agent, levels, expiresAt} | null`（等待用户审批）、`invited: boolean`。

### 10.4 邀请（让用户扫码接入）

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| GET | `/projects/:id/invites` | — | `{"invites":[DeviceInvite]}` |
| POST | `/projects/:id/invites` | `{"note","url"?: 默认项目 inviteUrl,"expiresInMinutes"?: 默认 30}` | `DeviceInvite` |
| DELETE | `/device-invites/:id` | — | `{"ok":true}` |

```ts
type DeviceInvite = { id: string; note: string; link: string /* url?rwd_invite=token */; expiresAt: number;
                      usedAt: number | null; deviceId: string | null; createdBy: string }
```

### 10.5 审计

`GET /audit?project=&device=&actor=&action=&from=&to=&limit=50&before=<id>` → `{"events":[AuditEvent],"nextBefore":<id|null>}`，新的在前。

```ts
type AuditEvent = { id: number; at: number; projectId: string | null;
                    actorType: 'member' | 'apikey' | 'device' | 'system'; actorId: string; actorName: string;
                    action: string; target: string /* 设备码、Key 前缀、成员邮箱等 */; result: 'ok' | 'denied' | 'error';
                    detail: Record<string, unknown> /* 不含页面内容和参数值 */ }
```

action 取值：`auth.login`、`auth.login_failed`、`member.invite|update|delete|accept`、`project.create|update|delete|rotate_app_key`、`key.create|revoke`、`invite.create|delete|use`、`attach.request|approve|deny|timeout`、`attach.start|end`、`rpc`（detail：`{method, page, latencyMs, error?}`）、`control.takeover|handback|end`、`device.end`（控制台结束）、`policy.denied`（级别不足被拦截）。审计保留 180 天（`RWD_AUDIT_RETENTION_DAYS`）。

### 10.6 实时推送（SSE）

`GET /stream?project=:id`（cookie 鉴权），`text/event-stream`：

```
event: device        data: Device              设备状态变化（上线、离线、求助、控制状态、审批中）
event: timeline      data: {"deviceId", "event": TimelineEvent}
event: ping          data: {}                  每 25 秒
```

控制台用它替代 2 秒轮询；断线时退回轮询。

### 10.7 全部设备与网关状态（以设备为中心）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/devices?status=online\|all&q=&project=&page=1&pageSize=20` | 跨项目的设备列表。`online`（默认）按**本次上线时间**倒序，`all` 按首次接入时间倒序。`q` 匹配设备 ID、设备码（忽略 `-`）、userId、UA、系统、项目名。返回 `{devices: Device[], total, page, pageSize}`，`pageSize` 最大 100 |
| GET | `/status` | `{ok, version, db, gatewayUrl, sdkVersion, startedAt, uptimeSec, serverTime, onlineDevices, totalDevices, connectedPages, attachedAgents, wsConnections, projects}`，控制台的连通状态 |
| GET | `/stream`（不带 `project`） | 全部项目的 SSE，事件同 §10.6 |

`Device` 增加：`onlineSince?: number`（在线时，本次上线时间）、`projectName?: string`（仅 `/devices`）、`system: {os, osVersion, model, browser, label}`（由 UA 解析，例如 `label: "iOS 18.0 · iPhone · WebView"`、`"Android 14 · SM-S918B · WebView"`、`"iOS 18.1 · iPhone · 微信 8.0.50"`）。

## 11. MCP 新增与变更

- `connect_device` 增加参数 `level?: Level`（默认 interact）。审批模式下会**等待用户在设备上确认**（最长 35 秒），结果里说明批准的级别；被拒绝或超时返回错误。
- 级别不足的工具直接返回错误「需要 advanced 权限，当前接入级别为 interact」，并记 `policy.denied` 审计。
- 新工具：
  - `wait_for_event(kind?, page?, timeoutSec?)`：等待下一条匹配的时间线事件（kind 取 §4 的取值）。
  - `batch_actions(actions: [{tool, args}], stopOnError?: true)`：按顺序执行多个交互类工具（`click`、`fill`、`type_text`、`press_key`、`select_option`、`hover`、`scroll`、`wait_for`），一次返回所有结果。
  - `set_task(title, steps?, current?)`：在设备顶部显示 agent 的任务名和规划步骤（最多 12 步，`current` 为进行中的步骤序号，等于步骤数表示完成）。网关向设备所有页面推送 `{"t":"task","task":{title, steps, current, agent} | null}`，新连上的页面在 `welcome.task` 里拿到；agent 断开或被替换时推送 `null`。`Device.task` 同步给控制台。
  - `find_elements(text?, role?, name?, limit?, page?)`：observe，调 `rwd.query`，按文字/角色/名称找元素并返回 ref，省去整份快照。
  - `get_storage(area)`：advanced。
- `get_network_request` 和 `evaluate_script` 改为 advanced。

## 12. 运维

- `GET /v1/metrics`：Prometheus 文本格式。设置 `RWD_METRICS_TOKEN` 时需要 `Authorization: Bearer`。指标：`rwd_online_devices{project}`、`rwd_connected_pages`、`rwd_attached_agents`、`rwd_rpc_total{method,result}`、`rwd_rpc_duration_seconds`（直方图）、`rwd_ws_connections`、`rwd_http_requests_total{code}`。
- 数据库：设置 `RWD_DATABASE_URL=postgres://…` 时使用 Postgres，否则使用 `RWD_DATA` 指定的 SQLite。
- SDK 带版本号的地址 `/v1/sdk/<version>/sdk.js` 长缓存；控制台给出带 `integrity`（SRI，sha384）的接入代码，`GET /v1/api/config` 增加 `sdkVersion`、`sdkIntegrity`。

## 13. 调试工具（DevTools for people）

控制台的管理员可以对设备上的任意在线页面打开 **Chrome DevTools**（元素、样式与盒模型、控制台与执行脚本、网络与响应体、Application 里的 Storage / Cookie / IndexedDB 等），用来人工排查问题。与 PageSpy 一类自绘面板不同，这里用的是真正的 DevTools 前端，后端是页面 SDK 里的 chobitsu（完整的 CDP 实现）。

```
控制台 /devices/:id/devtools
  └─ iframe /devtools/chii_app.html?ws(s)=<host>/v1/devtools?ticket=…   ← chii 预构建的 DevTools 前端
        │ CDP (WebSocket)
        ▼
网关 /v1/devtools ──{"t":"cdp","s",m}──▶ 页面 WS ──▶ SDK：会话复用 ──▶ chobitsu
```

### 13.1 打开流程

1. 控制台 `POST /v1/api/devices/:id/devtools`，`{"page":"p1"}`（省略时为用户正在看的页面）。仅 owner / admin。
2. 网关检查设备上所有页面所属项目的策略 `devtools`（任一为 `off` 即拒绝）。项目 `approval=prompt` 时，向前台页面发 `attach_request`（`"purpose":"devtools"`，`levels:["advanced"]`，`agent.name` 为成员名），等待用户确认（30 秒，期间请求阻塞）。设备端的「自动允许 AI 接入」**不**适用于 DevTools；`nativeApproval` 时 `status().pending.purpose === 'devtools'`。
3. 批准后，该成员对该设备的授权在项目 `attachMaxMinutes` 内有效：页面刷新、跳转后重连不再询问。用户在设备上点「结束」或管理员结束调试会关闭所有窗口并收回授权。
4. 响应 `{"ticket","session","page":Page,"frontendUrl"}`。`ticket` 一次性、1 分钟有效；`session` 是窗口打开后在 `Device.devtools[].id` 里的 id。
5. 前端连 `WS /v1/devtools?ticket=…`（只接受控制台同源；设置了 `--public-url` 时为其主机）。

错误码：`device_offline`、`no_page`、`busy`（设备正在等另一个确认）、`timeout`、`denied`（403）、`forbidden`（403，策略关闭）。

### 13.2 页面协议

```jsonc
← {"t":"devtools","s":"<session>","on":true,"by":"张三"}   // 打开一个窗口
← {"t":"devtools","s":"<session>","on":false}              // 窗口关闭
← {"t":"cdp","s":"<session>","m":"<CDP 命令的 JSON 文本>"}
→ {"t":"cdp","s":"<session>","m":"<CDP 应答的 JSON 文本>"} // 应答回给发命令的窗口
→ {"t":"cdp","m":"<CDP 事件的 JSON 文本>"}                 // 事件发给本页面的所有窗口
```

- 会话属于一条页面连接：页面断开（刷新、跳转、关闭）时网关以关闭码 **4100** 结束该连接上的窗口；控制台在页面重连后自动用新票据重开（授权仍在，不再询问）。用户 / 管理员结束时关闭码 **4403**。前端跟不上（例如截屏流 + 慢网络）时 **1013**。
- 网关→页面的 CDP 消息走独立队列，前端的突发命令只会让前端变慢，不会把页面当作慢消费者断开（不影响 agent 的 RPC）。
- SDK 内部：多个窗口共用一个 chobitsu，命令 id 按窗口重写；`Runtime.enable` / `Network.enable` 由 SDK 应答（agent 的采集从加载起一直开着），同时回放打开前的历史：控制台日志（遮盖后的文字，对象不能展开）和最近的网络请求（响应体在缓存里时可以查看）；任何窗口的 `*.disable` 都不生效，最后一个窗口关闭时隐藏高亮、停止截屏流并释放对象引用。
- 窗口打开期间页面底部显示「开发者调试中 · 张三 · 结束」。

### 13.3 状态与审计

- `Device.devtools: [{id, member, page /* label */, since}]`；`Page` 增加 `connected`、`connectedSince`（本次连接的开始时间，刷新 / 跳转会更新）；`Pending.purpose`。
- 时间线 kind `devtools`：请求、允许 / 拒绝、打开、关闭、授权收回。
- 审计 action：`devtools.request|approve|deny|timeout|open|close`（`close` 的 detail 带 `durationSec`、`reason`）。
- 隐私：DevTools 看到的是页面原始内容，**遮盖规则对它不生效**；因此只开放给 owner / admin、受项目策略开关和设备端审批约束，并全程留审计。

### 13.4 前端资源

DevTools 前端取自 npm 包 `chii`（固定版本，校验 sha512）的 `public/front_end`，构建控制台时放到 `dist/devtools/`（`console/scripts/devtools-frontend.mjs`）。网关以 gzip 形式内嵌（约 3.4 MB），按 `Content-Encoding: gzip` 提供；`/devtools/` 路径的 `X-Frame-Options` 为 `SAMEORIGIN`。
