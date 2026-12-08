# ZM AI branch state (feat/zm-ai-attachments), parked 2026-12-08

Committed and pushed (tip c989dcd, not merged, no PR):
- Auth rework: unconfirmed address gets a session, Arabic error messages, forgot-password, resend confirmation. Proven on staging.
- Owner-only tools hidden from the account screen.
- Image prompt rewrite on the server before drawing. Proven once (before/after stored in ai_requests.image_prompt_rewrite).
- Attach button relabelled, PDF/Word/Excel only. Widget test passes.
- Gemini and Groq adapters, catalog rows (migration 0014), keys set on deploy from repo secrets.
- Provider chain: google-ai-studio, cloudflare-workers-ai, groq. Gemini answers first.
- Failed provider attempts now store status and first words of the reply in ai_requests.error_detail.

Unproven:
- Gemini and Groq answered a real Arabic question once (run 48016144143), then both returned "rejected" within 300 ms in run 48017422817. Cause not read.
- Image generation was down in that run: Cloudflare daily free allowance (10,000 neurons) was used up by probing.
- No APK built for the Gemini default. Last installable build: run 48015361573, artifact 16148395468.

Next step: read error_detail for the failed Gemini/Groq attempts (the probe log does not print it), fix the cause, run one probe after the Cloudflare allowance resets, then build the APK.
Not started: vision, fine-tuning, Kimi/Groq/Gemini price and limit research.
