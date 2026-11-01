package server

import (
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/zaneliu/remote-webview-debugger/gateway/internal/ids"
)

const (
	sessionCookie = "rwd_session"
	sessionTTL    = 12 * time.Hour
	pbkdfIter     = 210_000
)

// hashPassword returns "pbkdf2$<iter>$<salt>$<hash>".
func hashPassword(pw string) string {
	salt := ids.Secret(16)
	key, _ := pbkdf2.Key(sha256.New, pw, []byte(salt), pbkdfIter, 32)
	return fmt.Sprintf("pbkdf2$%d$%s$%s", pbkdfIter, salt, hex.EncodeToString(key))
}

func checkPassword(stored, pw string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2" {
		return false
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil {
		return false
	}
	want, err := hex.DecodeString(parts[3])
	if err != nil {
		return false
	}
	got, _ := pbkdf2.Key(sha256.New, pw, []byte(parts[2]), iter, len(want))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// Session tokens are stateless: "<expiry>.<hmac>". Rotating the session
// secret (or the admin password, which re-derives it) logs everyone out.
func (s *Server) signSession(exp time.Time) string {
	payload := strconv.FormatInt(exp.Unix(), 10)
	m := hmac.New(sha256.New, []byte(s.sessionSecret))
	m.Write([]byte("admin|" + payload))
	return payload + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func (s *Server) validSession(tok string) bool {
	payload, sig, ok := strings.Cut(tok, ".")
	if !ok {
		return false
	}
	exp, err := strconv.ParseInt(payload, 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return false
	}
	want := s.signSession(time.Unix(exp, 0))
	_, wantSig, _ := strings.Cut(want, ".")
	return hmac.Equal([]byte(sig), []byte(wantSig))
}

func (s *Server) setSession(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: s.signSession(time.Now().Add(sessionTTL)), Path: "/",
		HttpOnly: true, Secure: isHTTPS(r), SameSite: http.SameSiteLaxMode, MaxAge: int(sessionTTL.Seconds()),
	})
}

func clearSession(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", HttpOnly: true, Secure: isHTTPS(r),
		SameSite: http.SameSiteLaxMode, MaxAge: -1})
}

// requireAdmin guards the console API: a valid session cookie, plus the
// X-RWD-CSRF header on writes (browsers cannot add it cross-site without a
// CORS preflight we never allow).
func (s *Server) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(sessionCookie)
		if err != nil || !s.validSession(c.Value) {
			writeErr(w, http.StatusUnauthorized, "unauthorized", "请先登录")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("X-RWD-CSRF") != "1" {
			writeErr(w, http.StatusForbidden, "csrf", "缺少 X-RWD-CSRF 请求头")
			return
		}
		next(w, r)
	}
}

func isHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

// clientIP trusts X-Forwarded-For only when configured to (behind a proxy).
func (s *Server) clientIP(r *http.Request) string {
	if s.cfg.TrustProxy {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first, _, _ := strings.Cut(xff, ",")
			return strings.TrimSpace(first)
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// limiter is a small fixed-window rate limiter keyed by string.
type limiter struct {
	mu     sync.Mutex
	limit  int
	window time.Duration
	hits   map[string]*window
}

type window struct {
	start time.Time
	n     int
}

func newLimiter(limit int, w time.Duration) *limiter {
	l := &limiter{limit: limit, window: w, hits: map[string]*window{}}
	go func() {
		for range time.Tick(w) {
			l.mu.Lock()
			for k, v := range l.hits {
				if time.Since(v.start) > l.window {
					delete(l.hits, k)
				}
			}
			l.mu.Unlock()
		}
	}()
	return l
}

func (l *limiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.hits[key]
	if w == nil || time.Since(w.start) > l.window {
		l.hits[key] = &window{start: time.Now(), n: 1}
		return true
	}
	w.n++
	return w.n <= l.limit
}
