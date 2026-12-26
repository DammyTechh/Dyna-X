package studiousage

import (
	"net/http"
	"testing"

	"github.com/dynalimb/dynax-backend/internal/models"
)

// TestParaSlabExportsAreCounted pins the workflow/device pair that DynaX Studio
// add-on 1.24.75.32 reports for ParaSlab, the parametric posterior leg backslab.
//
// Until the pair was added to the closed vocabulary the relay refused these
// events with invalid_workflow, so ParaSlab exports never reached GA4 and were
// missing from the export counts. The ids below are the contract with the
// desktop add-on: changing either side alone silently stops the counting again.
func TestParaSlabExportsAreCounted(t *testing.T) {
	hs := newHarness(t)
	tok := hs.token(accountA, models.RoleProsthetist)

	e := event(uuidN(1))
	e["workflow"] = "paraslab"
	e["device"] = "backslab"
	e["studio_version"] = "1.24.75.32"

	rec, out := hs.do("POST", path, tok, batch(accountA, e))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	r := data(t, out)
	if len(r.Accepted) != 1 || len(r.Rejected) != 0 {
		t.Fatalf("ParaSlab export was not accepted: %+v", r)
	}
	if hs.ga.count() != 1 {
		t.Fatalf("GA calls = %d, want 1", hs.ga.count())
	}
	params := hs.ga.payloads[0].Events[0].Params
	if params["studio_workflow"] != "paraslab" || params["studio_device"] != "backslab" {
		t.Fatalf("forwarded params = %v", params)
	}

	// The pair is closed in both directions: ParaSlab produces backslabs only,
	// so another device under the same workflow must still be refused.
	wrong := event(uuidN(2))
	wrong["workflow"] = "paraslab"
	wrong["device"] = "insole"
	if _, out := hs.do("POST", path, tok, batch(accountA, wrong)); true {
		r := data(t, out)
		if len(r.Rejected) != 1 || r.Rejected[0].Reason != ReasonInvalidDevice {
			t.Fatalf("a wrong device under paraslab must be refused: %+v", r)
		}
	}
}
