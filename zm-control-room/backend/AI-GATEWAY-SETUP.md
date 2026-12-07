# ZM AI server-side chat gateway setup

## Current implementation status

The app's first adapter calls Cloudflare Workers AI through a server-side Worker binding. This is a backend integration scaffold, not a live connection until the binding and model are configured in the target Cloudflare environment and an end-to-end request is verified.

## Selected staging model

The isolated staging Wrangler config now selects `@cf/zai-org/glm-4.7-flash` for the first chat pilot. Cloudflare's published Workers AI guidance lists this model among those available on the Workers Free plan. Free-plan usage is limited to 10,000 Neurons per day; requests beyond that limit fail on the Free plan. A Workers Paid account can incur charges above the included allocation, so do not use this staging provider for real prompts until the account billing plan and usage limits have been checked. No model request is made by deployment or CI.

References: https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/ and https://developers.cloudflare.com/workers-ai/platform/pricing/.

## Required Worker configuration

Add a Workers AI binding to the Worker's Wrangler configuration:

```toml
[ai]
binding = "AI"
```

Set the non-secret Worker variable `ZM_AI_MODEL` to an enabled model identifier from the current Cloudflare Workers AI model catalog. The code expects the `@cf/...` model ID format. Do not copy a guessed or retired model ID into production.

The binding is available as `env.AI`. No provider API key is placed in Flutter, the repository, or client requests. Cloudflare's official documentation explains the binding and `env.AI.run()`: https://developers.cloudflare.com/workers-ai/configuration/bindings/

## Cost and availability warning

Do not describe this provider as unlimited or guaranteed free. Cloudflare documents that Workers AI calls access the account and incur usage charges, including local development. Review the current account pricing, quota, and billing settings before enabling it: https://developers.cloudflare.com/workers/wrangler/configuration/#workers-ai

No live provider call is made by CI. Integration tests use a mock binding and never incur provider usage.

## Database migration

For an existing D1 database, apply `migrations/0002_ai_gateway.sql` in the intended non-production environment first. Updating `schema.sql` alone does not migrate an already-created database.

## API

- `GET /api/v1/catalog/providers`: reports whether the binding and model are configured; never returns credentials.
- `POST /api/v1/ai/responses`: accepts 1–20 user/assistant messages, up to 12,000 total characters.
- Generation is capped at 1,024 tokens.
- A service-protection limit of 10 requests per account per minute applies.
- Hard-deny and emergency-disable controls override owner access.
- Prompt and response bodies are not stored in `ai_requests`; only usage metadata and character counts are retained.

## Not included yet

Streaming responses, provider fallback, multiple providers, model picker, per-plan metering, user-facing quota display, and live provider verification remain separate backlog work. Paid fallback is not configured.
