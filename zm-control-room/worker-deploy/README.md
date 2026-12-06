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
- `ZM_AI_D1_DATABASE_ID`: ID of the dedicated D1 database created for this staging service.
- `ZM_AI_OWNER_BOOTSTRAP_SECRET`: random secret of at least 32 characters. It is uploaded to the Worker as a secret and is never committed.

The account ID is conventionally supplied as a secret by this workflow and passed to Wrangler. The D1 database must be created in Cloudflare first and its ID stored in the dedicated secret. Do not reuse the academy D1 ID.

## Deploy

Run the repository workflow **ZM AI isolated staging deploy** manually only after the four secrets above are configured. It applies the versioned D1 migrations and deploys this Worker. The workflow does not configure a model, call Workers AI, create an owner, or deploy the mobile app.

## Activate AI later

AI remains disabled because `ZM_AI_MODEL` is empty. Before enabling it, review current Cloudflare Workers AI pricing and model availability, select an approved model, and set the Worker variable `ZM_AI_MODEL` in Cloudflare. Provider requests may incur charges and quotas apply. No paid fallback is configured.

## First-owner bootstrap

After deployment, create the first owner through the one-time bootstrap endpoint using `X-ZM-Bootstrap-Secret`. Do this from a secure administrative environment; never put the secret in Flutter, source control, or a public issue. The bootstrap secret is not a user password. Configure the owner email, display name, and password through the protected bootstrap request, then rotate/remove the bootstrap secret after successful creation if the service's bootstrap policy permits.

## Verify

- `GET https://zm-ai-control-room-staging.<account-subdomain>.workers.dev/api/v1/health`
- Check provider catalog after login; it should report not configured until a model is explicitly selected.
- Never regard a successful deploy or health response as proof that model inference works.
