# Capacity readiness and safe baseline

## Current architecture

- Static pages: GitHub Pages.
- API: Cloudflare Worker.
- Application data: one Cloudflare D1 database.
- Uploaded teaching files: GitHub-backed storage integration.
- AI requests: external provider integration.

This is a starting architecture, not a measured capacity guarantee. Do not advertise a supported concurrent-user count until realistic Preview tests have measured the real student, teacher, parent, and admin workflows.

## First operational gate

Run the bounded Preview health baseline after a Preview Worker deployment:

```sh
npm run capacity:smoke -- --url https://<preview-worker>.workers.dev
```

The probe:
- accepts only HTTPS `*.workers.dev` hosts whose hostname contains `preview`;
- calls only `GET /api/health`, which checks Worker/D1 health;
- defaults to 60 requests and concurrency 4;
- hard-limits the run to 120 requests and concurrency 4;
- reports average, p50, p95, max latency, throughput, and failed/unhealthy responses.

It refuses the production Worker hostname by design. It is a connectivity/DB-health baseline only; it is not a full application load test and does not establish student capacity.

## Next gates before inviting larger cohorts

1. Validate the backup/restore design and test restore in an isolated database before storing real student records at scale.
2. Add structured, privacy-safe request/error telemetry and alerting; never log passwords, session tokens, student photos, or personal student data.
3. Add realistic synthetic Preview scenarios for login, roster/material listing, quiz submission, attendance, parent dashboard, and ad analytics. Keep concurrency and request rate bounded; never run stress tests against production.
4. Measure D1 rows read/written and slow query patterns, then add indexes/pagination/caching based on evidence.
5. Move high-volume binary/video delivery away from Git history before repository-backed storage becomes a bottleneck.
6. Set Cloudflare spending limits/alerts before switching to paid usage.

## Scale-up rule

Increase pilot size only after the current stage has stable p95 latency, no unexplained 5xx responses, no D1 limit errors, successful backup restore, and successful end-to-end manual checks. Re-test after material schema, Worker, or storage changes.
