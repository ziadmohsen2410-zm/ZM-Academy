# ZM AI isolated staging Worker

This deployment is intentionally separate from the ZM Academy Worker and database.

## What this creates

- Worker name: `zm-ai-control-room-staging`
- Dedicated D1 database: `zm-ai-control-room-staging`
- Workers AI binding named `AI`, present but not usable until an approved model is selected.
- No production traffic routing and no app release.

## Required GitHub repository configuration

Add these Actions secrets:
- `CLOUDFLARE_API_TOKEN`: token scoped to Workers Scripts edit and D1 edit for the intended Cloudflare account.
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID.
The workflow creates or reuses the dedicated D1 database by its staging-only name. It does not reuse the academy database.

After deployment, set `ZM_AI_OWNER_BOOTSTRAP_SECRET` directly in the Cloudflare Worker secrets panel to a random secret of at least 32 characters. Do not store it in source control or pass it to the mobile app.

The account ID is supplied as a GitHub Actions secret and passed to Wrangler. Never reuse the Academy Worker or its D1 database.

## Deploy

Add the two Cloudflare Actions secrets above, then trigger the guarded deployment from this feature branch by making a commit whose message contains `[deploy-staging]`. Ordinary commits do not deploy. Alternatively, use the workflow's manual dispatch after the workflow file is available on the repository's default branch. The deploy creates/reuses the dedicated D1 database, applies versioned migrations, and deploys this Worker. It does not configure a model, call Workers AI, create an owner, or deploy the mobile app. After deployment, copy the exact `workers.dev` origin from the Cloudflare dashboard and add a GitHub Actions repository variable named `ZM_AI_API_BASE_URL` with that HTTPS origin only (no `/api/v1` suffix). Then request a staging APK with a commit message containing `[build-staging-apk]`; ordinary commits do not build a staging APK.

## Activate AI later

AI remains disabled because `ZM_AI_MODEL` is empty. Before enabling it, review current Cloudflare Workers AI pricing and model availability, select an approved model, and set the Worker variable `ZM_AI_MODEL` in Cloudflare. Provider requests may incur charges and quotas apply. No paid fallback is configured.

## First-owner bootstrap

After deployment, create the first owner through the one-time bootstrap endpoint using `X-ZM-Bootstrap-Secret`. Do this from a secure administrative environment; never put the secret in Flutter, source control, or a public issue. The bootstrap secret is not a user password. Configure the owner email, display name, and password through the protected bootstrap request, then rotate/remove the bootstrap secret after successful creation if the service's bootstrap policy permits.

## Verify

- `GET https://zm-ai-control-room-staging.<account-subdomain>.workers.dev/api/v1/health`
- Check provider catalog after login; it should report not configured until a model is explicitly selected.
- Never regard a successful deploy or health response as proof that model inference works.
