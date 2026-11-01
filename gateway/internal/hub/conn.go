package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/zaneliu/remote-webview-debugger/gateway/internal/store"
)

const (
	helloTimeout   = 5 * time.Second
	heartbeatEvery = 25 * time.Second
	pingTimeout    = 10 * time.Second
	sendQueue      = 64
	readLimit      = 16 << 20 // screenshots come back base64 encoded

	followAfterGone = 1500 * time.Millisecond
)

// Conn is one page's WebSocket. Reads happen in Serve; writes go through a
// bounded queue drained by a single writer goroutine, so a slow page never
// blocks the hub.
type Conn struct {
	ws     *websocket.Conn
	send   chan []byte
	ctx    context.Context
	cancel context.CancelFunc

	mu      sync.Mutex
	nextID  int64
	pending map[int64]chan rpcResult
	closed  bool
}

type rpcResult struct {
	result json.RawMessage
	err    error
}

func (c *Conn) push(b []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	select {
	case c.send <- b:
	default:
		// The page is not keeping up; drop it rather than stall everyone.
		c.closeLocked(websocket.StatusTryAgainLater, "slow consumer")
	}
}

func (c *Conn) closeLocked(code websocket.StatusCode, reason string) {
	if c.closed {
		return
	}
	c.closed = true
	for id, ch := range c.pending {
		ch <- rpcResult{err: ErrPageGone}
		delete(c.pending, id)
	}
	c.cancel()
	go c.ws.Close(code, reason)
}

func (c *Conn) writer() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case b := <-c.send:
			ctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
			err := c.ws.Write(ctx, websocket.MessageText, b)
			cancel()
			if err != nil {
				c.mu.Lock()
				c.closeLocked(websocket.StatusGoingAway, "write failed")
				c.mu.Unlock()
				return
			}
		}
	}
}

func (c *Conn) heartbeat() {
	t := time.NewTicker(heartbeatEvery)
	defer t.Stop()
	hb, _ := json.Marshal(map[string]string{"t": "hb"})
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-t.C:
			c.push(hb)
			ctx, cancel := context.WithTimeout(c.ctx, pingTimeout)
			err := c.ws.Ping(ctx)
			cancel()
			if err != nil && c.ctx.Err() == nil {
				c.mu.Lock()
				c.closeLocked(websocket.StatusGoingAway, "ping timeout")
				c.mu.Unlock()
				return
			}
		}
	}
}

// call sends one RPC and waits for its answer.
func (c *Conn) call(ctx context.Context, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, ErrPageGone
	}
	c.nextID++
	id := c.nextID
	ch := make(chan rpcResult, 1)
	c.pending[id] = ch
	c.mu.Unlock()

	if params == nil {
		params = map[string]any{}
	}
	b, err := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	if err != nil {
		return nil, err
	}
	c.push(b)

	t := time.NewTimer(timeout)
	defer t.Stop()
	select {
	case r := <-ch:
		return r.result, r.err
	case <-t.C:
	case <-ctx.Done():
	}
	c.mu.Lock()
	delete(c.pending, id)
	c.mu.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return nil, ErrRPCTimeout
}

// --- messages ---

type pageInfo struct {
	URL        string `json:"url"`
	Title      string `json:"title"`
	Visibility string `json:"visibility"`
}

type deviceInfo struct {
	UA       string         `json:"ua"`
	Platform string         `json:"platform"`
	App      *store.AppInfo `json:"app"`
}

type Hello struct {
	T        string     `json:"t"`
	V        int        `json:"v"`
	SDK      string     `json:"sdk"`
	DeviceID string     `json:"deviceId"`
	PageID   string     `json:"pageId"`
	OpenerID string     `json:"openerId"`
	UserID   string     `json:"userId"`
	Page     pageInfo   `json:"page"`
	Device   deviceInfo `json:"device"`
	Help     bool       `json:"help"`
}

type inbound struct {
	T string `json:"t"`

	// page
	URL        string `json:"url"`
	Title      string `json:"title"`
	Visibility string `json:"visibility"`
	// event
	Kind    string `json:"kind"`
	Summary string `json:"summary"`
	// help
	On bool `json:"on"`
	// control
	Action string `json:"action"`
	// rpc reply
	ID     int64           `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *RPCError       `json:"error"`
}

func validID(s string, max int) bool {
	if s == "" || len(s) > max {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

// ServePage runs one page connection until it closes. The project has already
// been authenticated by its app key.
func (h *Hub) ServePage(ctx context.Context, ws *websocket.Conn, projectID string) {
	ws.SetReadLimit(readLimit)
	cctx, cancel := context.WithCancel(ctx)
	c := &Conn{ws: ws, send: make(chan []byte, sendQueue), ctx: cctx, cancel: cancel, pending: map[int64]chan rpcResult{}}
	defer func() {
		c.mu.Lock()
		c.closeLocked(websocket.StatusNormalClosure, "")
		c.mu.Unlock()
	}()

	hctx, hcancel := context.WithTimeout(cctx, helloTimeout)
	_, data, err := ws.Read(hctx)
	hcancel()
	if err != nil {
		return
	}
	var hello Hello
	if json.Unmarshal(data, &hello) != nil || hello.T != "hello" || !validID(hello.DeviceID, 64) || !validID(hello.PageID, 64) {
		ws.Close(websocket.StatusPolicyViolation, "bad hello")
		return
	}

	go c.writer()
	go c.heartbeat()

	page, err := h.attach(cctx, projectID, &hello, c)
	if err != nil {
		h.log.Warn("attach failed", "err", err)
		ws.Close(websocket.StatusInternalError, "attach failed")
		return
	}
	defer h.detachPage(projectID, hello.DeviceID, page, c)

	for {
		_, data, err := ws.Read(cctx)
		if err != nil {
			return
		}
		var m inbound
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		if m.T == "" && m.ID != 0 {
			c.mu.Lock()
			ch := c.pending[m.ID]
			delete(c.pending, m.ID)
			c.mu.Unlock()
			if ch != nil {
				if m.Error != nil {
					ch <- rpcResult{err: m.Error}
				} else {
					ch <- rpcResult{result: m.Result}
				}
			}
			continue
		}
		h.onMessage(projectID, hello.DeviceID, page, &m)
	}
}

func (h *Hub) attach(ctx context.Context, projectID string, hello *Hello, c *Conn) (*Page, error) {
	rec, err := h.store.UpsertDevice(ctx, store.Device{
		ProjectID: projectID, DeviceID: hello.DeviceID, UserID: clip(hello.UserID, 128),
		Platform: clip(hello.Device.Platform, 16), UA: clip(hello.Device.UA, 512), App: hello.Device.App,
	})
	if err != nil {
		return nil, err
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.device(*rec)
	d.SDK = clip(hello.SDK, 32)
	if hello.Help && !d.Help && d.agent == nil {
		d.Help = true
		d.addEvent("", "help", "用户请求协助")
	}

	now := time.Now()
	p := d.pages[hello.PageID]
	if p != nil {
		if p.grace != nil {
			p.grace.Stop()
			p.grace = nil
		}
		if p.conn != nil && p.conn != c {
			// A newer connection for the same page wins.
			old := p.conn
			old.mu.Lock()
			old.closeLocked(websocket.StatusNormalClosure, "replaced")
			old.mu.Unlock()
		}
		prevURL := p.URL
		p.conn, p.URL, p.Title, p.Visibility, p.LastActive = c, clip(hello.Page.URL, 2048), clip(hello.Page.Title, 256), hello.Page.Visibility, now
		if prevURL != p.URL {
			d.addEvent(p.Label, "navigated", fmt.Sprintf("%s 跳转到 %s", pageName(p), shortURL(p.URL)))
		} else {
			d.addEvent(p.Label, "reloaded", fmt.Sprintf("%s 重新加载", pageName(p)))
		}
	} else {
		d.nextLabel++
		p = &Page{ID: hello.PageID, Label: fmt.Sprintf("p%d", d.nextLabel), URL: clip(hello.Page.URL, 2048),
			Title: clip(hello.Page.Title, 256), Visibility: hello.Page.Visibility, OpenerID: hello.OpenerID,
			ConnectedAt: now, LastActive: now, conn: c}
		d.pages[p.ID] = p
		summary := pageName(p) + " 打开"
		if op := d.pages[p.OpenerID]; op != nil {
			summary += fmt.Sprintf("（由 %s 打开）", op.Label)
		}
		d.addEvent(p.Label, "opened", summary)
	}
	h.follow(d, p)

	var agent any
	if d.agent != nil {
		agent = map[string]string{"name": d.agent.Name}
	}
	b, _ := json.Marshal(map[string]any{
		"t": "welcome", "deviceCode": rec.Code, "label": p.Label, "help": d.Help,
		"control": map[string]any{"state": d.Control, "agent": agent},
	})
	c.push(b)
	return p, nil
}

func (h *Hub) detachPage(projectID, deviceID string, p *Page, c *Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.devices[deviceKey(projectID, deviceID)]
	if d == nil || p.conn != c {
		return
	}
	p.conn = nil
	d.Info.LastSeen = time.Now().UnixMilli()
	d.notify()
	if a := d.agent; a != nil && a.Follow && a.pageID == p.ID {
		// Navigations reconnect within a second; anything longer means the
		// page went away (closed WebView, killed tab). Move the agent along.
		time.AfterFunc(followAfterGone, func() {
			h.mu.Lock()
			defer h.mu.Unlock()
			if p.conn != nil || d.agent != a || a.pageID != p.ID {
				return
			}
			if f := d.focused(); f != nil {
				a.pageID = f.ID
				a.notes = append(a.notes, fmt.Sprintf("%s 已断开，已自动切换到 %s", p.Label, pageName(f)))
			}
		})
	}
	p.grace = time.AfterFunc(pageGrace, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if p.conn != nil || d.pages[p.ID] != p {
			return
		}
		delete(d.pages, p.ID)
		d.addEvent(p.Label, "closed", pageName(p)+" 已关闭")
		if !d.online() && d.agent != nil {
			d.addEvent("", "offline", "设备已离线")
		}
	})
}

func (h *Hub) onMessage(projectID, deviceID string, p *Page, m *inbound) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.devices[deviceKey(projectID, deviceID)]
	if d == nil {
		return
	}
	switch m.T {
	case "page":
		url, title := clip(m.URL, 2048), clip(m.Title, 256)
		if url != "" && url != p.URL {
			p.URL = url
			if title != "" {
				p.Title = title
			}
			d.addEvent(p.Label, "navigated", fmt.Sprintf("%s 跳转到 %s", pageName(p), shortURL(url)))
		} else if title != "" && title != p.Title {
			p.Title = title
			d.notify()
		}
		if m.Visibility != "" && m.Visibility != p.Visibility {
			p.Visibility = m.Visibility
			if m.Visibility == "visible" {
				p.LastActive = time.Now()
				d.addEvent(p.Label, "focus", pageName(p)+" 回到前台")
				h.follow(d, p)
			} else {
				d.notify()
			}
		}
	case "event":
		switch m.Kind {
		case "error", "net_fail", "user_tap", "console_error":
			d.addEvent(p.Label, m.Kind, clip(strings.TrimSpace(m.Summary), 300))
		}
	case "help":
		if m.On != d.Help {
			d.Help = m.On
			if m.On {
				d.addEvent(p.Label, "help", "用户请求协助")
			} else {
				d.addEvent(p.Label, "help", "用户取消了协助请求")
			}
		}
	case "control":
		switch m.Action {
		case "takeover":
			if d.Control == ControlAgent || d.Control == ControlObserve {
				h.setControl(d, ControlUser, "")
			}
		case "handback":
			if d.Control == ControlUser {
				if d.agent != nil {
					h.setControl(d, ControlAgent, "用户交还了控制")
				} else {
					h.setControl(d, ControlNone, "")
				}
			}
		case "end":
			if a := d.agent; a != nil {
				h.detach(a, "用户结束了调试")
			} else {
				h.setControl(d, ControlNone, "用户结束了调试")
			}
			d.Help = false
		}
	}
}

// follow moves an agent's selected page when the user switches pages or the
// agent's action opened a new page.
func (h *Hub) follow(d *Device, p *Page) {
	a := d.agent
	if a == nil || !a.Follow || a.pageID == p.ID {
		return
	}
	cur := d.pages[a.pageID]
	if cur == nil || !cur.Connected() || p.OpenerID == a.pageID || p.Visibility == "visible" {
		a.pageID = p.ID
		a.notes = append(a.notes, fmt.Sprintf("已自动切换到 %s", pageName(p)))
	}
}

// Call sends an RPC to a page of the device.
func (h *Hub) Call(ctx context.Context, d *Device, pageID, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	h.mu.Lock()
	p := d.pages[pageID]
	var c *Conn
	if p != nil {
		c = p.conn
	}
	h.mu.Unlock()
	if p == nil {
		return nil, ErrNoPage
	}
	if c == nil {
		return nil, ErrPageGone
	}
	res, err := c.call(ctx, method, params, timeout)
	var rpcErr *RPCError
	if errors.As(err, &rpcErr) || err == nil {
		return res, err
	}
	return nil, err
}
