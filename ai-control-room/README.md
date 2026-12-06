# ZM AI Control Room — zero-cost-first plan

## Budget rule
No paid APIs, subscriptions, paid hosting, paid databases, or billing-enabled fallbacks. Any provider that may charge is disabled unless the owner explicitly changes this rule.

## What is already connected
- This ChatGPT session has an authorized GitHub connector for the ZM Academy repository, so it can read and make repository changes through that connector. The connector credential is managed by the platform and is not exposed as a token file in the repository.
- GitHub Actions can issue a temporary repository-scoped `GITHUB_TOKEN` automatically to each workflow run. Use the minimum `permissions` required; do not create or commit a token file.

## What a GitHub token does — and does not do
- A GitHub token grants only the GitHub permissions assigned to it, such as reading repository files or opening pull requests.
- It does not grant free access to ChatGPT, Claude, Codex, or their model APIs.
- Do not place personal access tokens, OAuth tokens, private keys, or passwords in source files, issues, pull requests, logs, or chat messages.
- Prefer the built-in `GITHUB_TOKEN` inside GitHub Actions. If an external runner truly needs a separate token, create a fine-grained token with access to only this repository and only the required permissions, then store it as a GitHub Actions secret. Never commit it.

## Free-only agent options
- OpenCode is open-source agent software, but it still needs a model endpoint.
- A local model runtime (for example, Ollama) can avoid per-token API fees when run on a compatible computer. It requires suitable hardware and an available machine; an Android phone alone may not be enough for a dependable multi-agent coding setup.
- Free hosted model tiers may have limits, change, or disappear. Do not silently fall back to paid models.

## Honest connection status
- ChatGPT-to-GitHub: available in this session through the authorized GitHub connector.
- GitHub Actions token: available automatically inside workflow runs, limited by workflow permissions.
- Claude/Codex/OpenCode agents: not connected to this session or to each other yet.
- Model inference: not configured; no free hosted model is assumed.

## Safety and approvals
- Keep secrets server-side or in GitHub Actions secrets; never in browser code or repository files.
- Do not send student records, passwords, session tokens, payment proofs, or other personal data to model providers.
- Use isolated branches and draft PRs. Require owner approval before merge, deployment, destructive changes, or external actions.
- Show real health and quota status. Never claim an agent is online without a successful check.

## Current implementation status
This PR currently documents the architecture only. No multi-agent control-room app or model provider is connected. Replit app creation was unavailable because the account requires an active subscription. The live ZM Academy website, Worker, and database have not been changed.

## Rollout
1. Build a standalone control-room UI and GitHub task/PR view.
2. Add a safe GitHub Actions workflow using the automatic `GITHUB_TOKEN` with minimal permissions.
3. Add OpenCode connection support for an owner-operated local server and local model endpoint.
4. Test without paid APIs, then expose a preview only after the app builds and checks pass.