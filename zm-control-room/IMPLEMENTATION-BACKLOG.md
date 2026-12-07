# ZM AI — Implementation Backlog

Status: approved execution backlog; planning artifact only. All implementation remains on `feat/zm-control-room-flutter` until separately reviewed.
Product scope: see `PRODUCT-ROADMAP.md`.
Current baseline: Flutter Control Room shell with local task history; no production backend, authentication, billing, provider gateway, or third-party OAuth connections are implemented.

## Execution rules

- Work in small, reviewable commits on the existing feature branch. Do not merge PR #145 or deploy without explicit owner approval.
- Preserve the current Control Room and local task history. Every persistent-data change requires a versioned migration and upgrade regression test.
- Never put OAuth client secrets, provider API keys, payment secrets, signing secrets, or admin credentials in the APK, repository, prompts, or logs.
- Build server-side authorization before adding paid features or write-capable connectors.
- Use sandbox/test accounts and payment sandbox environments until the owner explicitly approves live activation.
- A feature is not complete because a screen exists. It must pass its acceptance tests and be labeled accurately in the app.
- Keep free-tier-first behavior and paid-provider routing disabled by default.

## Priority order

### EPIC 00 — Baseline and delivery safety
- [ ] ZMA-0001 Record the current Flutter/CI baseline and attach exact passing run evidence.
  - Acceptance: analyze, widget tests, and debug APK build results are recorded; failures have reproducible logs.
- [ ] ZMA-0002 Add CI checks for formatting, static analysis, widget tests, and Android debug build.
  - Acceptance: workflow fails on any failed required check and uploads APK only as a test artifact.
- [ ] ZMA-0003 Add migration/upgrade regression fixtures for the existing task-history schema.
  - Acceptance: legacy v1 history survives app restart and a simulated app upgrade; unknown schema is preserved, not overwritten.
- [ ] ZMA-0004 Add dependency and secret scanning to CI.
  - Acceptance: CI flags committed credentials and known vulnerable dependencies; no real secrets are used in fixtures.

### EPIC 01 — Backend contract and secure foundations
- [ ] ZMA-0101 Define the backend service boundary and deployment environments (local/test/staging/production).
  - Acceptance: documented service ownership, environment separation, health checks, and no production dependency in tests.
- [ ] ZMA-0102 Define versioned API contracts and generated/client-safe DTOs.
  - Acceptance: OpenAPI contract covers identity, profile, sessions, entitlements, usage, files, connectors, billing, providers, agents, and audit events; schema validation runs in CI.
- [ ] ZMA-0103 Define tenant/user data model and isolation rules.
  - Acceptance: every user-owned record has an owner/tenant boundary; automated tests prove cross-user reads and writes are denied.
- [ ] ZMA-0104 Implement managed secret storage and key-rotation procedure.
  - Acceptance: provider, OAuth, and payment secrets are server-only; secret scanning and log-redaction tests pass.
- [ ] ZMA-0105 Add request IDs, structured safe telemetry, rate limits, request-size limits, and audit-safe error handling.
  - Acceptance: no passwords, tokens, API keys, or full private prompts appear in logs.

### EPIC 02 — Identity and account lifecycle
- [ ] ZMA-0201 Implement email/password registration and login using a maintained identity provider or vetted auth framework.
  - Acceptance: password hashing/credential handling is delegated to the vetted auth layer; verification, reset, expiry, and lockout/rate-limit flows pass.
- [ ] ZMA-0202 Implement Google OIDC sign-in.
  - Acceptance: issuer/audience/nonce/state/redirect validation, PKCE where applicable, invalid-token and replay tests pass.
- [ ] ZMA-0203 Implement Apple sign-in for supported platforms.
  - Acceptance: Apple identity token validation and platform-specific redirect/callback flows pass on eligible test devices.
- [ ] ZMA-0204 Implement profile, session/device list, remote session revocation, and optional MFA.
  - Acceptance: revoking a session invalidates subsequent API calls; MFA recovery behavior is tested.
- [ ] ZMA-0205 Implement account export and deletion workflow with disclosed retention exceptions.
  - Acceptance: export contains the user's permitted data; deletion removes or schedules removal of eligible data and records legally required exceptions.
- [ ] ZMA-0206 Add offline-safe local drafts and authenticated cross-device sync.
  - Acceptance: offline edits queue safely, sync conflicts are deterministic, and sign-out does not expose another user's cached data.

### EPIC 03 — Roles, feature flags, plans, and entitlements
- [ ] ZMA-0301 Define RBAC roles: owner, administrator, support, finance, provider operator, agent curator, organization admin, member.
  - Acceptance: permission matrix is reviewed and enforced server-side.
- [ ] ZMA-0302 Implement owner-only admin bootstrap and protected admin access.
  - Acceptance: no client-side flag can grant owner privileges; MFA/re-authentication protects sensitive actions.
- [ ] ZMA-0303 Implement server-side feature flags and plan catalog (Free, Pro, Business, Enterprise).
  - Acceptance: plans/features can be configured without an APK update; changes are audited and versioned.
- [ ] ZMA-0304 Implement entitlement checks and usage accounting.
  - Acceptance: every protected endpoint checks plan, status, quota, and feature; tampering with client UI or requests cannot unlock a feature.
- [ ] ZMA-0305 Build owner UI for feature access, plans, prices, users, providers, revenue, and agents.
  - Acceptance: each control calls an authorized backend endpoint and shows audit-confirmed results; unavailable backend states are not faked.

### EPIC 04 — Provider gateway and AI assistant
- [ ] ZMA-0401 Define provider adapter contract and provider capability catalog.
  - Acceptance: adapters expose normalized model/capability/limits/health metadata; unsupported features are explicit.
- [ ] ZMA-0402 Implement authenticated AI gateway with free-only allowlist default.
  - Acceptance: APK contains no provider key; no paid provider can be called unless owner enabled it and user is informed.
- [ ] ZMA-0403 Pilot one provider using a server-side test credential and harmless test prompts.
  - Search adapter update: optional Tavily general-web adapter is behind server-only TAVILY_API_KEY and explicit TAVILY_ENABLED=true; provider cost approval and live smoke test remain pending.
  - Acceptance: attribution, timeout, cancellation, 429/5xx, quota exhaustion, redaction, and outage states pass.
- [ ] ZMA-0404 Build general Assistant chat and persistent conversation history.
  - Acceptance: real responses only; provider/model attribution and errors are visible; conversations sync per authenticated user.
- [ ] ZMA-0405 Implement policy-aware routing and bounded failover.
  - Acceptance: route respects consent, entitlements, provider capability, privacy settings, and cost; no silent paid fallback.
- [ ] ZMA-0406 Add usage/cost center.
  - Acceptance: users see usage and applicable limits; owner sees separated inference/infrastructure/payment costs and gross/refund/net estimates.

### EPIC 05 — Files and Office workspace
- [ ] ZMA-0501 Implement secure upload/download pipeline and per-user storage isolation.
  - Acceptance: MIME/extension validation, size caps, malware test fixtures, archive limits, signed URL expiry, deletion and access isolation pass.
- [ ] ZMA-0502 Add PDF and text preview/analysis.
  - Acceptance: unsupported or unprocessed files are never shown as analyzed.
- [ ] ZMA-0503 Add DOCX import/export and document generation.
  - Acceptance: source is preserved; generated output is downloadable; layout limitations are disclosed.
- [ ] ZMA-0504 Add XLSX/CSV analysis and generation.
  - Acceptance: formulas are preserved; unsupported formula recalculation is disclosed; no macro execution.
- [ ] ZMA-0505 Add PPTX generation and preview.
  - Acceptance: valid files open in compatible office software and preserve source/version history.
- [ ] ZMA-0506 Add file versioning and import-copy-export flows.
  - Acceptance: overwrite requires confirmation; restore/download previous versions works.

### EPIC 06 — Connected Apps
- [ ] ZMA-0601 Implement connector registry and capability/permission manifest.
  - Acceptance: each connector declares official auth, scopes, read/write/delete operations, limits, pricing and tested status.
- [ ] ZMA-0602 Pilot GitHub read-only OAuth connection.
  - Acceptance: PKCE/state, least privilege, token refresh/revoke, repository isolation and audit tests pass.
- [ ] ZMA-0603 Pilot one cloud-drive read-only connection (Google Drive or OneDrive after API review).
  - Acceptance: user can select/import authorized files; revoke stops future access; no broad drive scope without justification.
- [ ] ZMA-0604 Add Canva integration only for documented supported operations.
  - Acceptance: capabilities are confirmed against official API and tested; unsupported editor-control assumptions are excluded.
- [ ] ZMA-0605 Add write scopes and further connectors one at a time.
  - Acceptance: separate read/write consent and immediate confirmation before send, publish, commit, overwrite, share, or delete.
- [ ] ZMA-0606 Build Connected Apps management UI.
  - Acceptance: connect, scope review, last sync, disconnect, revoke, error and limited/unavailable states are accurate.

### EPIC 07 — Billing and subscription operations
- [ ] ZMA-0701 Complete payment-provider and Egypt/platform-store due diligence.
  - Acceptance: written comparison covers merchant eligibility, EGP/currencies, settlement, fees, recurring billing, refunds, webhooks, app-store rules and tax obligations.
- [ ] ZMA-0702 Implement billing abstraction and sandbox checkout.
  - Acceptance: payment provider can be changed without rewriting entitlement logic; no live charge occurs in tests.
- [ ] ZMA-0703 Implement signed, idempotent billing webhooks and reconciliation.
  - Acceptance: duplicate, delayed, out-of-order, invalid-signature, refund, chargeback and renewal events produce correct states.
- [ ] ZMA-0704 Implement monthly/annual subscriptions, trials, coupons, cancellation, invoices/receipts, and refund workflow where supported.
  - Acceptance: totals, currency, renewal date, cancellation terms and user consent are visible before charge.
- [ ] ZMA-0705 Implement optional usage credits for metered costly tasks.
  - Acceptance: cost estimate/credit use is shown before execution where practical; balances and ledger reconcile.
- [ ] ZMA-0706 Enable live billing only after legal/platform review and explicit owner approval.
  - Acceptance: separate approval record exists; rollback and customer-support process are ready.

### EPIC 08 — Agents, teams, marketplace, developer API
- [ ] ZMA-0801 Implement scoped agent runtime with sandbox, tool allowlists, budgets, timeouts and cancellation.
  - Acceptance: agents cannot inherit all account connections; external/destructive actions require user confirmation.
- [ ] ZMA-0802 Add agent catalog, versioning, review, rollback and reporting.
  - Acceptance: publisher, dependencies, scopes, data use, cost, and test status are visible.
- [ ] ZMA-0803 Add organization/team tenancy and invitations.
  - Acceptance: tenant isolation and role boundaries pass automated security tests.
- [ ] ZMA-0804 Add developer API keys, documentation, metering and revocation.
  - Acceptance: scoped keys are hashed at rest, shown once, revocable, rate-limited and audited.

### EPIC 09 — Release, scale, and operations
- [ ] ZMA-0901 Run threat model and security review for identity, billing, connectors, files, and agents.
- [ ] ZMA-0902 Run load tests with documented concurrency, latency, error-rate, and cost targets.
- [ ] ZMA-0903 Test backup restore, data export/deletion, incident response, and service disable switches.
- [ ] ZMA-0904 Test Android/iOS upgrades, accessibility, RTL/English, offline recovery, and device/session behavior.
- [ ] ZMA-0905 Produce release candidate only after all required gates pass and owner approves.

## Current AI gateway implementation snapshot (2026-12-06)

The first server-side chat slice is present on the feature branch:
- Added a Cloudflare Workers AI adapter behind the authenticated `POST /api/v1/ai/responses` route.
- Added provider configuration status at `GET /api/v1/catalog/providers`.
- Connected the Flutter assistant composer to the authenticated API and displayed provider/model attribution.
- Added input bounds, a service-protection request limit, hard-deny/emergency-disable checks, and metadata-only usage records.
- Added mock-binding integration tests and a D1 migration for the usage table/provider catalog entry.

This is **partial progress**, not completion of ZMA-0401 through ZMA-0405. The live Cloudflare binding/model have not been configured or called; CI uses a mock only. Cloudflare Workers AI usage can incur account charges, so no live invocation or deployment is authorized by this implementation. Streaming, model selection, fallback, user-facing quota display, server-side conversation sync, and real provider outage/timeout verification remain open.

## Definition of Done

A backlog item is complete only when:
1. Implementation is committed to the feature branch with a focused diff.
2. Automated tests cover success, failure, authorization, and relevant edge cases.
3. Security/privacy and cost implications are documented.
4. UI labels match actual backend capability and connection state.
5. CI evidence is green and linked from the task/PR.
6. Existing local task history and unrelated ZM Academy production systems remain intact.
7. Any live account, paid service, production data, merge, or deployment action has the required explicit approval.

## First implementation slice

Start with **ZMA-0001 through ZMA-0004**, then **ZMA-0101 through ZMA-0105**, followed by **ZMA-0201**. Do not begin live billing, broad OAuth scopes, or agent execution before identity, tenant isolation, secrets, and authorization foundations are in place.

### EPIC 03A — Super Owner and complimentary user grants
- [ ] ZMA-0310 Provision a single protected Super Owner identity through one-time server-side bootstrap.
  - Acceptance: owner cannot be self-assigned, client role tampering fails, public registration cannot create owner, owner transfer requires a separately audited recovery procedure.
- [ ] ZMA-0311 Implement owner full-access entitlement resolution.
  - Acceptance: owner bypasses all ZM plan/subscription gates, ZM feature caps, and ZM product quotas; security/legal hard-denies, emergency stops, provider capability/quotas, third-party costs, and infrastructure limits remain enforced and visible.
- [ ] ZMA-0312 Build Owner Access dashboard indicator and self-service feature/provider controls.
  - Acceptance: owner is shown as Owner — Full Access; every ZM-controlled feature can be enabled for owner without purchasing a plan; actual external limitations are not hidden.
- [ ] ZMA-0313 Implement complimentary grants for selected users.
  - Acceptance: owner can grant all features or selected features/providers/connectors/agents and plan-equivalent access, with optional expiry or permanent-until-revoked status; no payment or paid subscription is created.
- [ ] ZMA-0314 Implement grant review, audit, expiry, and immediate revocation.
  - Acceptance: grant history includes grantor, recipient, scope, reason, created/expiry/revocation times; recipient sees complimentary status; revocation takes effect on the next authorized request.
- [ ] ZMA-0315 Test entitlement precedence and privilege separation.
  - Acceptance: security/legal/platform hard-deny and emergency stops override access; owner identity overrides commercial plan gates; explicit grants override ordinary plan gates for selected features; no grant can confer owner/admin privileges or cross-tenant data access.

## EPIC 10 — Universal knowledge, research, and personalization

- [ ] ZMA-1001 Implement a web-search/retrieval adapter contract.
  - Acceptance: source URLs, titles, publisher, retrieval time, and relevant excerpts are normalized; unavailable sources and provider errors are explicit.
- [ ] ZMA-1002 Build citation-grounded answer and research-report workflows.
  - Acceptance: factual claims cite supporting sources; reports include dates, source quality, disagreements, and uncertainty; no fabricated citations.
- [ ] ZMA-1003 Add source comparison and fact-check workflow.
  - Acceptance: primary sources are preferred where available; conflicting evidence is surfaced instead of silently reconciled.
- [ ] ZMA-1004 Add optional user interests and project memory.
  - Acceptance: user can view/edit/pause/export/delete saved preferences; sensitive details are not inferred or saved without explicit consent.
- [ ] ZMA-1005 Add personalized learning/research recommendations.
  - Acceptance: recommendations can be explained, dismissed, reset, and do not restrict unrelated topics or viewpoints.
- [ ] ZMA-1006 Add freshness and provenance indicators.
  - Acceptance: current-data answers show retrieval date and sources; stale or unverified information is labeled accurately.

## EPIC 11 — Creative Studio and deliverable generation

- [ ] ZMA-1101 Add a capability registry for writing, image, diagram, presentation, spreadsheet, document, code, audio, and video tasks.
  - Acceptance: each capability maps to a real tested engine/provider and declares input/output formats, limits, cost, and availability.
- [ ] ZMA-1102 Add document/report creation and export.
  - Acceptance: supported DOCX/PDF outputs open correctly, include the requested content, and can be regenerated without losing the editable source.
- [ ] ZMA-1103 Add spreadsheet/data analysis and export.
  - Acceptance: calculations are reproducible, formulas and assumptions are disclosed, and XLSX/CSV outputs pass file-open tests.
- [ ] ZMA-1104 Add presentation and visual-diagram creation.
  - Acceptance: generated PPTX/diagram artifacts are valid and editable where supported; visuals are not substituted for required structured data.
- [ ] ZMA-1105 Add image generation/editing provider adapter.
  - Acceptance: the image engine is actually connected and tested; generated assets are stored/exportable; unsupported requests return an honest capability error.
- [ ] ZMA-1106 Add code workspace and website/app prototype workflow.
  - Acceptance: code runs in an isolated sandbox, dependencies and tests are reported, and external publishing requires explicit confirmation.
- [ ] ZMA-1107 Add audio/video workflows only after provider and licensing review.
  - Acceptance: supported media formats, limits, retention, cost, and consent are documented and tested.

## EPIC 12 — Specialist agents and task orchestration

- [ ] ZMA-1201 Implement task classification and capability-based routing.
  - Acceptance: router considers user selection, task capability, privacy, entitlements, provider health, and approved cost ceiling.
- [ ] ZMA-1202 Implement visible plans, task progress, cancellation, and resumable execution.
  - Acceptance: users can inspect steps, stop work, retry failed steps, and resume without duplicate destructive actions.
- [ ] ZMA-1203 Implement specialist research/writing/coding/design/data agents.
  - Acceptance: each agent has a bounded role, explicit tools, least-privilege scopes, test cases, and a measurable handoff contract.
- [ ] ZMA-1204 Implement independent output review and provenance.
  - Acceptance: reviewer identity/model, checks performed, unresolved issues, and source references are retained with the deliverable.


### EPIC 10A — Capability registry and safe research runtime

**Implemented limited research slice (not completion of the full web-research epic):**
- Added authenticated `POST /api/v1/research/search` with Arabic/English Wikipedia reference results.
- Added Crossref scholarly metadata lookup and an independent OpenAlex scholarly works lookup; results are normalized into academic metadata records with DOI/OpenAlex links, titles, authors, publication year, source, and open-access indicator where supplied.
- Added GDELT DOC 2.0 news article discovery with HTTPS-only URL validation, metadata normalization, URL deduplication, bounded result count/timeout, and isolated handling of upstream throttling or malformed responses.
- Added canonical-link deduplication and validation of OpenAlex work identifiers and DOI links.
- OpenAlex failure is isolated: Wikipedia and Crossref results remain available when that upstream is unavailable.
- Added owner/grant checks, catalog enablement, hard-deny/emergency-disable checks, and an atomic five-requests-per-minute account limit.
- Added repeat-safe D1 migration `0006_openalex_research.sql` and integration tests for combined results, source validation, and granted access.
- Provider status remains `limited`, not `tested`; CI uses mocked upstream responses and does not prove live upstream availability.
- No paid provider, API key, billing setup, or automatic paid fallback is used.
- Remaining gap: this is not general web search across search engines/sites, full-page retrieval, news/media search, source comparison, or claim-level citation validation. ZMA-1001 through ZMA-1012 remain open until their broader acceptance criteria are met.


- [ ] ZMA-1007 Implement the server-owned capability/provider registry and status lifecycle.
  - Acceptance: planned/experimental/configured/tested/limited/unavailable are derived from evidence; mock tests never mark a live provider Tested; secrets are never returned to clients.
- [ ] ZMA-1008 Implement provider routing policy and explicit cost/consent gates.
  - Acceptance: routing checks task capability, user choice, entitlement, privacy/region, provider health, and approved cost ceiling; no silent paid fallback.
- [ ] ZMA-1009 Implement normalized web source records and claim-level citation validation.
  - Acceptance: each material factual claim maps to a retrieved source record with canonical URL and retrieval time; fabricated source IDs are rejected.
- [ ] ZMA-1010 Implement safe retrieval protections.
  - Acceptance: block local/private-network targets, unsafe redirects, unsupported content types, oversized responses, and access-control bypass attempts; never execute retrieved scripts.
- [ ] ZMA-1011 Add prompt-injection isolation for web/file/connector content.
  - Acceptance: untrusted source instructions cannot expand scopes, reveal secrets, override policy, or trigger external side effects.
- [ ] ZMA-1012 Add user-facing capability status and failure explanations.
  - Acceptance: UI distinguishes missing setup, unsupported operation, consent required, entitlement denied, cost approval required, provider outage, and tested availability.

Design reference: [Capability Registry and Research Runtime Design](CAPABILITY-REGISTRY-AND-RESEARCH-DESIGN.md). This is a proposed design; endpoints and providers remain unavailable until implemented and verified.
