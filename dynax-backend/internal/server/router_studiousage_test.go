package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/dynalimb/dynax-backend/internal/auth"
	"github.com/dynalimb/dynax-backend/internal/config"
	"github.com/dynalimb/dynax-backend/internal/models"
	"github.com/dynalimb/dynax-backend/internal/studiousage"
)

// TestStudioUsageEndToEndThroughRouter drives a real export event through the
// production chain -- NewRouter, the authenticate and role middleware, and the
// relay -- to a stand-in Measurement Protocol endpoint on loopback.
//
// The package tests in internal/studiousage mount the handler directly, so
// this is the only test that proves the wiring a deploy actually depends on:
// route path, role gate, and env-driven configuration together.
func TestStudioUsageEndToEndThroughRouter(t *testing.T) {
	// Stand-in for Google's collection endpoint.
	type captured struct {
		query string
		body  []byte
	}
	got := make(chan captured, 4)
	ga := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got <- captured{query: r.URL.RawQuery, body: body}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer ga.Close()

	const hmacKey = "router-e2e-pseudonym-key-0123456789abcdef"
	t.Setenv(studiousage.EnvMeasurementID, "G-73H6D1F8SY")
	t.Setenv(studiousage.EnvAPISecret, "routerE2E_secret123")
	t.Setenv(studiousage.EnvHMACKey, hmacKey)
	t.Setenv(studiousage.EnvEndpoint, ga.URL)

	relayCfg := studiousage.ConfigFromEnv()
	if !relayCfg.RelayEnabled() {
		t.Fatal("relay reported itself as not configured with a valid environment")
	}

	cfg := &config.Config{}
	cfg.App.Env = "test"
	cfg.Security.RateLimitRPS = 1000
	cfg.Security.RateLimitBurst = 1000

	const jwtSecret = "router-e2e-jwt-secret"
	jwtMgr := auth.NewManager(jwtSecret, time.Hour, 24*time.Hour)
	r := NewRouter(cfg, jwtMgr, &Handlers{StudioUsage: studiousage.NewHandler(relayCfg)})

	const account = "6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"
	const install = "9b2f7d3e-5c4a-4e1b-8a2c-3d4e5f6a7b8c"
	const eventID = "3c9e1a77-2b44-4c11-9d6e-7f8a9b0c1d2e"

	tokens, err := jwtMgr.Generate(account, "clinician@example.test", models.RoleProsthetist)
	if err != nil {
		t.Fatalf("could not mint an access token: %v", err)
	}

	now := time.Now().UTC()
	batch := map[string]any{
		"schema":     1,
		"account_id": account,
		"client_id":  install,
		"sent_at":    now.Format(time.RFC3339),
		"events": []map[string]any{{
			"event_id":       eventID,
			"name":           "studio_export_completed",
			"exported_at":    now.Add(-2 * time.Minute).Format(time.RFC3339),
			"workflow":       "creator",
			"device":         "custom",
			"workspace":      "freeform",
			"format":         "stl",
			"files":          1,
			"studio_version": "1.24.75.28",
			"os":             "Windows",
			"os_version":     "10.0.26300",
		}},
	}
	payload, err := json.Marshal(batch)
	if err != nil {
		t.Fatalf("could not encode the batch: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/studio/usage/events", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tokens.AccessToken)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("POST usage events: got %d, want 200. body: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Success bool                     `json:"success"`
		Data    studiousage.IngestResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("could not decode the response envelope: %v (%s)", err, rec.Body.String())
	}
	if !resp.Success {
		t.Fatalf("response reported failure: %s", rec.Body.String())
	}
	if len(resp.Data.Accepted) != 1 || resp.Data.Accepted[0] != eventID {
		t.Fatalf("accepted = %v, want exactly [%s] (rejected: %+v, retry: %v)",
			resp.Data.Accepted, eventID, resp.Data.Rejected, resp.Data.Retry)
	}

	// The relay must have forwarded exactly one Measurement Protocol request.
	var sent captured
	select {
	case sent = <-got:
	case <-time.After(5 * time.Second):
		t.Fatal("no Measurement Protocol request reached the stand-in endpoint")
	}

	if want := "measurement_id=G-73H6D1F8SY"; !bytes.Contains([]byte(sent.query), []byte(want)) {
		t.Errorf("forwarded query %q does not carry %q", sent.query, want)
	}

	var forwarded struct {
		ClientID string `json:"client_id"`
		UserID   string `json:"user_id"`
		Consent  struct {
			AdUserData        string `json:"ad_user_data"`
			AdPersonalization string `json:"ad_personalization"`
		} `json:"consent"`
		Events []struct {
			Name   string         `json:"name"`
			Params map[string]any `json:"params"`
		} `json:"events"`
	}
	if err := json.Unmarshal(sent.body, &forwarded); err != nil {
		t.Fatalf("could not decode the forwarded payload: %v (%s)", err, sent.body)
	}

	if forwarded.ClientID != install {
		t.Errorf("client_id = %q, want the installation id %q", forwarded.ClientID, install)
	}
	// GA4 must receive the pseudonym, never the real account id.
	if wantUser := studiousage.Pseudonym([]byte(hmacKey), account); forwarded.UserID != wantUser {
		t.Errorf("user_id = %q, want the HMAC pseudonym %q", forwarded.UserID, wantUser)
	}
	if bytes.Contains(sent.body, []byte(account)) {
		t.Error("the forwarded payload contains the raw account id; only the pseudonym may be sent")
	}
	if forwarded.Consent.AdUserData != "DENIED" || forwarded.Consent.AdPersonalization != "DENIED" {
		t.Errorf("consent = %+v, want both signals DENIED", forwarded.Consent)
	}
	if len(forwarded.Events) != 1 || forwarded.Events[0].Name != "studio_export_completed" {
		t.Fatalf("forwarded events = %+v, want one studio_export_completed", forwarded.Events)
	}
	for key, want := range map[string]string{
		"studio_workflow":  "creator",
		"studio_device":    "custom",
		"studio_workspace": "freeform",
		"export_format":    "stl",
		"software_version": "1.24.75.28",
	} {
		if fmt.Sprint(forwarded.Events[0].Params[key]) != want {
			t.Errorf("param %s = %v, want %q", key, forwarded.Events[0].Params[key], want)
		}
	}
}

// TestStudioUsageRejectsPatientRole confirms the role gate on the route: a
// patient holds a valid token but must never be able to post Studio events.
func TestStudioUsageRejectsPatientRole(t *testing.T) {
	gin.SetMode(gin.TestMode)

	cfg := &config.Config{}
	cfg.App.Env = "test"
	cfg.Security.RateLimitRPS = 1000
	cfg.Security.RateLimitBurst = 1000

	jwtMgr := auth.NewManager("router-role-test-secret", time.Hour, 24*time.Hour)
	r := NewRouter(cfg, jwtMgr, &Handlers{})

	tokens, err := jwtMgr.Generate("6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f", "patient@example.test", models.RolePatient)
	if err != nil {
		t.Fatalf("could not mint an access token: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/studio/usage/events", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Authorization", "Bearer "+tokens.AccessToken)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("patient posting usage events: got %d, want %d", rec.Code, http.StatusForbidden)
	}
}
