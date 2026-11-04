package server

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/hub"
	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/ids"
	"github.com/ZaneL1u/remote-webview-debugger/gateway/internal/store"
	"github.com/coder/websocket"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type fixture struct {
	t       *testing.T
	s       *Server
	st      *store.Store
	srv     *httptest.Server
	project *store.Project
	appKey  string
	apiKey  string
	keyID   string

	mu          sync.Mutex
	deviceToken map[string]string // deviceId -> token, like localStorage
}

// openStore uses Postgres when RWD_TEST_DATABASE_URL is set (each test gets
// a fresh schema), SQLite otherwise.
func openStore(t *testing.T) *store.Store {
	if dsn := os.Getenv("RWD_TEST_DATABASE_URL"); dsn != "" {
		schema := "t_" + strings.ToLower(ids.Secret(6))
		admin, err := sql.Open("pgx", dsn)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := admin.Exec("CREATE SCHEMA " + schema); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { admin.Exec("DROP SCHEMA " + schema + " CASCADE"); admin.Close() })
		st, err := store.Open(dsn + "&search_path=" + schema)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { st.Close() })
		return st
	}
	st, err := store.Open(filepath.Join(t.TempDir(), "rwd.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return st
}

func setup(t *testing.T, policy string) *fixture {
	t.Helper()
	ctx := context.Background()
	st := openStore(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s, err := New(ctx, Config{AdminEmail: "owner@test", AdminPassword: "password1", Version: "test"}, st, log)
	if err != nil {
		t.Fatal(err)
	}
	p, err := st.CreateProject(ctx, "demo", nil)
	if err != nil {
		t.Fatal(err)
	}
	if policy != "" {
		raw := json.RawMessage(policy)
		if p, err = st.UpdateProject(ctx, p.ID, store.ProjectPatch{Policy: &raw}); err != nil {
			t.Fatal(err)
		}
	}
	k, plain, err := st.CreateAPIKey(ctx, s.pepper, store.NewKey{Name: "bot", MaxLevel: store.LevelAdvanced})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	return &fixture{t: t, s: s, st: st, srv: srv, project: p, appKey: p.AppKey, apiKey: plain, keyID: k.ID, deviceToken: map[string]string{}}
}

// fakePage speaks the page side of the protocol and answers RPCs.
type fakePage struct {
	ws       *websocket.Conn
	welcome  map[string]any
	controls chan map[string]any
	tasks    chan map[string]any
	requests chan map[string]any
	devtools chan map[string]any // devtools on/off
	cdp      chan map[string]any // CDP commands relayed to the page
	closed   chan websocket.StatusCode
	decide   func(req map[string]any) any // attach_request -> level (string) or nil
}

type pageOpts struct {
	device, pageID, url, title, opener, resume, invite string
	noToken                                            bool
	decide                                             func(map[string]any) any
}

func approveAs(level string) func(map[string]any) any {
	return func(map[string]any) any { return level }
}

func (f *fixture) page(o pageOpts) *fakePage {
	f.t.Helper()
	if o.device == "" {
		o.device = "dev-1"
	}
	if o.url == "" {
		o.url = "https://shop.test/" + o.pageID
	}
	ctx := context.Background()
	ws, _, err := websocket.Dial(ctx, strings.Replace(f.srv.URL, "http", "ws", 1)+"/v1/page?key="+f.appKey, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { ws.CloseNow() })
	f.mu.Lock()
	token := f.deviceToken[o.device]
	f.mu.Unlock()
	if o.noToken {
		token = ""
	}
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "deviceId": o.device, "pageId": o.pageID, "openerId": o.opener,
		"userId": "u1", "page": map[string]string{"url": o.url, "title": o.title, "visibility": "visible"},
		"device": map[string]any{"platform": "ios", "ua": "test"}, "deviceToken": token, "resume": o.resume, "invite": o.invite})
	ws.Write(ctx, websocket.MessageText, hello)
	p := &fakePage{ws: ws, controls: make(chan map[string]any, 16), tasks: make(chan map[string]any, 8), requests: make(chan map[string]any, 4),
		devtools: make(chan map[string]any, 8), cdp: make(chan map[string]any, 8), closed: make(chan websocket.StatusCode, 1), decide: o.decide}
	ready := make(chan struct{})
	go func() {
		for {
			_, data, err := ws.Read(ctx)
			if err != nil {
				p.closed <- websocket.CloseStatus(err)
				return
			}
			var m map[string]any
			json.Unmarshal(data, &m)
			switch {
			case m["t"] == "welcome":
				p.welcome = m
				if tok, ok := m["deviceToken"].(string); ok {
					f.mu.Lock()
					f.deviceToken[o.device] = tok
					f.mu.Unlock()
				}
				close(ready)
			case m["t"] == "control":
				p.controls <- m
			case m["t"] == "task":
				p.tasks <- m
			case m["t"] == "devtools":
				p.devtools <- m
			case m["t"] == "cdp":
				// Answer the command for its session, then an event for every session.
				var cmd map[string]any
				json.Unmarshal([]byte(m["m"].(string)), &cmd)
				p.cdp <- cmd
				answer, _ := json.Marshal(map[string]any{"id": cmd["id"], "result": map[string]any{"method": cmd["method"]}})
				b, _ := json.Marshal(map[string]any{"t": "cdp", "s": m["s"], "m": string(answer)})
				ws.Write(ctx, websocket.MessageText, b)
				b, _ = json.Marshal(map[string]any{"t": "cdp", "m": `{"method":"DOM.documentUpdated","params":{}}`})
				ws.Write(ctx, websocket.MessageText, b)
			case m["t"] == "attach_request":
				select {
				case p.requests <- m:
				default:
				}
				if p.decide != nil {
					b, _ := json.Marshal(map[string]any{"t": "attach_decision", "requestId": m["requestId"], "level": p.decide(m)})
					ws.Write(ctx, websocket.MessageText, b)
				}
			case m["method"] != nil:
				method := m["method"].(string)
				result := map[string]any{}
				if method == "rwd.snapshot" {
					result = map[string]any{"url": o.url, "title": o.title, "snapshot": `- button "提交" [ref=e1]`}
				}
				b, _ := json.Marshal(map[string]any{"id": m["id"], "result": result})
				ws.Write(ctx, websocket.MessageText, b)
			}
		}
	}()
	select {
	case <-ready:
	case code := <-p.closed:
		p.closed <- code
		return p
	case <-time.After(2 * time.Second):
		f.t.Fatal("no welcome")
	}
	return p
}

func (p *fakePage) send(t *testing.T, v any) {
	b, _ := json.Marshal(v)
	if err := p.ws.Write(context.Background(), websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
}

func (p *fakePage) closeCode(t *testing.T) websocket.StatusCode {
	t.Helper()
	select {
	case c := <-p.closed:
		return c
	case <-time.After(2 * time.Second):
		t.Fatal("connection not closed")
	}
	return 0
}

type bearerRT struct{ token string }

func (b bearerRT) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func (f *fixture) mcpWith(key string) (*mcp.ClientSession, error) {
	c := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	sess, err := c.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint: f.srv.URL + "/v1/mcp", HTTPClient: &http.Client{Transport: bearerRT{key}},
	}, nil)
	if err == nil {
		f.t.Cleanup(func() { sess.Close() })
	}
	return sess, err
}

func (f *fixture) mcp() *mcp.ClientSession {
	f.t.Helper()
	sess, err := f.mcpWith(f.apiKey)
	if err != nil {
		f.t.Fatal(err)
	}
	return sess
}

func callText(t *testing.T, s *mcp.ClientSession, name string, args map[string]any) (string, bool) {
	t.Helper()
	res, err := s.CallTool(context.Background(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	var b strings.Builder
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok {
			b.WriteString(tc.Text)
		}
	}
	return b.String(), res.IsError
}

func expectControl(t *testing.T, p *fakePage, want string) map[string]any {
	t.Helper()
	select {
	case got := <-p.controls:
		if got["state"] != want {
			t.Fatalf("control = %v, want %s", got["state"], want)
		}
		return got
	case <-time.After(3 * time.Second):
		t.Fatalf("no control %s", want)
	}
	return nil
}

// --- console client ---

type console struct {
	t      *testing.T
	base   string
	client *http.Client
}

func (f *fixture) login(email, password string) *console {
	f.t.Helper()
	jar, _ := cookiejar.New(nil)
	c := &console{t: f.t, base: f.srv.URL + "/v1/api", client: &http.Client{Jar: jar}}
	if code, body := c.do("POST", "/auth/login", map[string]string{"email": email, "password": password}); code != 200 {
		f.t.Fatalf("login %s: %d %s", email, code, body)
	}
	return c
}

func (c *console) do(method, path string, body any) (int, map[string]any) {
	c.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = strings.NewReader(string(b))
	}
	req, _ := http.NewRequest(method, c.base+path, rd)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-RWD-CSRF", "1")
	res, err := c.client.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

// --- tests ---

func TestAgentFlow(t *testing.T) {
	f := setup(t, "")
	p1 := f.page(pageOpts{pageID: "page1", title: "列表", decide: approveAs("interact")})
	code := p1.welcome["deviceCode"].(string)
	s := f.mcp()

	if out, _ := callText(t, s, "list_devices", nil); !strings.Contains(out, code) {
		t.Fatalf("list_devices missing device: %s", out)
	}
	// Device codes are matched loosely; the project asks the user first.
	out, isErr := callText(t, s, "connect_device", map[string]any{"device": strings.ToLower(strings.ReplaceAll(code, "-", ""))})
	if isErr || !strings.Contains(out, "interact") {
		t.Fatalf("connect: %s", out)
	}
	if ctl := expectControl(t, p1, hub.ControlObserve); ctl["level"] != "interact" {
		t.Fatalf("control level = %v", ctl["level"])
	}

	out, _ = callText(t, s, "take_snapshot", nil)
	if !strings.Contains(out, "[ref=e1]") || !strings.Contains(out, "不可信") {
		t.Fatalf("snapshot: %s", out)
	}
	if out, isErr := callText(t, s, "click", map[string]any{"ref": "e1"}); isErr {
		t.Fatalf("click: %s", out)
	}
	expectControl(t, p1, hub.ControlAgent)

	// Granted interact, so advanced tools are refused even though the key allows them.
	if out, isErr := callText(t, s, "evaluate_script", map[string]any{"function": "() => 1"}); !isErr || !strings.Contains(out, "advanced") {
		t.Fatalf("evaluate at interact: %s", out)
	}

	// A page opened from p1 (same device, carries the device token) is followed.
	f.page(pageOpts{pageID: "page2", title: "结算", opener: "page1"})
	time.Sleep(100 * time.Millisecond)
	out, _ = callText(t, s, "list_pages", nil)
	if !strings.Contains(out, "p2「结算」") || !strings.Contains(out, "由 p1 打开") || !strings.Contains(out, "已自动切换到 p2") {
		t.Fatalf("list_pages: %s", out)
	}

	p1.send(t, map[string]string{"t": "control", "action": "takeover"})
	expectControl(t, p1, hub.ControlUser)
	if out, isErr := callText(t, s, "click", map[string]any{"ref": "e1"}); !isErr || !strings.Contains(out, "接管") {
		t.Fatalf("click during takeover: %s", out)
	}
	go func() {
		time.Sleep(200 * time.Millisecond)
		p1.send(t, map[string]string{"t": "control", "action": "handback"})
	}()
	if out, isErr := callText(t, s, "wait_for_control", map[string]any{"timeoutSec": 5}); isErr {
		t.Fatalf("wait_for_control: %s", out)
	}

	out, isErr = callText(t, s, "batch_actions", map[string]any{"actions": []map[string]any{
		{"tool": "click", "args": map[string]any{"ref": "e1"}}, {"tool": "fill", "args": map[string]any{"ref": "e1", "value": "x"}},
	}})
	if isErr || strings.Count(out, "完成") != 2 {
		t.Fatalf("batch: %s", out)
	}

	p1.send(t, map[string]string{"t": "control", "action": "end"})
	time.Sleep(100 * time.Millisecond)
	out, isErr = callText(t, s, "take_snapshot", nil)
	if !isErr || !strings.Contains(out, "用户结束了调试") {
		t.Fatalf("after end: %s", out)
	}

	// Everything above is in the audit log, without page content.
	f.s.flushAudit()
	events, _ := f.st.Audit(context.Background(), store.AuditQuery{ProjectID: f.project.ID, Limit: 200})
	seen := map[string]bool{}
	for _, e := range events {
		seen[e.Action] = true
		if strings.Contains(mustJSONTest(e.Detail), "提交") {
			t.Fatalf("audit leaked page content: %+v", e)
		}
	}
	for _, a := range []string{"attach.request", "attach.approve", "attach.start", "rpc", "policy.denied", "control.takeover", "control.end", "attach.end"} {
		if !seen[a] {
			t.Errorf("audit missing %s (have %v)", a, seen)
		}
	}
}

func mustJSONTest(v any) string { b, _ := json.Marshal(v); return string(b) }

// B6.3: without the user approving on the device, no key gets page data.
func TestApprovalDeniedAndLockout(t *testing.T) {
	f := setup(t, "")
	p := f.page(pageOpts{pageID: "page1", decide: func(map[string]any) any { return nil }})
	code := p.welcome["deviceCode"].(string)
	s := f.mcp()
	for i := 0; i < 3; i++ {
		if out, isErr := callText(t, s, "connect_device", map[string]any{"device": code}); !isErr || !strings.Contains(out, "拒绝") {
			t.Fatalf("connect %d: %s", i, out)
		}
	}
	if out, isErr := callText(t, s, "connect_device", map[string]any{"device": code}); !isErr || !strings.Contains(out, "多次拒绝") {
		t.Fatalf("lockout: %s", out)
	}
	if out, isErr := callText(t, s, "take_snapshot", nil); !isErr {
		t.Fatalf("snapshot without approval: %s", out)
	}
}

// B6.3: approving only "observe" keeps interaction out (gateway side; the page
// enforces the same table).
func TestObserveOnly(t *testing.T) {
	f := setup(t, "")
	p := f.page(pageOpts{pageID: "page1", decide: approveAs("observe")})
	s := f.mcp()
	callText(t, s, "connect_device", map[string]any{"device": p.welcome["deviceCode"]})
	if out, isErr := callText(t, s, "take_snapshot", nil); isErr {
		t.Fatalf("snapshot: %s", out)
	}
	if out, isErr := callText(t, s, "click", map[string]any{"ref": "e1"}); !isErr || !strings.Contains(out, "interact") {
		t.Fatalf("click at observe: %s", out)
	}
}

func TestApprovalNone(t *testing.T) {
	f := setup(t, `{"approval":"none","maxLevel":"advanced"}`)
	p := f.page(pageOpts{pageID: "page1"}) // no decide: must not be asked
	s := f.mcp()
	out, isErr := callText(t, s, "connect_device", map[string]any{"device": p.welcome["deviceCode"], "level": "advanced"})
	if isErr || !strings.Contains(out, "advanced") {
		t.Fatalf("connect: %s", out)
	}
	if out, isErr := callText(t, s, "evaluate_script", map[string]any{"function": "() => 1"}); isErr {
		t.Fatalf("evaluate at advanced: %s", out)
	}
}

// B6.3: an app key alone cannot join someone else's device.
func TestDeviceTokenAndResume(t *testing.T) {
	f := setup(t, "")
	p := f.page(pageOpts{pageID: "page1"})
	resume := p.welcome["resume"].(string)
	if p.welcome["deviceToken"] == nil {
		t.Fatal("first page should be issued a device token")
	}
	intruder := f.page(pageOpts{pageID: "evil", noToken: true})
	if code := intruder.closeCode(t); code != 4401 {
		t.Fatalf("no token: close %d, want 4401", code)
	}
	// Claiming an existing pageId needs its resume token.
	p.ws.Close(websocket.StatusNormalClosure, "")
	time.Sleep(50 * time.Millisecond)
	hijack := f.page(pageOpts{pageID: "page1", resume: "wrong"})
	if code := hijack.closeCode(t); code != 4409 {
		t.Fatalf("wrong resume: close %d, want 4409", code)
	}
	back := f.page(pageOpts{pageID: "page1", resume: resume})
	if back.welcome == nil || back.welcome["label"] != "p1" {
		t.Fatalf("resume with token: %+v", back.welcome)
	}
}

// A phase 1 SDK (no deviceToken field in hello) must not be issued a token it
// cannot keep, or the device's next phase 2 page would be locked out.
func TestLegacySDKNotIssuedToken(t *testing.T) {
	f := setup(t, "")
	ctx := context.Background()
	ws, _, err := websocket.Dial(ctx, strings.Replace(f.srv.URL, "http", "ws", 1)+"/v1/page?key="+f.appKey, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	ws.Write(ctx, websocket.MessageText, []byte(`{"t":"hello","v":1,"deviceId":"old-dev","pageId":"old1","page":{"url":"https://shop.test/","title":"","visibility":"visible"},"device":{}}`))
	_, data, err := ws.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var welcome map[string]any
	json.Unmarshal(data, &welcome)
	if welcome["t"] != "welcome" || welcome["deviceToken"] != nil {
		t.Fatalf("legacy welcome: %s", data)
	}
	p := f.page(pageOpts{device: "old-dev", pageID: "new1"})
	if p.welcome == nil || p.welcome["deviceToken"] == nil {
		t.Fatalf("phase 2 page after legacy page should get the token: %+v", p.welcome)
	}
	if again := f.page(pageOpts{device: "old-dev", pageID: "x", noToken: true}); again.closeCode(t) != 4401 {
		t.Fatal("token not enforced once issued")
	}
}

func TestQuota(t *testing.T) {
	f := setup(t, `{"maxOnlineDevices":1}`)
	f.page(pageOpts{device: "dev-a", pageID: "a1"})
	f.page(pageOpts{device: "dev-a", pageID: "a2"}) // same device: fine
	over := f.page(pageOpts{device: "dev-b", pageID: "b1"})
	if code := over.closeCode(t); code != 4429 {
		t.Fatalf("quota: close %d, want 4429", code)
	}
}

func TestDeviceInvite(t *testing.T) {
	f := setup(t, "")
	c := f.login("owner@test", "password1")
	code, inv := c.do("POST", "/projects/"+f.project.ID+"/invites", map[string]any{"note": "订单 #123", "url": "https://shop.test/help"})
	if code != 200 {
		t.Fatalf("create invite: %d %v", code, inv)
	}
	link := inv["link"].(string)
	token := link[strings.Index(link, "rwd_invite=")+len("rwd_invite="):]
	p := f.page(pageOpts{pageID: "page1", invite: token})
	if p.welcome["help"] != true {
		t.Fatalf("invited device should be in help: %+v", p.welcome)
	}
	// One-time use.
	again := f.page(pageOpts{device: "dev-2", pageID: "x", invite: token})
	if again.welcome["help"] == true {
		t.Fatal("invite reused")
	}
}

func TestKeyExpiryAndIP(t *testing.T) {
	f := setup(t, "")
	ctx := context.Background()
	past := time.Now().Add(-time.Hour).UnixMilli()
	_, expired, _ := f.st.CreateAPIKey(ctx, f.s.pepper, store.NewKey{Name: "old", ExpiresAt: &past})
	if _, err := f.mcpWith(expired); err == nil {
		t.Fatal("expired key accepted")
	}
	_, ipKey, _ := f.st.CreateAPIKey(ctx, f.s.pepper, store.NewKey{Name: "ip", IPAllowlist: []string{"10.0.0.0/8"}})
	if _, err := f.mcpWith(ipKey); err == nil {
		t.Fatal("key used from outside its IP allowlist")
	}
	_, okKey, _ := f.st.CreateAPIKey(ctx, f.s.pepper, store.NewKey{Name: "ok", IPAllowlist: []string{"127.0.0.1"}})
	if _, err := f.mcpWith(okKey); err != nil {
		t.Fatalf("allowed key rejected: %v", err)
	}
}

// B6.3: revoking a key ends its access at once.
func TestRevoke(t *testing.T) {
	f := setup(t, `{"approval":"none"}`)
	p := f.page(pageOpts{pageID: "page1"})
	s := f.mcp()
	callText(t, s, "connect_device", map[string]any{"device": p.welcome["deviceCode"]})
	expectControl(t, p, hub.ControlObserve)
	c := f.login("owner@test", "password1")
	if code, _ := c.do("DELETE", "/keys/"+f.keyID, nil); code != 200 {
		t.Fatalf("revoke: %d", code)
	}
	expectControl(t, p, hub.ControlNone)
	if _, err := s.CallTool(context.Background(), &mcp.CallToolParams{Name: "take_snapshot"}); err == nil {
		t.Fatal("revoked key still works")
	}
}

func TestMembersAndRoles(t *testing.T) {
	f := setup(t, "")
	owner := f.login("owner@test", "password1")
	code, m := owner.do("POST", "/members", map[string]string{"email": "dev@test.com", "name": "开发", "role": "member"})
	if code != 200 {
		t.Fatalf("invite: %d %v", code, m)
	}
	token := m["inviteUrl"].(string)[strings.LastIndex(m["inviteUrl"].(string), "/")+1:]
	jar, _ := cookiejar.New(nil)
	member := &console{t: t, base: f.srv.URL + "/v1/api", client: &http.Client{Jar: jar}}
	if code, body := member.do("POST", "/invites/"+token+"/accept", map[string]string{"password": "memberpass"}); code != 200 {
		t.Fatalf("accept: %d %v", code, body)
	}
	if code, me := member.do("GET", "/me", nil); code != 200 || me["role"] != "member" {
		t.Fatalf("me: %d %v", code, me)
	}
	// Members can read but not create keys or change policy.
	if code, _ := member.do("GET", "/projects/"+f.project.ID+"/devices", nil); code != 200 {
		t.Fatalf("member read: %d", code)
	}
	if code, _ := member.do("POST", "/projects/"+f.project.ID+"/keys", map[string]string{"name": "x"}); code != 403 {
		t.Fatalf("member create key: %d, want 403", code)
	}
	if code, _ := member.do("PATCH", "/projects/"+f.project.ID, map[string]any{"policy": map[string]any{"approval": "none"}}); code != 403 {
		t.Fatalf("member policy: %d, want 403", code)
	}
	// The last owner cannot be demoted.
	users, _ := f.st.Users(context.Background())
	for _, u := range users {
		if u.Role == store.RoleOwner {
			if code, _ := owner.do("PATCH", "/members/"+u.ID, map[string]string{"role": "admin"}); code != 409 {
				t.Fatalf("demote last owner: %d, want 409", code)
			}
		}
	}
	// Invalid regex in a mask rule is rejected.
	if code, _ := owner.do("PATCH", "/projects/"+f.project.ID, map[string]any{"policy": map[string]any{"maskPatterns": []map[string]string{{"name": "坏", "regex": "("}}}}); code != 400 {
		t.Fatalf("bad regex: %d, want 400", code)
	}
}

func TestAuth(t *testing.T) {
	f := setup(t, "")
	post := func(path, body string, hdr map[string]string) int {
		req, _ := http.NewRequest("POST", f.srv.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	if got := post("/v1/api/auth/login", `{"email":"owner@test","password":"nope"}`, nil); got != 401 {
		t.Fatalf("bad password: %d", got)
	}
	if got := post("/v1/api/projects", `{"name":"x"}`, map[string]string{"X-RWD-CSRF": "1"}); got != 401 {
		t.Fatalf("no session: %d", got)
	}
	if got := post("/v1/mcp", `{}`, map[string]string{"Authorization": "Bearer rwd_sk_live_wrong"}); got != 401 {
		t.Fatalf("bad api key: %d", got)
	}
	res, err := http.Get(f.srv.URL + "/v1/page?key=nope")
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 401 {
		t.Fatalf("bad app key: %d", res.StatusCode)
	}
	c := f.login("owner@test", "password1")
	if code, _ := c.do("POST", "/projects", nil); code == 403 {
		t.Fatal("csrf header sent but rejected")
	}
}

func TestStreamAndMetrics(t *testing.T) {
	f := setup(t, "")
	c := f.login("owner@test", "password1")
	req, _ := http.NewRequest("GET", f.srv.URL+"/v1/api/stream?project="+f.project.ID, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	res, err := c.client.Do(req.WithContext(ctx))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	f.page(pageOpts{pageID: "page1", title: "列表"})
	sc := bufio.NewScanner(res.Body)
	got := ""
	for sc.Scan() {
		if line := sc.Text(); strings.HasPrefix(line, "event: device") {
			got = line
			break
		}
	}
	if got == "" {
		t.Fatalf("no device event: %v", errors.Join(sc.Err(), ctx.Err()))
	}
	mres, err := http.Get(f.srv.URL + "/v1/metrics")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(mres.Body)
	mres.Body.Close()
	if !strings.Contains(string(body), "rwd_online_devices{project=") || !strings.Contains(string(body), "rwd_ws_connections 1") {
		t.Fatalf("metrics: %s", body)
	}
}

func TestOriginMatches(t *testing.T) {
	cases := []struct {
		pattern, origin string
		want            bool
	}{
		{"https://m.example.com", "https://m.example.com", true},
		{"https://*.example.com", "https://m.example.com", true},
		{"https://*.example.com", "https://a.b.example.com", true},
		{"https://*.example.com", "https://example.com", false},
		{"https://*.example.com", "http://m.example.com", false},
		{"https://*.example.com", "https://evil-example.com", false},
	}
	for _, c := range cases {
		if got := originMatches(c.pattern, c.origin); got != c.want {
			t.Errorf("originMatches(%q, %q) = %v", c.pattern, c.origin, got)
		}
	}
}

func TestDeviceListAndStatus(t *testing.T) {
	f := setup(t, "")
	f.page(pageOpts{device: "dev-old", pageID: "a"})
	time.Sleep(5 * time.Millisecond)
	f.page(pageOpts{device: "dev-new", pageID: "b"})
	c := f.login("owner@test", "password1")

	code, body := c.do("GET", "/devices?pageSize=1", nil)
	if code != 200 || body["total"].(float64) != 2 || len(body["devices"].([]any)) != 1 {
		t.Fatalf("devices: %d %v", code, body)
	}
	first := body["devices"].([]any)[0].(map[string]any)
	if first["id"] != "dev-new" || first["projectName"] != "demo" || first["onlineSince"] == nil {
		t.Fatalf("newest connection first, with project name: %v", first)
	}
	if code, body = c.do("GET", "/devices?q=DEV-OLD", nil); code != 200 || body["total"].(float64) != 1 {
		t.Fatalf("search: %v", body)
	}
	if code, body = c.do("GET", "/devices?status=all&q=dev-&page=2&pageSize=1", nil); code != 200 || body["total"].(float64) != 2 || len(body["devices"].([]any)) != 1 {
		t.Fatalf("all, paged: %v", body)
	}
	code, st := c.do("GET", "/status", nil)
	if code != 200 || st["onlineDevices"].(float64) != 2 || st["totalDevices"].(float64) != 2 || st["db"] == nil {
		t.Fatalf("status: %v", st)
	}
}

func TestSetTask(t *testing.T) {
	f := setup(t, `{"approval":"none"}`)
	p := f.page(pageOpts{pageID: "page1"})
	s := f.mcp()
	callText(t, s, "connect_device", map[string]any{"device": p.welcome["deviceCode"]})
	out, isErr := callText(t, s, "set_task", map[string]any{"title": "周数据与反馈排查",
		"steps": []string{"找到周切换的功能", "切换到上一周", "读取完整周进度信息", "查找吐槽与建议"}, "current": 1})
	if isErr || !strings.Contains(out, "第 2/4 步「切换到上一周」") {
		t.Fatalf("set_task: %s", out)
	}
	select {
	case m := <-p.tasks:
		task := m["task"].(map[string]any)
		if task["title"] != "周数据与反馈排查" || task["current"].(float64) != 1 || len(task["steps"].([]any)) != 4 || task["agent"] != "bot" {
			t.Fatalf("task message: %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no task message")
	}
	// A page that connects later gets it in welcome.
	p2 := f.page(pageOpts{pageID: "page2"})
	if p2.welcome["task"] == nil {
		t.Fatalf("welcome without task: %v", p2.welcome)
	}
	callText(t, s, "disconnect_device", nil)
	select {
	case m := <-p.tasks:
		if m["task"] != nil {
			t.Fatalf("task not cleared: %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("task not cleared on disconnect")
	}
}

// One phone opening pages of two integrations is one device: one code, the
// same device token, and any API key reaches it. The stricter project decides
// whether the user is asked.
func TestDeviceAcrossProjects(t *testing.T) {
	f := setup(t, `{"approval":"none","maxLevel":"advanced"}`)
	other, err := f.st.CreateProject(context.Background(), "learning", nil) // default: ask, interact
	if err != nil {
		t.Fatal(err)
	}
	shop := f.page(pageOpts{pageID: "a"})
	f.appKey = other.AppKey
	learning := f.page(pageOpts{pageID: "b", decide: approveAs("interact")})
	if learning.welcome == nil || learning.welcome["deviceCode"] != shop.welcome["deviceCode"] {
		t.Fatalf("second project: %+v, want code %v", learning.welcome, shop.welcome["deviceCode"])
	}
	if learning.welcome["deviceToken"] != nil {
		t.Fatal("the device already holds a token; the second project must not issue another")
	}
	code := shop.welcome["deviceCode"].(string)

	s := f.mcp()
	out, _ := callText(t, s, "list_devices", nil)
	if strings.Count(out, code) != 1 {
		t.Fatalf("list_devices should show the device once:\n%s", out)
	}
	out, isErr := callText(t, s, "connect_device", map[string]any{"device": code, "level": "advanced"})
	if isErr || !strings.Contains(out, "interact") {
		t.Fatalf("connect: %s (want interact: the stricter project caps the level)", out)
	}
	select {
	case <-learning.requests:
	default:
		t.Fatal("the stricter project asks the user first")
	}
	if !strings.Contains(out, "https://shop.test/a") || !strings.Contains(out, "https://shop.test/b") {
		t.Fatalf("both projects' pages belong to the device:\n%s", out)
	}
}

// Databases from before devices and keys were global are rebuilt: a device
// seen in two projects becomes one (latest code, earliest first sighting, no
// device token), and keys outlive the project they were created in.
func TestMigrateGlobalDevices(t *testing.T) {
	if os.Getenv("RWD_TEST_DATABASE_URL") != "" {
		t.Skip("the old schema is built with SQLite")
	}
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	for _, st := range []string{
		`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, app_key TEXT NOT NULL UNIQUE,
			allowed_origins TEXT NOT NULL DEFAULT '[]', disabled INTEGER NOT NULL DEFAULT 0,
			created_at BIGINT NOT NULL, policy TEXT NOT NULL DEFAULT '', invite_url TEXT NOT NULL DEFAULT '')`,
		`CREATE TABLE api_keys (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			name TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at BIGINT NOT NULL,
			last_used_at BIGINT, revoked_at BIGINT, max_level TEXT NOT NULL DEFAULT 'interact', expires_at BIGINT,
			ip_allowlist TEXT NOT NULL DEFAULT '[]')`,
		`CREATE TABLE devices (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, device_id TEXT NOT NULL,
			code TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL DEFAULT '', platform TEXT NOT NULL DEFAULT '',
			ua TEXT NOT NULL DEFAULT '', app TEXT NOT NULL DEFAULT '', first_seen BIGINT NOT NULL,
			last_seen BIGINT NOT NULL, token_hash TEXT NOT NULL DEFAULT '', PRIMARY KEY (project_id, device_id))`,
		`INSERT INTO projects (id, name, app_key, created_at) VALUES ('p1', 'shop', 'k1', 1), ('p2', 'learning', 'k2', 2)`,
		`INSERT INTO api_keys (id, project_id, name, prefix, hash, created_at) VALUES ('key1', 'p1', 'bot', 'rwd_sk_live_abcd', 'h1', 1)`,
		`INSERT INTO devices (project_id, device_id, code, first_seen, last_seen, token_hash) VALUES
			('p1', 'phone', 'AAAA-AAAA', 10, 100, 't1'), ('p2', 'phone', 'BBBB-BBBB', 50, 200, 't2'),
			('p1', 'tablet', 'CCCC-CCCC', 5, 5, 't3')`,
	} {
		if _, err := db.Exec(st); err != nil {
			t.Fatalf("%v: %s", err, st[:40])
		}
	}
	db.Close()

	st, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	phone, err := st.Device(ctx, "phone")
	if err != nil {
		t.Fatal(err)
	}
	if phone.Code != "BBBB-BBBB" || phone.ProjectID != "p2" || phone.FirstSeen != 10 || phone.TokenHash != "" {
		t.Fatalf("merged phone: %+v", phone)
	}
	if tablet, err := st.Device(ctx, "tablet"); err != nil || tablet.TokenHash != "t3" {
		t.Fatalf("a device of one project keeps its token: %+v %v", tablet, err)
	}
	if n, _ := st.CountDevices(ctx); n != 2 {
		t.Fatalf("devices: %d, want 2", n)
	}
	if err := st.DeleteProject(ctx, "p1"); err != nil {
		t.Fatal(err)
	}
	if keys, _ := st.APIKeys(ctx); len(keys) != 1 {
		t.Fatalf("keys after deleting their old project: %d, want 1", len(keys))
	}
	if _, err := st.Device(ctx, "tablet"); err != nil {
		t.Fatalf("devices outlive projects: %v", err)
	}
	// Reopening does not rebuild again.
	st.Close()
	if st, err = store.Open(path); err != nil {
		t.Fatal(err)
	}
}

// --- DevTools for people (docs/protocol.md §13) ---

func (f *fixture) dialDevtools(t *testing.T, ticket string) *websocket.Conn {
	t.Helper()
	ws, _, err := websocket.Dial(context.Background(), strings.Replace(f.srv.URL, "http", "ws", 1)+"/v1/devtools?ticket="+ticket,
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{f.srv.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.CloseNow() })
	return ws
}

func readJSON(t *testing.T, ws *websocket.Conn) (map[string]any, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, data, err := ws.Read(ctx)
	if err != nil {
		return nil, err
	}
	var m map[string]any
	json.Unmarshal(data, &m)
	return m, nil
}

func expectClosed(t *testing.T, ws *websocket.Conn, want websocket.StatusCode) {
	t.Helper()
	for {
		if _, err := readJSON(t, ws); err != nil {
			if got := websocket.CloseStatus(err); got != want {
				t.Fatalf("close code %d (%v), want %d", got, err, want)
			}
			return
		}
	}
}

func TestDevtools(t *testing.T) {
	f := setup(t, "")
	owner := f.login("owner@test", "password1")
	p := f.page(pageOpts{pageID: "page1", title: "结算", decide: approveAs("advanced")})

	code, g := owner.do("POST", "/devices/dev-1/devtools", map[string]string{"page": "p1"})
	if code != 200 || g["ticket"] == nil || !strings.HasPrefix(g["frontendUrl"].(string), "/devtools/chii_app.html?ws=") {
		t.Fatalf("open: %d %v", code, g)
	}
	select {
	case req := <-p.requests:
		if req["purpose"] != "devtools" {
			t.Fatalf("attach_request purpose = %v", req["purpose"])
		}
	default:
		t.Fatal("the user was not asked")
	}

	ws := f.dialDevtools(t, g["ticket"].(string))
	on := <-p.devtools
	if on["on"] != true || on["s"] != g["session"] {
		t.Fatalf("devtools on: %v (session %v)", on, g["session"])
	}
	cmd, _ := json.Marshal(map[string]any{"id": 7, "method": "DOM.getDocument"})
	ws.Write(context.Background(), websocket.MessageText, cmd)
	if got := <-p.cdp; got["method"] != "DOM.getDocument" || got["id"] != float64(7) {
		t.Fatalf("relayed command: %v", got)
	}
	answer, err := readJSON(t, ws)
	if err != nil || answer["id"] != float64(7) {
		t.Fatalf("answer: %v %v", answer, err)
	}
	if ev, err := readJSON(t, ws); err != nil || ev["method"] != "DOM.documentUpdated" {
		t.Fatalf("event: %v %v", ev, err)
	}
	if _, d := owner.do("GET", "/devices/dev-1", nil); len(d["devtools"].([]any)) != 1 {
		t.Fatalf("device devtools: %v", d["devtools"])
	}

	// A ticket works once.
	expectClosed(t, f.dialDevtools(t, g["ticket"].(string)), 4100)

	// Approved once: a second window does not ask again.
	code, g2 := owner.do("POST", "/devices/dev-1/devtools", map[string]string{"page": "p1"})
	if code != 200 {
		t.Fatalf("second open: %d %v", code, g2)
	}
	select {
	case <-p.requests:
		t.Fatal("asked again within the approval")
	default:
	}

	// The user ends debugging: windows close, the approval is gone.
	p.send(t, map[string]string{"t": "control", "action": "end"})
	expectClosed(t, ws, 4403)
	if off := <-p.devtools; off["on"] != false {
		t.Fatalf("devtools off: %v", off)
	}
	owner.do("POST", "/devices/dev-1/devtools", map[string]string{"page": "p1"})
	select {
	case <-p.requests:
	default:
		t.Fatal("not asked after the user ended debugging")
	}

	// A reload ends the window on the old connection.
	code, g3 := owner.do("POST", "/devices/dev-1/devtools", nil) // the page the user is looking at
	if code != 200 {
		t.Fatalf("open focused: %d %v", code, g3)
	}
	ws3 := f.dialDevtools(t, g3["ticket"].(string))
	<-p.devtools
	p.ws.Close(websocket.StatusNormalClosure, "reload")
	expectClosed(t, ws3, 4100)
}

func TestDevtoolsDenied(t *testing.T) {
	f := setup(t, "")
	owner := f.login("owner@test", "password1")
	f.page(pageOpts{pageID: "page1", decide: func(map[string]any) any { return nil }})
	if code, body := owner.do("POST", "/devices/dev-1/devtools", nil); code != 403 || body["error"].(map[string]any)["code"] != "denied" {
		t.Fatalf("denied: %d %v", code, body)
	}

	// Members (read-only) cannot open DevTools.
	_, m := owner.do("POST", "/members", map[string]string{"email": "dev@test.com", "name": "开发", "role": "member"})
	token := m["inviteUrl"].(string)[strings.LastIndex(m["inviteUrl"].(string), "/")+1:]
	jar, _ := cookiejar.New(nil)
	member := &console{t: t, base: f.srv.URL + "/v1/api", client: &http.Client{Jar: jar}}
	member.do("POST", "/invites/"+token+"/accept", map[string]string{"password": "memberpass"})
	if code, _ := member.do("POST", "/devices/dev-1/devtools", nil); code != 403 {
		t.Fatalf("member: %d, want 403", code)
	}

	// The project can turn DevTools off.
	owner.do("PATCH", "/projects/"+f.project.ID, map[string]any{"policy": map[string]any{"devtools": "off"}})
	if code, body := owner.do("POST", "/devices/dev-1/devtools", nil); code != 403 || body["error"].(map[string]any)["code"] != "forbidden" {
		t.Fatalf("policy off: %d %v", code, body)
	}

	// Without a valid ticket there is no WebSocket.
	expectClosed(t, f.dialDevtools(t, "nope"), 4100)
}

func TestDevtoolsNoApproval(t *testing.T) {
	f := setup(t, `{"approval":"none"}`)
	owner := f.login("owner@test", "password1")
	p := f.page(pageOpts{pageID: "page1"}) // no decide: must not be asked
	if code, g := owner.do("POST", "/devices/dev-1/devtools", nil); code != 200 || g["ticket"] == nil {
		t.Fatalf("open: %d %v", code, g)
	}
	select {
	case <-p.requests:
		t.Fatal("asked although the project needs no approval")
	default:
	}
}
