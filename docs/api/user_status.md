# User account status (`UserStatus`)

Values: `pending`, `active`, `rejected`, `blocked`.

## Transitions

| From      | To        | How |
|-----------|-----------|-----|
| —         | `pending` | User registers (`POST /api/v1/auth/register` or alias `/auth/register`). |
| `pending` | `active`  | Registration approval flow (admin token). |
| `pending` | `rejected`| Registration rejection flow. |
| `rejected`| `pending` | Registration retry flow (`POST /api/v1/auth/registration/retry`) when email/password match. |
| `pending` | `blocked` | Admin `PATCH /api/v1/admin/users/:id/status` with `{ "status": "blocked" }` (optional; blocks before approval). |
| `active`  | `blocked` | Admin blocks an approved account and revokes its refresh tokens. |
| `blocked` | `active` | Admin reactivates only an account blocked from `active`. |
| `rejected` | `blocked` | Blocking preserves the rejection as the previous state. |

The [authority policy](../../src/domain/policies/account_authority.policy.ts)
records the previous status in `blockedFromStatus`. A reactivation request
returns 409 for pending, rejected or unknown origins. The optional
`X-MCP-Expected-Version` on the admin status PATCH must match the current
`authorityVersion` or the request returns 409. See the
[admin tests](../../tests/integration/gestao_f09_admin.integration.test.ts).

Admin actions on `PATCH /api/v1/admin/users/:id/status` are **rate-limited per admin** (JWT `sub`); see `REST_ADMIN_USER_STATUS_RATE_LIMIT_*` in `.env.example`. Successful changes emit structured log `admin_user_status_set` with `actorUserId`, `targetUserId`, `status`, `requestId` (no email/PII).

## API behaviour

- **Access tokens.** A blocked account cannot log in or perform authenticated operations. Blocking and reactivation advance `authorityVersion`. A JWT from before the block stays invalid after reactivation. A missing `authority_version` claim matches only version 1. See [authority checks](../../tests/unit/application/services/h01_authority_boundary.test.ts).
- **Socket.IO.** Both namespaces require an active account at handshake. Sensitive consumer events recheck authority even if a socket remains connected. [Positive snapshot TTLs](../configuration.md#guards-e-limites-do-consumer-socket) cannot extend permissions.
- **Profile (`PATCH /api/v1/auth/me` or alias `/auth/me`):** Authenticated users may set or clear `celular` (same validation as registration; `null` removes). **403** while `blocked`.
- **Change password:** **403** while `blocked`.

## Metrics (Prometheus)

- `plug_auth_login_blocked_total` — login attempts denied due to `blocked`.
- `plug_auth_refresh_blocked_total` — refresh denied due to `blocked`.
- `plug_auth_socket_blocked_total` — Socket.IO handshake attempts denied due to `blocked` (after valid JWT).
- `plug_admin_user_status_set_total` — successful admin status updates (block/unblock).
- `plug_rest_http_rate_limit_admin_user_status_rejected_total` — admin status PATCH rejected by rate limit.

## Client account status (`ClientStatus`)

Values: `pending`, `active`, `rejected`, `blocked`.

- **Register (`POST /api/v1/client-auth/register`)**: creates `Client` in `pending` and sends owner approval flow.
- **Public validation (`POST /api/v1/client-auth/register`)**: `ownerEmail` must match an **`active`** `User`. Missing owner and inactive owner both yield the same **400** (`BAD_REQUEST`) and the same message (`Owner email is not eligible to approve client registration`), so the API does not distinguish the two cases.
- **Approve (`POST /api/v1/client-auth/registration/approve`)**: transitions `pending -> active`.
- **Reject (`POST /api/v1/client-auth/registration/reject`)**: transitions `pending -> rejected`.
- **Retry (`POST /api/v1/client-auth/registration/retry`)**: always responds **202** with a generic message (anti-enumeration). When eligible, either reopens `rejected -> pending` or resends owner approval for `pending` registrations whose public approval link expired; both paths require matching client email/password, `ownerEmail` for the same active owner (case-insensitive), and issue a new owner approval email.
- **Poll (`GET /api/v1/client-auth/registration/status`)**: returns **200** with `status`. While the client is still `pending`, returns `pending` or `expired` (when the owner approval link expired). If the client row is already `active`, `rejected`, or `blocked`, returns `approved`, `rejected`, or `blocked` respectively even after the approval token is consumed. Unknown or invalid poll tokens return **200** with `status: unknown` (anti-enumeration). **Frontends** should treat all of these `status` values explicitly (not only `pending` | `expired`).
- **Storage (`users.email`, `clients.email`)**: PostgreSQL `citext` enforces **case-insensitive uniqueness** at the database level (migration `20260512190000_citext_user_client_email`). A follow-up migration adds `CHECK (char_length(email::text) <= 255)` on both tables. The API still normalizes addresses to lowercase on input.
- **Passwords outside the HTTP API**: rows created or updated directly in SQL / scripts **bypass** `passwordSchema` from the REST validators. If operators insert `password_hash` manually, use the same bcrypt policy as registration or login may fail while the row exists.
- **Owner governance.** `PATCH /api/v1/me/clients/:id/status` switches between `active` and `blocked`. Pending and rejected registrations require the [registration flow](../../src/domain/policies/client_registration_status.policy.ts). Reactivation requires a recorded `active` origin. A legacy block with unknown origin cannot be lifted through this endpoint.
- **Login / refresh / protected routes / socket ops**: only `active` clients can operate.
- **Historical compatibility.** Check the registration history and account revisions before interpreting a legacy `blocked` row. Older rejections may share that status.

## Public approval links and CORS

HTML review pages and `POST` approve/reject for **user** registration (`/api/v1/auth/registration/*`) and **client** registration (`/api/v1/client-auth/registration/*`) use the same global CORS middleware as other public flows (including `/api/v1/client-access/*`). Some email apps and embedded browsers send the HTTP header `Origin` with the literal value `null` (opaque origin). The server accepts that case in `buildCorsOptions` (`src/shared/config/cors.ts`) so those routes are not blocked before business logic runs. Regression coverage includes approve and reject (plus `OPTIONS` preflight where exercised): `tests/integration/auth.integration.test.ts`, `tests/integration/client_auth.integration.test.ts`, `tests/integration/client_agents.integration.test.ts`, and unit tests in `tests/unit/shared/config/cors.test.ts`.
