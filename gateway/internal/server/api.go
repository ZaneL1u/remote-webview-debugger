package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/zaneliu/remote-webview-debugger/gateway/internal/store"
)

func (s *Server) routes(mux *http.ServeMux) {
	a := s.requireAdmin
	mux.HandleFunc("POST /v1/api/auth/login", s.login)
	mux.HandleFunc("POST /v1/api/auth/logout", func(w http.ResponseWriter, r *http.Request) {
		clearSession(w, r)
		writeJSON(w, map[string]bool{"ok": true})
	})
	mux.HandleFunc("GET /v1/api/me", a(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]bool{"admin": true})
	}))
	mux.HandleFunc("GET /v1/api/config", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]string{"gatewayUrl": s.GatewayURL(r), "version": s.cfg.Version})
	})

	mux.HandleFunc("GET /v1/api/projects", a(s.listProjects))
	mux.HandleFunc("POST /v1/api/projects", a(s.createProject))
	mux.HandleFunc("GET /v1/api/projects/{id}", a(s.getProject))
	mux.HandleFunc("PATCH /v1/api/projects/{id}", a(s.updateProject))
	mux.HandleFunc("DELETE /v1/api/projects/{id}", a(s.deleteProject))
	mux.HandleFunc("POST /v1/api/projects/{id}/rotate-app-key", a(s.rotateAppKey))
	mux.HandleFunc("GET /v1/api/projects/{id}/integration", a(s.integration))
	mux.HandleFunc("GET /v1/api/projects/{id}/keys", a(s.listKeys))
	mux.HandleFunc("POST /v1/api/projects/{id}/keys", a(s.createKey))
	mux.HandleFunc("DELETE /v1/api/keys/{id}", a(s.revokeKey))
	mux.HandleFunc("GET /v1/api/projects/{id}/devices", a(s.listDevices))
	mux.HandleFunc("GET /v1/api/devices/{id}", a(s.deviceDetail))
	mux.HandleFunc("POST /v1/api/devices/{id}/test", a(s.testDevice))
	mux.HandleFunc("POST /v1/api/devices/{id}/end", a(s.endDevice))
}

func decode(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v)
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	if !s.loginLimit.allow(s.clientIP(r)) {
		writeErr(w, http.StatusTooManyRequests, "rate_limited", "尝试次数过多，请稍后再试")
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if decode(r, &req) != nil || !checkPassword(s.adminHash, req.Password) {
		writeErr(w, http.StatusUnauthorized, "bad_password", "密码错误")
		return
	}
	s.setSession(w, r)
	writeJSON(w, map[string]bool{"ok": true})
}

type projectView struct {
	*store.Project
	OnlineDevices int `json:"onlineDevices"`
	TotalDevices  int `json:"totalDevices"`
}

func (s *Server) projectView(ctx context.Context, p *store.Project) projectView {
	total, _, _ := s.store.DeviceStats(ctx, p.ID)
	return projectView{Project: p, OnlineDevices: s.hub.OnlineCount(p.ID), TotalDevices: total}
}

func (s *Server) listProjects(w http.ResponseWriter, r *http.Request) {
	ps, err := s.store.Projects(r.Context())
	if err != nil {
		storeErr(w, err)
		return
	}
	out := []projectView{}
	for _, p := range ps {
		out = append(out, s.projectView(r.Context(), p))
	}
	writeJSON(w, map[string]any{"projects": out})
}

func (s *Server) createProject(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name           string   `json:"name"`
		AllowedOrigins []string `json:"allowedOrigins"`
	}
	if decode(r, &req) != nil || strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, "bad_request", "项目名称不能为空")
		return
	}
	p, err := s.store.CreateProject(r.Context(), strings.TrimSpace(req.Name), req.AllowedOrigins)
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, s.projectView(r.Context(), p))
}

func (s *Server) getProject(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.Project(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, s.projectView(r.Context(), p))
}

func (s *Server) updateProject(w http.ResponseWriter, r *http.Request) {
	var patch store.ProjectPatch
	if decode(r, &patch) != nil {
		writeErr(w, http.StatusBadRequest, "bad_request", "invalid body")
		return
	}
	p, err := s.store.UpdateProject(r.Context(), r.PathValue("id"), patch)
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, s.projectView(r.Context(), p))
}

func (s *Server) deleteProject(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteProject(r.Context(), r.PathValue("id")); err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) rotateAppKey(w http.ResponseWriter, r *http.Request) {
	p, err := s.store.RotateAppKey(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, s.projectView(r.Context(), p))
}

func (s *Server) integration(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, err := s.store.Project(ctx, r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	_, first, err := s.store.DeviceStats(ctx, p.ID)
	if err != nil {
		storeErr(w, err)
		return
	}
	devices, err := s.hub.Devices(ctx, p.ID, "all")
	if err != nil {
		storeErr(w, err)
		return
	}
	var last any
	if len(devices) > 0 {
		last = devices[0]
	}
	gw := s.GatewayURL(r)
	writeJSON(w, map[string]any{
		"appKey": p.AppKey, "gatewayUrl": gw, "sdkUrl": gw + "/sdk.js",
		"firstSeenAt": first, "onlineDevices": s.hub.OnlineCount(p.ID), "lastDevice": last,
	})
}

func (s *Server) listKeys(w http.ResponseWriter, r *http.Request) {
	keys, err := s.store.APIKeys(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, map[string]any{"keys": keys})
}

func (s *Server) createKey(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if decode(r, &req) != nil || strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, "bad_request", "Key 名称不能为空")
		return
	}
	if _, err := s.store.Project(r.Context(), r.PathValue("id")); err != nil {
		storeErr(w, err)
		return
	}
	k, plain, err := s.store.CreateAPIKey(r.Context(), s.pepper, r.PathValue("id"), strings.TrimSpace(req.Name))
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, struct {
		*store.APIKey
		Key string `json:"key"`
	}{k, plain})
}

func (s *Server) revokeKey(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.RevokeAPIKey(r.Context(), id); err != nil {
		storeErr(w, err)
		return
	}
	s.hub.DropAgent(id)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) listDevices(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "all"
	}
	devices, err := s.hub.Devices(r.Context(), r.PathValue("id"), status)
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, map[string]any{"devices": devices})
}

// deviceProject finds which project a device id belongs to. Device ids are
// UUIDs, so they do not collide across projects in practice; the first match
// wins.
func (s *Server) deviceProject(ctx context.Context, deviceID string) (string, error) {
	ps, err := s.store.Projects(ctx)
	if err != nil {
		return "", err
	}
	for _, p := range ps {
		if _, err := s.store.Device(ctx, p.ID, deviceID); err == nil {
			return p.ID, nil
		}
	}
	return "", store.ErrNotFound
}

func (s *Server) deviceDetail(w http.ResponseWriter, r *http.Request) {
	pid, err := s.deviceProject(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	d, err := s.hub.Device(r.Context(), pid, r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, d)
}

func (s *Server) testDevice(w http.ResponseWriter, r *http.Request) {
	pid, err := s.deviceProject(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	res, err := s.hub.TestDevice(ctx, pid, r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	writeJSON(w, res)
}

func (s *Server) endDevice(w http.ResponseWriter, r *http.Request) {
	pid, err := s.deviceProject(r.Context(), r.PathValue("id"))
	if err != nil {
		storeErr(w, err)
		return
	}
	s.hub.EndDevice(pid, r.PathValue("id"))
	writeJSON(w, map[string]bool{"ok": true})
}
