package studiousage

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// pseudonymDomain separates this HMAC use from any other use of the key and
// versions the derivation. Changing it re-keys every GA4 user.
const pseudonymDomain = "dynax-studio-ga4-user-id:v1:"

// PseudonymPrefix marks DynaX Studio GA4 user ids so staff recognise them.
const PseudonymPrefix = "dxs1_"

// Pseudonym returns the stable GA4 user_id for a DynaX account UUID:
// "dxs1_" + the first 128 bits of HMAC-SHA256(key, domain || lower(uuid)), hex.
// It cannot be reversed without the key, and the same account always maps to
// the same id on every installation.
func Pseudonym(key []byte, accountUUID string) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(pseudonymDomain))
	mac.Write([]byte(strings.ToLower(strings.TrimSpace(accountUUID))))
	sum := mac.Sum(nil)
	return PseudonymPrefix + hex.EncodeToString(sum[:16])
}
