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
| `--data` / `RWD_DATABASE_URL` / `RWD_DATA` | `postgres://…` 用 Postgres，否则是 SQLite 文件路径，默认 `rwd.db`。一期的 SQLite 库启动时自动迁移 |
| `--public-url` / `RWD_PUBLIC_URL` | 对外网关地址（以 `/v1` 结尾）；不设置时从请求推断 |
| `--trust-proxy` / `RWD_TRUST_PROXY=1` | 信任 `X-Forwarded-*`，只在反向代理后面开启 |
| `RWD_ADMIN_EMAIL` | owner 账号，默认 `admin` |
| `RWD_ADMIN_PASSWORD` | owner 密码：每次启动都会重设（也用于找回）；不设置时沿用一期管理员密码，或首次启动随机生成并打印一次 |
| `RWD_METRICS_TOKEN` | 设置后 `/v1/metrics` 需要 `Authorization: Bearer <token>` |
| `RWD_AUDIT_RETENTION_DAYS` | 审计日志保留天数，默认 180 |
| `--demo-dir` / `RWD_DEMO_DIR` | 以 `/demo/` 提供演示页面（可选） |

## 本地 MCP（stdio）

```bash
claude mcp add rwd -e RWD_API_KEY=rwd_sk_live_xxx -- rwd mcp --gateway https://host/v1
```

`rwd mcp` 只是把 stdio 转发到托管的 `/v1/mcp`。

## 目录

```
cmd/rwd/            入口：serve、mcp（stdio 桥）、version
internal/store/     SQLite / Postgres：项目与策略、成员、API Key（HMAC，级别/过期/IP）、设备与令牌、邀请、审计
internal/hub/       在线状态：设备、页面、控制状态机、接入审批、级别校验、时间线、RPC、SSE 订阅、指标
internal/server/    HTTP：页面 WS、轮询、REST + 登录与角色、MCP 工具、SSE、/v1/metrics、静态资源
internal/web/       go:embed 的控制台和 SDK（make gateway 时拷入）
```

## 测试

```bash
go test -race ./...
```

`internal/server/server_test.go` 用模拟页面和 MCP 客户端跑完整流程：设备码接入、设备上审批（同意/拒绝/连续拒绝锁定/仅查看）、级别拦截、快照、第一次交互时锁定、跨页面跟随、用户接管/交还、批量操作、用户结束、审计记录；设备令牌（4401）、resume（4409）、配额（4429）、一次性邀请、Key 过期与 IP 白名单、吊销即时生效、成员邀请与角色权限、SSE 与指标，以及各类鉴权失败。

用 Postgres 跑同一套测试（每个测试一个临时 schema）：

```bash
RWD_TEST_DATABASE_URL='postgres://user:pw@127.0.0.1:5432/rwd?sslmode=disable' go test -race ./internal/server/
```
