# 模拟 App（RWDMockApp）

没有 Xcode、没有真机时，用它来体验 App 内 WebView 的远程调试。它是一个手机尺寸的 macOS 应用，用和 iOS 完全相同的 WebKit 接口（`WKWebView`、`WKUserScript`、`WKScriptMessageHandlerWithReply`、`takeSnapshot`）模拟一个基于 WebView 的 iOS App：

| 模拟的 App 行为 | 对应的接入能力 |
|---|---|
| 原生导航栏、返回键 | 原生锁定：AI 操作时返回键不可用 |
| `target=_blank` / `window.open` 压入新的 WebView，返回时弹出 | 一台设备多个页面（p1、p2…），打开关系、前后台、关闭后自动切换 |
| ⋯ 菜单里「开启远程排查」，先弹原生授权说明 | 只在用户同意后注入 SDK |
| 顶部状态条 + 原生「接管 / 交还 AI / 结束」按钮 | SDK 状态回传原生；`nativeControl` 带原生密钥，agent 调不了 |
| 右上角「求助」 | `RemoteWebviewDebugger.help()`，控制台和 agent 里显示求助中 |
| 关于本机 | 设备码；deviceId 存在 App 里，跨域名、跨 WebView 不变 |
| 截图 | 原生截图桥，agent 拿到的是真实像素 |
| AI 请求接入时弹原生对话框，可选「仅查看 / 查看并操作 / 高级」 | 二期接入审批：`nativeApproval:true` + `status().pending` + `nativeDecide` |
| 点「提交订单」前弹原生确认 | 二期敏感操作确认（`data-rwd-confirm` / 项目 `confirmSelectors`） |
| 第一次连上后保存设备令牌，注入到之后的每个 WebView | 二期 deviceToken：只有这台设备能用自己的设备码（localStorage 按域名隔离，所以由 App 保管） |
| 项目关闭求助时隐藏「求助」按钮 | 二期远程配置 `status().config.helpButton` |

`Sources/RWDMockApp/RWDNative.swift` 就是真实 iOS App 要用的那部分代码（同时支持 iOS 和 macOS 编译）；`main.swift` 只是模拟 App 的外壳。

## 构建与运行

只需要 Xcode Command Line Tools（`swift`）：

```bash
examples/mock-app/build-app.sh
open examples/mock-app/build/RWDMockApp.app
```

第一次打开会弹「设置网关与接入 Key」：

1. 打开控制台 <https://remote-webview-debugger.hulk.loki.zaneliu.me/>，用 owner 账号登录（账号和密码见 hulk 上 `~/rwd-platform/.env` 的 `RWD_ADMIN_EMAIL` / `RWD_ADMIN_PASSWORD`）。
2. 新建项目，复制「接入 Key」（`rwd_pk_…`）填进 App；网关地址保持默认。
3. 在 App 右上角 ⋯ →「开启远程排查…」，同意授权。状态条会显示设备码，控制台「接入验证」里能看到设备上线。

命令行也可以直接带参数（会记住）：`RWDMockApp --gateway https://…/v1 --key rwd_pk_… --user my-user --consent`。

## 让 Claude Code 来调试它

在控制台的「API Key」里创建一个 Key，按提示执行 `claude mcp add --transport http …`，然后对 Claude 说，例如：

- 「用 rwd 列出在线设备，连上 mock-ios-user 的设备，看看结算页为什么合计显示 --」
- 「在商品详情页选礼盒装后下单，复现问题并找出根因」
- 「打开活动页领一张优惠券，然后回到列表页」

新项目默认需要审批：Claude 连接设备时 App 会弹原生对话框，允许后才能看到页面。在你点 App 里的「接管」时，Claude 的操作会被拒绝并等待；点「交还 AI」后它会继续。

## 调试钩子（自动化测试用）

- `kill -USR1 $(pgrep -x RWDMockApp)`：把窗口画面（原生外壳 + WebView 真实像素）写到 `--snapshot` 指定的文件（默认 `/tmp/rwd-mock-app.png`）。
- `kill -USR2 $(pgrep -x RWDMockApp)`：按一下原生的「接管 / 交还 AI」按钮。
- `--auto-decide interact|observe|advanced|deny`：接入审批和敏感操作确认不弹框，0.3 秒后按给定值调用 `nativeDecide`（和点按钮走同一条路径）。**只用于测试**，真实 App 必须让用户自己选。

## 已知差异

- macOS 上窗口被其他窗口完全遮住时，WebKit 会把页面报告为「后台」；放到前台即可。
- 这里没有可信触摸注入，agent 的点击是页面内合成事件（iOS 上同样如此）。
