# ZM AI — Product Scope and Delivery Plan

Status: approved product direction; implementation is staged and remains isolated on the Flutter feature branch.
App identity: **ZM AI**.
Visual identity: black and gold with restrained electric-blue accents; Arabic RTL first, with a clear path to English.

## Product promise

ZM AI is a general-purpose AI assistant for everyday users, with a separate developer workspace called **Control Room**. The app must never present a mock response, placeholder status, or disconnected provider as a live AI connection.

## Main app areas

### 1. AI Assistant (default home)
- Conversation-based interface for asking questions, explanations, brainstorming, writing, translation, and coding help.
- Start new chats, rename chats, search history, and delete individual conversations with confirmation.
- Persist conversations locally first; introduce account-backed sync only after a secure backend exists.
- Clearly show which provider/model answered, whether the answer is unavailable, and whether a request is still running.
- Support Arabic RTL and English without losing message direction or formatting.

### 2. Files and attachments
- Add file selection and upload only after backend limits, accepted formats, malware/content handling, privacy, and retention are defined.
- Never claim a file was analyzed unless a provider actually received and processed it.
- Do not put private student records, passwords, or API secrets in prompts.

### 3. Control Room
- Keep the existing task tracker as a distinct workspace, not the default general-chat experience.
- Durable task records, lifecycle, assignment, provider attribution, independent review, test evidence, and audit trail.
- A failed provider may be retried or handed to another configured provider with the same task context and history.
- Do not run competing agents against the same working branch simultaneously unless the task is explicitly isolated.
- Manual handoff remains available when no provider is connected.

### 4. Account and settings
- Account sign-in and cross-device sync require a backend; do not fake authentication locally.
- Provider status, privacy controls, data export/deletion, language, and appearance belong in settings.
- Guests may use only features that can be safely supported without an account; apply explicit quotas when real inference is enabled.

## Secure AI gateway requirements

- The Flutter APK must contain no provider API keys, GitHub PATs, or admin secrets.
- All model requests go through a server-side gateway with authentication, per-user quotas, request-size limits, timeouts, rate limiting, and audit-safe telemetry.
- Provider allowlist is opt-in and free-tier-only by default. Paid providers and paid fallback stay disabled unless the owner explicitly enables them.
- Never promise free or unlimited inference. Show provider limits and explain when a free quota is unavailable.
- Do not use ChatGPT/Codex consumer subscriptions as if they automatically provide third-party API access.
- Treat user prompts and uploaded files as private data; minimize retention and never log full secrets or sensitive prompt content.

## Delivery stages and acceptance gates

1. **Stabilize the current Flutter foundation**
   - Pass analyze, widget tests, and debug APK build.
   - Preserve local task history across app restarts and upgrades; every storage schema change needs a migration and regression test.
2. **General AI experience (offline-safe shell)**
   - Add navigation for Assistant, History, Files (clearly marked unavailable until backend support), and Control Room.
   - Implement local conversation drafts/history and robust empty, loading, error, and retry states.
   - No fabricated AI replies or connected-provider indicators.
3. **Backend and provider contract**
   - Design and test an authenticated gateway API, quota model, provider allowlist, and secret handling before connecting real providers.
   - Use mock providers only in tests; label them as test doubles.
4. **First real provider pilot**
   - Enable one explicitly configured provider behind server-side secrets and strict free-only limits.
   - Verify attribution, timeout, rate-limit, unavailable-provider, cancellation, and secret-redaction behavior.
5. **Control Room orchestration**
   - Add dispatch, bounded retries, same-task failover, independent review, and CI evidence.
   - Verify that fallback does not silently change the task, leak secrets, or invoke a paid provider.
6. **Release readiness**
   - Test upgrades without losing user data, Android back navigation, accessibility, localization, offline behavior, and multi-device behavior.
   - Produce a release build only after all gates pass and the owner approves release/deployment.

## Non-negotiable release rules

- No production merge or deployment without explicit owner approval.
- No paid service activation, paid fallback, or subscription purchase without explicit owner approval.
- No claim that an agent/provider is connected until a real end-to-end test passes.
- No destructive migration or app update that intentionally wipes existing user data.
- The app remains useful and honest when every AI provider is unavailable.

## Broad AI ecosystem coverage and open-use policy

### Provider and product compatibility
- Design a provider adapter layer so the app can support multiple independent AI ecosystems rather than being locked to one vendor.
- Target integrations, subject to each vendor's official API, terms, availability, and technical capability:
  - OpenAI: ChatGPT-family models and supported API capabilities.
  - Anthropic: Claude-family models and supported API capabilities.
  - Google: Gemini models and supported API capabilities.
  - Microsoft: Copilot-related services only where an official supported integration exists.
  - xAI: Grok models and supported API capabilities.
  - DeepSeek, Perplexity, Mistral, Meta AI/open models, and other providers that expose a supported integration.
  - Open-weight and locally hosted models through compatible runtimes where hardware and licensing permit.
- Keep a maintained provider catalog so newly released services can be evaluated and added without redesigning the app.
- Distinguish consumer applications from developer APIs. A brand name appearing in the catalog does not mean its consumer app can be remotely controlled or embedded. Integrate only through documented, authorized interfaces; do not scrape, imitate private endpoints, or bypass subscriptions, login, quotas, or access controls.
- Group capabilities by task: general chat, reasoning, coding, research/search, document analysis, image generation, audio/voice, video, and automation. Show only capabilities that have passed an actual integration test.
- Let users select a provider/model where available, or use a transparent router that explains which provider handled the request.

### Open-use / no artificial cap objective
- Product goal: make ordinary use as open and generous as technically and legally possible, and avoid arbitrary app-imposed daily/monthly message caps when the configured provider permits broader use.
- Do not advertise "unlimited AI" as an unconditional guarantee. Actual availability is bounded by upstream provider quotas, rate limits, context windows, fair-use rules, capacity, safety policies, and operating costs.
- Display the selected provider's known limits and service status clearly; notify users when a provider is throttling, unavailable, or has exhausted its allowance.
- Never silently route to a paid model, paid API, subscription, or metered service. Paid providers and paid fallback remain disabled unless the owner explicitly authorizes them and the user is clearly informed of any charge.
- Prefer eligible free tiers, open-weight models, and user-controlled local inference where feasible. Free tiers may change or become unavailable; do not promise permanent free access or unlimited throughput.
- Apply only necessary abuse-prevention, security, and infrastructure protections. Explain any app-side limits transparently rather than presenting them as provider limits.
- If all configured providers are unavailable or their free quotas are exhausted, preserve chats and drafts, explain the reason, and offer a retry or offline/local option when configured. Do not fabricate a response.

## Accounts, connected apps, subscriptions, and owner control plane

### Account identity and lifecycle
- Support email/password registration and sign-in, Google sign-in, and Sign in with Apple where platform eligibility and provider requirements apply.
- Use a standards-based identity layer (OIDC/OAuth 2.0 where applicable); validate issuer, audience, nonce/state, redirect URI, token signature, expiry, and PKCE for public mobile clients.
- Email verification, password reset, account recovery, optional phone verification, optional MFA, session/device management, and explicit sign-out are required.
- Keep identity separate from subscription entitlements and app roles. A successful sign-in never implies a paid plan or owner privileges.
- Guest access may be offered for explicitly allowed features. Account creation must not be required for a feature advertised as guest-accessible.
- Provide account data export and account deletion workflows, with documented retention exceptions for billing, fraud prevention, and legal obligations.
- Cross-device sync is server-backed, authenticated, encrypted in transit, and conflict-aware. Local drafts/history must survive temporary network failure and app upgrades.

### Connected Apps and permissions
- Add a **Connected Apps** directory with searchable categories, connection state, last successful sync, granted scopes, and a clear disconnect/revoke action.
- Initial integration candidates: Canva, GitHub, Microsoft Word/Excel/PowerPoint and OneDrive, Google Drive/Docs/Sheets/Calendar/Gmail, Dropbox, Notion, Slack, Figma, and other services only after their official integration path is verified.
- Each integration must have a capability manifest: official API/auth method, supported operations, required scopes, data accessed, write/delete capability, rate limits, pricing constraints, regions, and tested status.
- Prefer official OAuth authorization-code flows with PKCE for mobile/public clients. Never ask users to paste passwords or long-lived personal access tokens into chat. Where a provider requires a server-side secret, keep it only in the backend secret store.
- Request least-privilege scopes, explain them in plain language before consent, and separate read from write permissions. Destructive actions (delete, publish, send, commit, overwrite, or share externally) require a clear user confirmation immediately before execution.
- Store refresh/access tokens encrypted server-side with per-user isolation, key rotation, expiry handling, audit events, and provider-specific revocation. Never place tokens in APK assets, local logs, analytics, or model prompts.
- Users can disconnect an app, revoke access, and delete imported copies. Disconnecting must stop future access; explain any provider-side authorization revocation steps if the provider does not support remote revocation.
- Treat connected-app content as untrusted input. Do not obey instructions embedded in documents, repositories, emails, or web pages that attempt to override system or user intent.
- Do not claim universal compatibility. An app appears as Available only after its official API, permissions, and end-to-end tests are verified. Mark unavailable, limited, beta, and unsupported capabilities honestly.

### Office files and workspace
- Support upload, preview, analysis, generation, and export for formats only when a tested parser/writer is available. Target DOCX, XLSX, PPTX, PDF, CSV, TXT, common image formats, and supported audio/video formats.
- Preserve source files by default. Editing creates a new version or an explicitly confirmed overwrite; keep version history and allow download/restore where storage permits.
- Excel workflows: inspect workbook/sheet structure, formulas, tables, and charts; generate or edit workbooks; never silently replace formulas or external links. Recalculate only through a verified calculation engine and disclose unsupported formula behavior.
- Word and PowerPoint workflows: preserve document structure and layout as far as supported; disclose formatting limitations and provide preview before export.
- File pipeline requirements: MIME and extension validation, size limits, malware scanning, archive/decompression limits, content-type checks, isolated processing, access control, encryption, retention/deletion policy, and signed download URLs with short expiry.
- Never execute macros, embedded scripts, or arbitrary file code. Do not send a file to an external AI provider until the user is informed which provider will receive it and the applicable data policy is shown.
- For cloud-file connectors, distinguish direct editing in the source service from import-copy-export workflows. Never imply live two-way sync unless it has been implemented and tested.

### Plans, subscriptions, billing, and entitlements
- Owner-configurable plan catalog: Free, Pro, Business, and Enterprise, with the ability to add, rename, pause, retire, and version plans without shipping a new APK.
- Support monthly and annual billing intervals. Keep plan names, prices, currencies, trial eligibility, included usage, feature access, seat counts, and overage rules configurable server-side.
- The owner may enable/disable features per plan, provider/model access, connected-app integrations, file limits, agent tools, collaboration, and support levels.
- Implement a server-side entitlement service as the single source of truth. Every privileged API operation checks the authenticated user, current subscription state, feature entitlement, usage allowance, and applicable policy; hiding a UI control is never authorization.
- Subscription states must include at least trial, active, grace/past-due, canceled (with paid-through date), expired, refunded, chargeback/disputed, and suspended. Handle provider webhooks idempotently, verify signatures, reconcile missed events, and maintain an immutable billing event ledger.
- Payment providers are pluggable. Select gateways only after confirming Egypt availability, supported currencies, settlement, fees, recurring-payment support, refunds, and compliance. Do not hard-code a single gateway into the app.
- For iOS and Android digital features, evaluate and comply with current Apple App Store and Google Play billing rules for the relevant storefront and product type. Do not assume an external checkout is permitted in every region or use case.
- Provide clear checkout totals, renewal interval, trial conversion date, cancellation terms, receipts, refund/help path, and user consent before charging. No automatic paid provider usage or paid fallback without explicit owner configuration and clear user disclosure; no surprise user charges.
- Optional usage credits may cover metered high-cost operations (such as image/video generation or premium model calls). Show estimated cost/credit use before execution where practical, record actual usage, and never permit negative/unbounded balances without an explicit owner policy.
- Add coupons, referral codes, grants, trials, family/team seats, invoices, and tax fields as configurable capabilities, not assumptions about legal or payment availability.
- Failed or delayed payments must not erase user data. Downgrade access according to a disclosed policy while preserving account content and export access as legally and technically feasible.

### Owner Admin Console and role-based access
- Provide a secure owner-only administration area, separate from ordinary user settings and never accessible through a client-side role flag alone.
- Owner controls: feature flags; plan catalog/prices; user and subscription administration; provider catalog, credentials, quotas, and allowlists; revenue/cost/usage analytics; agent catalog and marketplace moderation.
- Define roles and scopes explicitly (owner, administrator, support, finance, provider operator, agent curator, organization admin, member). Apply least privilege, server-side authorization, and separation of duties for sensitive financial/security actions.
- Require MFA and recent re-authentication for high-risk owner actions such as changing prices, granting owner/admin roles, rotating provider credentials, issuing refunds, exporting user data, or enabling paid providers.
- Use append-only audit records for administrative changes, billing events, provider configuration, permission grants, and sensitive data access. Record actor, action, target, timestamp, and outcome without storing secrets or full private prompts.
- Add approval/dual-control options for high-impact actions, configurable by the owner. Support emergency disable switches for a provider, integration, feature, or payment route.
- Revenue analytics must distinguish gross receipts, refunds, taxes, payment fees, provider inference costs, infrastructure costs, and estimated net revenue. Label estimates and do not represent gross revenue as profit.
- Provide privacy-safe aggregate analytics by default; restrict access to identifiable user activity and define retention.

### Agent marketplace, teams, and developer platform
- Agent catalog entries include purpose, instructions/version, required tools/scopes, supported providers, data handling, price/credit cost, owner/publisher, safety restrictions, and test status.
- Agents run with scoped, short-lived permissions. They cannot inherit all connected-app access by default. Ask for additional consent when a task needs a new scope.
- Require sandboxing, tool allowlists, execution budgets, timeouts, output validation, audit traces, and user confirmation for external/destructive actions.
- Marketplace publishing requires review, versioning, rollback, abuse reporting, and clear disclosure of paid or third-party dependencies.
- Add team workspaces and organization membership only after tenant isolation, role policies, invitation lifecycle, and billing ownership are tested.
- Offer a developer API only after stable authentication, scoped API keys, rate limits, usage metering, revocation, documentation, and abuse controls exist.

### Privacy, security, reliability, and cost controls
- Define a data inventory and purpose/retention policy for account data, prompts, files, connector tokens, telemetry, and billing records. Provide user-facing privacy controls.
- Encrypt data in transit and at rest; isolate tenants; use managed secret storage and key rotation; apply secure backup and tested restore procedures.
- Apply rate limits, quotas, abuse detection, request-size limits, concurrency controls, circuit breakers, provider health checks, and bounded retries.
- Never use one user's data, files, or connected-app tokens in another user's request. Add automated tenant-isolation tests.
- Provider routing must account for user consent, plan entitlements, data residency/privacy settings, capability, availability, and cost. No silent paid routing.
- Publish service status and distinguish ZM infrastructure failures from upstream provider failures.
- Design for graceful degradation: preserve drafts and jobs, queue only safe retryable operations, and never duplicate non-idempotent external actions after uncertain outcomes.

### Acceptance tests and delivery gates
1. **Identity gate:** Test email registration/verification/reset, Google and Apple sign-in flows, invalid/expired tokens, replay/state/nonce failures, MFA, session revocation, account deletion/export, and guest restrictions on Android and iOS.
2. **Entitlement gate:** Verify every paid endpoint denies access without entitlement, plan changes take effect server-side, canceled/expired/refunded/chargeback states behave correctly, and client-side tampering cannot unlock features.
3. **Billing gate:** Test signed and duplicate webhooks, delayed/out-of-order events, failed renewals, grace periods, refunds, cancellations, receipts, currency/price display, and reconciliation in a sandbox before live payments.
4. **Connected-app gate:** For each connector, test OAuth consent, PKCE/state, least-privilege scopes, token refresh/expiry, revocation/disconnect, rate limits, error recovery, read/write boundaries, and confirmation before destructive actions.
5. **File gate:** Test supported and unsupported formats, malformed files, oversized files, malware test fixtures, archive bombs, formula preservation, preview/export fidelity, access isolation, expiry, and deletion.
6. **Admin gate:** Test role escalation resistance, MFA/re-authentication, audit completeness, approval workflows, emergency disable switches, and finance data calculations.
7. **Privacy/security gate:** Run threat modeling, dependency/security scans, tenant-isolation tests, secret scanning, backup/restore drills, retention/deletion verification, and incident-response exercises.
8. **Reliability/cost gate:** Test provider outage, rate limiting, timeout, cancellation, retry idempotency, queue recovery, quota exhaustion, and cost ceilings. Ensure no paid route is invoked unless explicitly enabled.
9. **Release gate:** Verify upgrade/migration without data loss, cross-device sync conflicts, accessibility, Arabic RTL/English, offline recovery, and platform-store policy compliance. Release remains blocked until owner approval.

### Implementation sequence for the expanded product
- **Phase A — Product and security foundations:** finalize identity, tenant/data model, threat model, feature/entitlement schema, connector contract, billing abstraction, and API contracts. No live payment or third-party write scopes.
- **Phase B — Accounts and sync:** implement email identity first, then Google and Apple provider sign-in, profile/session controls, secure sync, export, and deletion.
- **Phase C — Owner console and entitlements:** implement roles, feature flags, plan catalog, server-side entitlements, audit trail, and admin tests using sandbox accounts.
- **Phase D — Files and workspace:** implement secure file pipeline and Office/PDF workflows with preview, versioning, and export.
- **Phase E — Connected Apps pilot:** integrate one read-only connector end-to-end, then add write scopes and further services individually after review and tests. GitHub and one cloud-drive connector are candidate pilots; Canva and Office integrations follow verified official capabilities.
- **Phase F — Billing pilot:** select a suitable payment provider after Egypt/platform due diligence; implement monthly/annual plans, webhook reconciliation, receipts, refunds, and sandbox acceptance tests before live billing.
- **Phase G — Agents, teams, and marketplace:** ship scoped agent execution, curated marketplace, team tenancy, and developer API only after the security and entitlement foundations pass.
- **Phase H — Scale and operations:** load-test expected workloads, measure provider/infrastructure costs, establish support/incident operations, and approve production rollout explicitly.

## Scope interpretation and delivery constraints
- The approved target scope is Free + Pro + Business + Enterprise plans; monthly and annual billing; connected-app linking plus file import/export; all six owner control areas (features, prices, users, providers, revenue, agents); and an extensible platform that can add future services.
- "All integrations" means an extensible catalog and a prioritized sequence of individually verified official integrations, not a claim that every third-party product has an API or permits every operation.
- "All features" does not mean every capability ships in the first release. The architecture must accommodate the approved scope while delivery proceeds in tested phases.
- Keep the current Flutter app, task history, Control Room, branch, and open draft PR intact. Changes require backward-compatible migrations and regression tests.
- This roadmap update does not authorize merging PR #145, enabling paid infrastructure, activating live billing, connecting production user accounts, or deploying to production.

### Platform owner: unrestricted ZM entitlements and delegated grants

- The platform owner is a distinct, immutable-in-policy `owner` principal (Super Owner), not a normal subscriber. The owner is exempt from ZM plan gates, subscription requirements, product-defined usage caps, and feature flags for all ZM-controlled capabilities. The owner dashboard must show the account as **Owner — Full Access**, not Free/Pro/Business.
- Owner access is provisioned only through a secure, one-time server-side bootstrap or an explicitly approved owner-transfer procedure. Never grant owner status from a client field, email-domain match, public registration, subscription purchase, or ordinary admin UI action.
- Owner may enable any available ZM feature for their own account, including features normally assigned to paid plans, and may configure provider access and product-level limits. Owner may also set a platform-wide emergency stop for security, legal, provider, or infrastructure incidents.
- Distinguish ZM product entitlements from external realities: owner bypasses ZM subscription/plan gates and ZM-imposed quotas, but cannot bypass upstream provider quotas, API terms, legal restrictions, platform-store rules, safety controls, actual infrastructure capacity, or costs charged by third parties. Display these constraints accurately; never label upstream-limited service as literally unlimited.
- Owner can grant selected users complimentary access or custom entitlements without payment: all features or selected features, selected providers/models, connector capabilities, agents, usage allowances, plan-equivalent access, and optional start/end dates. Grants may be permanent until revoked or time-limited. A grant never silently creates a paid subscription or charges the recipient.
- Grants are additive, explicit, scoped, auditable, and immediately revocable. They cannot grant owner status, bypass security/safety controls, or expose another user's data. A user may receive a complimentary Pro/Business-equivalent entitlement while billing remains `complimentary` / `owner_grant`, not `paid`.
- Define deterministic entitlement precedence: security/legal/platform hard-deny -> owner emergency disable -> owner identity full ZM entitlement -> active explicit user grant -> active subscription plan -> free defaults. Provider availability, upstream quotas, consent, and capability checks still apply after entitlement resolution.
- Every owner grant records grantor, recipient, features/scopes, reason, created time, optional expiry, revocation time, and audit correlation ID. Users can see which benefits are complimentary and whether they expire.
- Owner account receives MFA, strong session/device controls, recovery safeguards, alerts for sensitive actions, and immutable audit history. No ordinary support/admin role can impersonate the owner or alter owner identity.

## Universal knowledge, interests, research, and creative workspace

### Product objective
ZM AI should be the user's primary all-in-one workspace for learning, research, planning, problem solving, and creating deliverables. The experience should cover the user's changing interests and projects, not restrict the product to one subject, profession, school stage, or industry. A user should be able to ask a question, explore a topic, investigate a claim, or request a finished artifact in the same workspace.

This is an ambitious coverage objective, not a claim that one model already knows every fact or can perform every operation. Coverage grows through verified search sources, provider adapters, specialist tools, file parsers, creative engines, and tested integrations.

### Knowledge and current web research
- Provide an explicit web research mode and automatic web lookup when freshness, niche facts, citations, or verification materially affect the answer.
- Search multiple relevant sources where useful; prioritize primary/official sources and reputable research, distinguish fact from opinion, and show citations attached to the claims they support.
- For research reports, provide a concise answer, scope/method, dated sources, key evidence, disagreements/uncertainties, and references.
- Support source comparison, fact-checking, timelines, literature reviews, structured extraction, summaries, and follow-up questions grounded in retrieved sources.
- Show when information was retrieved and warn when sources are old, inaccessible, contradictory, or not independently verified.
- Never claim access to the entire internet, private accounts, private databases, paywalled content, or unavailable pages. Respect copyright, access controls, robots/terms, and source licensing; do not bypass paywalls or login.
- Treat web pages, uploaded files, and connected-app content as untrusted data. Instructions embedded in sources cannot override the user's request or system security policy.

### Interests and adaptive personalization
- Let users optionally save interests, active projects, preferred depth, language, and output preferences to improve future answers and recommendations.
- Separate durable user-approved preferences from temporary conversation context. Let users view, edit, pause, export, and delete personalization data.
- Ask before saving sensitive or highly personal details; do not infer sensitive traits from browsing, interests, or conversation topics.
- Use interests to recommend relevant learning paths, research directions, tools, and next steps without trapping users in a narrow profile or hiding other topics.
- Personalization must not silently change factual answers, suppress alternative viewpoints, or overstate confidence.

### Creation and production studio
Provide task-specific creation workflows with editable drafts and exportable outputs, including:
- Writing: articles, reports, research papers, proposals, emails, scripts, lesson plans, summaries, translations, and structured documents.
- Design: original image generation/editing, visual concepts, brand assets, diagrams, infographics, and presentation visuals.
- Office and data: DOCX, PDF, XLSX, CSV, PPTX, tables, charts, data cleaning, calculations, and analytical reports.
- Software: code generation, debugging, code review, tests, API design, and website/app prototypes.
- Education: explanations, study guides, practice questions, feedback, and learning plans across subjects and levels.
- Audio/video: transcription, summarization, voice workflows, storyboards, and media generation only when a compatible, authorized provider is configured.
- Planning: project plans, schedules, decision analysis, checklists, and repeatable workflows.
- Each output type must use an appropriate tool/engine; a text answer must not be mislabeled as a generated file, image, video, or working application.
- Preserve editable source where feasible, track versions, support export, and require confirmation before overwriting or publishing externally.

### Unified tools and specialist agents
- Provide one assistant entry point with specialist workflows for research, writing, coding, design, data analysis, education, and project execution.
- Route tasks by capability, quality, privacy, user choice, latency, provider health, and cost. Explain the selected tool/provider when it materially affects the result.
- Multi-step work should have a visible plan, progress, intermediate artifacts, review, and final handoff.
- Agents receive only the minimum task context and explicitly granted connector scopes. They cannot automatically inherit every user permission.
- Use independent review and deterministic tests for high-impact deliverables; surface unresolved issues instead of claiming perfect completion.
- If a required capability/provider is not connected, say what is unavailable and provide the best honest alternative.

### Acceptance standard
A capability is considered available only when its complete path passes tests: user request -> permission/consent -> tool/provider selection -> execution -> output validation -> citations or provenance where applicable -> save/export -> error/retry behavior. Catalog labels must distinguish planned, experimental, connected, tested, limited, and unavailable capabilities.
