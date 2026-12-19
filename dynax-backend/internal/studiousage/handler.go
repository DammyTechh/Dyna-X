package studiousage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/time/rate"

	"github.com/dynalimb/dynax-backend/internal/auth"
	"github.com/dynalimb/dynax-backend/internal/middleware"
	"github.com/dynalimb/dynax-backend/pkg/logger"
	"github.com/dynalimb/dynax-backend/pkg/response"
)

// Environment variables (server-side only; never shipped to the desktop app).
const (
	EnvMeasurementID = "STUDIO_GA4_MEASUREMENT_ID"
	EnvAPISecret     = "STUDIO_GA4_API_SECRET"
	EnvHMACKey       = "STUDIO_ANALYTICS_HMAC_KEY"
	EnvEndpoint      = "STUDIO_GA4_MP_ENDPOINT" // optional override (debug/loopback)
)

// accessTokenIssuer is the issuer of access tokens (refresh tokens use
// "dynax-api-refresh" and are refused here).
const accessTokenIssuer = "dynax-api"

const minHMACKeyLen = 32

var (
	measurementIDRe = regexp.MustCompile(`^G-[A-Z0-9]{4,20}$`)
	apiSecretRe     = regexp.MustCompile(`^[A-Za-z0-9_\-]{8,128}$`)
)

// Config is the relay configuration.
type Config struct {
	MeasurementID string
	APISecret     string
	HMACKey       []byte
	Endpoint      string
}

// ConfigFromEnv reads the relay configuration. Invalid values are dropped
// (the relay then reports itself as not configured) and never logged.
func ConfigFromEnv() Config {
	c := Config{
		MeasurementID: strings.TrimSpace(os.Getenv(EnvMeasurementID)),
		APISecret:     strings.TrimSpace(os.Getenv(EnvAPISecret)),
		Endpoint:      strings.TrimSpace(os.Getenv(EnvEndpoint)),
	}
	if key := os.Getenv(EnvHMACKey); len(key) >= minHMACKeyLen {
		c.HMACKey = []byte(key)
	}
	if !measurementIDRe.MatchString(c.MeasurementID) {
		c.MeasurementID = ""
	}
	if !apiSecretRe.MatchString(c.APISecret) {
		c.APISecret = ""
	}
	if c.Endpoint == "" {
		c.Endpoint = DefaultEndpoint
	} else if !validEndpoint(c.Endpoint) {
		c.Endpoint = ""
	}
	return c
}

// RelayEnabled: every value needed to forward events is present and valid.
func (c Config) RelayEnabled() bool {
	return c.MeasurementID != "" && c.APISecret != "" && len(c.HMACKey) >= minHMACKeyLen && c.Endpoint != ""
}

// Handler serves the usage relay and the admin pseudonym lookup.
type Handler struct {
	cfg     Config
	sender  *Sender
	dedupe  *Deduper
	limiter *accountLimiter
	now     func() time.Time
	// labelAllAsTest is set only by the opt-in temporary verification relay
	// (live_test.go, STUDIO_USAGE_DEVSERVER_LIVE=1): every event it forwards
	// is labelled a test event, whatever the desktop sent.
	labelAllAsTest bool
}

// NewHandler builds the handler. A disabled relay answers 503 so the desktop
// keeps its queue (events then expire locally after 71 h).
func NewHandler(cfg Config) *Handler {
	return &Handler{
		cfg: cfg,
		sender: &Sender{
			Endpoint: cfg.Endpoint, MeasurementID: cfg.MeasurementID, APISecret: cfg.APISecret,
			HTTP:     &http.Client{Timeout: 8 * time.Second},
			Validate: strings.Contains(cfg.Endpoint, "/debug/"),
			Attempts: 3, Backoff: 400 * time.Millisecond,
		},
		dedupe:  NewDeduper(72*time.Hour, 200_000),
		limiter: newAccountLimiter(rate.Every(3*time.Second), 20),
		now:     time.Now,
	}
}

// LogStatus writes one startup line saying whether the relay is configured.
func (h *Handler) LogStatus() {
	logger.Get().Info().Bool("relay_enabled", h.cfg.RelayEnabled()).
		Bool("pseudonym_key", len(h.cfg.HMACKey) >= minHMACKeyLen).
		Msg("studio usage analytics")
}

// IngestResult tells the desktop what to do with each event id.
type IngestResult struct {
	Accepted  []string         `json:"accepted"`
	Duplicate []string         `json:"duplicate"`
	Retry     []string         `json:"retry"`
	Rejected  []RejectedResult `json:"rejected"`
}

// RejectedResult is a permanent refusal; the desktop deletes the event.
type RejectedResult struct {
	EventID string `json:"event_id"`
	Reason  string `json:"reason"`
}

func abort(c *gin.Context, status int, code, message string) {
	c.AbortWithStatusJSON(status, response.Envelope{Success: false, Error: &response.APIError{Code: code, Message: message}})
}

// Ingest relays a batch of export events to GA4.
//
// POST /api/v1/studio/usage/events — access JWT, admin or professional role.
func (h *Handler) Ingest(c *gin.Context) {
	receivedAt := h.now()
	if !h.cfg.RelayEnabled() {
		abort(c, http.StatusServiceUnavailable, "ANALYTICS_NOT_CONFIGURED", "Usage analytics is not configured on this server.")
		return
	}
	claims, _ := c.Get(middleware.CtxClaims)
	cl, ok := claims.(*auth.Claims)
	if !ok || cl.Issuer != accessTokenIssuer || cl.UserID == "" {
		abort(c, http.StatusUnauthorized, "UNAUTHORIZED", "An access token is required.")
		return
	}
	if !h.limiter.allow(cl.UserID) {
		response.TooManyRequests(c)
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxRequestBytes)
	raw, err := io.ReadAll(c.Request.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			abort(c, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "Request body too large.")
			return
		}
		abort(c, http.StatusBadRequest, "INVALID_PAYLOAD", "Request body could not be read.")
		return
	}
	var batch IncomingBatch
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&batch); err != nil || dec.More() {
		abort(c, http.StatusBadRequest, "INVALID_PAYLOAD", "Request body does not match the usage-event contract.")
		return
	}
	if batch.Schema != SchemaVersion || !uuidV4Re.MatchString(batch.ClientID) ||
		len(batch.Events) == 0 || len(batch.Events) > MaxEventsPerRequest {
		abort(c, http.StatusBadRequest, "INVALID_PAYLOAD", "Request body does not match the usage-event contract.")
		return
	}
	// The desktop's account id is a binding check only: queued events that
	// belong to another account are refused, never re-attributed.
	if !sameAccount(batch.AccountID, cl.UserID) {
		abort(c, http.StatusForbidden, "ACCOUNT_MISMATCH", "These events belong to a different account.")
		return
	}
	sentAt, ok := parseTime(batch.SentAt)
	if !ok {
		abort(c, http.StatusBadRequest, "INVALID_PAYLOAD", "Request body does not match the usage-event contract.")
		return
	}

	result := IngestResult{Accepted: []string{}, Duplicate: []string{}, Retry: []string{}, Rejected: []RejectedResult{}}
	seen := map[string]bool{}
	var valid []validEvent
	for _, e := range batch.Events {
		if seen[e.EventID] {
			result.Rejected = append(result.Rejected, RejectedResult{EventID: safeID(e.EventID), Reason: ReasonDuplicateInBatch})
			continue
		}
		seen[e.EventID] = true
		v, reason := validateEvent(e, sentAt, receivedAt)
		if reason != "" {
			result.Rejected = append(result.Rejected, RejectedResult{EventID: safeID(e.EventID), Reason: reason})
			continue
		}
		if h.labelAllAsTest {
			v.Test = true
		}
		if !h.dedupe.Reserve(v.EventID) {
			result.Duplicate = append(result.Duplicate, v.EventID)
			continue
		}
		valid = append(valid, v)
	}

	userID := Pseudonym(h.cfg.HMACKey, cl.UserID)
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	for _, group := range groupByDevice(valid) {
		err := h.sender.Send(ctx, buildPayload(batch.ClientID, userID, group))
		for _, e := range group {
			switch {
			case err == nil:
				h.dedupe.Commit(e.EventID)
				result.Accepted = append(result.Accepted, e.EventID)
			case errors.Is(err, ErrUpstreamRejected):
				h.dedupe.Release(e.EventID)
				result.Rejected = append(result.Rejected, RejectedResult{EventID: e.EventID, Reason: ReasonUpstreamRejected})
			default:
				h.dedupe.Release(e.EventID)
				result.Retry = append(result.Retry, e.EventID)
			}
		}
		if err != nil {
			logger.Get().Warn().Str("outcome", err.Error()).Int("events", len(group)).Msg("studio usage relay")
		}
	}
	logger.Get().Info().Int("accepted", len(result.Accepted)).Int("duplicate", len(result.Duplicate)).
		Int("retry", len(result.Retry)).Int("rejected", len(result.Rejected)).Msg("studio usage batch")
	response.OK(c, "Usage events processed", result)
}

// safeID echoes an event id only if it is a well-formed UUID (never arbitrary input).
func safeID(id string) string {
	if anyUUIDRe.MatchString(id) {
		return strings.ToLower(id)
	}
	return ""
}

// AdminPseudonym derives the GA4 user_id for one account so authorised staff
// can find it in GA4 User Explorer. Pure computation: no database access.
//
// GET /api/v1/admin/studio-analytics/user-id/:account_id — admin only.
func (h *Handler) AdminPseudonym(c *gin.Context) {
	if len(h.cfg.HMACKey) < minHMACKeyLen {
		abort(c, http.StatusServiceUnavailable, "ANALYTICS_NOT_CONFIGURED", "The analytics pseudonym key is not configured.")
		return
	}
	account := strings.ToLower(strings.TrimSpace(c.Param("account_id")))
	if !anyUUIDRe.MatchString(account) {
		response.BadRequest(c, "INVALID_ACCOUNT_ID", "account_id must be a DynaX account UUID.")
		return
	}
	logger.Get().Info().Str("admin_user_id", middleware.GetUserID(c)).Str("target_account_id", account).
		Msg("studio analytics pseudonym derived")
	response.OK(c, "GA4 user id derived", gin.H{
		"account_id":  account,
		"ga4_user_id": Pseudonym(h.cfg.HMACKey, account),
		"property":    "DynaX Studio Desktop",
		"where":       "GA4 > Explore > User explorer: search the Effective user ID",
	})
}

// accountLimiter is a per-account token bucket with idle cleanup.
type accountLimiter struct {
	mu      sync.Mutex
	every   rate.Limit
	burst   int
	buckets map[string]*limiterEntry
}

type limiterEntry struct {
	l    *rate.Limiter
	seen time.Time
}

func newAccountLimiter(every rate.Limit, burst int) *accountLimiter {
	return &accountLimiter{every: every, burst: burst, buckets: map[string]*limiterEntry{}}
}

func (a *accountLimiter) allow(account string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	if len(a.buckets) > 10_000 {
		for k, v := range a.buckets {
			if now.Sub(v.seen) > 30*time.Minute {
				delete(a.buckets, k)
			}
		}
	}
	e, ok := a.buckets[account]
	if !ok {
		e = &limiterEntry{l: rate.NewLimiter(a.every, a.burst)}
		a.buckets[account] = e
	}
	e.seen = now
	return e.l.Allow()
}
