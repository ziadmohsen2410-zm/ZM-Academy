# ZM AI isolated staging Worker

This deployment is intentionally separate from the ZM Academy Worker and database.

## What this creates

- Worker name: `zm-ai-control-room-staging`
- Dedicated D1 database: `zm-ai-control-room-staging`
- Workers AI binding named `AI`, present but not usable until an approved model is selected.
- No production traffic routing and no app release.

## Important: do not use the Academy PR preview

The repository's Cloudflare Git integration may display a preview for the existing `zm-academy-api` Worker when this pull request changes. That preview is **not** the isolated ZM AI staging Worker and must not be used for ZM AI testing. The Academy production D1 binding remains unchanged; its preview D1 binding has been removed from the feature-branch Wrangler config to prevent future PR previews from attaching to the Academy production database. Do not treat an older preview URL as safe or as a ZM AI endpoint. Use only the separately deployed `zm-ai-control-room-staging` Worker described below.

## Required GitHub repository configuration

Add these Actions secrets in **GitHub → repository Settings → Secrets and variables → Actions**:

- `CLOUDFLARE_API_TOKEN`: token scoped to Workers Scripts edit and D1 edit for the intended Cloudflare account.
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID.

The workflow creates or reuses the dedicated D1 database by its staging-only name. It does not reuse the Academy database. Never paste either secret into chat, source control, or an issue.

## Deploy the isolated staging backend

After adding both secrets, trigger the guarded deployment from this feature branch by making a commit whose message contains `[deploy-staging]`. Ordinary commits do not deploy. Alternatively, use the workflow's manual dispatch after the workflow file is available on the repository's default branch.

The deploy creates/reuses the dedicated D1 database, applies versioned migrations, and deploys this Worker. It does not configure a model, create an owner, or deploy the mobile app.

After deployment:

1. Open Cloudflare Dashboard → Workers & Pages → `zm-ai-control-room-staging` → Settings → Variables and Secrets.
2. Add the secret `ZM_AI_OWNER_BOOTSTRAP_SECRET` with a randomly generated value of at least 32 characters. Keep it private; do not put it in Flutter or source control.
3. Copy the exact `workers.dev` origin shown for this Worker.
4. In GitHub → repository Settings → Secrets and variables → Actions → Variables, create `ZM_AI_API_BASE_URL` with that HTTPS origin only (no `/api/v1` suffix).

## Build and configure the staging APK

Trigger the guarded APK workflow from this feature branch with a commit message containing `[build-staging-apk]`. Ordinary commits do not build a staging APK. The workflow reads `ZM_AI_API_BASE_URL` and embeds it in the app. Confirm the resulting Actions run and download its artifact; a debug APK is for testing, not a store release.

## First-owner bootstrap in the app

Once the staging APK is installed and the Worker is deployed:

1. Open the app and go to **Account / الحساب**.
2. In **تهيئة أول مالك للنظام**, enter the owner's display name, email, and a strong password (at least 12 characters).
3. Enter the `ZM_AI_OWNER_BOOTSTRAP_SECRET` value configured in the Worker.
4. Submit once. The app sends the secret only in the bootstrap request header; it does not save the secret. The API permits only the first owner bootstrap.
5. Confirm that the account screen reloads as owner and shows owner access. Then rotate or remove the bootstrap secret in Cloudflare. Do not share it with other users.

Owner access is an application entitlement, not a way around security, emergency disable, provider quotas/costs, infrastructure capacity, privacy, or external confirmation requirements.

## Activate AI later

AI remains disabled because `ZM_AI_MODEL` is empty. Before enabling it, review current Cloudflare Workers AI pricing and model availability, select an approved model, and set the Worker variable `ZM_AI_MODEL` in Cloudflare. Provider requests may incur charges and quotas apply. No paid fallback is configured. Do not enable paid inference until the model and expected costs are explicitly approved.

## Verify

- `GET https://zm-ai-control-room-staging.<account-subdomain>.workers.dev/api/v1/health`
- Log in and check the provider catalog; it should report not configured until a model is explicitly selected.
- Never regard a successful deploy or health response as proof that model inference works.
