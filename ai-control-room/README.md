# ZM AI Control Room — zero-cost-first plan

## Non-negotiable budget
The owner requires the entire setup to remain free: no paid API usage, subscriptions, paid hosting, or surprise charges. Do not add a paid provider or billing-enabled integration.

## What can be free
- GitHub repository, branches, pull requests, and public CI within the account's available free quotas.
- OpenCode as open-source agent software.
- A locally hosted model runtime such as Ollama, if the owner has a compatible computer and can keep it online.
- A static control-room interface hosted on a free static-hosting tier, subject to that provider's free-tier limits.

## Important limitations (must be shown in the UI)
- ChatGPT, Claude, and Codex subscriptions do not automatically provide free API access to a third-party orchestrator.
- OpenCode is an agent runner, not a model. It needs a model endpoint. A local model can avoid per-token API charges, but needs suitable hardware and may be slower or less capable.
- There is no guarantee that hosted free model tiers will remain available or support reliable coding-agent workflows. Never silently switch to a paid model.
- ChatGPT itself cannot be connected as a free API agent merely because the owner uses the ChatGPT app.
- If the owner only has an Android phone and no always-on computer, a fully automated multi-agent local setup may not be practical. Do not claim otherwise.

## Free-only architecture
1. Use GitHub as the shared source of truth; work on isolated branches and draft PRs.
2. Use OpenCode as the agent runner only when a local/free model endpoint is configured.
3. Make the control-room UI display connection states honestly: not configured, local model online, offline, or free quota unavailable.
4. Keep all credentials out of the browser and repository. Prefer local environment variables; never ask the owner to paste secrets into chat.
5. Require owner approval for every merge, deployment, destructive change, or external action.
6. Provide a manual fallback: owner can use this ChatGPT conversation as the single front door, while GitHub holds the work. Do not claim background communication between AI products unless an actual integration is configured.

## Prohibited without explicit budget change
- OpenAI API, Anthropic API, or any other metered API.
- Paid Replit, paid hosting, paid databases, paid model gateways, or subscription-only automation.
- Any fallback that can incur charges.

## Current status
This PR currently documents the architecture only. No provider or agent is connected, and no working control-room app has been delivered. Replit app creation was blocked because the account requires an active subscription. The live ZM Academy website, Worker, and database have not been changed.

## Next implementation steps
1. Build a small standalone control-room interface with truthful provider status and a GitHub task/PR view.
2. Add OpenCode connection support for an owner-operated local server and local model endpoint.
3. Add free-quota checks where a provider exposes them; otherwise show that quota/cost cannot be verified and disable the provider.
4. Test the flow without paid APIs, then expose a preview only after the app actually builds and passes checks.
