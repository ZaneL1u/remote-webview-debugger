// Package server wires the gateway's HTTP surface: page WebSocket, presence
// polling, the console REST API, the hosted MCP endpoint and static files.
package server

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/hub"
	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/ids"
	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/store"
	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/web"
	"github.com/coder/websocket"
)

type Config struct {
	// PublicURL is the gateway address as clients see it, e.g.
	// https://rwd.example.com/v1. Empty: derived from each request.
	PublicURL string
	// TrustProxy takes client IPs and scheme from X-Forwarded-* headers.
	TrustProxy bool
	// AdminEmail / AdminPassword bootstrap (or recover) the owner account.
	AdminEmail    string
	AdminPassword string
	// MetricsToken, if set, is required as a bearer token on /v1/metrics.
	MetricsToken string
	// AuditRetentionDays bounds the audit log (default 180).
	AuditRetentionDays int
	// DemoDir, if set, is served at /demo/ (demo sites for trying the SDK).
	DemoDir string
	Version string
}

type Server struct {
	cfg           Config
	store         *store.Store
	hub           *hub.Hub
	log           *slog.Logger
	pepper        string
	sessionSecret string
	started       time.Time

	loginLimit *limiter
	pageLimit  *limiter
	mcp        http.Handler
	audit      chan store.AuditEvent
	httpCodes  httpCounter

	sdk          []byte
	sdkVersion   string
	sdkIntegrity string
}

func New(ctx context.Context, cfg Config, st *store.Store, log *slog.Logger) (*Server, error) {
	s := &Server{cfg: cfg, store: st, log: log, audit: make(chan store.AuditEvent, 1024), started: time.Now(),
		loginLimit: newLimiter(10, time.Minute), pageLimit: newLimiter(120, time.Minute)}
	var err error
	if s.pepper, err = st.Setting(ctx, "key_pepper", func() string { return ids.Secret(32) }); err != nil {
		return nil, err
	}
	if s.sessionSecret, err = st.Setting(ctx, "session_secret", func() string { return ids.Secret(32) }); err != nil {
		return nil, err
	}
	if err := s.bootstrapOwner(ctx, cfg.AdminEmail, cfg.AdminPassword); err != nil {
		return nil, err
	}
	s.hub = hub.New(st, log, s.pepper)
	s.hub.Audit = s.recordEvent
	go s.auditWriter()
	s.loadSDK()
	s.mcp = s.mcpHandler()
	return s, nil
}

// Hub exposes the live state (used by tests and the command).
func (s *Server) Hub() *hub.Hub { return s.hub }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /v1/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"ok": true, "version": s.cfg.Version, "db": s.store.Dialect()})
	})
	mux.HandleFunc("GET /v1/metrics", s.metrics)
	mux.HandleFunc("GET /v1/sdk.js", s.serveSDK)
	mux.HandleFunc("GET /v1/sdk/{version}/sdk.js", s.serveSDK)
	mux.HandleFunc("GET /v1/page", s.servePage)
	mux.HandleFunc("GET /v1/devtools", s.serveDevtools)
	mux.HandleFunc("POST /v1/presence", s.presence)
	mux.HandleFunc("OPTIONS /v1/presence", s.presence)
	mux.Handle("/v1/mcp", s.mcp)
	s.routes(mux)
	if s.cfg.DemoDir != "" {
		mux.Handle("/demo/", http.StripPrefix("/demo/", http.FileServer(http.Dir(s.cfg.DemoDir))))
	}
	mux.Handle("/v1/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, http.StatusNotFound, "not_found", "unknown endpoint")
	}))
	mux.Handle("/", s.spa(web.Console()))

	return s.countCodes(securityHeaders(mux))
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		switch {
		case strings.HasPrefix(r.URL.Path, "/v1/sdk"):
		case strings.HasPrefix(r.URL.Path, "/devtools/"):
			// The DevTools frontend runs in an iframe of the console.
			h.Set("X-Frame-Options", "SAMEORIGIN")
		default:
			h.Set("X-Frame-Options", "DENY")
		}
		next.ServeHTTP(w, r)
	})
}

// GatewayURL is the public address of the gateway (ending in /v1).
func (s *Server) GatewayURL(r *http.Request) string {
	if s.cfg.PublicURL != "" {
		return strings.TrimRight(s.cfg.PublicURL, "/")
	}
	scheme := "http"
	if isHTTPS(r) {
		scheme = "https"
	}
	host := r.Host
	if s.cfg.TrustProxy {
		if fh := r.Header.Get("X-Forwarded-Host"); fh != "" {
			host = fh
		}
	}
	return scheme + "://" + host + "/v1"
}

// --- SDK ---

func (s *Server) loadSDK() {
	b, err := fs.ReadFile(web.SDK(), "sdk.js")
	if err != nil {
		return
	}
	s.sdk = b
	sum := sha256.Sum256(b)
	s.sdkVersion = hex.EncodeToString(sum[:])[:12]
	h384 := sha512.Sum384(b)
	s.sdkIntegrity = "sha384-" + base64.StdEncoding.EncodeToString(h384[:])
}

// serveSDK serves /v1/sdk.js (short cache) and the content-addressed
// /v1/sdk/<version>/sdk.js (immutable, usable with SRI).
func (s *Server) serveSDK(w http.ResponseWriter, r *http.Request) {
	if s.sdk == nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	if v := r.PathValue("version"); v != "" {
		if v != s.sdkVersion {
			http.NotFound(w, r)
			return
		}
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "public, max-age=300")
	}
	h.Set("Content-Type", "text/javascript; charset=utf-8")
	// Lets pages load it with crossorigin="anonymous" so errors passing
	// through its hooks are not muted.
	h.Set("Access-Control-Allow-Origin", "*")
	w.Write(s.sdk)
}

// --- page connections ---

func (s *Server) projectForPage(ctx context.Context, w http.ResponseWriter, r *http.Request, key string) *store.Project {
	if !s.pageLimit.allow(s.clientIP(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited", "too many connections")
		return nil
	}
	p, err := s.store.ProjectByAppKey(ctx, key)
	if err != nil || p.Disabled {
		writeErr(w, http.StatusUnauthorized, "bad_key", "接入 Key 无效或项目已停用")
		return nil
	}
	if len(p.AllowedOrigins) > 0 {
		origin := strings.TrimRight(r.Header.Get("Origin"), "/")
		ok := false
		for _, o := range p.AllowedOrigins {
			if originMatches(o, origin) {
				ok = true
				break
			}
		}
		if !ok {
			writeErr(w, http.StatusForbidden, "origin_not_allowed", "页面来源不在项目的允许列表中")
			return nil
		}
	}
	return p
}

func (s *Server) servePage(w http.ResponseWriter, r *http.Request) {
	p := s.projectForPage(r.Context(), w, r, r.URL.Query().Get("key"))
	if p == nil {
		return
	}
	// Pages live on other origins; the origin policy is the project's
	// allowedOrigins, checked above.
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	// The connection outlives the handler's request context only as long as
	// ServePage runs, which is the whole connection.
	s.hub.ServePage(context.WithoutCancel(r.Context()), ws, p.ID)
}

// serveDevtools is the WebSocket of a DevTools frontend embedded in the
// console. The one-time ticket from POST /api/devices/:id/devtools is the
// credential; only the console's own origin may connect.
func (s *Server) serveDevtools(w http.ResponseWriter, r *http.Request) {
	ticket := r.URL.Query().Get("ticket")
	if ticket == "" {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "missing ticket")
		return
	}
	opts := &websocket.AcceptOptions{}
	if u, err := url.Parse(s.cfg.PublicURL); err == nil && u.Host != "" {
		opts.OriginPatterns = []string{u.Host}
	}
	ws, err := websocket.Accept(w, r, opts)
	if err != nil {
		return
	}
	s.hub.ServeDevtools(context.WithoutCancel(r.Context()), ws, ticket)
}

type presenceReq struct {
	Key      string `json:"key"`
	DeviceID string `json:"deviceId"`
	UserID   string `json:"userId"`
	Device   struct {
		UA       string         `json:"ua"`
		Platform string         `json:"platform"`
		App      *store.AppInfo `json:"app"`
	} `json:"device"`
}

func (s *Server) presence(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "POST")
	h.Set("Access-Control-Allow-Headers", "Content-Type")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var req presenceReq
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req); err != nil || req.DeviceID == "" || len(req.DeviceID) > 64 {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	p := s.projectForPage(r.Context(), w, r, req.Key)
	if p == nil {
		return
	}
	code, connect, err := s.hub.Presence(r.Context(), store.Device{ProjectID: p.ID, DeviceID: req.DeviceID,
		UserID: req.UserID, Platform: req.Device.Platform, UA: req.Device.UA, App: req.Device.App})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	writeJSON(w, map[string]any{"deviceCode": code, "connect": connect})
}

// --- console SPA ---

func (s *Server) spa(root fs.FS) http.Handler {
	files := http.FileServerFS(root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name == "" {
			name = "index.html"
		}
		if f, err := root.Open(name); err == nil {
			f.Close()
			if strings.HasPrefix(name, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			files.ServeHTTP(w, r)
			return
		}
		if serveGzipped(w, r, root, name) {
			return
		}
		// A missing file (it has an extension) is a 404, not the app shell.
		if path.Ext(name) != "" {
			http.NotFound(w, r)
			return
		}
		// Client-side route: serve the app shell.
		b, err := fs.ReadFile(root, "index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(b)
	})
}

// serveGzipped serves name from its embedded name.gz (the DevTools frontend
// is stored compressed, see scripts/embed.sh).
func serveGzipped(w http.ResponseWriter, r *http.Request, root fs.FS, name string) bool {
	if !strings.HasPrefix(name, "devtools/") {
		return false
	}
	f, err := root.Open(name + ".gz")
	if err != nil {
		return false
	}
	defer f.Close()
	h := w.Header()
	ctype := mime.TypeByExtension(path.Ext(name))
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	h.Set("Content-Type", ctype)
	h.Set("Cache-Control", "public, max-age=3600")
	h.Set("Vary", "Accept-Encoding")
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		if st, err := f.Stat(); err == nil {
			h.Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		}
		if r.Method != http.MethodHead {
			io.Copy(w, f)
		}
		return true
	}
	zr, err := gzip.NewReader(f)
	if err != nil {
		http.Error(w, "bad file", http.StatusInternalServerError)
		return true
	}
	defer zr.Close()
	if r.Method != http.MethodHead {
		io.Copy(w, zr)
	}
	return true
}

// --- helpers ---

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": msg}})
}

func storeErr(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "not_found", "资源不存在")
		return
	}
	writeErr(w, http.StatusInternalServerError, "internal", err.Error())
}

// originMatches supports exact origins and one leading wildcard label, e.g.
// https://*.example.com (which does not match https://example.com itself).
func originMatches(pattern, origin string) bool {
	if pattern == origin {
		return true
	}
	scheme, rest, ok := strings.Cut(pattern, "://*.")
	if !ok {
		return false
	}
	prefix := scheme + "://"
	return strings.HasPrefix(origin, prefix) && strings.HasSuffix(origin, "."+rest) &&
		!strings.Contains(strings.TrimSuffix(strings.TrimPrefix(origin, prefix), "."+rest), "/")
}
