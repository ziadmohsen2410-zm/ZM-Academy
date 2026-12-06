# ZM Control Room — Agent orchestration and FreeLLMAPI assessment

Status: design decision only. No provider is connected by this document.

## Non-blocking workflow

Every task has a durable record with:
- task ID, request, scope, acceptance criteria, and risk level;
- one implementation owner and one independent reviewer;
- lifecycle: draft -> planned -> assigned -> running -> review -> testing -> done, with blocked/failed states;
- provider/model actually used, timestamps, output references, and test evidence;
- retry/fallback history and a clear reason when work is blocked.

A provider outage must not stop task intake, planning, local documentation, GitHub issue/PR tracking, or tests that do not require that provider. A failed agent must never be marked complete. Manual handoff remains available when an agent is disconnected.

## Responsibility boundaries

- Coordinator: clarify scope, split tasks, assign owners, track dependencies, consolidate reports.
- Implementer (Codex or another configured coding agent): make isolated branch changes and report changed files/tests.
- Reviewer (a different agent): inspect the diff independently; do not simply repeat the implementer's summary.
- Test runner (GitHub Actions): run deterministic lint, unit/widget, and build checks; report exact run URL and result.
- Human owner: approve secrets, provider accounts, production changes, merges, and deployment.

Roles are capabilities, not claims that ChatGPT, Codex, Claude, or OpenCode are currently connected.

## FreeLLMAPI assessment (candidate, not approved for production)

Repository reviewed: https://github.com/bahattab/free-llm-api

Potential benefits:
- Self-hosted local router with an OpenAI-compatible API and an Anthropic Messages-compatible surface.
- Supports several coding-agent clients, model routing, rate-limit tracking, and fallback after provider errors.
- MIT-licensed router source according to its repository README.

Important constraints:
- It is a router, not a source of unlimited free inference. The operator must add provider credentials and comply with each upstream provider's terms and quotas.
- The README describes the project as single-user/local-first and for personal experimentation, not production; it explicitly warns against treating free tiers as a stable production inference service.
- The free model catalog is a monthly snapshot; live catalog updates are a paid feature. Free model availability and quotas can change.
- It requires a machine/server to run (the documented quick start uses Docker; the project also documents Node-based development). This is not automatically a phone-hosted service.
- Its own encrypted local key store does not remove the need to protect the host, network exposure, backups, and admin access.

Decision:
1. Keep FreeLLMAPI as an optional development-lab candidate only.
2. Do not connect it to the production ZM Academy Worker, student data, or production accounts.
3. Do not deploy it publicly, expose its dashboard, or put provider/unified keys in the Flutter APK, Git, logs, or chat.
4. Before any trial, inspect the exact pinned release, license, security policy, dependencies, authentication, network binding, and provider terms; run it in an isolated test environment with dummy prompts.
5. Accept it only after a reproducible smoke test verifies model listing, one harmless request, provider attribution, quota reporting, 429/5xx fallback, and secret redaction.
6. If the gateway or every configured provider is unavailable, continue with manual task handoff and GitHub Actions checks. Never silently switch to a paid provider.

## Integration gates

No implementation should claim "multi-agent automation" until all of the following exist and pass:
- a secured backend/gateway reachable by the app without embedded secrets;
- explicit provider configuration and a visible connected/disconnected state;
- task dispatch with bounded retries, timeouts, and cancellation;
- persisted task state and auditable agent outputs;
- independent review by a different configured model/agent;
- deterministic CI evidence attached to the task;
- a no-provider/manual path that still allows task tracking and non-AI checks.

## Current truth

The standalone Flutter app currently copies task text and keeps session-only history. It does not dispatch tasks to agents, call FreeLLMAPI, or connect Codex/Claude/OpenCode. PR #145 remains draft and unmerged. This assessment does not authorize production changes or deployment.
