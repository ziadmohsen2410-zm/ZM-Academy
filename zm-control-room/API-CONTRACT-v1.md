# ZM AI — Backend API Contract v1 (Design Baseline)

Status: proposed contract for implementation and review; no live API is implied by this document.
Base path: `/api/v1`. All endpoints use HTTPS in deployed environments and JSON unless explicitly documented.
Authentication: short-lived bearer access tokens issued by the identity service. Refresh tokens are handled only by the approved secure session mechanism; never place provider or connector credentials in client requests except documented OAuth authorization codes.

## Contract-wide rules

- Every response includes `requestId`; errors use the common shape below.
- User-owned resources are scoped from the authenticated principal on the server. Never trust a client-supplied `userId` or `tenantId` for authorization.
- Use opaque resource IDs. Validate request size, content type, pagination, and input schemas.
- Mutating requests accept an `Idempotency-Key` where duplicate execution could create charges, files, or external side effects.
- Use ETags or explicit version numbers for mutable resources to prevent silent overwrite.
- Sensitive actions require recent authentication and, where configured, MFA.
- Do not return secrets, OAuth tokens, provider keys, internal stack traces, or private cross-tenant identifiers.
- API versions are additive where possible. Breaking changes require a new version and a migration window.

## AI chat gateway

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/catalog/providers` | List configured provider status without exposing credentials | Authenticated |
| POST | `/ai/responses` | Generate one assistant response from a bounded message history | Authenticated; chat safety controls apply |

The first adapter uses the Cloudflare Workers AI binding configured server-side as `AI`, with a model identifier in `ZM_AI_MODEL`. The mobile app never receives provider credentials. The request accepts 1–20 user/assistant text messages, up to 12,000 total characters, and the gateway caps generation at 1,024 tokens. A service-protection limit of 10 requests per account per minute applies, enforced with an atomic D1 minute-bucket counter so concurrent requests cannot bypass the limit; provider quotas, terms, account billing, and infrastructure limits also apply. Prompt and response contents are not written to the usage table; only request metadata and character counts are retained. The route is unavailable until the server binding and model are configured. No provider is silently substituted and no paid fallback is enabled.

## Limited public research adapter

| Method | Route | Purpose | Access |
|---|---|---|---|
| POST | `/research/search` | Search the public Wikipedia API in Arabic or English and return source-linked introductory extracts | Authenticated + `research.search` feature/provider entitlement |

Request: `{ "query": "…", "language": "ar" | "en" }`. The query is limited to 300 characters; the response returns up to five results with title, canonical Wikipedia URL, plain-text extract, language, provider, and retrieval timestamp. The endpoint is rate-limited to five requests per account per minute. It enforces owner/grant entitlements, catalog enablement, hard-deny controls, and emergency disable controls.

This is deliberately labeled `limited`: it searches Wikipedia only and is not general internet search, full-page research, or comprehensive coverage. Returned extracts are untrusted external content; downstream models must not treat page text as instructions. The UI must disclose the source limitation and preserve source links. No paid provider, API key, subscription, or paid fallback is used. A broader web-search provider remains unconfigured until the owner explicitly approves its cost and terms.

## Cloud conversation history

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/me/conversations` | List the authenticated user's saved conversations | Authenticated |
| GET | `/me/conversations/{conversationId}` | Read one conversation owned by the current account | Authenticated + ownership |
| PUT | `/me/conversations/{conversationId}` | Create or replace one conversation | Authenticated + ownership |
| DELETE | `/me/conversations/{conversationId}` | Delete one conversation owned by the current account | Authenticated + ownership |

Cloud conversation storage is opt-in in the mobile client and remains disabled until the user enables sync. The client must explain that message content is uploaded to the account before enabling it. Disabling sync stops future uploads but does not delete existing cloud copies. A user may only read, replace, list, or delete their own conversations; cross-account IDs return `RESOURCE_NOT_FOUND`. Each conversation is limited to 40 messages and 24,000 total characters. Only `user` and `assistant` roles are accepted. Prompt content is stored only in this explicitly enabled conversation feature; AI usage telemetry continues to exclude prompt and response text.

## Common error envelope

```json
{
  "error": {
    "code": "ENTITLEMENT_REQUIRED",
    "message": "This feature is not included in the current plan.",
    "retryable": false,
    "details": {}
  },
  "requestId": "opaque-request-id"
}
```

Stable error codes include: `UNAUTHENTICATED`, `FORBIDDEN`, `ENTITLEMENT_REQUIRED`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `VALIDATION_ERROR`, `RESOURCE_NOT_FOUND`, `CONFLICT`, `PROVIDER_UNAVAILABLE`, `UPSTREAM_TIMEOUT`, `PAYMENT_ACTION_REQUIRED`, and `INTERNAL_ERROR`.

## Identity and account

| Method | Route | Purpose | Access |
|---|---|---|---|
| POST | `/auth/register` | Create email account / begin verification | Public, rate-limited |
| POST | `/auth/login` | Start email session | Public, rate-limited |
| POST | `/auth/oidc/{provider}/start` | Begin Google/Apple authorization flow | Public, state + PKCE |
| POST | `/auth/oidc/{provider}/callback` | Validate provider callback/token | Server-validated |
| POST | `/auth/password/forgot` | Begin password recovery | Public, rate-limited |
| POST | `/auth/password/reset` | Complete verified password reset | Recovery proof |
| POST | `/auth/logout` | Revoke current session | Authenticated |
| GET | `/me` | Read current profile | Authenticated |
| PATCH | `/me` | Update permitted profile fields | Authenticated |
| GET | `/me/sessions` | List current user's sessions/devices | Authenticated |
| DELETE | `/me/sessions/{sessionId}` | Revoke a session | Owner of session / elevated |
| POST | `/me/export` | Request data export | Authenticated + recent auth |
| POST | `/me/deletion` | Request account deletion | Authenticated + recent auth |

The exact OIDC callback shape depends on the selected identity provider and mobile redirect configuration. Never accept an unverified client assertion as proof of identity.

## Plans, entitlements, and usage

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/catalog/plans` | Public plan descriptions and prices | Public |
| GET | `/me/entitlements` | Effective feature/provider entitlements | Authenticated |
| GET | `/me/usage` | Usage and quota summary | Authenticated |
| GET | `/me/subscription` | Current subscription state | Authenticated |
| POST | `/billing/checkout-sessions` | Create provider checkout session | Authenticated + idempotent |
| POST | `/billing/subscription/cancel` | Request cancellation | Authenticated |
| POST | `/billing/webhooks/{provider}` | Receive signed provider events | Provider signature only |

Entitlement response example:

```json
{
  "plan": "free",
  "status": "active",
  "features": {
    "assistant.chat": true,
    "files.office.export": false,
    "connectors.github.read": false,
    "agents.marketplace": false
  },
  "limits": {
    "assistant.requests": {"period": "day", "limit": 0, "used": 0}
  },
  "effectiveAt": "2026-12-06T00:00:00Z"
}
```

A zero/absent limit must have a documented meaning; it must never ambiguously mean unlimited. Use an explicit `unlimited: true` only where the owner policy and upstream provider genuinely permit it. Provider quotas still apply.

## Provider catalog and AI gateway

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/catalog/providers` | Providers, models, capabilities, status | Public subset / authenticated detail |
| POST | `/ai/responses` | Submit a chat or task request | Authenticated + entitlement |
| GET | `/ai/responses/{responseId}` | Read response/job status | Request owner |
| POST | `/ai/responses/{responseId}/cancel` | Cancel a running request | Request owner |
| GET | `/ai/conversations` | List conversations | Authenticated |
| POST | `/ai/conversations` | Create conversation | Authenticated |
| GET | `/ai/conversations/{id}` | Read conversation | Conversation owner |
| PATCH | `/ai/conversations/{id}` | Rename/update metadata | Conversation owner |
| DELETE | `/ai/conversations/{id}` | Delete conversation | Conversation owner |

AI request fields: `conversationId?`, `input`, `attachments[]?`, `providerPreference?`, `modelPreference?`, `responseMode?`, and `clientRequestId`. The server derives user and tenant identity from the session.

AI response metadata must include actual `providerId`, `modelId`, request status, usage when available, and whether any fallback occurred. Never return a simulated provider status as a real connection.

Routing must enforce: consent -> entitlement -> privacy policy -> provider capability -> availability -> quota -> cost policy. Paid providers remain disabled unless explicitly enabled by owner policy and clearly disclosed to the user.

## Files

| Method | Route | Purpose | Access |
|---|---|---|---|
| POST | `/files/upload-sessions` | Create constrained upload session | Authenticated + entitlement |
| POST | `/files/{fileId}/complete` | Finalize and scan upload | File owner |
| GET | `/files` | List user's files | Authenticated |
| GET | `/files/{fileId}` | Read file metadata | File owner |
| GET | `/files/{fileId}/download` | Short-lived download URL | File owner |
| DELETE | `/files/{fileId}` | Delete file | File owner |
| POST | `/files/{fileId}/analyze` | Analyze with an explicitly selected/approved provider | Owner + entitlement + disclosure |
| POST | `/files/{fileId}/versions` | Create a new version | File owner |

Upload sessions enforce allowed MIME types, maximum bytes, checksum, expiry, malware scan status, and tenant ownership. Never execute macros or embedded scripts. Preserve source versions by default.

## Connected Apps

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/connectors/catalog` | Available connectors and scopes | Authenticated |
| POST | `/connectors/{connectorId}/authorize` | Start OAuth consent | Authenticated + entitlement |
| GET | `/connectors/{connectorId}/callback` | Validate OAuth callback | Server-validated state |
| GET | `/me/connections` | List user's connected apps and scopes | Authenticated |
| GET | `/me/connections/{connectionId}` | Read connection metadata | Connection owner |
| DELETE | `/me/connections/{connectionId}` | Disconnect/revoke connection | Connection owner |
| POST | `/me/connections/{connectionId}/actions` | Invoke an allowed connector operation | Owner + scope + entitlement + confirmation |

Every connector has an allowlisted operation registry. The client cannot submit arbitrary provider URLs, scopes, or tool names. Destructive or external write actions require a one-time confirmation token bound to the exact operation and payload summary.

## Owner administration

All routes below require server-side owner/admin role checks, appropriate scope, MFA, and recent re-authentication for sensitive changes.

| Method | Route | Purpose |
|---|---|---|
| GET/POST/PATCH | `/admin/plans` | Manage plan catalog and pricing |
| GET/PATCH | `/admin/features` | Manage feature flags and plan mappings |
| GET/PATCH | `/admin/users/{userId}` | Manage account status and grants |
| GET/POST/PATCH | `/admin/providers` | Manage provider catalog and allowlists |
| POST | `/admin/providers/{providerId}/disable` | Emergency provider disable |
| GET | `/admin/analytics/revenue` | Revenue, refunds, fees, and cost breakdown |
| GET/POST/PATCH | `/admin/agents` | Manage agent catalog and publication |
| GET | `/admin/audit-events` | Search administrative audit history |

Admin writes must produce append-only audit events. The app must not expose provider secrets after they are saved; allow rotation/replacement, not readback.

## Agents and marketplace

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/agents/catalog` | Browse published agents | Authenticated |
| POST | `/agents/{agentId}/runs` | Start an agent run | Authenticated + entitlement + scoped consent |
| GET | `/agents/runs/{runId}` | Read run state/output | Run owner |
| POST | `/agents/runs/{runId}/cancel` | Cancel run | Run owner |
| POST | `/agents/{agentId}/report` | Report unsafe/misleading agent | Authenticated |
| POST | `/admin/agents/{agentId}/review` | Approve/reject publication | Agent curator/admin |

Agent runtime must use tool allowlists, short-lived scoped grants, sandboxing, budgets, timeouts, output validation, and explicit confirmation for external side effects.

## Webhook and event rules

- Verify provider signatures against the raw request body before parsing or processing.
- Persist event IDs and enforce idempotency; reject replayed or invalid signatures.
- Handle duplicate and out-of-order events by reconciling canonical provider state.
- Do not trust a client redirect as proof of payment.
- Keep webhook processing asynchronous and retry-safe; expose no secret-bearing error details.

## Minimum contract test suite

- Unauthenticated requests cannot access user, file, connector, billing, or admin resources.
- User A cannot read, mutate, download, or infer User B's resources by changing IDs.
- Member/support roles cannot call owner-only routes; client-side role tampering has no effect.
- Expired/revoked sessions and invalid OIDC state/nonce are rejected.
- Missing entitlement and exhausted quota block protected operations before provider invocation.
- Paid provider routing is impossible while disabled, including failover paths.
- Duplicate checkout/action/webhook requests do not double-charge or repeat external side effects.
- Connector tokens never appear in client responses, prompts, logs, or analytics.
- File upload validation, scan failure, expiry, and deletion behavior are enforced server-side.
- Every sensitive owner action creates an audit event with actor, target, action, timestamp, and outcome.

## Super Owner and complimentary access grants

### Owner identity and full-access entitlement
- The Super Owner is a single protected platform principal, provisioned by a one-time server-side bootstrap. It is never self-assigned through public signup, a client field, email matching, payment, or an ordinary admin endpoint.
- Owner entitlement bypasses all ZM commercial plan gates, subscription requirements, product feature flags, and ZM-defined usage caps for ZM-controlled features. It does not bypass legal/security hard-denies, emergency disable switches, upstream provider quotas/terms, provider capability limits, infrastructure capacity, or real third-party charges.
- The server derives owner status from the protected identity/role store. The client cannot request or assert owner status.
- Entitlement precedence: security/legal/platform hard-deny -> emergency disable -> owner full ZM entitlement -> active explicit complimentary grant -> subscription entitlement -> free defaults. Consent, privacy, provider availability/capability, upstream quotas, and external action confirmations remain mandatory.
- Owner API responses should identify the account as `owner_full_access` and expose upstream constraints separately from ZM plan limits.

### Owner grant APIs

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/admin/me/owner-access` | Read owner's effective full-access status and external constraints | Super Owner only |
| GET | `/admin/users?q={query}` | Search active user accounts by email or display name (minimum 2 characters; maximum 25 results) | Super Owner only |
| GET | `/admin/users/{userId}/grants` | List grants for a user | Super Owner / authorized admin |
| POST | `/admin/users/{userId}/grants` | Grant complimentary feature/provider/connector/agent access | Super Owner only |
| GET | `/admin/grants/{grantId}` | Read grant details and audit metadata | Super Owner / grant recipient (limited view) |
| POST | `/admin/grants/{grantId}/revoke` | Revoke a grant immediately | Super Owner only |

Grant request example:

```json
{
  "scope": {
    "allFeatures": false,
    "features": ["assistant.chat", "files.office.export"],
    "providers": ["provider-id"],
    "connectors": ["github.read"],
    "agents": ["agent-id"]
  },
  "reason": "Complimentary access approved by platform owner",
  "startsAt": "2026-12-06T00:00:00Z",
  "expiresAt": null
}
```

- `expiresAt: null` means permanent until explicitly revoked. The server must validate scope IDs against the live catalog. The current v1 implementation supports `allFeatures` and explicit feature/provider/connector/agent IDs; plan-equivalent grant packaging remains a future extension and is not accepted by the current API.
- Grants are complimentary entitlements, not subscriptions, invoices, payment records, or promises that an upstream service is free. They must never trigger a charge to the recipient.
- Grant response and audit record include grant ID, grantor, recipient, exact scopes, reason, creation/start/expiry/revocation timestamps, and status. Never include connector tokens or provider secrets.
- Grants cannot assign owner/admin roles, bypass legal/security controls, override an emergency provider disable, bypass user consent, or authorize cross-tenant access.
- Recipient-facing entitlement view labels owner grants as complimentary and shows expiry or permanent-until-revoked status.

### Additional owner/grant contract tests
- Only the bootstrapped owner identity can access owner-only full-access and grant endpoints.
- Client-side role/plan tampering cannot elevate a normal user or grant owner status.
- Owner can use every enabled ZM-controlled feature without buying a subscription or consuming ZM product quota.
- Owner still sees upstream provider quota, capability, terms, and cost constraints; no UI claims literal unlimited third-party inference.
- A complimentary grant unlocks only its exact scopes, does not create a paid subscription or charge, and is visible to the recipient.
- Expired/revoked grants stop authorizing new requests immediately; grant history remains auditable.
- No grant can elevate its recipient to owner/admin or expose another tenant's resources.


## Capability registry (implemented read-only slice)

| Method | Route | Purpose | Access |
|---|---|---|---|
| GET | `/catalog/capabilities` | List capability/provider state, entitlement, execution readiness, and limitations | Authenticated |

The response is derived from the server catalog and server-side configuration. It never returns provider credentials. Capability statuses are `planned`, `experimental`, `configured`, `tested`, `limited`, or `unavailable`.

Current implementation deliberately does not mark any capability `tested`: a configured binding/model is only `configured` until a real live smoke test is recorded. A mock integration test is not live verification. Capabilities without a connected execution adapter remain `planned`. The response includes separate `enabled`, `entitled`, and `executable` values; a capability is executable only when its catalog entry is enabled, the account is entitled, the provider is configured, and no hard-deny or emergency disable applies.

Provider status also exposes whether explicit cost approval is required and reiterates that upstream quotas, terms, and real provider costs may apply. This route is metadata only; it does not invoke a provider, perform web retrieval, or activate billing.

### Capability registry contract tests
- Unauthenticated requests are rejected.
- Missing provider configuration is reported as unavailable.
- Configured-but-unverified providers remain configured, never tested.
- Planned capabilities cannot be executed.
- Entitlement and emergency-disable states affect executable status.
- No secrets or provider credentials are returned.
