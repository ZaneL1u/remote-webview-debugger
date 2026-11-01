# 平台演示站（platform-demo）

一个三步的手机商城（列表页 → 详情页 → 结算页），用来演示和测试 RWD 页面 SDK。由网关在 `/demo/platform/` 下提供，每个页面在 `<head>` 里尽早加载 `/v1/sdk.js` 并调用 `RemoteWebviewDebugger.run(location.origin + '/v1', key, { helpButton: true })`。

- AppKey：地址栏 `?key=rwd_pk_…`（会记到 localStorage，后续页面不用再带），否则用占位 Key。
- 列表页顶部的活动横幅会在**新标签页**打开 `promo.html`，用来演示跨页面（openerId）。
- 故意埋的问题：
  - **跨页面 bug**：详情页选「礼盒装」时把格式化后的价格文字（`"¥168.00"`）写进 sessionStorage，结算页计算合计时抛出 `TypeError: order.price.toFixed is not a function`，合计显示 `--`，提交订单也会失败。
  - 列表页请求不存在的 `api/recommend.json`（404）并 `console.error`，另有一条 `console.warn`。
  - 结算页「使用」优惠码请求 `api/coupon`（404）；「提交订单」POST `api/order`（404，带 `Authorization` 头，用来验证脱敏）。
- 结算页的手机号、会员卡号带 `data-rwd-mask`，支付密码是 `type=password`：快照、截图、console 里都显示为 `••••`。

本地预览：`cd sdk && npm run build && npm run gateway`，打开 <http://localhost:8787/demo/platform/>。
