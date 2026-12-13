# ZM AI Backend — Owner & Complimentary Grants Slice

This is an isolated Cloudflare Worker service for ZM AI. It does not share ZM Academy's Worker, D1 database, sessions, or admin roles.

## Implemented in this slice

- One-time Super Owner bootstrap protected by the server-side `ZM_AI_OWNER_BOOTSTRAP_SECRET` secret (minimum 32 characters).
- PBKDF2 password hashing and opaque bearer sessions stored only as SHA-256 hashes.
- Owner status requires both the protected database role and the server-owned `owner_user_id` record. Client-supplied role fields are ignored.
- Owner access bypasses ZM plan/product limits, but not emergency disables, hard denies, upstream provider quotas/terms/costs, or infrastructure capacity.
- Complimentary grants are catalog-validated and support permanent or time-limited access, immediate revocation, recipient visibility, and append-only audit events.
- Granting access never creates a subscription, invoice, payment, or recipient charge.

## Apply schema

Create a **dedicated D1 database for ZM AI**, then apply `schema.sql` to that database. Never point this service at the ZM Academy D1 database.

## Required Worker bindings

- `DB`: the dedicated ZM AI D1 database.
- `ZM_AI_OWNER_BOOTSTRAP_SECRET`: random server-side secret of at least 32 characters. Never put it in the app, repository, or chat.
- `ALLOWED_ORIGINS`: exact trusted origins, comma-separated. Do not use a wildcard in production.

## Routes

- `GET /api/v1/health`
- `POST /api/v1/bootstrap/owner` — one-time bootstrap; secret supplied only in `X-ZM-Bootstrap-Secret`.
- `POST /api/v1/auth/login`
- `POST /api/v1/auth/logout`
- `GET /api/v1/me`
- `GET /api/v1/me/entitlements`
- `GET /api/v1/admin/me/owner-access`
- `GET|POST /api/v1/admin/users/{userId}/grants`
- `GET /api/v1/admin/grants/{grantId}`
- `POST /api/v1/admin/grants/{grantId}/revoke`

## Not implemented yet

Public registration and email verification, MFA, password recovery, login rate limiting, user provisioning/invitations, provider/connector/agent catalog management, billing, and deployment are deliberately outside this first slice. The schema and API do not accept provider secrets or client-asserted owner roles. Normal users must exist in the dedicated identity database before they can receive grants.

## Deployment status

Source only. No D1 database, Worker secret, Cloudflare deployment, production endpoint, or live owner account has been created by this change.
