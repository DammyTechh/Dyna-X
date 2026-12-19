package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/dynalimb/dynax-backend/internal/auth"
	"github.com/dynalimb/dynax-backend/internal/config"
)

func init() { gin.SetMode(gin.TestMode) }

// testRouter builds the real router with the real middleware chain. Handler
// pointers stay nil on purpose: these tests assert routing and auth, which
// both resolve before any handler body runs, so no database is needed.
func testRouter(t *testing.T) *gin.Engine {
	t.Helper()
	cfg := &config.Config{}
	cfg.App.Env = "test"
	cfg.App.Name = "DynaX API (test)"
	cfg.App.Version = "test"
	// A permissive limit: these tests assert status codes, not throttling.
	cfg.Security.RateLimitRPS = 1000
	cfg.Security.RateLimitBurst = 1000

	jwtMgr := auth.NewManager("router-test-secret", time.Hour, 24*time.Hour)
	return NewRouter(cfg, jwtMgr, &Handlers{})
}

func status(t *testing.T, r *gin.Engine, method, path string) int {
	t.Helper()
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
	return rec.Code
}

// TestStudioUsageRouteIsRegistered guards the regression that blocked DynaX
// Studio export tracking: the relay existed but its route was never mounted,
// so production answered 404 and every desktop kept queueing its exports
// until they expired. An unauthenticated request must be refused by the auth
// middleware (401) — a 404 here means the route is missing again.
func TestStudioUsageRouteIsRegistered(t *testing.T) {
	r := testRouter(t)

	if got := status(t, r, http.MethodPost, "/api/v1/studio/usage/events"); got != http.StatusUnauthorized {
		t.Fatalf("POST /api/v1/studio/usage/events without a token: got %d, want %d (404 means the route is not registered)",
			got, http.StatusUnauthorized)
	}

	// The admin pseudonym lookup must be mounted and admin-gated too.
	const account = "/api/v1/admin/studio-analytics/user-id/7e570000-0000-4000-8000-00000000000a"
	if got := status(t, r, http.MethodGet, account); got != http.StatusUnauthorized {
		t.Fatalf("GET admin studio-analytics user-id without a token: got %d, want %d",
			got, http.StatusUnauthorized)
	}

	// A control: an unmounted path under the same prefix still answers 404, so
	// the assertions above really distinguish "registered" from "missing".
	if got := status(t, r, http.MethodPost, "/api/v1/studio/usage/nonexistent"); got != http.StatusNotFound {
		t.Fatalf("control path: got %d, want %d", got, http.StatusNotFound)
	}
}

// TestStudioIngestionRoutesUnaffected checks the pre-existing public Studio
// endpoints still resolve after the usage group was added, since both live
// under the /studio path space.
func TestStudioIngestionRoutesUnaffected(t *testing.T) {
	r := testRouter(t)

	// Admin-only token management still requires a token (401, not 404).
	if got := status(t, r, http.MethodGet, "/api/v1/studio/tokens"); got != http.StatusUnauthorized {
		t.Fatalf("GET /api/v1/studio/tokens: got %d, want %d", got, http.StatusUnauthorized)
	}

	if got := status(t, r, http.MethodGet, "/health"); got != http.StatusOK {
		t.Fatalf("GET /health: got %d, want %d", got, http.StatusOK)
	}
}
