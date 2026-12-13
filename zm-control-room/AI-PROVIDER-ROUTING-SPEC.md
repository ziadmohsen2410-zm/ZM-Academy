# ZM AI — Multi-Provider Routing Specification

Status: approved implementation contract for the feature branch; design only.
Branch: `feat/zm-control-room-flutter`
Release boundary: no production deployment, paid-provider activation, secret creation, or PR merge without explicit owner approval.

## Goal

Make ZM AI provider-neutral so the assistant can use multiple independently configured model providers, preserve the user's task context, and recover from provider outages without pretending that an unavailable provider is connected. Provider adapters are server-side. The mobile app talks only to the ZM AI API.

This specification does not activate any provider or claim that all models are available. The current live code path is Cloudflare Workers AI when its binding and model are configured. Wikipedia and Crossref are limited research sources, not general-purpose chat models. Other providers shown in the UI are candidates until their adapters pass verification.

## Core concepts

- **Provider**: an upstream service or compatible gateway, identified by a stable catalog ID.
- **Model**: a provider-owned model identifier. Model IDs are never treated as provider credentials.
- **Capability**: a specific operation such as `assistant.chat`, `assistant.reasoning`, `assistant.coding`, `images.generate`, or `audio.transcribe`.
- **Adapter**: a server-side implementation that converts ZM AI's normalized request/response contract to one provider API.
- **Route**: a per-request decision choosing an eligible provider/model for one capability.
- **Fallback**: a retry on another eligible provider after a classified retryable failure. It is never an automatic way around user choice, consent, safety blocks, privacy rules, or cost approval.

## Required request contract

The app sends a normalized request to ZM AI, never directly to a provider:

- conversation messages with validated roles and bounded content;
- requested capability;
- optional preferred provider/model selected by the user;
- optional response format and bounded generation parameters;
- a request/idempotency ID;
- explicit mode for any external tool or research action.

The server resolves identity, account entitlements, safety controls, provider status, model capability, region, data policy, and cost permission before dispatch. The server rejects unknown provider/model IDs rather than forwarding arbitrary URLs or credentials.

## Adapter contract

Every adapter must implement:

1. `id` and a versioned manifest.
2. `supports(capability, model)` with explicit supported input/output formats.
3. `healthCheck()` that does not incur a billable generation.
4. `generate(request, options)` with bounded timeout and output size.
5. Error normalization into: `authentication`, `quota`, `rate_limit`, `timeout`, `unavailable`, `invalid_request`, `content_blocked`, and `unknown`.
6. Usage metadata where returned by the provider, without storing full private prompts in telemetry.
7. Provider/model attribution in the response.
8. A declared pricing basis, quota behavior, region, retention policy, and training/data-use terms.

Adapters must never log API keys, authorization headers, full uploaded media, or private prompt contents. Secrets remain in server-side secret storage and are never included in Flutter assets, source code, API responses, or Git history.

## Routing order

For each request:

1. Validate input and authenticate the account.
2. Apply hard-deny, emergency-disable, moderation, and capability policy.
3. Resolve feature, provider, connector, and agent entitlements.
4. Resolve user preference. A valid explicit provider choice takes precedence; do not silently replace it.
5. Filter adapters by capability, configured credentials, health, region, data policy, entitlement, and owner enablement.
6. Apply the configured routing policy (preferred, lowest estimated cost, latency, or owner-defined priority) only among eligible providers.
7. Check the cost ceiling and any required user confirmation.
8. Dispatch with a timeout and idempotency key where supported.
9. Normalize the response, record safe usage metadata, and return provider/model attribution.

If no adapter passes every check, return a clear unavailable response and preserve the local conversation. Do not fabricate a response or label a planned adapter as configured.

## Safe fallback rules

Fallback is allowed only when all of these are true:

- the failure is retryable (for example a temporary outage or timeout), not invalid credentials, moderation, policy denial, quota exhaustion requiring a new plan, or user cancellation;
- the alternate adapter supports the exact requested capability and compatible output format;
- the alternate provider is configured, healthy, entitled, region-eligible, and approved by the owner;
- the alternate provider's privacy/retention/data-use terms are no less permissive than the user's accepted settings;
- the alternate route does not increase the user's expected charge or consume paid credits without explicit confirmation;
- the user did not explicitly lock the request to one provider;
- retry count and total elapsed time stay within bounded limits.

If fallback changes provider, model, region, privacy terms, or expected cost in a material way, stop and ask the user. Return an attribution trail that identifies the provider actually used. Never hide a failed first attempt or claim uninterrupted execution.

## Owner controls

The Super Owner Control Room should eventually manage:

- enable/disable provider adapters and individual models;
- provider priority and capability mapping;
- per-provider request, token, concurrency, and daily spend ceilings;
- global and per-user spend ceilings;
- user/provider grants and revocations;
- emergency disable and hard-deny controls;
- health, latency, normalized error rates, and cost/usage summaries;
- audit history for configuration changes.

Owner full access bypasses ZM commercial plan gates only. It does not bypass provider quotas, provider terms, safety restrictions, user consent, regional restrictions, or infrastructure capacity.

## User experience

- Show each provider as `not_configured`, `configured`, `tested`, `degraded`, `disabled`, or `unavailable`.
- Show supported capabilities and supported models, not just a brand logo.
- Distinguish provider connectivity from feature availability. A chat provider being connected does not imply image, audio, video, research, or agent support.
- Let users choose Auto or a specific provider only when multiple eligible adapters are tested.
- Explain when Auto selects a provider and display the actual provider/model after completion.
- Preserve drafts and conversations when a provider fails.
- Do not label a provider "free" unless the exact plan and limits have been verified; public gateways and free tiers can have quotas and terms.

## Observability and privacy

Store request ID, user ID, selected provider/model IDs, capability, status class, timestamps, latency, token/usage counts if provided, and estimated/actual cost where available. Do not store raw prompt text in usage telemetry. Conversation persistence remains a separate user-controlled feature.

## Delivery phases

### P0 — Contract and honest inventory
- Keep the current Cloudflare Workers AI adapter isolated.
- Publish a provider-neutral manifest and normalized error taxonomy.
- Expose provider capability/status metadata without exposing secrets.
- Test that planned providers are never executable.

### P1 — First adapter boundary
- Move dispatch behind an adapter registry while retaining the current Cloudflare implementation.
- Add contract tests for valid response parsing, empty responses, timeout, quota, authentication failure, and malformed provider output.
- Confirm existing chat entitlement, emergency-disable, rate-limit, and audit behavior is unchanged.

### P2 — Second provider in isolated staging
- Select a second provider only after official API, regional access, privacy terms, quotas, pricing, and owner approval are reviewed.
- Add credentials as server-side secrets only.
- Run a budget-capped live smoke test in staging.
- Do not enable it for ordinary users until its exact supported capabilities pass verification.

### P3 — User choice and safe fallback
- Add Auto/provider preference and explicit lock-to-provider behavior.
- Add fallback only for eligible retryable failures and only under the rules above.
- Add integration tests for no fallback on quota, policy, auth, user cancellation, or cost/privacy changes.

### P4 — Capability expansion
- Add image, audio, coding, research, and agent adapters individually.
- Each capability requires its own provider contract, safety checks, cost/privacy controls, tests, and live smoke test.
- Video Studio remains unavailable until its independent media pipeline and provider tests pass.

## Acceptance criteria

- Existing Cloudflare chat behavior and all current backend tests remain green.
- A planned provider cannot receive requests even if its catalog row exists.
- Provider credentials never appear in client code, repository content, logs, or API responses.
- Account entitlements and emergency controls apply to every provider route and fallback attempt.
- No paid or metered request starts before required owner enablement and user cost confirmation.
- A provider outage cannot cause silent privacy, cost, region, or provider-preference changes.
- The response identifies the provider and model actually used.
- Every adapter marked `tested` has an auditable staging smoke-test result for each claimed capability.
- No merge, production deployment, paid activation, or release occurs without explicit owner approval.

## Current truth

The current backend chat adapter uses Cloudflare Workers AI only. The existing limited research path uses Wikipedia and Crossref. The multi-provider registry, provider selection, automatic failover, and additional model vendors are not implemented by this specification. This document is a contract for staged implementation, not proof of live connections.
