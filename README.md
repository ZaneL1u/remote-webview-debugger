# Remote Debugger

Let AI agents (Claude Code, Cursor, …) debug the **WebViews inside your app** and your H5 pages — on real users' phones, remotely, by device code, over MCP.

- One script tag (or a native injection) puts a page online; the user sees a small floating window with a device code.
- The agent connects through the gateway's MCP endpoint, **after the user approves on the device**, and can read accessibility snapshots, console, network and screenshots, and click / type / scroll like a person — across every page of the device.
- Admins can open **real Chrome DevTools** on any online page from the console — Elements, Console (live, with object inspection and script execution), Network (with history from before it opened), Application storage — after the user approves on the device.
- The user always sees what the AI is doing (agent cursor, task card with planned steps, edge glow) and can take over or end at any time.
- Self-hosted: one Go binary (gateway + console + SDK embedded), SQLite or Postgres.

```
Claude Code ──MCP (HTTPS)──▶ Gateway ──WebSocket──▶ SDK in the page ──▶ DOM / console / network
                                ▲
                          Console (web)
```

## Quick start

### 1. Run the gateway

```bash
make platform                      # builds gateway/bin/rwd-<os>-<arch> (needs Go and Node)
RWD_ADMIN_EMAIL=you@example.com RWD_ADMIN_PASSWORD='change-me' \
  gateway/bin/rwd-darwin-arm64 serve --addr :8080
```

For a server: [`deploy/platform`](deploy/platform) (Docker Compose + Caddy; `deploy.sh <ssh-host> <amd64|arm64>`, behind your TLS proxy, or with `RWD_DOMAIN=<host>` serving HTTPS itself). Configuration: [`gateway/README.md`](gateway/README.md).

### 2. Put a page online

Create a project in the console, then:

```html
<script src="https://rwd.example.com/v1/sdk.js"></script>
<script>RemoteWebviewDebugger.run('https://rwd.example.com/v1', 'rwd_pk_…')</script>
```

App WebViews: inject the same at document start from native code — see [`examples/mock-app`](examples/mock-app) (`RWDNative.swift`) and the in-console guide (`/docs`).

### 3. Connect your agent

Create an API key (console → API Key; one key reaches every device, whichever project its pages belong to), then:

```bash
claude mcp add --transport http rwd https://rwd.example.com/v1/mcp --header "Authorization: Bearer rwd_sk_live_…"
```

…and ask: *“list online devices, connect to GSJH-EV2J and find out why the checkout total shows --”*.

## Features

- **Device-first**: a device (one install) has many pages, from any of your projects; one API key / one MCP server reaches every device. The agent follows navigations and new WebViews (also across projects) and sees a cross-page timeline.
- **Consent and control**: on-device approval with levels (`observe` / `interact` / `advanced`), optional auto-approve, screen lock while operating (can be turned off), take over / hand back / end, sensitive-action confirmation (`data-rwd-confirm`).
- **Privacy**: password fields, `data-rwd-mask` and configurable selectors / regexes are masked in snapshots, screenshots and logs; audit log without page content.
- **Ops**: members and roles, API keys with level / expiry / IP allowlist, device tokens, quotas, SSE console, Prometheus metrics, SQLite or Postgres.
- **Works with eruda**: optional Remote Debugger tab inside eruda, can load the latest eruda for developers (`run({ eruda })`).

## Repository layout

| Path | What |
|---|---|
| [`gateway/`](gateway) | Go gateway: page WebSocket, REST + console auth, MCP server, audit, metrics |
| [`sdk/`](sdk) | Page SDK (`sdk.js`), built with Vite; the page-side engine lives in the chobitsu fork |
| [`console/`](console) | Admin console (React, Vite) |
| [`docs/protocol.md`](docs/protocol.md) | The wire protocol and REST / MCP contract |
| [`docs/platform.md`](docs/platform.md) | Product and technical design (Chinese) |
| [`examples/`](examples) | Demo shop pages and a macOS mock app that hosts WKWebViews like an iOS app |
| [`deploy/platform/`](deploy/platform) | Docker Compose deployment |
| `packages/chobitsu/` | Vendored chobitsu fork + the page-side engine (`src/wdmcp/`) |
| `packages/chii`, `packages/chrome-devtools-mcp` | Legacy local relay (submodules + patch stack) |

### Forks and the patch stack

`packages/chobitsu` is a vendored fork of [chobitsu](https://github.com/liriliri/chobitsu) (MIT), maintained here; our page-side engine is in `packages/chobitsu/src/wdmcp/`, and the SDK bundles it from source. `packages/chii` and `packages/chrome-devtools-mcp` (the legacy local relay) are git submodules with a [stgit](https://stacked-git.github.io/) patch stack under [`patches/`](patches). See [`AGENTS.md`](AGENTS.md).

The original local-relay mode (an MCP server on your machine that a single page connects back to) is still here: [`docs/local-relay.md`](docs/local-relay.md).

## Development

```bash
make check      # gateway: gofmt, vet, tests (-race); sdk: typecheck, build, Playwright e2e; console: typecheck, build
```

- Gateway tests on Postgres: `RWD_TEST_DATABASE_URL=postgres://… go test ./internal/server/`
- SDK e2e run WebKit (iPhone) and Chromium (Pixel) against a mock gateway: `cd sdk && npm test`
- Console against a mock API: `cd console && node mock/server.mjs` then `npm run test:e2e`

CI: [`.github/workflows/platform.yml`](.github/workflows/platform.yml).

## License

Apache-2.0 (see [LICENSE](LICENSE)). The SDK bundles chobitsu (MIT), Playwright's aria snapshot code (Apache-2.0), licia (MIT) and modern-screenshot (MIT). The console embeds the Chrome DevTools frontend as prebuilt by chii (MIT; DevTools itself BSD-3-Clause).
