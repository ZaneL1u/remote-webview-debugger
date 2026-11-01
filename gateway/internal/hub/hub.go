// Package hub holds the live state of the gateway: which devices are online,
// their pages, who controls them, their timelines, and the agents attached to
// them. It also carries RPCs from agents to pages.
package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/zaneliu/remote-webview-debugger/gateway/internal/store"
)

// Control states, see docs/protocol.md §2.2.
const (
	ControlNone    = "none"
	ControlObserve = "observe"
	ControlAgent   = "agent"
	ControlUser    = "user"
)

const (
	timelineCap   = 300
	pageGrace     = 2 * time.Minute  // a reloading page keeps its label
	agentIdle     = 2 * time.Minute  // agent -> observe after no interaction
	deviceForget  = 30 * time.Minute // drop offline devices from memory
	pollOnlineFor = 90 * time.Second // a polling device counts as online
)

var (
	ErrNoDevice   = errors.New("当前没有接入设备，请先调用 connect_device")
	ErrDeviceGone = errors.New("设备已离线")
	ErrNoPage     = errors.New("页面不存在")
	ErrPageGone   = errors.New("页面正在重连（刷新或跳转中），请稍后重试")
	ErrTakeover   = &RPCError{Code: "takeover", Message: "用户已接管控制，操作暂停。可以调用 wait_for_control 等待用户交还"}
	ErrRPCTimeout = &RPCError{Code: "timeout", Message: "页面没有及时响应"}
)

type RPCError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *RPCError) Error() string { return e.Code + ": " + e.Message }

type Event struct {
	Seq     int64  `json:"-"`
	At      int64  `json:"at"`
	Page    string `json:"page"`
	Kind    string `json:"kind"`
	Summary string `json:"summary"`
}

type Page struct {
	ID          string
	Label       string
	URL         string
	Title       string
	Visibility  string
	OpenerID    string
	ConnectedAt time.Time
	LastActive  time.Time

	conn  *Conn
	grace *time.Timer
}

func (p *Page) Connected() bool { return p.conn != nil }

type Device struct {
	Key  string // projectID/deviceID
	Info store.Device

	Help         bool
	SDK          string
	Control      string
	agent        *Agent
	lastInteract time.Time
	polledAt     time.Time
	pollConnect  bool

	pages     map[string]*Page
	nextLabel int
	timeline  []Event
	seq       int64
	changed   chan struct{}
}

// Agent is an API key's view of the gateway: which device it is attached to
// and which page it is looking at. One agent per API key.
type Agent struct {
	KeyID     string
	Name      string
	ProjectID string
	Follow    bool

	device *Device
	pageID string
	cursor int64
	notes  []string
}

type Hub struct {
	mu      sync.Mutex
	store   *store.Store
	log     *slog.Logger
	devices map[string]*Device
	agents  map[string]*Agent
}

func New(st *store.Store, log *slog.Logger) *Hub {
	h := &Hub{store: st, log: log, devices: map[string]*Device{}, agents: map[string]*Agent{}}
	go h.loop()
	return h
}

func deviceKey(projectID, deviceID string) string { return projectID + "/" + deviceID }

// loop handles the time-based transitions.
func (h *Hub) loop() {
	t := time.NewTicker(10 * time.Second)
	for range t.C {
		h.mu.Lock()
		now := time.Now()
		for k, d := range h.devices {
			if d.Control == ControlAgent && now.Sub(d.lastInteract) > agentIdle {
				h.setControl(d, ControlObserve, "AI 空闲超过 2 分钟，回到仅查看")
			}
			if !d.online() && d.agent == nil && now.Sub(time.UnixMilli(d.Info.LastSeen)) > deviceForget {
				delete(h.devices, k)
			}
		}
		h.mu.Unlock()
	}
}

// --- device state helpers (call with h.mu held) ---

func (d *Device) online() bool {
	for _, p := range d.pages {
		if p.Connected() {
			return true
		}
	}
	return time.Since(d.polledAt) < pollOnlineFor
}

func (d *Device) connectedPages() int {
	n := 0
	for _, p := range d.pages {
		if p.Connected() {
			n++
		}
	}
	return n
}

func (d *Device) notify() {
	if d.changed != nil {
		close(d.changed)
	}
	d.changed = make(chan struct{})
}

func (d *Device) wait() <-chan struct{} {
	if d.changed == nil {
		d.changed = make(chan struct{})
	}
	return d.changed
}

func (d *Device) addEvent(page, kind, summary string) {
	d.seq++
	e := Event{Seq: d.seq, At: time.Now().UnixMilli(), Page: page, Kind: kind, Summary: summary}
	d.timeline = append(d.timeline, e)
	if len(d.timeline) > timelineCap {
		d.timeline = d.timeline[len(d.timeline)-timelineCap:]
	}
	d.notify()
}

// focused is the page the user is most likely looking at.
func (d *Device) focused() *Page {
	var best *Page
	for _, p := range d.pages {
		if !p.Connected() {
			continue
		}
		if best == nil ||
			(p.Visibility == "visible") != (best.Visibility == "visible") && p.Visibility == "visible" ||
			(p.Visibility == "visible") == (best.Visibility == "visible") && p.LastActive.After(best.LastActive) {
			best = p
		}
	}
	return best
}

func (d *Device) pageByLabel(label string) *Page {
	for _, p := range d.pages {
		if p.Label == label || p.ID == label {
			return p
		}
	}
	return nil
}

func (d *Device) label(pageID string) string {
	if p := d.pages[pageID]; p != nil {
		return p.Label
	}
	return ""
}

func (d *Device) broadcast(msg any) {
	b, _ := json.Marshal(msg)
	for _, p := range d.pages {
		if p.conn != nil {
			p.conn.push(b)
		}
	}
}

func controlMsg(d *Device) map[string]any {
	var agent any
	if d.agent != nil {
		agent = map[string]string{"name": d.agent.Name}
	}
	return map[string]any{"t": "control", "state": d.Control, "agent": agent}
}

func (h *Hub) setControl(d *Device, state, reason string) {
	if d.Control == state {
		return
	}
	d.Control = state
	if state == ControlAgent {
		d.lastInteract = time.Now()
	}
	d.broadcast(controlMsg(d))
	summary := map[string]string{
		ControlNone:    "调试结束，页面恢复空闲",
		ControlObserve: "AI 正在查看",
		ControlAgent:   "AI 开始操作，用户输入已锁定",
		ControlUser:    "用户接管了控制",
	}[state]
	if reason != "" {
		summary = reason
	}
	d.addEvent("", "control", summary)
}

func shortURL(u string) string {
	if i := strings.Index(u, "://"); i >= 0 {
		u = u[i+3:]
	}
	if len(u) > 80 {
		u = u[:77] + "…"
	}
	return u
}

func pageName(p *Page) string {
	if p.Title != "" {
		return fmt.Sprintf("%s「%s」", p.Label, p.Title)
	}
	return fmt.Sprintf("%s（%s）", p.Label, shortURL(p.URL))
}

// --- views for the API and MCP layers ---

type PageView struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	URL         string `json:"url"`
	Title       string `json:"title"`
	Visibility  string `json:"visibility"`
	Focused     bool   `json:"focused"`  // the page the user is most likely looking at
	Selected    bool   `json:"selected"` // the page the agent is working on
	OpenerLabel any    `json:"openerLabel"`
	ConnectedAt int64  `json:"connectedAt"`
	Connected   bool   `json:"-"`
}

type DeviceView struct {
	ID          string         `json:"id"`
	Code        string         `json:"code"`
	ProjectID   string         `json:"projectId"`
	UserID      any            `json:"userId"`
	Platform    string         `json:"platform"`
	UA          string         `json:"ua"`
	App         *store.AppInfo `json:"app"`
	Online      bool           `json:"online"`
	Help        bool           `json:"help"`
	Control     string         `json:"control"`
	Agent       any            `json:"agent"`
	Pages       int            `json:"pages"`
	SDK         string         `json:"sdk"`
	CurrentPage any            `json:"currentPage"`
	FirstSeenAt int64          `json:"firstSeenAt"`
	LastSeenAt  int64          `json:"lastSeenAt"`
}

func viewOf(info store.Device, d *Device) DeviceView {
	v := DeviceView{
		ID: info.DeviceID, Code: info.Code, ProjectID: info.ProjectID, Platform: info.Platform, UA: info.UA,
		App: info.App, Control: ControlNone, FirstSeenAt: info.FirstSeen, LastSeenAt: info.LastSeen,
	}
	if info.UserID != "" {
		v.UserID = info.UserID
	}
	if d != nil {
		v.Online = d.online()
		v.Help = d.Help
		v.Control = d.Control
		v.Pages = d.connectedPages()
		v.SDK = d.SDK
		if f := d.focused(); f != nil {
			v.CurrentPage = map[string]string{"label": f.Label, "url": f.URL, "title": f.Title}
		}
		if d.agent != nil {
			v.Agent = d.agent.Name
		}
	}
	return v
}

func pagesOf(d *Device) []PageView {
	focus := d.focused()
	out := []PageView{}
	for _, p := range d.pages {
		pv := PageView{ID: p.ID, Label: p.Label, URL: p.URL, Title: p.Title, Visibility: p.Visibility,
			Focused: p == focus, Selected: d.agent != nil && d.agent.pageID == p.ID,
			ConnectedAt: p.ConnectedAt.UnixMilli(), Connected: p.Connected()}
		if op := d.pages[p.OpenerID]; op != nil {
			pv.OpenerLabel = op.Label
		}
		out = append(out, pv)
	}
	sort.Slice(out, func(i, j int) bool { return labelNum(out[i].Label) < labelNum(out[j].Label) })
	return out
}

func labelNum(l string) int {
	var n int
	fmt.Sscanf(strings.TrimPrefix(l, "p"), "%d", &n)
	return n
}

// Devices lists a project's devices: waiting first, then online, then recent.
func (h *Hub) Devices(ctx context.Context, projectID, status string) ([]DeviceView, error) {
	stored, err := h.store.Devices(ctx, projectID, 500)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	out := []DeviceView{}
	for _, info := range stored {
		d := h.devices[deviceKey(projectID, info.DeviceID)]
		if d != nil {
			info = &d.Info
		}
		v := viewOf(*info, d)
		switch status {
		case "online":
			if !v.Online {
				continue
			}
		case "waiting":
			if !v.Help {
				continue
			}
		}
		out = append(out, v)
	}
	h.mu.Unlock()
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Help != b.Help {
			return a.Help
		}
		if a.Online != b.Online {
			return a.Online
		}
		return a.LastSeenAt > b.LastSeenAt
	})
	return out, nil
}

type DeviceDetail struct {
	DeviceView
	PageList []PageView `json:"pages"`
	Timeline []Event    `json:"timeline"`
}

func (h *Hub) Device(ctx context.Context, projectID, deviceID string) (*DeviceDetail, error) {
	info, err := h.store.Device(ctx, projectID, deviceID)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.devices[deviceKey(projectID, deviceID)]
	if d != nil {
		info = &d.Info
	}
	out := &DeviceDetail{DeviceView: viewOf(*info, d), PageList: []PageView{}, Timeline: []Event{}}
	if d != nil {
		out.PageList = pagesOf(d)
		tl := d.timeline
		if len(tl) > 100 {
			tl = tl[len(tl)-100:]
		}
		out.Timeline = append(out.Timeline, tl...)
	}
	return out, nil
}

func (h *Hub) OnlineCount(projectID string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, d := range h.devices {
		if d.Info.ProjectID == projectID && d.online() {
			n++
		}
	}
	return n
}

// --- presence (polling fallback) ---

// Presence records a polling device and reports whether it should open its
// WebSocket now.
func (h *Hub) Presence(ctx context.Context, info store.Device) (code string, connect bool, err error) {
	rec, err := h.store.UpsertDevice(ctx, info)
	if err != nil {
		return "", false, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.device(*rec)
	d.polledAt = time.Now()
	connect = d.pollConnect
	d.pollConnect = false
	return rec.Code, connect, nil
}

// device returns the live device, creating it (h.mu held).
func (h *Hub) device(info store.Device) *Device {
	k := deviceKey(info.ProjectID, info.DeviceID)
	d := h.devices[k]
	if d == nil {
		d = &Device{Key: k, Info: info, Control: ControlNone, pages: map[string]*Page{}}
		h.devices[k] = d
	} else {
		d.Info = info
	}
	return d
}

// --- agents ---

func (h *Hub) agent(keyID, name, projectID string) *Agent {
	a := h.agents[keyID]
	if a == nil {
		a = &Agent{KeyID: keyID, Name: name, ProjectID: projectID, Follow: true}
		h.agents[keyID] = a
	}
	a.Name = name
	return a
}

// DropAgent detaches everything owned by a revoked key.
func (h *Hub) DropAgent(keyID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a := h.agents[keyID]; a != nil {
		h.detach(a, "API Key 已吊销，AI 断开")
		delete(h.agents, keyID)
	}
}

func (h *Hub) detach(a *Agent, reason string) {
	d := a.device
	if d == nil {
		return
	}
	a.device, a.pageID = nil, ""
	a.notes = append(a.notes, reason)
	if d.agent == a {
		d.agent = nil
		h.setControl(d, ControlNone, reason)
	}
}

// resolveDevice finds a device of the project by device code or id.
func (h *Hub) resolveDevice(ctx context.Context, projectID, ref string) (*store.Device, error) {
	ref = strings.TrimSpace(ref)
	if info, err := h.store.Device(ctx, projectID, ref); err == nil {
		return info, nil
	}
	return h.store.DeviceByCode(ctx, projectID, normalizeCode(ref))
}

func normalizeCode(s string) string {
	s = strings.ToUpper(strings.NewReplacer("-", "", " ", "").Replace(s))
	if len(s) == 8 {
		return s[:4] + "-" + s[4:]
	}
	return s
}
