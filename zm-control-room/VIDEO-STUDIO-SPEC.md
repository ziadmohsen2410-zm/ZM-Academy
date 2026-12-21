# ZM AI Video Studio — Product and Implementation Specification

Status: approved product scope for the feature branch; design only. No video-generation provider is connected by this document.
Branch: `feat/zm-control-room-flutter`
Release boundary: do not merge, deploy, activate paid services, or publish an app release without explicit owner approval.

## Product goal

Add a first-class **Video Studio** to ZM AI so users can create, edit, and export videos from prompts, images, scripts, and existing footage. Video Studio is a capability workspace alongside the general assistant and Control Room, not a claim that video generation is already available.

The capability registry is authoritative. A provider or feature is shown as available only after its real request path, permissions, cost controls, output handling, and live smoke test have passed.

## User-facing workflows

1. **Text to video** — turn a prompt or script into a short generated clip where a connected provider supports it.
2. **Image to video** — animate a user-selected image, respecting ownership/permission and provider input restrictions.
3. **Storyboard and scene planning** — break a script into scenes, prompts, shot descriptions, narration, and a reviewable sequence before generation.
4. **Video editing** — import supported footage, trim/reorder clips, add transitions, titles, captions, and permitted audio tracks.
5. **Voice and narration** — generate or import narration only through a verified, consent-aware audio capability; clearly identify synthetic voices.
6. **Subtitles and translation** — create editable captions, translate them, and let the user review timing and text before export.
7. **Avatar/presenter video** — optional provider capability, disabled until identity, likeness, voice-consent, and abuse safeguards are implemented and tested.
8. **Export** — render supported aspect ratios and resolutions, with an explicit output format, estimated processing time, file size, and any applicable cost/credit estimate.

## Studio interface

- Project list with draft, queued, generating, review, completed, failed, and canceled states.
- New-project entry points for prompt, image, script/storyboard, and existing video.
- Scene/storyboard editor with editable prompt, duration target, visual direction, narration, and generation status per scene.
- Timeline for supported editing operations; do not display editing controls that the current engine cannot execute.
- Preview player, version history, retry for failed scenes, and export/download actions.
- Arabic RTL first, English support, and vertical, square, and landscape canvases.
- Preserve the original upload. Editing creates a new project version; overwriting or publishing externally requires explicit confirmation.

## Provider and capability architecture

- Add capability IDs such as `video.generate.text`, `video.generate.image`, `video.storyboard.plan`, `video.edit.timeline`, `video.audio.narrate`, `video.caption.generate`, and `video.export.render`.
- Use server-side provider adapters. The mobile app must never contain provider API keys, OAuth secrets, or signing credentials.
- Provider manifests declare supported input/output formats, duration/resolution limits, region, queue behavior, pricing basis, retention, training/data-use terms, and current status.
- Provider routing must check user choice, capability, consent, entitlement, region, provider health, and owner-approved cost ceiling.
- Never silently switch to a paid provider. If the selected provider is unavailable, explain the reason and ask before switching where cost, privacy, or quality changes.
- Support fallback only between providers that meet the same capability, consent, privacy, entitlement, and cost rules. Preserve project and scene context across retries.
- Store job IDs, safe status metadata, provider/model attribution, timestamps, and output references. Do not log full private prompts or media contents in operational telemetry.

## Media pipeline, storage, and privacy

- Validate MIME type, extension, file size, duration, dimensions, codec, and decompression limits before processing.
- Use isolated media processing with bounded CPU, memory, storage, concurrency, and execution time.
- Store source and generated assets in per-user isolated storage with encryption, short-lived signed download URLs, retention controls, and deletion support.
- Scan uploads where supported; reject malformed or unsupported media safely.
- Explain which external provider receives media and its applicable retention/data-use policy before upload or generation.
- Do not use uploaded media to train models unless the user has separately and explicitly consented under a clear policy.
- Provide project deletion and asset deletion; honor account export/deletion rules and documented legal retention exceptions.

## Consent, rights, and abuse safeguards

- Require users to confirm they have rights or permission to use uploaded footage, images, music, scripts, and other assets.
- Do not enable realistic impersonation, face/voice cloning, or presenter likeness workflows until verified consent and identity/abuse controls are implemented.
- Clearly label synthetic voice, avatar, and generated media where appropriate; preserve provider provenance metadata when available.
- Add moderation and policy checks before generation and before public sharing.
- Public publishing, external sharing, or sending a finished video to another service requires a clear confirmation immediately before the action.

## Cost and usage controls

- Video generation may have materially different cost and quota behavior from chat. Show an estimate or state that pricing is unknown before starting a metered job.
- Require owner enablement for any paid provider and an explicit user-facing charge/credit confirmation before execution.
- Record estimated and actual usage, provider job status, refunds/failed-job handling where supported, and cost attribution.
- Do not promise unlimited video generation. Provider quotas, render duration, resolution, concurrency, and infrastructure capacity apply.
- Owner full access bypasses ZM commercial plan gates, but not upstream provider charges, provider terms, safety restrictions, or infrastructure limits.

## Delivery phases

### Phase V0 — Contract and UX
- Define provider-neutral job, scene, asset, and export contracts.
- Build Video Studio navigation and project-state UI with honest unavailable/empty states.
- Add local draft persistence with versioned migration; preserve existing assistant and task history.
- Add mocked provider tests only as test doubles; they must never mark a live provider as tested.

### Phase V1 — Safe media foundation
- Implement authenticated upload, media validation, per-user storage, signed access, deletion, and retention.
- Add project/job records, idempotency, cancellation, bounded retries, and status polling/webhooks.
- Add tenant-isolation, malicious-file, oversized-input, timeout, and interrupted-upload tests.

### Phase V2 — First real generation provider
- Select one provider only after official API, regional availability, terms, privacy, pricing, and owner approval are reviewed.
- Store credentials only in server-side secret storage.
- Run a harmless, budget-capped live smoke test in isolated staging.
- Verify text-to-video or image-to-video end to end, including output download, attribution, errors, quotas, cancellation, and deletion.
- Mark only the tested operation as `tested`; all other operations remain planned/unavailable.

### Phase V3 — Editing, captions, narration, and export
- Add only operations supported by a verified media engine.
- Test output playback, audio/video synchronization, subtitles, aspect ratios, and export integrity.
- Keep original media and provide version history/restore.

### Phase V4 — Multi-provider routing and advanced workflows
- Add a second provider only after the first adapter and routing contract pass.
- Add storyboard-to-scenes, controlled fallback, narration, translation, and optional avatar capabilities one at a time.
- Require explicit consent and cost checks for each new external capability.

## Acceptance criteria

- No feature is labeled available without a live end-to-end test for that exact operation.
- No mock provider is represented as a real connection.
- No provider secret or user media is exposed in the APK, repository, logs, or another user's account.
- User can cancel a job, retry a failed scene, resume a safe interrupted job, and delete project assets.
- Duplicate callbacks or retries cannot create duplicate charges or duplicate external actions where idempotency is supported.
- Provider outage, quota exhaustion, unknown pricing, unsupported formats, moderation blocks, and storage failures have clear user-facing explanations.
- Cost and privacy are disclosed before sending media to an external provider or starting a metered generation.
- All automated tests pass and a staging smoke test proves the declared operation before release.
- No merge, production deployment, paid activation, or release occurs without explicit owner approval.

## Current truth

This file adds the approved product specification only. It does **not** connect a video model, media renderer, avatar provider, voice provider, or paid service. The existing PR #145 CI success validates the current code paths and Android debug build; it does not validate Video Studio because that feature is not implemented yet.

## What the video feature does today (21 Dec 2026)

Proven end to end from the Worker, not just planned:

- One picture plus a written motion becomes a **4 second, 480x832, 16 fps** clip. The space
  refuses 5 seconds outright, and its output size is fixed by the model, so 720p is not
  available on this route.
- The clip costs **~45-55 GPU seconds**. The free account allowance is 300 seconds a day,
  shared by every ZeroGPU space that account touches.
- Limits: **one clip per account per day**, and **three clips for the whole app per day**.
  The two are separate answers in the app, because "your clip is used" and "the app's budget
  is used" mean different things to the person reading it.
- The feature is for subscribers: a free account sees a locked card instead of the motion box.

Things that must stay true or it breaks:

- The Hugging Face token must be a **classic Read** token. A fine-grained token is treated as
  anonymous, and anonymous requests fail once the shared IP allowance is gone.
- The space serves an uploaded frame, and the finished clip, only to the **session** that made
  them. The Worker keeps the cookie from the upload and reuses it for the render, the stream
  and the clip fetch, all in the same request. A cookieless fetch gets `403 File not allowed`.
- A data URL for the frame does not work: the space tries to fetch it over HTTP and gets 404.

Known limits, recorded rather than hidden:

- 480x832 output; no free upscale exists in a Worker (no ffmpeg) and none on the device.
- The four-step Lightning space (`Saravutw/WAN2.2_I2V_LIGHTNING_4-8step_custom`) refuses every
  job, from the Worker and from a plain client, so it is not a faster route.
- Only the owner path has been exercised. A device screenshot from the app itself is still
  outstanding.
