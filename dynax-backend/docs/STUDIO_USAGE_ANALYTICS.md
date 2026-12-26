# DynaX Studio usage analytics (GA4 Measurement Protocol relay)

Opt-in export statistics from the DynaX Studio desktop add-on, relayed by this
API to Google Analytics 4. **No database is read or written** for analytics.
Code: `internal/studiousage/`. Desktop side: `dynax_addon/analytics/usage.py`
in the DynaX Studio repository.

```
DynaX Studio (opt-in)  --HTTPS + Studio access JWT-->  api.dynax.app
  bounded per-account queue                          POST /api/v1/studio/usage/events
                                                       validate, bind to JWT account,
                                                       HMAC pseudonym, dedupe (memory)
                                                     --Measurement Protocol-->  GA4
                                                       property "DynaX Studio Desktop"
```

## The event

One `studio_export_completed` per successful export operation (a liner mould
writing 4 STLs is one event with `exported_files = 4`). Parameters, all from
closed vocabularies re-validated here:

| GA4 parameter | Meaning | Register in GA4 as |
|---|---|---|
| `studio_workflow` | creator, paraform, parafly_tt, parafly_afo, parafly_tlso, paramold_finger, paramold_mould, prosthetic_cover, insole, parasole, paraslab | event-scoped custom dimension |
| `studio_device` | custom, tf_socket_qtf, tt_socket, afo, tlso, finger_mold, liner_mould, tt_cover, tf_cover_two_part, tf_cover_separate, insole, insole_parametric, backslab | event-scoped custom dimension |
| `studio_workspace` | guided, advanced, freeform (Creator only), otherwise not_applicable | event-scoped custom dimension |
| `export_format` | stl, obj | event-scoped custom dimension |
| `software_version` | add-on version, e.g. 1.24.74 | event-scoped custom dimension |
| `exported_files` | integer 1-8 | custom **metric** (standard, unit "Standard") |
| `event_id` | random UUID for de-duplication | **do not register** (unique per event) |
| `session_id` | the desktop session: unix seconds when the add-on started in that Blender process | **do not register** (GA4 reserved; builds sessions) |

Also sent: `user_id` = `dxs1_` + first 16 bytes of
HMAC-SHA256(`STUDIO_ANALYTICS_HMAC_KEY`, `"dynax-studio-ga4-user-id:v1:" + account UUID`)
(GA4's native User-ID; never the account UUID, never registered as a
dimension); `client_id` = the installation's pseudonymous UUID; `device` =
`desktop` + OS name/version; `timestamp_micros` = export time;
`consent` = `{"ad_user_data": "DENIED", "ad_personalization": "DENIED"}` on
every request (these events are never used for advertising).

**The same account on several computers** has one `user_id` (the pseudonym is
a pure function of the account UUID and the server key) and one `client_id`
per installation. Two accounts on one computer share the `client_id` but get
different `user_id`s. With reporting identity **Observed**, GA4 counts users by
`user_id`, so "Users who exported" counts accounts, not installations.

**`session_id` and `engagement_time_msec`.** Google's reference says to send
both "to ensure accurate session and user engagement metrics in your reports,
including Realtime", and that events without them "may still appear in some
reports" but will not count toward engagement metrics and "may not be fully
reflected in Realtime user counts". The relay sends the real desktop session
as `session_id` and **deliberately never sends `engagement_time_msec`**:
Studio does not measure engagement, and an invented value would corrupt GA4's
engagement metrics. Consequence: engagement time, engaged sessions and
engagement rate for this property are meaningless (do not report them), and
Realtime *active user* counts may stay at zero. The dashboard uses only
`eventCount`, `totalUsers` and `exported_files`, which do not depend on
engagement.

**Operating system** comes from the request's `device.operating_system` and
fills GA4's built-in `operatingSystem` dimension; no custom dimension is
needed (the live verification below confirms it against the real property).

Never sent: patient data, names, emails, filenames, paths, scans,
measurements, geometry, models, free text, `user_location`, `ip_override`,
`user_data`. Google still sees the API server's IP on each request (that is
how HTTP works); GA4 geography for these events therefore reflects the
server, so **do not report GA4 location for this property**, and turn off
granular location and device data collection in the property.

## Endpoints

`POST /api/v1/studio/usage/events` (JWT; roles admin or professional)

```json
{"schema": 1, "account_id": "<uuid of the signed-in account>",
 "client_id": "<installation uuid v4>", "sent_at": "2026-12-08T11:00:00Z",
 "events": [{"event_id": "<uuid>", "name": "studio_export_completed",
   "exported_at": "2026-12-08T10:00:00Z", "workflow": "paramold_mould",
   "device": "liner_mould", "workspace": "not_applicable", "format": "stl",
   "files": 4, "studio_version": "1.24.74", "os": "Windows", "os_version": "10.0.26300",
   "session_id": 1765270000}]}
```

`session_id` (optional, 10-digit unix seconds) and `test` (optional boolean)
are the only optional event fields.

- Access tokens only (issuer `dynax-api`; refresh tokens are refused).
- `account_id` must equal the JWT's account, else 403 `ACCOUNT_MISMATCH`
  (queued events are never re-attributed to another account).
- Unknown fields, trailing data, > 25 events, > 64 KiB: 400 / 413.
- Per-account limit: 1 request / 3 s, burst 20 (429). The global per-IP
  limiter still applies.
- Event age = `sent_at - exported_at` (the desktop's own clock), applied to
  the server's receive time, so a wrong desktop clock does not move events.
  Older than 71 h: rejected `expired` (GA4 accepts up to 72 h).
- Response `data`: `accepted`, `duplicate` (seen in the last 72 h by this
  instance), `retry` (Google unreachable / 5xx), `rejected` (`event_id` +
  reason; permanent). The desktop deletes everything except `retry`.
- Not configured: 503 `ANALYTICS_NOT_CONFIGURED` (desktop keeps its queue).

`GET /api/v1/admin/studio-analytics/user-id/:account_id` (admin only):
returns the GA4 user id for one account so staff can find it in User
Explorer. Pure computation, no database. Each call is logged
(`studio analytics pseudonym derived`, admin id + target id).
`scripts/studio_ga4_user_id.py` is the staff front end (password prompt,
admin role check, never prints tokens).

## Delivery guarantees (honest)

At-least-once from the desktop, de-duplicated by `event_id` **in this
instance's memory for 72 h** (bounded at 200,000 ids). A restart, a second
instance, or a response lost after Google accepted the request can still let
a duplicate through. GA4 itself never de-duplicates Measurement Protocol
events and offers no exactly-once delivery. Counts are therefore of
opted-in activity, can undercount (opt-out, offline > 71 h, uninstall) and
can rarely overcount.

## Test events (never read as clinical adoption)

A desktop started with `DYNAX_USAGE_TEST_LABEL=1` sends `"test": true`; the
relay then reports `software_version` as e.g. `1.24.74-test`. The temporary
verification relay (below) labels **every** event this way. The analytics
dashboard leaves `-test` versions out of every total, trend and breakdown
unless `GA4_STUDIO_INCLUDE_TEST_EVENTS=true` (verification view only). GA4
Realtime cannot filter by version, so the dashboard's Realtime card says it
includes test events. In GA4 itself, filter `software_version` does not end
with `-test`.

## Configuration (server environment only)

| Variable | Value |
|---|---|
| `STUDIO_GA4_MEASUREMENT_ID` | `G-...` of the "DynaX Studio Desktop" web stream |
| `STUDIO_GA4_API_SECRET` | Measurement Protocol API secret of that stream |
| `STUDIO_ANALYTICS_HMAC_KEY` | >= 32 random characters (e.g. `openssl rand -hex 32`). Rotating it splits every user's history in GA4. |
| `STUDIO_GA4_MP_ENDPOINT` | optional; `https://www.google-analytics.com/debug/mp/collect` validates without recording |

Invalid values disable the relay (logged once at start-up as
`relay_enabled=false`; values are never logged).

### Handling the secrets (operator workstation)

`scripts/studio_usage_secrets.ps1` never prints a secret; it shows a
fingerprint (first 12 hex of SHA-256) so copies can be compared.

- **API secret** (GA4 Admin > Data streams > DynaX Studio Desktop Usage >
  Measurement Protocol API secrets): copy it there and paste it straight into
  Render. For the local verification relay, run
  `powershell -File scripts\studio_usage_secrets.ps1 store-api-secret -Wait`
  and copy it while the script waits: it is stored with Windows DPAPI and the
  clipboard is cleared. If Windows clipboard history (Win+V) is on, delete
  that entry too.
- **HMAC key**: `new-hmac-key` generates 32 random bytes (hex, the same
  strength as `openssl rand -hex 32`) and stores them with DPAPI. It refuses
  to replace an existing key without `-Force`.
- `copy hmac-key` / `copy api-secret` put a stored value on the clipboard,
  ask Windows to keep it out of clipboard history and cloud sync, and clear it
  after 60 s.
- Local store: `%LOCALAPPDATA%\DynaX\studio-usage-secrets` (ACL: current
  user only). DPAPI copies are readable only by this Windows account on this
  machine, so they are **not** a backup.

### HMAC key backup and rotation

The key decides every account's GA4 `user_id`. Losing it does not lose data,
but a new key gives everyone a new id, and history splits at that date.

The production key's fingerprint is **c0ea970c5df3** (generated 2026-12-09).

1. **Portable encrypted backup** (no password manager needed):
   `backup-hmac-key` writes `%USERPROFILE%\DynaX-Recovery\` (outside every
   repository) containing
   `dynax_studio_hmac_key_<fingerprint>.dxbackup.json`, a copy of this script
   and a `README.txt` with the recovery steps. The file is encrypted with a
   random 200-bit **recovery passphrase** (8 groups of 5 characters):
   PBKDF2-HMAC-SHA256 with 600,000 rounds derives an AES-256-CBC key and an
   HMAC-SHA256 key (encrypt-then-MAC), all built into Windows PowerShell 5.1.
   The passphrase is kept DPAPI-encrypted on the operator PC and reused on
   later runs, so a written-down copy stays valid.
2. **Proof:** `verify-backup` decrypts the file in a separate process that
   gets only the file and the passphrase (stdin) and an empty
   `LOCALAPPDATA`, so it cannot read the PC's key store, then compares the
   full SHA-256 with the stored key. Done for the production key on
   2026-12-09: VERIFIED. Tests on a throwaway key also confirmed: a wrong
   passphrase and a one-bit change to the file are refused; a restore into an
   empty store gives a byte-identical key; an existing different key is not
   overwritten without `-Force`.
3. **Off this PC** (the operator's part): `show-recovery-passphrase` shows the
   passphrase in a window (never the console); write it on paper and keep it
   away from the backup. Copy the `DynaX-Recovery` folder to a second place
   (USB stick, personal cloud drive, e-mail to yourself): without the
   passphrase it is useless. Render's environment is a further copy, visible
   to the Render account owner.
4. **Restore on any Windows 10/11 PC:** copy the folder over and run
   `powershell -ExecutionPolicy Bypass -File studio_usage_secrets.ps1 restore-hmac-key -File <backup>`,
   type the passphrase, and check the fingerprint. `-DryRun` checks without
   storing. `copy hmac-key` then puts it on the clipboard for Render.
5. **Check that Render holds the same key** (after deploy, without showing
   it): `test-pseudonym 7e570000-0000-4000-8000-00000000000a` (local key,
   synthetic accounts only) and `python scripts/studio_ga4_user_id.py
   7e570000-0000-4000-8000-00000000000a` (the production server, admin
   sign-in) must print the same `dxs1_...` id. `TestPseudonymFixedVector`
   pins the derivation the script and the server share.
6. **Never** commit it, paste it in chat or tickets, or reuse it for anything
   else. Render Environment > `STUDIO_ANALYTICS_HMAC_KEY` is the only server
   copy.
7. **Rotate only if it leaked.** Generate a new key (`new-hmac-key -Force`),
   run `backup-hmac-key -Force` (new passphrase) and `verify-backup`, update
   Render, then redeploy. From that moment
   each account appears in GA4 as a new user, and the old ids can no longer be
   looked up with `studio_ga4_user_id.py`. Record the rotation date, because
   reports that span it double-count users. GA4 data already sent is not
   changed.
8. The API secret can be rotated freely: create a new one in GA4, update
   Render, redeploy, then delete the old one in GA4.

## Finding one account in GA4

1. Admin runs `python scripts/studio_ga4_user_id.py <account uuid>`.
2. GA4 > property **DynaX Studio Desktop** > Explore > **User explorer** >
   search **Effective user ID** > paste the `dxs1_...` id.

User Explorer has no API, and the GA4 Data API has no user-id dimension. A
searchable per-account table in a dashboard would need the GA4 BigQuery
export (an optional future extension, not configured). Do not work around
this by registering the user id or account ids as custom dimensions.

## Tests

```
go test ./internal/studiousage ./internal/server
STUDIO_USAGE_LIVE_DEBUG=1 go test ./internal/studiousage -run TestLiveGoogleValidation -v
```

The second sends production-format payloads for every workflow/device pair to
Google's validation server (nothing is recorded). `TestDevServer` (see
`live_test.go`) runs the real handler on loopback for the desktop end-to-end
test `tests/blender_studio_usage_headless.py`.

**Temporary verification relay** (before the production deploy):
`powershell -File scripts\studio_usage_secrets.ps1 run-relay -JwtSecretFile <file>`
runs the same handler on `127.0.0.1:18080`, forwarding to the REAL GA4
property with the stored secrets, and labels every event `-test`. It accepts
only tokens signed with the throwaway secret in `<file>`, so only synthetic
test accounts can use it. Nothing is deployed and no production installer is
involved. Google answering 2xx proves nothing about recording, so the
verification reads the events back with the GA4 Data API and Realtime API
(`dynax-analytics/tests/live-studio-ga4.test.ts`).
