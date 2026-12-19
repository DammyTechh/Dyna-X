package studiousage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// DefaultEndpoint is Google's Measurement Protocol collection endpoint.
const DefaultEndpoint = "https://www.google-analytics.com/mp/collect"

// DebugEndpoint is Google's validation server: same request, returns
// validationMessages, never appears in reports, does not check api_secret.
const DebugEndpoint = "https://www.google-analytics.com/debug/mp/collect"

var (
	// ErrUpstreamRejected: Google answered non-2xx (a malformed request).
	// Google's guidance is not to retry the same request.
	ErrUpstreamRejected = errors.New("measurement protocol rejected the request")
	// ErrUpstreamUnavailable: network failure or 5xx after bounded retries.
	ErrUpstreamUnavailable = errors.New("measurement protocol unreachable")
)

// mpDevice is the request-level device block. Only category and operating
// system are sent; no model, brand, language or screen data.
type mpDevice struct {
	Category               string `json:"category"`
	OperatingSystem        string `json:"operating_system,omitempty"`
	OperatingSystemVersion string `json:"operating_system_version,omitempty"`
}

// mpConsent is always sent with both values DENIED: usage events are never
// used for advertising or ad personalisation.
type mpConsent struct {
	AdUserData        string `json:"ad_user_data"`
	AdPersonalization string `json:"ad_personalization"`
}

var deniedConsent = mpConsent{AdUserData: "DENIED", AdPersonalization: "DENIED"}

type mpEvent struct {
	Name            string         `json:"name"`
	TimestampMicros int64          `json:"timestamp_micros"`
	Params          map[string]any `json:"params"`
}

// mpPayload deliberately has no user_location, ip_override, user_data or
// user_properties fields: none of them can ever be sent (D7). Consent is
// always present and always DENIED for both advertising signals.
type mpPayload struct {
	ClientID string    `json:"client_id"`
	UserID   string    `json:"user_id"`
	Device   *mpDevice `json:"device,omitempty"`
	Consent  mpConsent `json:"consent"`
	Events   []mpEvent `json:"events"`
}

// ValidationMessage is one finding from the debug endpoint.
type ValidationMessage struct {
	FieldPath      string `json:"fieldPath"`
	Description    string `json:"description"`
	ValidationCode string `json:"validationCode"`
}

// Sender posts payloads to the Measurement Protocol.
type Sender struct {
	Endpoint      string
	MeasurementID string
	APISecret     string
	HTTP          *http.Client
	// Validate parses the debug endpoint's validationMessages and treats any
	// message as a rejection. Only for the debug endpoint (dev/test).
	Validate bool
	Attempts int
	Backoff  time.Duration
	// LastValidation holds the most recent debug findings (tests/dev only).
	LastValidation []ValidationMessage
}

func (s *Sender) collectURL() string {
	q := url.Values{}
	q.Set("measurement_id", s.MeasurementID)
	q.Set("api_secret", s.APISecret)
	return s.Endpoint + "?" + q.Encode()
}

// Send posts one payload. It retries only network errors and 5xx, never 4xx.
// Error strings never contain the URL (it carries the API secret).
func (s *Sender) Send(ctx context.Context, p mpPayload) error {
	body, err := json.Marshal(p)
	if err != nil {
		return fmt.Errorf("%w: encode", ErrUpstreamRejected)
	}
	attempts := s.Attempts
	if attempts < 1 {
		attempts = 1
	}
	for attempt := 1; attempt <= attempts; attempt++ {
		status, respBody, netErr := s.post(ctx, body)
		switch {
		case netErr == nil && status >= 200 && status < 300:
			if s.Validate {
				var out struct {
					ValidationMessages []ValidationMessage `json:"validationMessages"`
				}
				if json.Unmarshal(respBody, &out) != nil {
					return fmt.Errorf("%w: unreadable validation response", ErrUpstreamRejected)
				}
				s.LastValidation = out.ValidationMessages
				if len(out.ValidationMessages) > 0 {
					return fmt.Errorf("%w: %d validation message(s)", ErrUpstreamRejected, len(out.ValidationMessages))
				}
			}
			return nil
		case netErr == nil && status >= 400 && status < 500:
			return fmt.Errorf("%w: http %d", ErrUpstreamRejected, status)
		}
		if attempt < attempts {
			select {
			case <-ctx.Done():
				return ErrUpstreamUnavailable
			case <-time.After(s.Backoff * time.Duration(attempt)):
			}
		}
	}
	return ErrUpstreamUnavailable
}

func (s *Sender) post(ctx context.Context, body []byte) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.collectURL(), bytes.NewReader(body))
	if err != nil {
		return 0, nil, errors.New("request build failed")
	}
	req.Header.Set("Content-Type", "application/json")
	client := s.HTTP
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		// Never wrap err: *url.Error would carry the secret-bearing URL.
		return 0, nil, errors.New("network error")
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	return resp.StatusCode, data, nil
}

// buildPayload converts validated events (same account, same install) into
// one Measurement Protocol request.
func buildPayload(clientID, userID string, events []validEvent) mpPayload {
	p := mpPayload{ClientID: clientID, UserID: userID, Consent: deniedConsent}
	if len(events) > 0 {
		first := events[0]
		p.Device = &mpDevice{Category: "desktop", OperatingSystem: first.OS, OperatingSystemVersion: first.OSVersion}
	}
	for _, e := range events {
		version := e.StudioVersion
		if e.Test {
			version += TestVersionSuffix
		}
		params := map[string]any{
			"studio_workflow":  e.Workflow,
			"studio_device":    e.Device,
			"studio_workspace": e.Workspace,
			"export_format":    e.Format,
			"exported_files":   e.Files,
			"software_version": version,
			// Not registered as a dimension (high cardinality). Kept so a
			// future BigQuery export could remove residual duplicates.
			"event_id": e.EventID,
		}
		// session_id is the real desktop session. engagement_time_msec is
		// deliberately NOT sent: Studio does not measure engagement and a
		// made-up value would corrupt GA4's engagement metrics.
		if e.SessionID > 0 {
			params["session_id"] = e.SessionID
		}
		p.Events = append(p.Events, mpEvent{Name: e.Name, TimestampMicros: e.OccurredAt.UnixMicro(), Params: params})
	}
	return p
}

// groupByDevice splits events whose OS differs (the device block is
// request-level). In practice one batch comes from one installation.
func groupByDevice(events []validEvent) [][]validEvent {
	var groups [][]validEvent
	keyOf := func(e validEvent) string { return e.OS + "\x00" + e.OSVersion }
	pos := map[string]int{}
	for _, e := range events {
		k := keyOf(e)
		i, ok := pos[k]
		if !ok {
			i = len(groups)
			pos[k] = i
			groups = append(groups, nil)
		}
		groups[i] = append(groups[i], e)
	}
	return groups
}

// validEndpoint allows only Google's MP hosts over https, or loopback http
// for local development and tests.
func validEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.RawQuery != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if u.Scheme == "https" && (host == "www.google-analytics.com" || host == "region1.google-analytics.com") {
		return u.Path == "/mp/collect" || u.Path == "/debug/mp/collect"
	}
	return u.Scheme == "http" && (host == "127.0.0.1" || host == "localhost")
}
