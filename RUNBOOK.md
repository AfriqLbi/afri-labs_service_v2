# Labi Platform – Operations Runbook

## Environments

| Environment | API | Frontend | MongoDB | Redis |
|-------------|-----|----------|---------|-------|
| Local | http://localhost:4000 | http://localhost:5173 | localhost:27017 | localhost:6379 |
| Staging | https://labi-api-staging.onrender.com | Vercel preview URL | Atlas `labi-staging` | Render Redis (staging) |
| Production | https://api.labiafrica.com | https://labiafrica.com | Atlas `labi-prod` | Render Redis (prod) |

---

## Render services & entrypoints

The Render blueprint defines three services (files: `render.yaml` at the monorepo root, and an identical `backend-v2/render.yaml` for deploying the backend repo standalone — keep both in sync):

| Service | Type | Start command | Runs |
|---------|------|---------------|------|
| `labi-api` | web | `npm run start:prod` → `node dist/src/main` | HTTP API + Swagger at `/docs`; health probes at `/health` and `/health/ready` (unprefixed — all business routes keep `/api/v1`) |
| `labi-worker` | worker | `npm run start:worker` → `node dist/src/worker` | BullMQ processors only (payments webhook processing, reservation release/expiry sweep, low-stock alerts, campaign send, production jobs). No HTTP listener. |
| `labi-redis` | redis | — | Internal BullMQ queue state; `REDIS_URL` is wired into both Node services via the blueprint |

Notes:
- `nest build` emits `dist/src/main.js` (not `dist/main.js`) — entrypoint paths above reflect that.
- MongoDB runs on Atlas and is pasted into `DATABASE_URL`; the connection string must include the replica-set parameter because stock reservations use multi-document transactions.
- CORS origins come from the comma-separated `CORS_ORIGIN` env var; credentials are enabled for the storefront's cross-subdomain cookie auth.

## Health checks

| Probe | URL | Expected |
|-------|-----|---------|
| Liveness | `GET /health` | `200 {"status":"ok"}` |
| Readiness | `GET /health/ready` | `200 {"status":"ok","db":"connected"}` |

Render uses `/health` as its healthCheckPath. If either probe fails for 2 consecutive checks, Render restarts the instance.

---

## Key alerts to configure in your monitoring tool (e.g. Render alerts, Datadog, Sentry)

| Alert | Condition | Severity |
|-------|-----------|----------|
| API down | `/health` returns non-200 for 2 min | P0 |
| Worker down | No BullMQ heartbeat for 5 min | P1 |
| Payment webhook failure rate | >5% of `payments` queue jobs failing in 10 min | P0 |
| Stock reservation failure | `inventory` queue failure rate >1% | P1 |
| MongoDB connection lost | Readiness probe `/health/ready` fails | P0 |
| Slow requests | Pino `slow_request` warn rate >10/min | P2 |
| Email bounce rate | >5% of Resend sends bouncing in 1 hour | P1 |
| BullMQ dead-letter queue depth | Any queue `failed` count >50 | P2 |

---

## Runbooks

### Payment webhook not processing

1. Check the `payments` BullMQ queue for failed jobs (Bull Board or Redis `LRANGE bull:payments:failed 0 -1`).
2. Verify the webhook signature key matches what the gateway sends (`PAYSTACK_SECRET_KEY`, `FLUTTERWAVE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`).
3. If the queue is backing up, scale the worker on Render.
4. Requeue failed jobs after the root cause is fixed: `bull:payments:failed` → retry via BullMQ CLI or Bull Board.

### Stock level mismatch

1. Run the nightly reconciliation manually:
   ```
   curl -X POST https://api.labiafrica.com/api/v1/admin/reconcile-stock \
     -H "Authorization: Bearer <super_admin_token>"
   ```
2. If discrepancy persists, compare `stockLevels.onHand` against `SUM(stockMovements.qty)` grouped by `(storeId, variantId)`.
3. Post a `count_adjustment` StockMovement to correct the level (do not edit the level document directly).

### MongoDB replica set failover

1. Atlas handles automatic failover. The API retries with exponential backoff.
2. If connections stay red after 2 minutes, check Atlas cluster health dashboard.
3. Force a restart of the API and worker services on Render to clear stale connection pools.

### Resend sending paused

1. Check Resend dashboard for domain suspension or billing issues.
2. Marketing campaigns can be cancelled (`POST /api/v1/campaigns/:id/cancel`) and rescheduled once sending is restored.
3. Transactional emails queue in BullMQ with 5 retries + exponential backoff; they will drain automatically once Resend is reachable.

### Monthly period close

1. Finance opens Admin → Accounting → Periods.
2. Click **Close** for the current period (e.g. `2024-01`).
3. Download the CSV export (`GET /api/v1/accounting/periods/:id/export`).
4. Send the CSV to the accountant.
5. If a correction is needed after closing, use **Reopen** (requires `super_admin`), post the correction records, then close again.

### Deploying a new version

1. Merge PR to `main`.
2. GitHub Actions runs CI (build + tests). If green, the deploy workflow triggers Render hooks and Vercel builds automatically.
3. Verify `/health/ready` returns 200 on the new instance before the old one terminates.
4. If a migration script is needed, run it against the staging database first:
   ```
   MONGODB_URI=<staging-uri> npx ts-node -r tsconfig-paths/register scripts/migrate-legacy-data.ts
   ```
   Then against production with `DRY_RUN=true` first to verify counts, then without it.

---

## Secrets checklist (all required in production)

- `DATABASE_URL` – MongoDB Atlas connection string (replica set URI)
- `REDIS_URL` – Redis connection string (auto-wired from the `labi-redis` blueprint service)
- `JWT_SECRET` – at least 32 random bytes
- `JWT_REFRESH_SECRET` – distinct second secret; Joi validation exits the process without it
- `RESEND_API_KEY`
- `RESEND_WEBHOOK_SECRET` – Svix HMAC secret for Resend delivery-event webhooks
- `RESEND_TRANSACTIONAL_FROM`
- `RESEND_MARKETING_FROM`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- `PAYSTACK_SECRET_KEY`, `PAYSTACK_WEBHOOK_SECRET`
- `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_WEBHOOK_SECRET`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_ENABLED`
- `FRONTEND_URL`
- `CORS_ORIGIN` – comma-separated storefront origins allowed to call the API with credentials

GitHub Actions secrets (for deployment):
- `RENDER_DEPLOY_HOOK_API`, `RENDER_DEPLOY_HOOK_WORKER`
- `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`
- `VITE_API_URL`, `VITE_STRIPE_ENABLED`
