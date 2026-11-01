// Package store persists projects, API keys, known devices and settings in
// SQLite. Live state (connected pages, control state, timelines) lives in the
// hub, in memory.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/zaneliu/remote-webview-debugger/gateway/internal/ids"
	_ "modernc.org/sqlite"
)

var ErrNotFound = errors.New("not found")

type Store struct {
	db *sql.DB
}

type Project struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	AppKey         string   `json:"appKey"`
	AllowedOrigins []string `json:"allowedOrigins"`
	Disabled       bool     `json:"disabled"`
	CreatedAt      int64    `json:"createdAt"`
}

type APIKey struct {
	ID         string `json:"id"`
	ProjectID  string `json:"projectId"`
	Name       string `json:"name"`
	Prefix     string `json:"prefix"`
	CreatedAt  int64  `json:"createdAt"`
	LastUsedAt *int64 `json:"lastUsedAt"`
	RevokedAt  *int64 `json:"revokedAt"`
}

type AppInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type Device struct {
	ProjectID string   `json:"projectId"`
	DeviceID  string   `json:"id"`
	Code      string   `json:"code"`
	UserID    string   `json:"userId"`
	Platform  string   `json:"platform"`
	UA        string   `json:"ua"`
	App       *AppInfo `json:"app"`
	FirstSeen int64    `json:"firstSeenAt"`
	LastSeen  int64    `json:"lastSeenAt"`
}

const schema = `
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  app_key TEXT NOT NULL UNIQUE,
  allowed_origins TEXT NOT NULL DEFAULT '[]',
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS devices (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  ua TEXT NOT NULL DEFAULT '',
  app TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (project_id, device_id)
);
`

func Open(path string) (*Store, error) {
	dsn := fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// One writer keeps SQLite simple; the gateway's write rate is low.
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func now() int64 { return time.Now().UnixMilli() }

// Setting returns a stored setting, creating it with gen() if absent.
func (s *Store) Setting(ctx context.Context, key string, gen func() string) (string, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT v FROM settings WHERE k = ?`, key).Scan(&v)
	if err == nil {
		return v, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	v = gen()
	if _, err := s.db.ExecContext(ctx, `INSERT INTO settings (k, v) VALUES (?, ?)`, key, v); err != nil {
		return "", err
	}
	return v, nil
}

func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, key, value)
	return err
}

// --- projects ---

func scanProject(row interface{ Scan(...any) error }) (*Project, error) {
	var p Project
	var origins string
	var disabled int
	if err := row.Scan(&p.ID, &p.Name, &p.AppKey, &origins, &disabled, &p.CreatedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	p.Disabled = disabled != 0
	_ = json.Unmarshal([]byte(origins), &p.AllowedOrigins)
	if p.AllowedOrigins == nil {
		p.AllowedOrigins = []string{}
	}
	return &p, nil
}

const projectCols = `id, name, app_key, allowed_origins, disabled, created_at`

func (s *Store) Projects(ctx context.Context) ([]*Project, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+projectCols+` FROM projects ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Project{}
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) Project(ctx context.Context, id string) (*Project, error) {
	return scanProject(s.db.QueryRowContext(ctx, `SELECT `+projectCols+` FROM projects WHERE id = ?`, id))
}

func (s *Store) ProjectByAppKey(ctx context.Context, key string) (*Project, error) {
	return scanProject(s.db.QueryRowContext(ctx, `SELECT `+projectCols+` FROM projects WHERE app_key = ?`, key))
}

func cleanOrigins(in []string) []string {
	out := []string{}
	for _, o := range in {
		o = strings.TrimRight(strings.TrimSpace(o), "/")
		if o != "" {
			out = append(out, o)
		}
	}
	return out
}

func (s *Store) CreateProject(ctx context.Context, name string, origins []string) (*Project, error) {
	p := &Project{ID: ids.ID(), Name: name, AppKey: ids.AppKey(), AllowedOrigins: cleanOrigins(origins), CreatedAt: now()}
	o, _ := json.Marshal(p.AllowedOrigins)
	_, err := s.db.ExecContext(ctx, `INSERT INTO projects (`+projectCols+`) VALUES (?, ?, ?, ?, 0, ?)`,
		p.ID, p.Name, p.AppKey, string(o), p.CreatedAt)
	if err != nil {
		return nil, err
	}
	return p, nil
}

type ProjectPatch struct {
	Name           *string   `json:"name"`
	AllowedOrigins *[]string `json:"allowedOrigins"`
	Disabled       *bool     `json:"disabled"`
}

func (s *Store) UpdateProject(ctx context.Context, id string, patch ProjectPatch) (*Project, error) {
	p, err := s.Project(ctx, id)
	if err != nil {
		return nil, err
	}
	if patch.Name != nil {
		p.Name = strings.TrimSpace(*patch.Name)
	}
	if patch.AllowedOrigins != nil {
		p.AllowedOrigins = cleanOrigins(*patch.AllowedOrigins)
	}
	if patch.Disabled != nil {
		p.Disabled = *patch.Disabled
	}
	o, _ := json.Marshal(p.AllowedOrigins)
	disabled := 0
	if p.Disabled {
		disabled = 1
	}
	_, err = s.db.ExecContext(ctx, `UPDATE projects SET name = ?, allowed_origins = ?, disabled = ? WHERE id = ?`, p.Name, string(o), disabled, id)
	return p, err
}

func (s *Store) RotateAppKey(ctx context.Context, id string) (*Project, error) {
	if _, err := s.db.ExecContext(ctx, `UPDATE projects SET app_key = ? WHERE id = ?`, ids.AppKey(), id); err != nil {
		return nil, err
	}
	return s.Project(ctx, id)
}

func (s *Store) DeleteProject(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM projects WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// --- API keys ---

const keyCols = `id, project_id, name, prefix, created_at, last_used_at, revoked_at`

func scanKey(row interface{ Scan(...any) error }) (*APIKey, error) {
	var k APIKey
	var used, revoked sql.NullInt64
	if err := row.Scan(&k.ID, &k.ProjectID, &k.Name, &k.Prefix, &k.CreatedAt, &used, &revoked); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if used.Valid {
		k.LastUsedAt = &used.Int64
	}
	if revoked.Valid {
		k.RevokedAt = &revoked.Int64
	}
	return &k, nil
}

func (s *Store) APIKeys(ctx context.Context, projectID string) ([]*APIKey, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+keyCols+` FROM api_keys WHERE project_id = ? ORDER BY created_at DESC`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*APIKey{}
	for rows.Next() {
		k, err := scanKey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// CreateAPIKey stores a new key and returns it with its plaintext, which is
// never stored and cannot be recovered later.
func (s *Store) CreateAPIKey(ctx context.Context, pepper, projectID, name string) (*APIKey, string, error) {
	plain := ids.APIKey()
	k := &APIKey{ID: ids.ID(), ProjectID: projectID, Name: name, Prefix: plain[:16], CreatedAt: now()}
	_, err := s.db.ExecContext(ctx, `INSERT INTO api_keys (id, project_id, name, prefix, hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		k.ID, k.ProjectID, k.Name, k.Prefix, ids.HashKey(pepper, plain), k.CreatedAt)
	if err != nil {
		return nil, "", err
	}
	return k, plain, nil
}

// APIKeyByHash returns the key unless it is revoked.
func (s *Store) APIKeyByHash(ctx context.Context, hash string) (*APIKey, error) {
	return scanKey(s.db.QueryRowContext(ctx, `SELECT `+keyCols+` FROM api_keys WHERE hash = ? AND revoked_at IS NULL`, hash))
}

func (s *Store) APIKey(ctx context.Context, id string) (*APIKey, error) {
	return scanKey(s.db.QueryRowContext(ctx, `SELECT `+keyCols+` FROM api_keys WHERE id = ?`, id))
}

func (s *Store) TouchAPIKey(ctx context.Context, id string) {
	_, _ = s.db.ExecContext(ctx, `UPDATE api_keys SET last_used_at = ? WHERE id = ?`, now(), id)
}

func (s *Store) RevokeAPIKey(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now(), id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// --- devices ---

const deviceCols = `project_id, device_id, code, user_id, platform, ua, app, first_seen, last_seen`

func scanDevice(row interface{ Scan(...any) error }) (*Device, error) {
	var d Device
	var app string
	if err := row.Scan(&d.ProjectID, &d.DeviceID, &d.Code, &d.UserID, &d.Platform, &d.UA, &app, &d.FirstSeen, &d.LastSeen); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if app != "" {
		d.App = &AppInfo{}
		_ = json.Unmarshal([]byte(app), d.App)
	}
	return &d, nil
}

// UpsertDevice records a sighting of a device and returns it with its
// permanent device code (assigned on first sight).
func (s *Store) UpsertDevice(ctx context.Context, d Device) (*Device, error) {
	app := ""
	if d.App != nil {
		b, _ := json.Marshal(d.App)
		app = string(b)
	}
	t := now()
	existing, err := s.Device(ctx, d.ProjectID, d.DeviceID)
	if err == nil {
		_, err = s.db.ExecContext(ctx, `UPDATE devices SET user_id = ?, platform = ?, ua = ?, app = ?, last_seen = ? WHERE project_id = ? AND device_id = ?`,
			d.UserID, d.Platform, d.UA, app, t, d.ProjectID, d.DeviceID)
		if err != nil {
			return nil, err
		}
		existing.UserID, existing.Platform, existing.UA, existing.App, existing.LastSeen = d.UserID, d.Platform, d.UA, d.App, t
		return existing, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return nil, err
	}
	for range 5 {
		d.Code = ids.DeviceCode()
		d.FirstSeen, d.LastSeen = t, t
		_, err = s.db.ExecContext(ctx, `INSERT INTO devices (`+deviceCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			d.ProjectID, d.DeviceID, d.Code, d.UserID, d.Platform, d.UA, app, d.FirstSeen, d.LastSeen)
		if err == nil {
			return &d, nil
		}
		if !strings.Contains(err.Error(), "UNIQUE") {
			return nil, err
		}
	}
	return nil, err
}

func (s *Store) Device(ctx context.Context, projectID, deviceID string) (*Device, error) {
	return scanDevice(s.db.QueryRowContext(ctx, `SELECT `+deviceCols+` FROM devices WHERE project_id = ? AND device_id = ?`, projectID, deviceID))
}

func (s *Store) DeviceByCode(ctx context.Context, projectID, code string) (*Device, error) {
	return scanDevice(s.db.QueryRowContext(ctx, `SELECT `+deviceCols+` FROM devices WHERE project_id = ? AND code = ?`, projectID, code))
}

func (s *Store) Devices(ctx context.Context, projectID string, limit int) ([]*Device, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+deviceCols+` FROM devices WHERE project_id = ? ORDER BY last_seen DESC LIMIT ?`, projectID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Device{}
	for rows.Next() {
		d, err := scanDevice(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) DeviceStats(ctx context.Context, projectID string) (total int, firstSeen *int64, err error) {
	var first sql.NullInt64
	err = s.db.QueryRowContext(ctx, `SELECT COUNT(*), MIN(first_seen) FROM devices WHERE project_id = ?`, projectID).Scan(&total, &first)
	if first.Valid {
		firstSeen = &first.Int64
	}
	return
}
