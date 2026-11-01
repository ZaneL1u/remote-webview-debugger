
.DEFAULT_GOAL := all

PARAL := -j16

.PHONY: all
all: build

.PHONY: build
build: install-deps .WAIT build-server build-chii build-cdmcp .WAIT copy-chobitsu-dist

.PHONY: ci
ci:
	$(MAKE) stg-import $(PARAL)
	$(MAKE) build $(PARAL)
	$(MAKE) cdmcp-gen $(PARAL)
	$(MAKE) build-cdmcp $(PARAL)
	$(MAKE) copy-chobitsu-dist $(PARAL)
	$(MAKE) npm-pack $(PARAL)

.PHONY: stg-import
stg-import:
	cd packages/chobitsu && git checkout master && stg init && stg import -S ../../patches/chobitsu/series
	cd packages/chrome-devtools-mcp && git checkout main && stg init && stg import -S ../../patches/chrome-devtools-mcp/series

.PHONY: install-deps
install-deps:
	yarn --immutable

.PHONY: build-server
build-server:
	yarn workspace @wdmcp/server build

.PHONY: build-chobitsu
build-chobitsu:
	yarn workspace chobitsu build

.PHONY: build-chii
build-chii: build-chobitsu
	yarn workspace chii webpack --mode=production

.PHONY: build-cdmcp
build-cdmcp:
	yarn workspace remote-webview-debugger prepare
	yarn workspace remote-webview-debugger bundle

.PHONY: cdmcp-gen
cdmcp-gen:
	yarn workspace remote-webview-debugger gen

.PHONY: npm-pack
npm-pack:
	cd packages/chrome-devtools-mcp && npm pack --pack-destination build

.PHONY: copy-chobitsu-dist
copy-chobitsu-dist:
	mkdir -p packages/chrome-devtools-mcp/build/server
	cp packages/chii/public/target.js packages/chrome-devtools-mcp/build/server/target.js

# --- platform (gateway + sdk + console) ---

GOOS ?= $(shell go env GOOS)
GOARCH ?= $(shell go env GOARCH)
RWD_VERSION ?= 0.1.0

.PHONY: platform sdk console gateway
platform: sdk console .WAIT gateway

sdk:
	cd sdk && npm ci && npm run build

console:
	cd console && npm ci && npm run build

.PHONY: check
# What CI runs for the platform (gateway, page SDK, console).
check:
	cd gateway && test -z "$$(gofmt -l .)" && go vet ./... && go test -race -count=1 ./...
	cd sdk && npm run typecheck && npm run build && npm test
	cd console && npm run typecheck && npm run build

# Embeds sdk/dist/sdk.js and console/dist into the binary.
gateway:
	gateway/scripts/embed.sh stage console/dist sdk/dist/sdk.js
	cd gateway && CGO_ENABLED=0 GOOS=$(GOOS) GOARCH=$(GOARCH) go build -trimpath \
		-ldflags "-s -w -X main.version=$(RWD_VERSION)" -o bin/rwd-$(GOOS)-$(GOARCH) ./cmd/rwd; \
		status=$$?; cd .. && gateway/scripts/embed.sh reset; exit $$status
