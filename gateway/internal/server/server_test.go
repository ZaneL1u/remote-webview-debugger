package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/zaneliu/remote-webview-debugger/gateway/internal/hub"
	"github.com/zaneliu/remote-webview-debugger/gateway/internal/store"
)

type fixture struct {
	t      *testing.T
	srv    *httptest.Server
	appKey string
	apiKey string
	keyID  string
}

func setup(t *testing.T) *fixture {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "rwd.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s, err := New(ctx, Config{AdminPassword: "pw", Version: "test"}, st, hub.New(st, log), log)
	if err != nil {
		t.Fatal(err)
	}
	p, err := st.CreateProject(ctx, "demo", nil)
	if err != nil {
		t.Fatal(err)
	}
	k, plain, err := st.CreateAPIKey(ctx, s.pepper, p.ID, "bot")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	return &fixture{t: t, srv: srv, appKey: p.AppKey, apiKey: plain, keyID: k.ID}
}

// fakePage speaks the page side of the protocol and answers RPCs.
type fakePage struct {
	ws       *websocket.Conn
	welcome  map[string]any
	controls chan string
	methods  chan string
}

func (f *fixture) page(pageID, url, title, opener string) *fakePage {
	f.t.Helper()
	ctx := context.Background()
	ws, _, err := websocket.Dial(ctx, strings.Replace(f.srv.URL, "http", "ws", 1)+"/v1/page?key="+f.appKey, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { ws.CloseNow() })
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "deviceId": "dev-1", "pageId": pageID, "openerId": opener,
		"userId": "u1", "page": map[string]string{"url": url, "title": title, "visibility": "visible"},
		"device": map[string]any{"platform": "ios", "ua": "test"}})
	ws.Write(ctx, websocket.MessageText, hello)
	p := &fakePage{ws: ws, controls: make(chan string, 16), methods: make(chan string, 64)}
	ready := make(chan struct{})
	go func() {
		for {
			_, data, err := ws.Read(ctx)
			if err != nil {
				return
			}
			var m map[string]any
			json.Unmarshal(data, &m)
			switch {
			case m["t"] == "welcome":
				p.welcome = m
				close(ready)
			case m["t"] == "control":
				p.controls <- m["state"].(string)
			case m["method"] != nil:
				method := m["method"].(string)
				p.methods <- method
				result := map[string]any{}
				if method == "rwd.snapshot" {
					result = map[string]any{"url": url, "title": title, "snapshot": `- button "提交" [ref=e1]`}
				}
				b, _ := json.Marshal(map[string]any{"id": m["id"], "result": result})
				ws.Write(ctx, websocket.MessageText, b)
			}
		}
	}()
	select {
	case <-ready:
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

type bearerRT struct{ token string }

func (b bearerRT) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func (f *fixture) mcp() *mcp.ClientSession {
	f.t.Helper()
	c := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	sess, err := c.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint: f.srv.URL + "/v1/mcp", HTTPClient: &http.Client{Transport: bearerRT{f.apiKey}},
	}, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { sess.Close() })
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

func expectControl(t *testing.T, p *fakePage, want string) {
	t.Helper()
	select {
	case got := <-p.controls:
		if got != want {
			t.Fatalf("control = %s, want %s", got, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("no control %s", want)
	}
}

func TestAgentFlow(t *testing.T) {
	f := setup(t)
	p1 := f.page("page1", "https://shop.test/list", "列表", "")
	code := p1.welcome["deviceCode"].(string)
	s := f.mcp()

	if out, _ := callText(t, s, "list_devices", nil); !strings.Contains(out, code) {
		t.Fatalf("list_devices missing device: %s", out)
	}
	// Device codes are matched loosely.
	if out, isErr := callText(t, s, "connect_device", map[string]any{"device": strings.ToLower(strings.ReplaceAll(code, "-", ""))}); isErr {
		t.Fatalf("connect: %s", out)
	}
	expectControl(t, p1, hub.ControlObserve)

	out, _ := callText(t, s, "take_snapshot", nil)
	if !strings.Contains(out, "[ref=e1]") || !strings.Contains(out, "不可信") {
		t.Fatalf("snapshot: %s", out)
	}

	// The first interaction locks the page for the user.
	if out, isErr := callText(t, s, "click", map[string]any{"ref": "e1"}); isErr {
		t.Fatalf("click: %s", out)
	}
	expectControl(t, p1, hub.ControlAgent)

	// A page opened from p1 shows up in the delta and is followed.
	f.page("page2", "https://shop.test/checkout", "结算", "page1")
	time.Sleep(100 * time.Millisecond)
	out, _ = callText(t, s, "list_pages", nil)
	if !strings.Contains(out, "p2「结算」") || !strings.Contains(out, "由 p1 打开") || !strings.Contains(out, "已自动切换到 p2") {
		t.Fatalf("list_pages: %s", out)
	}

	// User takes over: actions are refused until they hand back.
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

	// The user ends the session; the agent is told why.
	p1.send(t, map[string]string{"t": "control", "action": "end"})
	time.Sleep(100 * time.Millisecond)
	out, isErr := callText(t, s, "take_snapshot", nil)
	if !isErr || !strings.Contains(out, "用户结束了调试") {
		t.Fatalf("after end: %s", out)
	}
}

func TestAuth(t *testing.T) {
	f := setup(t)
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
	if got := post("/v1/api/auth/login", `{"password":"nope"}`, nil); got != 401 {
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
