package studiousage

import (
	"strings"
	"testing"
)

// TestPseudonymFixedVector pins the derivation. The same vector is checked by
// scripts/studio_usage_secrets.ps1 test-pseudonym (and Python's hmac), which
// staff use to prove Render holds the same key without ever displaying it.
// If this fails, every account's GA4 user id has changed.
func TestPseudonymFixedVector(t *testing.T) {
	key := []byte(strings.Repeat("0123456789abcdef", 4))
	const want = "dxs1_5096997600b9be4caa87e59849aea764"
	for _, account := range []string{
		"7e570000-0000-4000-8000-00000000000a",
		"7E570000-0000-4000-8000-00000000000A",   // case-insensitive
		" 7e570000-0000-4000-8000-00000000000a ", // trimmed
	} {
		if got := Pseudonym(key, account); got != want {
			t.Fatalf("Pseudonym(%q) = %s, want %s", account, got, want)
		}
	}
	if len(want) != 37 {
		t.Fatal("user ids are dxs1_ + 32 hex characters")
	}
}
