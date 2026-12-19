package studiousage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/time/rate"

	"github.com/dynalimb/dynax-backend/internal/auth"
	"github.com/dynalimb/dynax-backend/internal/middleware"
	"github.com/dynalimb/dynax-backend/internal/models"
)

const (
	testJWTSecret = "test-jwt-secret-for-studio-usage-only"
	testHMACKey   = "0123456789abcdef0123456789abcdef-test-key"
	testSecret    = "MPsecretValue_123"
	accountA      = "6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"
	accountB      = "11111111-2222-4333-8444-555555555555"
	installID     = "9b2f7d3e-5c4a-4e1b-8a2c-3d4e5f6a7b8c"
)

func init() { gin.SetMode(gin.TestMode) }

// fakeGA records Measurement Protocol requests.
type fakeGA struct {
	mu       sync.Mutex
	payloads []mpPayload
	queries  []string
	status   int
	srv      *httptest.Server
}

func newFakeGA(t *testing.T) *fakeGA {
	f := &fakeGA{status: http.StatusNoContent}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var p mpPayload
		dec := json.NewDecoder(bytes.NewReader(body))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&p); err != nil {
			t.Errorf("relay sent an unexpected payload shape: %v (%s)", err, body)
		}
		f.mu.Lock()
		f.payloads = append(f.payloads, p)
		f.queries = append(f.queries, r.URL.RawQuery)
		status := f.status
		f.mu.Unlock()
		w.WriteHeader(status)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeGA) count() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.payloads) }

type harness struct {
	t      *testing.T
	ga     *fakeGA
	h      *Handler
	router *gin.Engine
	jwt    *auth.Manager
	now    time.Time
}

func newHarness(t *testing.T) *harness {
	ga := newFakeGA(t)
	cfg := Config{MeasurementID: "G-TEST1234", APISecret: testSecret, HMACKey: []byte(testHMACKey), Endpoint: ga.srv.URL + "/mp/collect"}
	h := NewHandler(cfg)
	h.sender.Backoff = time.Millisecond
	h.limiter = newAccountLimiter(rate.Inf, 1) // the rate-limit test installs real limits
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	h.now = func() time.Time { return now }
	mgr := auth.NewManager(testJWTSecret, time.Hour, 24*time.Hour)
	r := gin.New()
	protected := r.Group("/api/v1")
	protected.Use(middleware.Authenticate(mgr))
	usage := protected.Group("/studio/usage")
	usage.Use(middleware.RequireAdminOrProfessional())
	usage.POST("/events", h.Ingest)
	admin := protected.Group("/admin")
	admin.Use(middleware.RequireAdmin())
	admin.GET("/studio-analytics/user-id/:account_id", h.AdminPseudonym)
	return &harness{t: t, ga: ga, h: h, router: r, jwt: mgr, now: now}
}

func (hs *harness) token(account string, role models.Role) string {
	pair, err := hs.jwt.Generate(account, "clinician@example.com", role)
	if err != nil {
		hs.t.Fatal(err)
	}
	return pair.AccessToken
}

func (hs *harness) do(method, path, token string, body any) (*httptest.ResponseRecorder, map[string]any) {
	var buf io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		buf = strings.NewReader(b)
	default:
		data, _ := json.Marshal(b)
		buf = bytes.NewReader(data)
	}
	req := httptest.NewRequest(method, path, buf)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	hs.router.ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec, out
}

func event(id string) map[string]any {
	return map[string]any{
		"event_id": id, "name": EventExportCompleted, "exported_at": "2026-12-08T10:00:00Z",
		"workflow": "paramold_mould", "device": "liner_mould", "workspace": "not_applicable",
		"format": "stl", "files": 4, "studio_version": "1.24.74", "os": "Windows", "os_version": "10.0.26300",
	}
}

func batch(account string, events ...map[string]any) map[string]any {
	return map[string]any{"schema": 1, "account_id": account, "client_id": installID, "sent_at": "2026-12-08T11:00:00Z", "events": events}
}

func uuidN(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }

func data(t *testing.T, out map[string]any) IngestResult {
	t.Helper()
	raw, _ := json.Marshal(out["data"])
	var r IngestResult
	if err := json.Unmarshal(raw, &r); err != nil {
		t.Fatalf("bad result: %v", out)
	}
	return r
}

const path = "/api/v1/studio/usage/events"

func TestAcceptedEventProducesExactMeasurementProtocolPayload(t *testing.T) {
	hs := newHarness(t)
	rec, out := hs.do("POST", path, hs.token(accountA, models.RoleProsthetist), batch(accountA, event(uuidN(1))))
	if rec.Code != 200 {
		t.Fatalf("status %d %s", rec.Code, rec.Body)
	}
	if r := data(t, out); len(r.Accepted) != 1 || r.Accepted[0] != uuidN(1) {
		t.Fatalf("accepted = %+v", r)
	}
	if hs.ga.count() != 1 {
		t.Fatalf("GA calls = %d", hs.ga.count())
	}
	p := hs.ga.payloads[0]
	if p.UserID != Pseudonym([]byte(testHMACKey), accountA) || !strings.HasPrefix(p.UserID, PseudonymPrefix) {
		t.Fatalf("user_id = %q", p.UserID)
	}
	if p.ClientID != installID || p.Device == nil || p.Device.Category != "desktop" || p.Device.OperatingSystem != "Windows" {
		t.Fatalf("client/device = %+v %+v", p.ClientID, p.Device)
	}
	if len(p.Events) != 1 {
		t.Fatalf("one export operation must be one event, got %d", len(p.Events))
	}
	e := p.Events[0]
	// Exported 1 h before the client sent it → 1 h before the server received it.
	if want := hs.now.Add(-time.Hour).UnixMicro(); e.TimestampMicros != want {
		t.Fatalf("timestamp %d want %d", e.TimestampMicros, want)
	}
	if e.Params["exported_files"].(float64) != 4 || e.Params["studio_workflow"] != "paramold_mould" ||
		e.Params["studio_device"] != "liner_mould" || e.Params["studio_workspace"] != "not_applicable" ||
		e.Params["export_format"] != "stl" || e.Params["software_version"] != "1.24.74" || e.Params["event_id"] != uuidN(1) {
		t.Fatalf("params = %v", e.Params)
	}
	if p.Consent.AdUserData != "DENIED" || p.Consent.AdPersonalization != "DENIED" {
		t.Fatalf("consent = %+v", p.Consent)
	}
	if _, ok := e.Params["session_id"]; ok {
		t.Fatalf("session_id must be omitted when the desktop sent none: %v", e.Params)
	}
	if _, ok := e.Params["engagement_time_msec"]; ok {
		t.Fatal("engagement_time_msec must never be fabricated")
	}
	q := hs.ga.queries[0]
	if !strings.Contains(q, "measurement_id=G-TEST1234") || !strings.Contains(q, "api_secret="+testSecret) {
		t.Fatalf("query = %s", q)
	}
	raw, _ := json.Marshal(p)
	for _, forbidden := range []string{accountA, "clinician@example.com", `"user_location"`, `"ip_override"`, `"user_data"`, `"user_properties"`} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("payload leaks %q: %s", forbidden, raw)
		}
	}
}

func TestSessionIDAndTestLabel(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleProsthetist)
	e := event(uuidN(40))
	e["session_id"] = 1765280000
	e["test"] = true
	_, out := hs.do("POST", path, tok, batch(accountA, e, event(uuidN(41))))
	if r := data(t, out); len(r.Accepted) != 2 {
		t.Fatalf("result %+v", r)
	}
	evs := hs.ga.payloads[0].Events
	if evs[0].Params["session_id"].(float64) != 1765280000 || evs[0].Params["software_version"] != "1.24.74-test" {
		t.Fatalf("labelled test event params = %v", evs[0].Params)
	}
	if evs[1].Params["software_version"] != "1.24.74" {
		t.Fatalf("unlabelled event must keep its version: %v", evs[1].Params)
	}
	for i, bad := range []any{-1, 5, 123456789, 10000000000, "1765280000"} {
		b := event(uuidN(50 + i))
		b["session_id"] = bad
		rec, out := hs.do("POST", path, tok, batch(accountA, b))
		if rec.Code == 200 {
			if r := data(t, out); len(r.Rejected) != 1 || r.Rejected[0].Reason != ReasonInvalidSession {
				t.Fatalf("session_id %v: %+v", bad, r)
			}
		} else if rec.Code != 400 {
			t.Fatalf("session_id %v: status %d", bad, rec.Code)
		}
	}
}

func TestDuplicateSubmissionForwardedOnce(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleOrthotist)
	hs.do("POST", path, tok, batch(accountA, event(uuidN(2))))
	_, out := hs.do("POST", path, tok, batch(accountA, event(uuidN(2)), event(uuidN(3))))
	r := data(t, out)
	if len(r.Duplicate) != 1 || r.Duplicate[0] != uuidN(2) || len(r.Accepted) != 1 {
		t.Fatalf("result %+v", r)
	}
	_, out = hs.do("POST", path, tok, batch(accountA, event(uuidN(4)), event(uuidN(4))))
	r = data(t, out)
	if len(r.Accepted) != 1 || len(r.Rejected) != 1 || r.Rejected[0].Reason != ReasonDuplicateInBatch {
		t.Fatalf("in-batch duplicate %+v", r)
	}
	if hs.ga.count() != 3 {
		t.Fatalf("GA calls = %d", hs.ga.count())
	}
}

func TestSameAccountDifferentInstallsShareUserID(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleProsthetist)
	b1 := batch(accountA, event(uuidN(5)))
	b2 := batch(accountA, event(uuidN(6)))
	b2["client_id"] = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
	hs.do("POST", path, tok, b1)
	hs.do("POST", path, tok, b2)
	if hs.ga.payloads[0].UserID != hs.ga.payloads[1].UserID || hs.ga.payloads[0].ClientID == hs.ga.payloads[1].ClientID {
		t.Fatal("same account must share user_id across installations, with distinct client_ids")
	}
	tokB := hs.token(accountB, models.RoleProsthetist)
	hs.do("POST", path, tokB, batch(accountB, event(uuidN(7))))
	if hs.ga.payloads[2].UserID == hs.ga.payloads[0].UserID || hs.ga.payloads[2].ClientID != installID {
		t.Fatal("different accounts on one installation must get different user_ids")
	}
}

func TestAccountMismatchRefusedNeverReattributed(t *testing.T) {
	hs := newHarness(t)
	rec, out := hs.do("POST", path, hs.token(accountB, models.RoleProsthetist), batch(accountA, event(uuidN(8))))
	if rec.Code != http.StatusForbidden || out["error"].(map[string]any)["code"] != "ACCOUNT_MISMATCH" || hs.ga.count() != 0 {
		t.Fatalf("status %d %v calls %d", rec.Code, out, hs.ga.count())
	}
}

func TestAuthenticationFailures(t *testing.T) {
	hs := newHarness(t)
	b := batch(accountA, event(uuidN(9)))
	cases := map[string]struct {
		token string
		want  int
	}{
		"missing":      {"", 401},
		"garbage":      {"not-a-jwt", 401},
		"patient role": {hs.token(accountA, models.RolePatient), 403},
	}
	pair, _ := hs.jwt.Generate(accountA, "x@example.com", models.RoleProsthetist)
	cases["refresh token"] = struct {
		token string
		want  int
	}{pair.RefreshToken, 401}
	expired, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, &auth.Claims{UserID: accountA, Role: models.RoleProsthetist,
		RegisteredClaims: jwt.RegisteredClaims{Issuer: "dynax-api", Subject: accountA, ExpiresAt: jwt.NewNumericDate(time.Now().Add(-time.Minute))}}).
		SignedString([]byte(testJWTSecret))
	cases["expired"] = struct {
		token string
		want  int
	}{expired, 401}
	forged, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, &auth.Claims{UserID: accountA, Role: models.RoleProsthetist,
		RegisteredClaims: jwt.RegisteredClaims{Issuer: "dynax-api", Subject: accountA, ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour))}}).
		SignedString([]byte("someone-elses-secret"))
	cases["forged signature"] = struct {
		token string
		want  int
	}{forged, 401}
	none, _ := jwt.NewWithClaims(jwt.SigningMethodNone, &auth.Claims{UserID: accountA, Role: models.RoleAdmin,
		RegisteredClaims: jwt.RegisteredClaims{Issuer: "dynax-api"}}).SignedString(jwt.UnsafeAllowNoneSignatureType)
	cases["alg none"] = struct {
		token string
		want  int
	}{none, 401}
	for name, c := range cases {
		rec, _ := hs.do("POST", path, c.token, b)
		if rec.Code != c.want {
			t.Errorf("%s: status %d want %d", name, rec.Code, c.want)
		}
	}
	if hs.ga.count() != 0 {
		t.Fatalf("GA called %d times on auth failures", hs.ga.count())
	}
}

func TestMaliciousAndInvalidPayloads(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleProsthetist)
	whole := map[string]any{
		"unknown top-level field": func() any { b := batch(accountA, event(uuidN(10))); b["email"] = "x@y.z"; return b }(),
		"unknown event field":     func() any { e := event(uuidN(10)); e["file_path"] = `C:\Users\p\scan.stl`; return batch(accountA, e) }(),
		"not json":                "{events:",
		"trailing data":           `{"schema":1}{"schema":1}`,
		"wrong schema":            func() any { b := batch(accountA, event(uuidN(10))); b["schema"] = 2; return b }(),
		"bad client id":           func() any { b := batch(accountA, event(uuidN(10))); b["client_id"] = "C:/x"; return b }(),
		"no events":               batch(accountA),
		"26 events": func() any {
			var es []map[string]any
			for i := 0; i < 26; i++ {
				es = append(es, event(uuidN(100+i)))
			}
			return batch(accountA, es...)
		}(),
	}
	for name, body := range whole {
		rec, _ := hs.do("POST", path, tok, body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	rec, _ := hs.do("POST", path, tok, `{"schema":1,"pad":"`+strings.Repeat("a", MaxRequestBytes)+`"}`)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("oversize: %d", rec.Code)
	}

	per := map[string]func(map[string]any){
		ReasonInvalidEventID:   func(e map[string]any) { e["event_id"] = "../../etc" },
		ReasonUnknownEvent:     func(e map[string]any) { e["name"] = "purchase" },
		ReasonInvalidWorkflow:  func(e map[string]any) { e["workflow"] = "patient@clinic.com" },
		ReasonInvalidDevice:    func(e map[string]any) { e["device"] = "tt_cover" },
		ReasonInvalidWorkspace: func(e map[string]any) { e["workspace"] = "guided" }, // non-Creator must be not_applicable
		ReasonInvalidFormat:    func(e map[string]any) { e["format"] = "csv" },
		ReasonInvalidFiles:     func(e map[string]any) { e["files"] = 0 },
		ReasonInvalidVersion:   func(e map[string]any) { e["studio_version"] = "1.24/../../x" },
		ReasonInvalidOS:        func(e map[string]any) { e["os"] = "Windows 11 (John's PC)" },
		ReasonInvalidTime:      func(e map[string]any) { e["exported_at"] = "yesterday" },
	}
	n := 200
	for reason, mutate := range per {
		n++
		e := event(uuidN(n))
		mutate(e)
		_, out := hs.do("POST", path, tok, batch(accountA, e))
		r := data(t, out)
		if len(r.Rejected) != 1 || r.Rejected[0].Reason != reason || len(r.Accepted) != 0 {
			t.Errorf("%s: %+v", reason, r)
		}
		raw, _ := json.Marshal(out)
		if strings.Contains(string(raw), "patient@clinic.com") || strings.Contains(string(raw), "John") {
			t.Errorf("%s: response echoes submitted values: %s", reason, raw)
		}
	}
	if hs.ga.count() != 0 {
		t.Fatalf("GA called for invalid input: %d", hs.ga.count())
	}
}

func TestTimeWindowAndClientClockSkew(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleProsthetist)
	old := event(uuidN(300))
	old["exported_at"] = "2026-12-05T10:59:00Z" // 72h01m before sent_at
	_, out := hs.do("POST", path, tok, batch(accountA, old))
	if r := data(t, out); len(r.Rejected) != 1 || r.Rejected[0].Reason != ReasonExpired {
		t.Fatalf("expired: %+v", r)
	}
	// Desktop clock 10 hours fast: exported 30 min before sending, by its own clock.
	skewed := event(uuidN(301))
	skewed["exported_at"] = "2026-12-08T21:30:00Z"
	b := batch(accountA, skewed)
	b["sent_at"] = "2026-12-08T22:00:00Z"
	_, out = hs.do("POST", path, tok, b)
	if r := data(t, out); len(r.Accepted) != 1 {
		t.Fatalf("skewed clock should be accepted: %+v", r)
	}
	if got, want := hs.ga.payloads[0].Events[0].TimestampMicros, hs.now.Add(-30*time.Minute).UnixMicro(); got != want {
		t.Fatalf("skew-corrected timestamp %d want %d", got, want)
	}
	future := event(uuidN(302))
	future["exported_at"] = "2026-12-08T12:00:00Z" // 1 h after sent_at on the same clock
	_, out = hs.do("POST", path, tok, batch(accountA, future))
	if r := data(t, out); len(r.Rejected) != 1 || r.Rejected[0].Reason != ReasonInvalidTime {
		t.Fatalf("future: %+v", r)
	}
}

func TestUpstreamFailuresRetryOrReject(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleProsthetist)
	hs.ga.status = http.StatusServiceUnavailable
	_, out := hs.do("POST", path, tok, batch(accountA, event(uuidN(400))))
	if r := data(t, out); len(r.Retry) != 1 || len(r.Accepted) != 0 {
		t.Fatalf("5xx should ask for retry: %+v", r)
	}
	if hs.ga.count() != 3 {
		t.Fatalf("bounded retries: %d attempts", hs.ga.count())
	}
	hs.ga.status = http.StatusNoContent
	_, out = hs.do("POST", path, tok, batch(accountA, event(uuidN(400))))
	if r := data(t, out); len(r.Accepted) != 1 {
		t.Fatalf("a released id must be accepted on retry: %+v", r)
	}
	hs.ga.status = http.StatusBadRequest
	before := hs.ga.count()
	_, out = hs.do("POST", path, tok, batch(accountA, event(uuidN(401))))
	if r := data(t, out); len(r.Rejected) != 1 || r.Rejected[0].Reason != ReasonUpstreamRejected {
		t.Fatalf("4xx should reject: %+v", r)
	}
	if hs.ga.count()-before != 1 {
		t.Fatal("4xx must not be retried")
	}
}

func TestNotConfiguredAndRateLimit(t *testing.T) {
	hs := newHarness(t)
	hs.h.cfg.APISecret = ""
	rec, _ := hs.do("POST", path, hs.token(accountA, models.RoleProsthetist), batch(accountA, event(uuidN(500))))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured: %d", rec.Code)
	}
	hs = newHarness(t)
	hs.h.limiter = newAccountLimiter(rate.Every(3*time.Second), 20) // production values
	tok := hs.token(accountA, models.RoleProsthetist)
	limited := false
	for i := 0; i < 40; i++ {
		rec, _ := hs.do("POST", path, tok, batch(accountA, event(uuidN(600+i))))
		if rec.Code == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("per-account rate limit never triggered")
	}
	rec, _ = hs.do("POST", path, hs.token(accountB, models.RoleProsthetist), batch(accountB, event(uuidN(700))))
	if rec.Code != 200 {
		t.Fatalf("another account must not share the bucket: %d", rec.Code)
	}
}

func TestAdminPseudonymLookup(t *testing.T) {
	hs := newHarness(t)
	rec, out := hs.do("GET", "/api/v1/admin/studio-analytics/user-id/"+strings.ToUpper(accountA), hs.token(accountB, models.RoleAdmin), nil)
	if rec.Code != 200 || out["data"].(map[string]any)["ga4_user_id"] != Pseudonym([]byte(testHMACKey), accountA) {
		t.Fatalf("admin lookup %d %v", rec.Code, out)
	}
	if rec, _ := hs.do("GET", "/api/v1/admin/studio-analytics/user-id/"+accountA, hs.token(accountB, models.RoleProsthetist), nil); rec.Code != 403 {
		t.Fatalf("non-admin: %d", rec.Code)
	}
	if rec, _ := hs.do("GET", "/api/v1/admin/studio-analytics/user-id/not-a-uuid", hs.token(accountB, models.RoleAdmin), nil); rec.Code != 400 {
		t.Fatalf("bad id: %d", rec.Code)
	}
}

func TestPseudonymProperties(t *testing.T) {
	k := []byte(testHMACKey)
	a := Pseudonym(k, accountA)
	if a != Pseudonym(k, strings.ToUpper(accountA)) || a != Pseudonym(k, " "+accountA+" ") {
		t.Fatal("pseudonym must be case/space insensitive")
	}
	if a == Pseudonym(k, accountB) || a == Pseudonym([]byte(testHMACKey+"x"), accountA) {
		t.Fatal("pseudonym must differ per account and per key")
	}
	if len(a) != len(PseudonymPrefix)+32 || strings.Contains(a, accountA[:8]) {
		t.Fatalf("pseudonym format %q", a)
	}
}

func TestSenderErrorsNeverContainSecret(t *testing.T) {
	s := &Sender{Endpoint: "http://127.0.0.1:1/mp/collect", MeasurementID: "G-TEST1234", APISecret: testSecret, Attempts: 1,
		HTTP: &http.Client{Timeout: 200 * time.Millisecond}}
	err := s.Send(context.Background(), mpPayload{ClientID: installID, UserID: "dxs1_x"})
	if err == nil || strings.Contains(err.Error(), testSecret) {
		t.Fatalf("err = %v", err)
	}
}

func TestConfigFromEnvValidation(t *testing.T) {
	t.Setenv(EnvMeasurementID, "G-ABC123XYZ")
	t.Setenv(EnvAPISecret, "abcDEF123_-xyz")
	t.Setenv(EnvHMACKey, strings.Repeat("k", 32))
	t.Setenv(EnvEndpoint, "")
	if c := ConfigFromEnv(); !c.RelayEnabled() || c.Endpoint != DefaultEndpoint {
		t.Fatalf("valid config disabled: %+v", c.Endpoint)
	}
	t.Setenv(EnvEndpoint, "https://evil.example.com/mp/collect")
	if ConfigFromEnv().RelayEnabled() {
		t.Fatal("a non-Google endpoint must disable the relay")
	}
	t.Setenv(EnvEndpoint, "")
	t.Setenv(EnvHMACKey, "short")
	if ConfigFromEnv().RelayEnabled() {
		t.Fatal("a short HMAC key must disable the relay")
	}
}

func TestDeduperBoundsAndTTL(t *testing.T) {
	d := NewDeduper(time.Hour, 3)
	clock := time.Unix(0, 0)
	d.now = func() time.Time { return clock }
	for i := 0; i < 5; i++ {
		if !d.Reserve(uuidN(i)) {
			t.Fatal("fresh id refused")
		}
		d.Commit(uuidN(i))
	}
	if d.Len() != 3 {
		t.Fatalf("bound not kept: %d", d.Len())
	}
	if d.Reserve(uuidN(4)) {
		t.Fatal("recent id accepted twice")
	}
	clock = clock.Add(2 * time.Hour)
	if !d.Reserve(uuidN(4)) {
		t.Fatal("expired id should be forgotten")
	}
}
