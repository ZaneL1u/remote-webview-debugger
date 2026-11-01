# rwd gateway

Go 网关：页面连接、设备在线、控制状态、托管 MCP、控制台 REST，以及内嵌的控制台和页面 SDK。协议见 [docs/protocol.md](../docs/protocol.md)，整体方案见 [docs/platform.md](../docs/platform.md)。

## 运行

```bash
# 在仓库根目录：构建 SDK、控制台并把它们嵌入网关
gmake platform                              # 产物：gateway/bin/rwd-<os>-<arch>
RWD_ADMIN_PASSWORD=change-me gateway/bin/rwd-darwin-arm64 serve --addr :8080
```

| 参数 / 环境变量 | 说明 |
|---|---|
| `--addr` / `RWD_ADDR` | 监听地址，默认 `:8080` |
| `--data` / `RWD_DATA` | SQLite 文件，默认 `rwd.db` |
| `--public-url` / `RWD_PUBLIC_URL` | 对外网关地址（以 `/v1` 结尾）；不设置时从请求推断 |
| `--trust-proxy` / `RWD_TRUST_PROXY=1` | 信任 `X-Forwarded-*`，只在反向代理后面开启 |
| `RWD_ADMIN_PASSWORD` | 控制台管理员密码；不设置时首次启动随机生成并打印一次 |

## 本地 MCP（stdio）

```bash
claude mcp add rwd -e RWD_API_KEY=rwd_sk_live_xxx -- rwd mcp --gateway https://host/v1
```

`rwd mcp` 只是把 stdio 转发到托管的 `/v1/mcp`。

## 目录

```
cmd/rwd/            入口：serve、mcp（stdio 桥）、version
internal/store/     SQLite：项目、API Key（HMAC 存储）、设备（设备码）、设置
internal/hub/       在线状态：设备、页面、控制状态机、时间线、RPC、agent 视图
internal/server/    HTTP：页面 WS、轮询、REST + 登录、MCP 工具、静态资源
internal/web/       go:embed 的控制台和 SDK（make gateway 时拷入）
```

## 测试

```bash
go test -race ./...
```

`internal/server/server_test.go` 用模拟页面和 MCP 客户端跑完整流程：设备码接入、快照、第一次交互时锁定、跨页面跟随、用户接管/交还、用户结束，以及各类鉴权失败。
