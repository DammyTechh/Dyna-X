package studiousage

// Opt-in tests that use the network or run a local development server.
// They are skipped unless their environment variable is set, so the normal
// `go test ./...` never contacts Google and never blocks.
//
//   STUDIO_USAGE_LIVE_DEBUG=1 go test ./internal/studiousage -run TestLiveGoogleValidation -v
//       Sends production-format payloads for every workflow/device pair to
//       Google's validation server (/debug/mp/collect). Nothing is recorded in
//       any GA4 property; the validation server does not check api_secret.
//
//   STUDIO_USAGE_DEVSERVER=127.0.0.1:18080 STUDIO_USAGE_DEVSERVER_JWT=<secret> \
//   STUDIO_USAGE_DEVSERVER_CAPTURE=<file.jsonl> [STUDIO_USAGE_DEVSERVER_VALIDATE=1] \
//   [STUDIO_USAGE_DEVSERVER_SECONDS=600] go test ./internal/studiousage -run TestDevServer -v -timeout 0
//       Serves the real Ingest handler behind the real JWT/role middleware for
//       desktop end-to-end tests. "Measurement Protocol" requests go to a local
//       capture endpoint that appends each payload (and, with VALIDATE=1,
//       Google's validation findings for it) to the capture file.
//
//   STUDIO_USAGE_DEVSERVER_LIVE=1 (with STUDIO_USAGE_DEVSERVER and _JWT; no
//   _CAPTURE) turns the same server into the TEMPORARY VERIFICATION RELAY: it
//   forwards to the real GA4 property using STUDIO_GA4_MEASUREMENT_ID,
//   STUDIO_GA4_API_SECRET and STUDIO_ANALYTICS_HMAC_KEY from the environment,
//   and labels EVERY event as a test event (software_version "<v>-test").
//   Loopback only; tokens are signed with the throwaway _JWT secret, so it
//   accepts only synthetic test accounts, never a real DynaX session.

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/dynalimb/dynax-backend/internal/auth"
	"github.com/dynalimb/dynax-backend/internal/middleware"
)

func TestLiveGoogleValidation(t *testing.T) {
	if os.Getenv("STUDIO_USAGE_LIVE_DEBUG") != "1" {
		t.Skip("set STUDIO_USAGE_LIVE_DEBUG=1 to validate payloads with Google")
	}
	s := &Sender{Endpoint: DebugEndpoint, MeasurementID: "G-TEST1234", APISecret: "validation-only", Validate: true,
		Attempts: 2, Backoff: time.Second, HTTP: &http.Client{Timeout: 15 * time.Second}}
	now := time.Now()
	n := 0
	for workflow, devices := range workflowDevices {
		for device := range devices {
			workspaces := []string{"not_applicable"}
			if workflow == "creator" {
				workspaces = []string{"guided", "advanced", "freeform", "not_applicable"}
			}
			for _, ws := range workspaces {
				n++
				e := validEvent{IncomingEvent: IncomingEvent{EventID: uuidN(9000 + n), Name: EventExportCompleted,
					Workflow: workflow, Device: device, Workspace: ws, Format: "stl", Files: 4,
					StudioVersion: "1.24.74", OS: "Windows", OSVersion: "10.0.26300", SessionID: now.Unix() - 3600,
					Test: n%2 == 0}, OccurredAt: now.Add(-70 * time.Hour)}
				p := buildPayload(installID, Pseudonym([]byte(testHMACKey), accountA), []validEvent{e})
				if err := s.Send(context.Background(), p); err != nil {
					t.Errorf("%s/%s/%s: %v %+v", workflow, device, ws, err, s.LastValidation)
				}
			}
		}
	}
	// A full 25-event batch (the largest request the relay sends).
	var batch []validEvent
	for i := 0; i < MaxEventsPerRequest; i++ {
		batch = append(batch, validEvent{IncomingEvent: IncomingEvent{EventID: uuidN(9500 + i), Name: EventExportCompleted,
			Workflow: "parasole", Device: "insole_parametric", Workspace: "not_applicable", Format: "obj", Files: 1,
			StudioVersion: "1.24.74", OS: "Windows", OSVersion: "10.0.26300"}, OccurredAt: now.Add(-time.Duration(i) * time.Minute)})
	}
	if err := s.Send(context.Background(), buildPayload(installID, "dxs1_0123456789abcdef0123456789abcdef", batch)); err != nil {
		t.Errorf("25-event batch: %v %+v", err, s.LastValidation)
	}
	t.Logf("validated %d single-event payloads + one 25-event batch with Google's validation server", n)
}

func TestDevServer(t *testing.T) {
	addr := os.Getenv("STUDIO_USAGE_DEVSERVER")
	secret := os.Getenv("STUDIO_USAGE_DEVSERVER_JWT")
	capture := os.Getenv("STUDIO_USAGE_DEVSERVER_CAPTURE")
	live := os.Getenv("STUDIO_USAGE_DEVSERVER_LIVE") == "1"
	if addr == "" || secret == "" || (capture == "" && !live) {
		t.Skip("development server not requested")
	}
	if host, _, err := net.SplitHostPort(addr); err != nil || (host != "127.0.0.1" && host != "localhost") {
		t.Fatal("the development server only listens on loopback")
	}
	validate := os.Getenv("STUDIO_USAGE_DEVSERVER_VALIDATE") == "1"
	seconds, _ := strconv.Atoi(os.Getenv("STUDIO_USAGE_DEVSERVER_SECONDS"))
	if seconds <= 0 {
		seconds = 600
	}

	var mu sync.Mutex
	captureSrv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		entry := map[string]any{"secret_in_query": r.URL.Query().Get("api_secret") == "devserver-secret", "payload": json.RawMessage(body)}
		if validate {
			v := &Sender{Endpoint: DebugEndpoint, MeasurementID: "G-TEST1234", APISecret: "validation-only", Validate: true,
				Attempts: 2, Backoff: time.Second, HTTP: &http.Client{Timeout: 15 * time.Second}}
			var p mpPayload
			_ = json.Unmarshal(body, &p)
			err := v.Send(r.Context(), p)
			entry["google_validation_messages"] = v.LastValidation
			entry["google_validation_ok"] = err == nil
		}
		line, _ := json.Marshal(entry)
		mu.Lock()
		f, err := os.OpenFile(capture, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err == nil {
			_, _ = f.Write(append(line, '\n'))
			_ = f.Close()
		}
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = captureSrv.Serve(ln) }()
	defer captureSrv.Close()

	h := NewHandler(Config{MeasurementID: "G-DEVSERVER", APISecret: "devserver-secret",
		HMACKey: []byte(strings.Repeat("d", 32)), Endpoint: "http://" + ln.Addr().String() + "/mp/collect"})
	if live {
		cfg := ConfigFromEnv()
		if !cfg.RelayEnabled() {
			t.Fatal("live relay needs STUDIO_GA4_MEASUREMENT_ID, STUDIO_GA4_API_SECRET and STUDIO_ANALYTICS_HMAC_KEY")
		}
		h = NewHandler(cfg)
		h.labelAllAsTest = true
		t.Logf("TEMPORARY VERIFICATION RELAY -> GA4 %s (every event labelled -test)", cfg.MeasurementID)
	}
	if os.Getenv("STUDIO_USAGE_DEVSERVER_FAIL") == "1" {
		h.cfg.APISecret = "" // simulate an unconfigured / unavailable relay (503)
	}
	mgr := auth.NewManager(secret, time.Hour, 24*time.Hour)
	r := gin.New()
	api := r.Group("/api/v1")
	api.Use(middleware.Authenticate(mgr))
	usage := api.Group("/studio/usage")
	usage.Use(middleware.RequireAdminOrProfessional())
	usage.POST("/events", h.Ingest)
	srv := &http.Server{Addr: addr, Handler: r}
	go func() { _ = srv.ListenAndServe() }()
	t.Logf("dev server on http://%s for %ds (capture: %s)", addr, seconds, capture)
	time.Sleep(time.Duration(seconds) * time.Second)
	_ = srv.Shutdown(context.Background())
	_ = bytes.MinRead
}
