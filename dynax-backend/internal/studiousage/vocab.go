// Package studiousage relays consented DynaX Studio usage events (successful
// 3D design exports) to Google Analytics 4 through the Measurement Protocol.
//
// Design rules (see docs/STUDIO_USAGE_ANALYTICS.md):
//   - The account is taken ONLY from the verified access JWT. The desktop app's
//     account_id is a binding check and is never forwarded.
//   - GA4 receives an HMAC pseudonym of the account UUID as its native user_id.
//     The HMAC key and the Measurement Protocol API secret live only in this
//     server's environment.
//   - Every field is a closed vocabulary. No free text, names, emails, paths,
//     file names, measurements, geometry, IP addresses or locations are accepted
//     or sent.
//   - Nothing is written to any database: the relay is stateless apart from a
//     bounded in-memory duplicate filter.
package studiousage

import (
	"regexp"
	"strings"
	"time"
)

// EventExportCompleted is the only event name accepted in schema 1.
const EventExportCompleted = "studio_export_completed"

// SchemaVersion of the desktop → server contract.
const SchemaVersion = 1

// TestVersionSuffix is appended to software_version for labelled test events.
const TestVersionSuffix = "-test"

const (
	// MaxEventsPerRequest mirrors the Measurement Protocol per-request limit.
	MaxEventsPerRequest = 25
	// MaxRequestBytes caps a request body. A full 25-event batch is ~9 kB.
	MaxRequestBytes = 64 << 10
	// MaxEventAge is the oldest event forwarded. GA4 accepts events up to 72 h
	// old and silently RE-DATES older ones (RELAXED validation), so anything
	// near the limit is refused instead of being reported on the wrong date.
	MaxEventAge = 71 * time.Hour
	// maxClockSkew tolerates a send time slightly before the export time on
	// the same client clock (e.g. an NTP adjustment between the two).
	maxClockSkew = 5 * time.Minute
	// MaxFiles is the largest number of files one export operation writes
	// today (ParaMold mould: 4). Headroom for future multi-part devices.
	MaxFiles = 8
)

// workflowDevices maps each stable workflow id to the device categories it
// can produce. A pair outside this table is rejected.
var workflowDevices = map[string]map[string]bool{
	"creator":          {"custom": true},
	"paraform":         {"tf_socket_qtf": true},
	"parafly_tt":       {"tt_socket": true},
	"parafly_afo":      {"afo": true},
	"parafly_tlso":     {"tlso": true},
	"paramold_finger":  {"finger_mold": true},
	"paramold_mould":   {"liner_mould": true},
	"prosthetic_cover": {"tt_cover": true, "tf_cover_two_part": true, "tf_cover_separate": true},
	"insole":           {"insole": true},
	"parasole":         {"insole_parametric": true},
	"paraslab":         {"backslab": true},
}

// Creators workspace modes exist only for the Creator workflow (D5).
var workspaceModes = map[string]bool{"guided": true, "advanced": true, "freeform": true, "not_applicable": true}

// 3D model formats only. Supporting documents (CSV, reports) are not exports (D4).
var exportFormats = map[string]bool{"stl": true, "obj": true}

var operatingSystems = map[string]bool{"Windows": true, "macOS": true, "Linux": true}

var (
	uuidV4Re     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	anyUUIDRe    = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	versionRe    = regexp.MustCompile(`^[0-9]{1,3}(\.[0-9]{1,4}){1,3}$`)
	osVersionRe  = regexp.MustCompile(`^[0-9]{1,5}(\.[0-9]{1,6}){0,3}$`)
	allowedTimes = []string{time.RFC3339Nano, time.RFC3339}
)

// Rejection reasons. Codes only: the response never echoes submitted values.
const (
	ReasonInvalidEventID   = "invalid_event_id"
	ReasonDuplicateInBatch = "duplicate_in_batch"
	ReasonUnknownEvent     = "unknown_event"
	ReasonInvalidWorkflow  = "invalid_workflow"
	ReasonInvalidDevice    = "invalid_device"
	ReasonInvalidWorkspace = "invalid_workspace"
	ReasonInvalidFormat    = "invalid_format"
	ReasonInvalidFiles     = "invalid_files"
	ReasonInvalidVersion   = "invalid_version"
	ReasonInvalidOS        = "invalid_os"
	ReasonInvalidTime      = "invalid_time"
	ReasonInvalidSession   = "invalid_session"
	ReasonExpired          = "expired"
	ReasonUpstreamRejected = "upstream_rejected"
)

// IncomingEvent is one desktop event. Unknown fields are refused by the decoder.
type IncomingEvent struct {
	EventID       string `json:"event_id"`
	Name          string `json:"name"`
	ExportedAt    string `json:"exported_at"`
	Workflow      string `json:"workflow"`
	Device        string `json:"device"`
	Workspace     string `json:"workspace"`
	Format        string `json:"format"`
	Files         int    `json:"files"`
	StudioVersion string `json:"studio_version"`
	OS            string `json:"os"`
	OSVersion     string `json:"os_version"`
	// SessionID is the desktop app session (unix seconds when the add-on
	// started). Optional: 0 = not sent. Forwarded as GA4 session_id.
	SessionID int64 `json:"session_id,omitempty"`
	// Test marks a labelled test event (DYNAX_USAGE_TEST_LABEL=1 on the
	// desktop). Its software_version is reported with a "-test" suffix so it
	// can never be read as clinical adoption.
	Test bool `json:"test,omitempty"`
}

// IncomingBatch is the request body.
type IncomingBatch struct {
	Schema    int             `json:"schema"`
	AccountID string          `json:"account_id"`
	ClientID  string          `json:"client_id"`
	SentAt    string          `json:"sent_at"`
	Events    []IncomingEvent `json:"events"`
}

// validEvent is an accepted event with its server-computed timestamp.
type validEvent struct {
	IncomingEvent
	OccurredAt time.Time
}

func parseTime(s string) (time.Time, bool) {
	if len(s) == 0 || len(s) > 40 {
		return time.Time{}, false
	}
	for _, layout := range allowedTimes {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// validateEvent checks one event. The event's real time is derived from the
// client's own elapsed time (sent_at − exported_at, both on the same client
// clock) applied to the server's receive time, so a desktop clock that is
// hours wrong cannot misdate events or dodge the age limit.
func validateEvent(e IncomingEvent, clientSentAt, receivedAt time.Time) (validEvent, string) {
	if !uuidV4Re.MatchString(e.EventID) {
		return validEvent{}, ReasonInvalidEventID
	}
	if e.Name != EventExportCompleted {
		return validEvent{}, ReasonUnknownEvent
	}
	devices, ok := workflowDevices[e.Workflow]
	if !ok {
		return validEvent{}, ReasonInvalidWorkflow
	}
	if !devices[e.Device] {
		return validEvent{}, ReasonInvalidDevice
	}
	if !workspaceModes[e.Workspace] || (e.Workflow != "creator" && e.Workspace != "not_applicable") {
		return validEvent{}, ReasonInvalidWorkspace
	}
	if !exportFormats[e.Format] {
		return validEvent{}, ReasonInvalidFormat
	}
	if e.Files < 1 || e.Files > MaxFiles {
		return validEvent{}, ReasonInvalidFiles
	}
	if !versionRe.MatchString(e.StudioVersion) {
		return validEvent{}, ReasonInvalidVersion
	}
	if !operatingSystems[e.OS] || (e.OSVersion != "" && !osVersionRe.MatchString(e.OSVersion)) {
		return validEvent{}, ReasonInvalidOS
	}
	// A session id is a unix time in seconds: positive, 10 digits until 2286.
	if e.SessionID < 0 || (e.SessionID > 0 && (e.SessionID < 1_000_000_000 || e.SessionID > 9_999_999_999)) {
		return validEvent{}, ReasonInvalidSession
	}
	exportedAt, ok := parseTime(e.ExportedAt)
	if !ok {
		return validEvent{}, ReasonInvalidTime
	}
	age := clientSentAt.Sub(exportedAt)
	if age < -maxClockSkew {
		return validEvent{}, ReasonInvalidTime
	}
	if age < 0 {
		age = 0
	}
	if age >= MaxEventAge {
		return validEvent{}, ReasonExpired
	}
	return validEvent{IncomingEvent: e, OccurredAt: receivedAt.Add(-age)}, ""
}

// sameAccount compares UUIDs case-insensitively.
func sameAccount(a, b string) bool {
	return anyUUIDRe.MatchString(a) && strings.EqualFold(a, b)
}
