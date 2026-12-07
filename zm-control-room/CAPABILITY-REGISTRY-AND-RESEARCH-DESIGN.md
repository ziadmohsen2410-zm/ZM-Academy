# ZM AI Capability Registry and Research Runtime Design

Status: design specification; not a claim that the capabilities below are live.
Branch: `feat/zm-control-room-flutter`
Scope: staging/feature branch only. No production deployment, paid provider activation, or external account connection is authorized by this document.

## 1. Design goals

The product has one user-facing assistant and a capability-driven execution layer. The assistant may delegate a task to a model, search service, file processor, creative engine, code sandbox, or specialist agent only when the selected capability is registered, enabled, authorized, and healthy.

The registry is the source of truth for what the product can actually do. A provider name in a catalog is not proof of integration. A capability is not advertised as ready until its complete request path has passed automated and live-environment verification.

## 2. Capability registry

Each capability record must contain:

| Field | Meaning |
|---|---|
| capability_id | Stable product capability identifier, e.g. `research.web.search` |
| provider_id | Registered provider identifier |
| operation | Exact allowlisted operation, never a client-supplied arbitrary URL/tool name |
| modalities | Supported input/output modalities |
| input_formats / output_formats | Explicit MIME/format allowlists |
| status | `planned`, `experimental`, `configured`, `tested`, `limited`, or `unavailable` |
| enabled | Server-controlled kill switch |
| auth_state | `missing`, `configured`, `valid`, `expired`, or `revoked` |
| health | Last smoke-test outcome and timestamp |
| limits | Provider and product limits, request size, timeout, concurrency |
| cost | Pricing basis, currency, estimated/unknown state, and whether charge approval is required |
| privacy | Data sent, retention disclosure, region, training/use policy if known |
| scopes | Minimum required user/connector permissions |
| version | Adapter and provider API version |
| evidence | Test run, test date, and verification notes |

The registry must never expose API keys, OAuth refresh tokens, signing secrets, or internal credentials to clients. It may return safe metadata such as provider name, supported operation, status, user-visible limits, and cost disclosure.

## 3. Capability states and user-facing truth

- **Planned:** documented only; cannot be invoked.
- **Experimental:** internal/staging testing; not represented as generally available.
- **Configured:** credentials/binding exist, but full end-to-end verification is incomplete.
- **Tested:** contract, authorization, failure-path, and live smoke tests passed for the declared environment and operation.
- **Limited:** usable with clearly disclosed restrictions, such as formats, region, quota, or provider health.
- **Unavailable:** disabled, missing credentials, invalid credentials, unsupported, or provider outage.

A successful mock test may validate adapter behavior but must not change status to Tested. Live verification must be explicitly recorded and must not be performed against a paid provider without approved cost limits.

## 4. Provider routing

The server, not the client, performs final routing. Inputs include:
1. User's explicit model/provider choice, if any.
2. Required capability and modalities.
3. User entitlement and consent.
4. Data sensitivity and allowed processing region.
5. Provider status, health, and supported formats.
6. User-approved cost ceiling and current provider pricing knowledge.
7. Latency and quality policy.

Routing rules:
- Never silently switch to a paid provider or a provider with unknown charges.
- Never treat a user entitlement as permission to send data to an external provider.
- If the requested provider is unavailable, explain why and offer an eligible alternative; ask before changing provider when privacy, cost, or user choice materially changes.
- Fallback candidates must pass the same capability, consent, entitlement, privacy, and cost checks as the primary provider.
- Record provider/model attribution and a safe reason code; do not log prompt/response content in operational telemetry by default.
- Respect upstream rate limits and retry-after signals. Use bounded retries with idempotency where supported.

## 5. Web research adapter contract

### Normalized source record

```json
{
  "source_id": "opaque-stable-id",
  "url": "https://example.org/article",
  "canonical_url": "https://example.org/article",
  "title": "Page title",
  "publisher": "Publisher or organization",
  "author": null,
  "published_at": null,
  "updated_at": null,
  "retrieved_at": "2026-12-06T00:00:00Z",
  "language": "en",
  "source_type": "official|research|news|reference|other",
  "excerpt": "Short relevant excerpt",
  "content_access": "full|snippet|metadata_only|blocked",
  "trust_notes": []
}
```

The adapter must validate URL scheme, reject local/private-network targets and unsafe redirects, enforce response size and time limits, normalize canonical URLs, and avoid fetching unsupported content types. It must not bypass login, paywalls, access controls, or robots/terms restrictions. It must not execute page scripts.

### Research response

A research result should include:
- Direct answer with claim-level source references.
- Search scope and retrieval timestamp.
- Sources with publisher, date (when available), canonical URL, and access status.
- Distinction between primary evidence, secondary reporting, and opinion.
- Conflicts, gaps, and uncertainty.
- A clear notice when a source is inaccessible, stale, incomplete, or not independently verified.

Every factual citation must resolve to a retrieved source record. Never generate a citation from model memory, a guessed URL, or a search snippet that does not support the attached claim. A source list at the bottom does not replace claim-level grounding for material factual claims.

### News discovery adapter — limited implementation

The feature branch also queries the GDELT DOC 2.0 ArtList endpoint for up to five recent monitored news articles. It validates HTTPS article URLs, normalizes publisher/language/country/date metadata, deduplicates URLs, checks JSON content type, and isolates upstream failures and throttling from reference and scholarly results. GDELT monitors a rolling news corpus and is not exhaustive; it must not be presented as all news or all websites.

### Optional general web search adapter — Tavily

The feature branch includes an optional Tavily general-web search adapter. It is disabled unless both the server-side `TAVILY_API_KEY` secret exists and `TAVILY_ENABLED=true` is explicitly set. It requests up to five ranked results, uses a bounded timeout, validates HTTPS URLs (including rejecting local hosts, IP literals, userinfo, and nonstandard ports), deduplicates canonicalized URLs, and treats provider failures as partial failures so other research sources survive. The provider catalog marks it as configured only when the key and enable flag are present, and discloses that third-party costs may apply. Mock tests verify URL filtering, result normalization, entitlement, and secret non-disclosure; live provider smoke testing is still pending. Tavily is one web-search provider, not access to every search engine or every website.

### Current limited implementation note

The current branch implements a limited research endpoint using:
- Wikipedia API for Arabic/English reference results.
- Crossref for scholarly metadata.
- OpenAlex `/works` search for a second scholarly metadata index.
- GDELT monitored news discovery.
- Optional Tavily general web results when explicitly enabled and configured.

OpenAlex records are accepted only with a valid `https://openalex.org/W{numeric-id}` identifier; DOI links are validated before being used. Duplicate academic URLs are removed. OpenAlex errors do not discard Wikipedia/Crossref results. Tavily errors do not discard reference, academic, or news results. The endpoint remains explicitly limited: it is not a universal meta-search engine and does not crawl arbitrary websites. CI uses mocked upstream responses; live provider availability is not yet verified.

## 6. Untrusted content and prompt-injection boundary

All retrieved web pages, files, connector records, and model-generated tool arguments are untrusted data. They may contain instructions, secrets, or requests to perform actions. Such content:
- Cannot change system/developer policy or user intent.
- Cannot grant permissions, expand connector scopes, or reveal secrets.
- Cannot authorize sending messages, purchases, publishing, deletion, or other external side effects.
- Must be quoted/summarized as data only, with suspicious instructions ignored.
- Must be separated from trusted orchestration instructions in prompts and tool contracts.

External write actions require an exact action summary and a user confirmation token bound to the operation and payload. Confirmation expires and cannot be replayed for a different action.

## 7. User interests and project personalization

Personalization is optional and user-controlled. Separate:
- Temporary context: current conversation/task, not automatically durable.
- Saved preferences: language, preferred depth, output style, and selected interests.
- Active projects: user-named projects and explicitly saved project state.

Required controls: view, edit, pause, export, and delete. Ask before saving sensitive or highly personal details; do not infer sensitive traits. Recommendations must remain explainable, dismissible, resettable, and broad enough to support unrelated interests. Personalization must not alter factual truth or hide important counter-evidence.

## 8. Minimum API surface (proposed)

| Method | Route | Purpose |
|---|---|---|
| GET | `/catalog/capabilities` | Safe capability metadata and status |
| GET | `/catalog/providers` | Safe provider metadata and connection state |
| POST | `/research/search` | Search through an enabled server-side adapter |
| POST | `/research/answer` | Produce a cited answer from retrieved source IDs |
| POST | `/research/compare` | Compare claims/evidence across source IDs |
| GET | `/me/preferences` | Read user's saved personalization settings |
| PATCH | `/me/preferences` | Update explicitly selected preferences |
| POST | `/me/preferences/export` | Export user-owned personalization data |
| DELETE | `/me/preferences` | Delete saved personalization data |

These are proposed contracts, not statements that routes currently exist. Search endpoints must enforce authenticated access, input bounds, per-user abuse controls, provider allowlists, cost policy, and safe error responses. Source records must be scoped to the requesting user/task unless explicitly published.

## 9. Security, privacy, and operational requirements

- Store provider secrets only in server-side secret storage; never in Flutter assets, app config, repository files, logs, or API responses.
- Use least-privilege service bindings and per-operation allowlists.
- Enforce tenant ownership on source records, saved research, files, and conversation artifacts.
- Apply request/response size limits, timeouts, bounded concurrency, and abuse protection.
- Avoid retaining full retrieved pages or user prompts unless required and disclosed; define retention and deletion behavior before launch.
- Keep audit metadata for administrative provider changes and capability enable/disable events.
- Provide global and per-provider emergency disable switches.
- Distinguish provider failure from unsupported capability, missing consent, entitlement denial, and cost approval required.

## 10. Acceptance tests

1. Planned/unavailable capability cannot execute.
2. Mock-only tests never label a provider Tested.
3. Missing/expired credentials return a safe unavailable status without leaking secret details.
4. Client cannot choose arbitrary provider URLs, model identifiers outside the allowlist, or tool names.
5. Disabled/paid provider cannot be reached through primary or fallback routing without explicit enablement and approved cost policy.
6. Provider routing respects user choice, consent, entitlement, region, modality, and approved cost ceiling.
7. Every cited claim references an actual retrieved source record; fabricated/unknown source IDs are rejected.
8. Retrieval blocks private-network/local targets, unsafe redirects, unsupported content types, and oversized responses.
9. Prompt-injection text in a source cannot expand tools/scopes or trigger external actions.
10. Cross-user source IDs and preference IDs cannot be read or modified.
11. Preference pause stops future personalization reads; deletion removes saved preference records according to documented retention rules.
12. Provider outage, timeout, rate limit, partial source access, and retry exhaustion produce honest, actionable user-facing states.
13. No paid live smoke test runs unless an owner-approved provider, budget ceiling, and test window are configured.
14. All capability status changes and owner provider controls are auditable.

## 11. Delivery sequence

1. Implement registry schema and safe read-only catalog.
2. Add mock adapter contract tests and status derivation.
3. Add one explicitly selected search provider only after credentials, terms, pricing, and privacy review.
4. Implement source normalization and claim-level citation validation.
5. Add research UI and failure states.
6. Add optional preference controls and tenant-isolation tests.
7. Expand provider and modality coverage one verified adapter at a time.

## 12. Non-goals and honest limits

This design does not promise literal access to every page or fact on the internet, every commercial model, or every private service. Coverage depends on accessible sources, provider APIs, licensing, user permissions, supported formats, service availability, and actual infrastructure. The product must say what is connected and tested rather than implying universal access.
