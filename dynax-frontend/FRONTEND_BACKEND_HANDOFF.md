# DynaX Frontend → Backend Handoff

> **DEVELOPMENT SNAPSHOT, 2026-12-19. NOT A FINAL VERSION OR A RELEASE.**
> **Studio export tracking** (the desktop app's export statistics) does not go
> through this frontend: see `STUDIO_EXPORT_TRACKING_HANDOFF.md` at the root
> of this branch.
>
> This is a picture of ongoing work, shared so backend work can proceed. The
> frontend keeps changing after this date. Nothing here was merged into
> `main`, deployed, or released.

| | |
|---|---|
| Repository | `Taiwo-sharp/Dyna-X` (private monorepo; the frontend is the `dynax-frontend/` folder) |
| Snapshot branch | `handoff/frontend-backend-2026-12-19` |
| Based on | `origin/main` @ `7b2dd8e` (frontend code last changed in `d59aff2`, 2026-12-08) |
| Application | Next.js 14 App Router, TypeScript, Tailwind, React Query, Zustand, Three.js |
| Hosts | `dynax.app` (main site + dashboards), `pro.` / `care.` / `physio.dynax.app` (role subdomains), `scanner.dynax.app`, `studio.dynax.app` (DynaX Studio download page; `next.config.js` rewrites that host's `/` to `/studio`), `ai.dynax.app` (calls the Onshape route) |
| Backend | Go service in `dynax-backend/` (`https://api.dynax.app/api/v1` in production) |

The local working copy had no uncommitted frontend source changes when this
was taken. The only modified file was the generated `tsconfig.tsbuildinfo`
build cache, which is left out on purpose.

---

## 1. Features and their status

Status key: **Working** = wired to a backend endpoint that exists on `main`;
**Partial** = works with gaps listed; **Placeholder** = UI only.

| Area | Routes (`src/app/...`) | Status |
|---|---|---|
| Public marketing site | `/`, `about`, `products`, `patient-care`, `contact`, `prosthetist-orthotist`, `physiotherapy` | Working (static) |
| Auth: register, login, logout, verify email, forgot / reset password | `auth/*`, portal logins in `components/auth/PortalAuth.tsx` | Working |
| Session restore and refresh | `components/layout/AuthInitializer.tsx`, `lib/api.ts` | Working |
| First-run walkthrough | `components/onboarding/WalkthroughTour.tsx` → `POST /auth/tour-seen` | Working |
| Patient dashboard: profile, appointments, sessions, care plans, follow-ups, professionals, payments, rehab credit | `dashboard/patient/*` | Working |
| Professional dashboard: patients, appointments, sessions, notes, records, care plans, follow-ups, therapay, rehab credit | `dashboard/professional/*` | Working |
| Device creation | `dashboard/professional/devices/create` | Partial: only **BackSlab** is available; other device types show "Coming soon" (`lib/deviceTypes.ts`) |
| BackSlab fabrication jobs | `dashboard/professional/backslabs`, `.../jobs/[jobId]` | Working (polls job status) |
| 3D editor, device comments, approvals, sharing, invitations | `editor`, `share/[token]`, `invitations/[token]` | Partial: **accepting an invitation calls the wrong path** (section 7) |
| Scanner app (PWA): scan list, new scan, upload, reconstruction | `scanner/*`, `dashboard/professional/scanner/*` | Working |
| Messaging | `dashboard/messages` | Working by **polling** (5 s), not real-time |
| Notifications and web push | `dashboard/notifications`, `lib/push.ts` | Working (unread count polled) |
| AI assistant, SOAP note, care plan generation | `dashboard/ai` | Working |
| Admin: stats, users, professionals, patients, analytics, audit logs, therapay, rehab credit payouts | `dashboard/admin/*`, `admin` | Working |
| Settings | `dashboard/settings` | Partial: "Two-factor authentication" is a **Coming soon** placeholder |
| Video calls | `components/video/VideoCall.tsx` (messages, appointments, patient page) | Partial: Jitsi Meet (`meet.jit.si`) embedded in the browser; the backend's `POST /calls/notify` (call alert to the other person) is **not called** by the frontend yet |
| DynaX Studio download page | `studio` (studio.dynax.app) | Working; reads `GET /releases/current`; shows "Download coming soon" when the manifest has no `download_url` |
| Links to the DynaX Studio desktop app | 3D editor toolbar "Do more" menu (`StudioMenu` in `app/editor/page.tsx`), DynaX Studio card under 3D Editor in the professional sidebar (`DashboardLayout.tsx`), constants in `lib/studio.ts` | Working; no backend call. On Windows the menu opens the installed app through the `dynax-studio://open` link (registered by the Studio installer) and offers `studio.dynax.app` if nothing opens. No project or file is passed to the app yet |
| Studio download analytics (GA4) | `components/studio/StudioAnalyticsConsent.tsx`, `lib/studio-analytics.ts` | Working; consent-gated; only on `/studio`; inert without the measurement ID |
| Onshape parametric generation (server route) | `app/api/onshape/generate/route.ts` | Working; a Next.js API route (not the Go backend), CORS-limited to `https://ai.dynax.app` |
| PWA install and service worker | `components/pwa/*`, `ServiceWorkerRegistrar.tsx` | Working |

---

## 2. How the frontend talks to the backend

- **One HTTP client**, `src/lib/api.ts` (axios). Base URL =
  `NEXT_PUBLIC_API_URL` (must end in `/api/v1`, no trailing slash; default
  `http://localhost:8080/api/v1`). Timeout 30 s, JSON bodies.
- Helpers: `apiGet`, `apiPost`, `apiPostWithHeaders`, `apiPatch`,
  `apiDelete`, `apiGetPaginated`, `apiDownload` (blob). Almost every call
  lives in `src/hooks/useApi.ts` as React Query hooks; auth calls are in
  `src/lib/auth.ts`.
- **Every request** carries `Authorization: Bearer <access_token>` when a
  token is stored.
- **On a 401** the client calls `POST /auth/refresh` once (shared by
  concurrent requests), retries the original request with the new token, and
  sends the user to `/auth/login` if the refresh fails.
- Direct `fetch` calls (no axios): `GET /releases/current` on the Studio page
  (`cache: 'no-store'`), a `HEAD` on the release download URL before
  downloading, and the Onshape route's calls to `cad.onshape.com`.
- No WebSockets or server-sent events. Chat and notifications **poll**.
- Idempotency: BackSlab job creation and retry send `X-Idempotency-Key`.

---

## 3. Request and response structures

### Envelope (every Go endpoint the client uses)

```ts
// src/types/index.ts
interface APIResponse<T> {
  success: boolean;
  message?: string;
  data?: T;
  error?: { code: string; message: string; details?: unknown };
}

interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  meta: { page: number; page_size: number; total: number; total_pages: number };
}
```

The helpers throw `error.message` when `success` is false, so **the backend
must keep this envelope** and put a readable message in `error.message`.
Paginated list endpoints take `page` / `page_size` query parameters.

### Auth

```ts
POST /auth/register  { email, password, full_name, role }        -> AuthResponse
POST /auth/login     { email, password }                         -> AuthResponse
POST /auth/refresh   { refresh_token }                           -> { access_token, refresh_token?, expires_in }
GET  /auth/me                                                    -> User
POST /auth/logout                                                -> (ignored)

interface AuthResponse {            // inside the envelope's data
  access_token: string; refresh_token: string; expires_in: number; token_type: string;
  user: User; profile: Profile;
}
interface User { id; email; role: UserRole; is_active; created_at; updated_at; tour_seen_at?: string | null }
type UserRole = 'admin' | 'prosthetist' | 'orthotist' | 'physiotherapist'
  | 'occupational_therapist' | 'speech_therapist' | 'mental_health_clinician' | 'patient';
```

All other request and response types are in `src/types/index.ts` (users,
profiles, appointments, sessions, notes, care plans, follow-ups, devices,
comments, shares, invitations, messages, notifications, therapay, rehab
credit, admin stats) and `src/types/scanner.ts` (scans, capture config,
reconstruction). Those files are the contract the UI renders against.

### Studio release manifest (public, no auth)

```ts
GET /releases/current -> {
  version: string; minimum_supported_version: string | null;
  download_url: string | null; release_notes_url: string | null;
  published_at: string | null; sha256: string | null;
}
```

This one is read **without** the envelope helpers: the page reads the JSON
directly. It is built from Render environment variables
(`DYNAX_CURRENT_RELEASE_VERSION`, `DYNAX_RELEASE_DOWNLOAD_URL`, ...). A bad
value makes it answer 503, which blanks the download button.

---

## 4. Endpoints used by the frontend

All paths are relative to `/api/v1`. `:id` = a path parameter. 112 distinct
calls; checked automatically against the Go router on `main`: **111 exist,
1 does not** (marked ✗).

<details><summary>Auth and account</summary>

`POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` ·
`POST /auth/logout` · `GET /auth/me` · `POST /auth/verify-email` ·
`POST /auth/resend-verification` · `POST /auth/forgot-password` ·
`POST /auth/reset-password` · `POST /auth/change-password` ·
`POST /auth/tour-seen`
</details>

<details><summary>Patient</summary>

`GET|PATCH /patient/profile` · `GET|POST /patient/appointments` ·
`POST /patient/appointments/:id/cancel` · `PATCH /patient/appointments/:id/reschedule` ·
`GET /patient/care-plans` · `PATCH /patient/care-plans/:id/tasks` ·
`POST /patient/connect` · `GET /patient/follow-ups` ·
`POST /patient/follow-ups/:id/respond` · `GET /patient/professionals` ·
`GET /patient/sessions` · `POST /patient/rehab-credit/apply`
</details>

<details><summary>Professional</summary>

`GET|PATCH /professional/profile` · `GET|POST /professional/appointments` ·
`PATCH /professional/appointments/:id` · `POST /professional/appointments/:id/cancel` ·
`POST /professional/generate-code` · `POST /professional/share-code` ·
`GET /professional/patients` · `GET /professional/patients/:id` ·
`GET|POST /professional/sessions`
</details>

<details><summary>EMR, devices, sharing</summary>

`GET|POST /emr/care-plans` · `GET|POST /emr/follow-ups` · `GET|POST /emr/notes` ·
`GET|POST /emr/patient-records` · `PATCH /emr/patient-records/:id` ·
`GET|POST /emr/devices` · `GET /emr/devices/:id/activity` ·
`GET /emr/devices/:id/approval` · `POST /emr/devices/:id/approve` ·
`GET|POST /emr/devices/:id/comments` · `DELETE /emr/devices/:id/comments/:cid` ·
`POST /emr/devices/:id/comments/:cid/replies` · `PATCH /emr/devices/:id/comments/:cid/status` ·
`POST /emr/devices/:id/invitations` · `POST /emr/devices/:id/share` ·
`GET /invitations/:token` · ✗ `POST /invitations/:token/accept` ·
`GET /shared/:token` · `GET|POST /shared/:token/comments`
</details>

<details><summary>Fabrication and scanner</summary>

`POST /fabrication/backslabs` (+ `X-Idempotency-Key`) · `GET /fabrication/jobs` ·
`GET /fabrication/jobs/:id` · `POST /fabrication/jobs/:id/retry` (+ `X-Idempotency-Key`) ·
`GET /scanner/capture/config` · `GET|POST /scanner/scans` · `GET /scanner/scans/:id` ·
`PUT /scanner/scans/:id/input` · `POST /scanner/scans/:id/reconstruction` ·
`GET /scanner/assets/:id/download`
</details>

<details><summary>Messaging, notifications, AI</summary>

`GET /messages/conversations` · `POST /messages/conversations/:userId` (get or create) ·
`GET|POST /messages/conversations/:id/messages` · `POST /messages/admin` ·
`GET /notifications` · `POST /notifications/:id/read` · `POST /notifications/read-all` ·
`GET /notifications/unread-count` · `PATCH /notifications/preferences` ·
`GET /notifications/push/vapid-key` · `POST /notifications/push/subscribe` ·
`POST /ai/query` · `GET /ai/history` · `POST /ai/generate/soap-note` ·
`POST /ai/generate/care-plan/:patientId`
</details>

<details><summary>Therapay, rehab credit, admin</summary>

`GET|POST /therapay/plans` · `POST /therapay/plans/:id/payments` · `POST /therapay/apply` ·
`GET /therapay/applications` · `POST /therapay/applications/:id/review` ·
`GET /therapay/balance/:patientId` · `GET /rehab-credit/plans` · `GET /rehab-credit/plans/:id` ·
`POST /rehab-credit/sessions/:id/confirm` · `GET /admin/stats` · `GET /admin/analytics?period=` ·
`GET /admin/users` · `GET /admin/professionals` · `POST /admin/professionals/:id/approve` ·
`GET /admin/patients` · `GET /admin/audit-logs` · `POST /admin/announce` · `POST /admin/assign` ·
`GET /admin/rehab-credit/payouts/pending` · `POST /admin/rehab-credit/plans/:id/review` ·
`POST /admin/rehab-credit/repayment/:id/mark` · `POST /admin/rehab-credit/sessions/:id/mark-paid`
</details>

<details><summary>Public / Studio</summary>

`GET /releases/current` (Studio download page)
</details>

The backend also serves routes the frontend does not call yet (for example
`GET /patient/rehab-history`, `DELETE /patient/connect/:id`, user
deactivate/reactivate, note delete/edit, device status, care-plan edit,
therapay plan cancel, `/studio/tokens`). They are available for future UI.

---

## 5. Authentication and session requirements

- **JWT bearer tokens.** Access token in `localStorage` (`dynax_access_token`),
  refresh token in `localStorage` (`dynax_refresh_token`), role in
  `dynax_role`, user id in `dynax_user_id`.
- The access token and the role are **also mirrored into cookies** (same
  names, `SameSite=Lax`, `Secure` in production, domain `.dynax.app` in
  production so the main site and the subdomains share the session). The
  cookie lives 7 days to match the backend's refresh horizon
  (`JWT_REFRESH_EXPIRY_HOURS=168`).
- **Route guard** (`src/middleware.ts`) reads only those cookies, at the edge,
  for `/dashboard/*`, `/editor` and the bare `/` of `pro.`, `care.` and
  `physio.dynax.app`:
  - professional area: admin or any professional role;
  - patient area: admin or patient;
  - editor: admin, prosthetist or orthotist;
  - `pro.` = professionals, `care.` = patients, `physio.` = physiotherapists
    (admins everywhere).
  Redirects are `no-store`. The backend must still enforce roles itself; the
  middleware is a convenience, not security.
- Backend requirements this relies on:
  - the role names above, exactly;
  - `expires_in` (seconds) on login and refresh;
  - `POST /auth/refresh` may rotate the refresh token (the client stores a
    new one when it is returned);
  - 401 for an expired or invalid access token (that triggers the refresh);
  - an `exp` claim in the access token (the client checks it with a 30 s
    skew; no `exp` means "let the server decide").
- Public (no token): marketing pages, `/auth/*`, `/share/:token`,
  `/invitations/:token` (view), `/studio`, `GET /releases/current`.

---

## 6. Environment variables (names only, no values)

| Variable | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | browser | Go backend base URL, must include `/api/v1` |
| `NEXT_PUBLIC_APP_NAME` | browser | App name |
| `NEXT_PUBLIC_APP_URL` | browser | Public URL of this frontend (share links, OG metadata) |
| `NEXT_PUBLIC_STUDIO_URL` | browser | Studio page URL (defaults to the production URL) |
| `NEXT_PUBLIC_SUPABASE_URL` | browser | Supabase project (direct storage uploads only) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | browser | Supabase public (anon / publishable) key |
| `NEXT_PUBLIC_GA4_MEASUREMENT_ID` | browser | GA4 ID for the Studio download page; empty disables it |
| `ONSHAPE_ACCESS_KEY` | **server only** | Onshape API key for `/api/onshape/generate` |
| `ONSHAPE_SECRET_KEY` | **server only** | Onshape API secret for `/api/onshape/generate` |

`NEXT_PUBLIC_*` values are compiled into the browser bundle; they are public by
design. Use `.env.example` as the template. The repository's committed
`.env.production` contains only `NEXT_PUBLIC_*` values; it is **left out of
the ZIP** of this snapshot anyway. The Onshape keys must never be given a
`NEXT_PUBLIC_` prefix.

---

## 7. Under development and known issues

1. **Invitation accept path mismatch (bug).** The frontend calls
   `POST /invitations/:token/accept` (`src/hooks/useApi.ts`, near line 877).
   The backend serves `POST /emr/invitations/:token/accept`. Accepting a
   device invitation therefore fails with 404 today. Fix in one place: either
   add a route alias at `/api/v1/invitations/:token/accept` in the backend, or
   change the frontend path.
2. Messaging and notification counts **poll** (5 s / 15-30 s). A push channel
   (WebSocket or SSE) would cut load; the UI would need a small change to use
   one.
3. Only the **BackSlab** device type is available; the others are "Coming
   soon".
4. **Two-factor authentication** is a placeholder in Settings.
5. The Studio page depends on the release manifest's env vars on Render; a
   malformed value gives 503 and an empty download area.
6. `tsconfig.tsbuildinfo` is committed although it is a build cache. It
   changes on every local type-check; consider ignoring it.
7. Both `package-lock.json` and `pnpm-lock.yaml` are committed. Vercel
   (`vercel.json`) runs `npm install`, so `package-lock.json` is the one in
   use; consider removing the other.
8. Video calls use the public Jitsi server and do not yet send the
   backend's call notification (`POST /calls/notify`).

---

## 8. Backend changes required by the current frontend

- **Required:** make `POST /api/v1/invitations/:token/accept` work (item 1
  above).
- **Keep stable:** the response envelope, the pagination `meta`, the role
  names, the auth response shape, 401-then-refresh behaviour, and
  `X-Idempotency-Key` handling on BackSlab create / retry.
- **CORS:** the backend reads `CORS_ALLOWED_ORIGINS` (default
  `http://localhost:3000`) and already allows the `Authorization` and
  `X-Idempotency-Key` headers. Its production value must list every origin
  that calls the API from a browser: `https://dynax.app`,
  `https://pro.dynax.app`, `https://care.dynax.app`,
  `https://physio.dynax.app`, `https://scanner.dynax.app` and
  `https://studio.dynax.app`. Check the deployed value; this snapshot cannot
  see it.
- **Optional, later:** wire `POST /calls/notify` into the video call start; a real-time channel for chat and notifications; any new
  device types' fabrication endpoints.

### Related, not frontend: DynaX Studio desktop

The Windows desktop app (separate repository) calls the same backend:
`GET /releases/current` (update banner), `POST /studio/usage/events` and
`POST /studio/workflow/plan`. Those two routes are on `main` but, as of
2026-12-17, **not deployed** (production answered 404) until a manual Render
deploy with their environment variables. The desktop app's session recorder
posts to `/api/v1/studio/sessions`, which **no backend branch implements**;
those sessions stay queued on the client.

---

## 9. Running it

```bash
cd dynax-frontend
# Node version: see .nvmrc
npm ci                       # package-lock.json, as on Vercel
cp .env.example .env.local   # fill in values for your environment
npm run dev                  # http://localhost:3000
npm run type-check           # tsc --noEmit
npm run test:backslabs       # node --test, BackSlab state / job tests
```

Point `NEXT_PUBLIC_API_URL` at a local backend (`http://localhost:8080/api/v1`)
started from `dynax-backend/` (see its README / docker-compose).

---

*DEVELOPMENT SNAPSHOT, 2026-12-19, not a final version. Contains no secrets,
API keys, tokens, patient data or local user data.*
