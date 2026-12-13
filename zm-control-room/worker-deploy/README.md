# ZM AI isolated staging Worker

This deployment is intentionally separate from the ZM Academy Worker and database.

## What this creates

- Worker name: `zm-ai-control-room` (the dedicated Worker created for ZM AI).
- Dedicated D1 database: `zm-ai-control-room-staging`.
- Workers AI binding named `AI`, present but not usable until an approved model is selected.
- No production traffic routing and no app release.

## Important: do not use the Academy PR preview

The repository's Cloudflare Git integration may display a preview for the existing `zm-academy-api` Worker when this pull request changes. That preview is **not** the isolated ZM AI Worker and must not be used for ZM AI testing. The Academy production D1 binding remains unchanged; its preview D1 binding has been removed from the feature-branch Wrangler config to prevent future PR previews from attaching to the Academy production database. Use only the separately deployed `zm-ai-control-room` Worker.

## Required GitHub repository configuration

Add these Actions secrets in **GitHub → repository Settings → Secrets and variables → Actions**:

- `CLOUDFLARE_API_TOKEN`: token scoped to Workers Scripts edit and D1 edit for the intended Cloudflare account.
- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID.
- `ZM_AI_OWNER_BOOTSTRAP_SECRET`: a high-entropy bootstrap secret (at least 32 characters). The workflow validates it and stores it as a secret on the isolated ZM AI Worker.\n\nAdd this Actions **variable** (not a secret) under Settings → Secrets and variables → Actions → Variables:\n- `ZM_AI_FIREBASE_PROJECT_ID`: the Firebase project's Project ID from Firebase Console → Project settings → General. The deploy workflow stores it on the isolated Worker for ID-token audience/issuer verification.

The workflow creates/reuses the dedicated D1 database by its staging-only name. It does not reuse the Academy database. Never paste any secret into chat, source control, or an issue.

## Deploy the isolated staging backend

Use the workflow's manual dispatch from this feature branch, or make a commit whose message contains `[deploy-staging]`. Ordinary commits do not deploy. The deployment trigger is restricted to this isolated staging workflow and this feature branch. The deploy creates/reuses the dedicated D1 database, applies versioned migrations, and deploys the backend to `zm-ai-control-room`. It does not configure a model, create an owner, or deploy the mobile app.

The deploy workflow writes `ZM_AI_OWNER_BOOTSTRAP_SECRET` from the GitHub Actions repository secret and `ZM_AI_FIREBASE_PROJECT_ID` from the repository variable to the isolated Worker. Do not add credentials to source control or paste them into chat.

After deployment, copy the exact `workers.dev` origin shown for this Worker. In GitHub → repository Settings → Secrets and variables → Actions → Variables, create `ZM_AI_API_BASE_URL` with that HTTPS origin only (no `/api/v1` suffix).

## Build and configure the staging APK

Trigger the guarded APK workflow from this feature branch with a commit message containing `[build-staging-apk]`. Ordinary commits do not build a staging APK. The workflow reads `ZM_AI_API_BASE_URL` and embeds it in the app. Confirm the resulting Actions run and download its artifact; a debug APK is for testing, not a store release.

## Optional general web search (Tavily)

The research endpoint has an optional Tavily general-web adapter. It is **off by default** and is not required for Wikipedia, scholarly metadata, or GDELT news results.

To enable it on the isolated staging Worker only:
1. In Cloudflare → Workers & Pages → `zm-ai-control-room` → Settings → Variables and Secrets, add `TAVILY_API_KEY` as a **secret**.
2. Add `TAVILY_ENABLED` as a text variable with the exact value `true`.
3. Keep the provider enabled in the ZM AI service catalog and grant access only as intended.
4. Check the provider catalog; Tavily should show as configured, with third-party costs and upstream quotas disclosed.

Do not paste the key into chat, GitHub source files, Flutter configuration, or logs. Tavily usage may consume provider credits or incur charges depending on the account and current plan. No free quota or price is guaranteed by this project. The adapter requests up to five general web results, applies an eight-second timeout, validates HTTPS result URLs, and fails independently so other research sources remain available. It does not search every search engine or guarantee coverage of the whole internet. Automated tests use mocked responses; a live provider smoke test is still pending.

## First-owner bootstrap in the app

Once the staging APK is installed and the Worker is deployed:

1. Open the app and go to **Account / الحساب**.
2. In **تهيئة أول مالك للنظام**, enter the owner's display name, email, and a strong password (at least 12 characters).
3. Enter the `ZM_AI_OWNER_BOOTSTRAP_SECRET` value configured in the Worker.
4. Submit once. The app sends the secret only in the bootstrap request header; it does not save the secret. The API permits only the first owner bootstrap.
5. Confirm that the account screen reloads as owner and shows owner access. Then rotate or remove the bootstrap secret in Cloudflare. Do not share it with other users.

Owner access is an application entitlement, not a way around security, emergency disable, provider quotas/costs, infrastructure capacity, privacy, or external confirmation requirements.

## Activate AI later

The staging Wrangler config currently sets `ZM_AI_MODEL` to `@cf/zai-org/glm-4.7-flash`. This is configuration only: a successful live inference smoke test has not yet been recorded, so do not describe AI inference as verified. Before relying on it, review current Cloudflare model availability, pricing, and quotas, then run an explicitly approved staging smoke test. No paid fallback is configured.

## Verify

- `GET https://zm-ai-control-room.<account-subdomain>.workers.dev/api/v1/health`
- Log in and check the provider catalog. A configured model/binding is not the same as a verified live inference path; the capability must remain untested until an approved live smoke test succeeds.
- Never regard a successful deploy or health response as proof that model inference works.
