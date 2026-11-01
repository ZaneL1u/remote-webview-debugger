package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Session is what a tool call works with: the agent, its device and the page
// it targets, resolved under the hub lock.
type Session struct {
	Agent  *Agent
	Device *Device
	PageID string
	Label  string
}

// Agent returns (and creates) the agent of an API key.
func (h *Hub) Agent(keyID, name, projectID string) *Agent {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.agent(keyID, name, projectID)
}

// Connect attaches the agent to a device, replacing any other agent on it.
func (h *Hub) Connect(ctx context.Context, a *Agent, ref string, follow bool) (DeviceView, []PageView, error) {
	info, err := h.resolveDevice(ctx, a.ProjectID, ref)
	if err != nil {
		return DeviceView{}, nil, fmt.Errorf("找不到设备 %q（请确认设备码，或用 list_devices 查看在线设备）", ref)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.devices[deviceKey(info.ProjectID, info.DeviceID)]
	if d == nil || d.connectedPages() == 0 {
		if d != nil {
			d.pollConnect = true
		}
		return viewOf(*info, d), nil, fmt.Errorf("设备 %s 当前不在线。可以用 wait_for_device 等它上线", info.Code)
	}
	if a.device != nil && a.device != d {
		h.detach(a, "AI 切换到其他设备")
	}
	if other := d.agent; other != nil && other != a {
		other.device, other.pageID = nil, ""
		other.notes = append(other.notes, "设备被另一个 AI 接管")
	}
	a.Follow = follow
	a.device = d
	a.notes = nil
	if f := d.focused(); f != nil {
		a.pageID = f.ID
	}
	d.agent = a
	if d.Help {
		d.Help = false
		d.broadcast(map[string]any{"t": "help", "on": false})
	}
	d.addEvent("", "agent", fmt.Sprintf("AI「%s」已接入", a.Name))
	if d.Control == ControlNone {
		d.Control = "" // force a broadcast in setControl
		h.setControl(d, ControlObserve, "")
	} else {
		d.broadcast(controlMsg(d))
	}
	a.cursor = d.seq // the agent learns the current state from this result
	return viewOf(d.Info, d), pagesOf(d), nil
}

func (h *Hub) Disconnect(a *Agent) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a.device == nil {
		return false
	}
	h.detach(a, "AI 已断开")
	return true
}

// Current resolves the agent's device and page. page may name another page
// (label) for this call only.
func (h *Hub) Current(a *Agent, page string) (*Session, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := a.device
	if d == nil {
		return nil, ErrNoDevice
	}
	var p *Page
	if page != "" {
		p = d.pageByLabel(page)
		if p == nil {
			return nil, fmt.Errorf("没有页面 %s，用 list_pages 查看", page)
		}
	} else {
		p = d.pages[a.pageID]
		if p == nil || !p.Connected() {
			if f := d.focused(); f != nil {
				p = f
				a.pageID = f.ID
			}
		}
	}
	if p == nil {
		return nil, ErrDeviceGone
	}
	return &Session{Agent: a, Device: d, PageID: p.ID, Label: p.Label}, nil
}

func (h *Hub) SelectPage(a *Agent, label string) (*PageView, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := a.device
	if d == nil {
		return nil, ErrNoDevice
	}
	p := d.pageByLabel(label)
	if p == nil {
		return nil, fmt.Errorf("没有页面 %s，用 list_pages 查看", label)
	}
	a.pageID = p.ID
	for _, pv := range pagesOf(d) {
		if pv.ID == p.ID {
			return &pv, nil
		}
	}
	return nil, ErrNoPage
}

func (h *Hub) Pages(a *Agent) ([]PageView, string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := a.device
	if d == nil {
		return nil, "", ErrNoDevice
	}
	return pagesOf(d), a.pageID, nil
}

// BeginInteraction moves the device into agent control before an action, or
// refuses if the user has taken over.
func (h *Hub) BeginInteraction(s *Session) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := s.Device
	if d.agent != s.Agent {
		return ErrNoDevice
	}
	switch d.Control {
	case ControlUser:
		return ErrTakeover
	case ControlAgent:
		d.lastInteract = time.Now()
	default:
		h.setControl(d, ControlAgent, "")
	}
	return nil
}

// Delta returns what happened on the device since the agent last looked.
func (h *Hub) Delta(a *Agent) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	lines := append([]string{}, a.notes...)
	a.notes = nil
	d := a.device
	if d == nil {
		return lines
	}
	for _, e := range d.timeline {
		if e.Seq <= a.cursor {
			continue
		}
		switch e.Kind {
		case "agent":
			continue // the agent knows it connected
		case "user_tap":
			if d.Control != ControlUser {
				continue // only user activity while they hold control is news
			}
		}
		prefix := ""
		if e.Page != "" && !strings.HasPrefix(e.Summary, e.Page) {
			prefix = e.Page + " "
		}
		lines = append(lines, prefix+e.Summary)
	}
	a.cursor = d.seq
	const max = 20
	if len(lines) > max {
		lines = append([]string{fmt.Sprintf("（省略 %d 条较早的变化，可用 get_session_timeline 查看）", len(lines)-max)}, lines[len(lines)-max:]...)
	}
	return lines
}

func (h *Hub) Timeline(a *Agent, limit int) ([]Event, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := a.device
	if d == nil {
		return nil, ErrNoDevice
	}
	tl := d.timeline
	if limit > 0 && len(tl) > limit {
		tl = tl[len(tl)-limit:]
	}
	a.cursor = d.seq
	return append([]Event{}, tl...), nil
}

// WaitDevice waits until a device has a connected page. Polling devices are
// asked to reconnect right away.
func (h *Hub) WaitDevice(ctx context.Context, projectID, ref string) (*DeviceView, error) {
	info, err := h.resolveDevice(ctx, projectID, ref)
	if err != nil {
		return nil, fmt.Errorf("找不到设备 %q", ref)
	}
	for {
		h.mu.Lock()
		d := h.device(*info)
		if d.connectedPages() > 0 {
			v := viewOf(d.Info, d)
			h.mu.Unlock()
			return &v, nil
		}
		d.pollConnect = true
		ch := d.wait()
		h.mu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
			return nil, fmt.Errorf("等待超时，设备 %s 仍未上线", info.Code)
		}
	}
}

// WaitPage waits for a page matching the filters that was opened (or
// navigated) after the call started.
func (h *Hub) WaitPage(ctx context.Context, a *Agent, urlContains, titleContains string) (*PageView, error) {
	h.mu.Lock()
	d := a.device
	if d == nil {
		h.mu.Unlock()
		return nil, ErrNoDevice
	}
	// Count events since the agent's previous tool call: a navigation started
	// by the last action may already have finished before this call.
	start := a.cursor
	h.mu.Unlock()
	match := func(p *Page) bool {
		return p.Connected() && (urlContains == "" || strings.Contains(p.URL, urlContains)) &&
			(titleContains == "" || strings.Contains(p.Title, titleContains))
	}
	for {
		h.mu.Lock()
		for _, e := range d.timeline {
			if e.Seq <= start || (e.Kind != "opened" && e.Kind != "navigated" && e.Kind != "reloaded") {
				continue
			}
			if p := d.pageByLabel(e.Page); p != nil && match(p) {
				for _, pv := range pagesOf(d) {
					if pv.ID == p.ID {
						h.mu.Unlock()
						return &pv, nil
					}
				}
			}
		}
		ch := d.wait()
		h.mu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
			return nil, fmt.Errorf("等待超时，没有出现符合条件的页面")
		}
	}
}

// WaitControl waits until the user hands control back (or ends).
func (h *Hub) WaitControl(ctx context.Context, a *Agent) (string, error) {
	for {
		h.mu.Lock()
		d := a.device
		if d == nil {
			h.mu.Unlock()
			return ControlNone, ErrNoDevice
		}
		if d.Control != ControlUser {
			state := d.Control
			h.mu.Unlock()
			return state, nil
		}
		ch := d.wait()
		h.mu.Unlock()
		select {
		case <-ch:
		case <-ctx.Done():
			return ControlUser, fmt.Errorf("等待超时，用户仍在操作")
		}
	}
}

// --- console operations ---

// TestDevice runs a snapshot on the device's focused page.
func (h *Hub) TestDevice(ctx context.Context, projectID, deviceID string) (map[string]any, error) {
	h.mu.Lock()
	d := h.devices[deviceKey(projectID, deviceID)]
	var p *Page
	if d != nil {
		p = d.focused()
	}
	if p == nil {
		h.mu.Unlock()
		return map[string]any{"ok": false, "error": map[string]string{"code": "device_offline", "message": "设备不在线"}}, nil
	}
	pageInfo := map[string]any{"label": p.Label, "url": p.URL, "title": p.Title}
	pageID := p.ID
	h.mu.Unlock()

	start := time.Now()
	raw, err := h.Call(ctx, d, pageID, "rwd.snapshot", nil, 15*time.Second)
	latency := time.Since(start).Milliseconds()
	if err != nil {
		code := "internal"
		var re *RPCError
		switch {
		case errors.As(err, &re):
			code = re.Code
		case errors.Is(err, ErrPageGone):
			code = "no_page"
		}
		return map[string]any{"ok": false, "latencyMs": latency, "page": pageInfo,
			"error": map[string]string{"code": code, "message": err.Error()}}, nil
	}
	var snap struct {
		Snapshot string `json:"snapshot"`
	}
	_ = json.Unmarshal(raw, &snap)
	s := snap.Snapshot
	if len(s) > 4000 {
		s = s[:4000]
	}
	return map[string]any{"ok": true, "latencyMs": latency, "page": pageInfo, "snapshot": s}, nil
}

// EndDevice detaches the agent and returns the device to idle.
func (h *Hub) EndDevice(projectID, deviceID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.devices[deviceKey(projectID, deviceID)]
	if d == nil {
		return
	}
	if a := d.agent; a != nil {
		h.detach(a, "管理员在控制台结束了调试")
	} else {
		h.setControl(d, ControlNone, "管理员结束了调试")
	}
	if d.Help {
		d.Help = false
		d.broadcast(map[string]any{"t": "help", "on": false})
	}
}

// LabelOf returns the label of a page id on the agent's device.
func (h *Hub) LabelOf(a *Agent, pageID string) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a.device == nil {
		return ""
	}
	return a.device.label(pageID)
}
