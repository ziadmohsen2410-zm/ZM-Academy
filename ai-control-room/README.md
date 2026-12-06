# ZM AI Control Room

## Purpose
A separate control plane where the owner sends one request and receives one consolidated response from a coordinated coding team.

## Providers
- OpenAI API: orchestration and synthesis (this is an API integration, not a direct connection to the ChatGPT mobile app).
- Anthropic API: Claude model access.
- OpenCode: agent runner; requires a reachable OpenCode server/runtime and its own provider configuration.
- GitHub: repository context, branches, pull requests, checks, and artifacts.

## Safety model
- API keys are server-side secrets only. Never commit keys or expose them to browser code.
- Each agent gets a scoped task and read-only repository context by default.
- Code-writing tasks use isolated branches.
- No automatic merge, production deployment, secret rotation, or destructive operation.
- Owner approval is required before merging or deploying.
- Record task inputs, provider/model, outputs, changed files, test results, and approvals in an audit log.
- Do not send student records, passwords, tokens, payment proofs, or other personal data to model providers.

## Current status
This is an architecture/setup track only. No provider is connected yet. Replit creation was unavailable because the account requires an active subscription. The existing production website and Worker have not been changed.

## Required secrets (configure in the hosting platform's secret store, never in Git)
- OPENAI_API_KEY
- ANTHROPIC_API_KEY
- GITHUB_APP_PRIVATE_KEY or a narrowly scoped GitHub token
- OPENCODE_SERVER_URL and OPENCODE_AUTH_TOKEN (only after a private, authenticated OpenCode server is available)

## Cost and availability
Using model APIs can incur usage charges separate from ChatGPT/Claude subscriptions. OpenCode is an agent runner, not a free model by itself; it still needs a model provider or locally hosted model. The control room must display provider connection and budget status clearly and must not claim a provider is connected until a live health check succeeds.

## Rollout
1. Build the isolated control-room UI and backend adapter layer.
2. Add provider health checks and encrypted server-side secret configuration.
3. Add one-agent test tasks with usage limits.
4. Add multi-agent review and consolidated reporting.
5. Add GitHub branch/PR automation with explicit owner approval.
6. Only after successful tests, consider a separate preview deployment.
