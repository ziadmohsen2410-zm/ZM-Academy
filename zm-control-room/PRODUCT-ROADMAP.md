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
