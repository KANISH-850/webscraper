# Notification System Report (Milestone 6)

## Persistent In-App Notifications

Implemented in `backend/src/services/notificationService.ts` and persisted in the `Notification` Prisma model:

Supported event types:
- `SCHEDULED_SUCCESS`
- `SCRAPER_FAILURE`
- `HEAL_SUCCESS`
- `HEAL_FAILED`
- `QUALITY_DEGRADATION`
- `DATASET_QUARANTINED`
- `AI_BUDGET_EXHAUSTED`
- `REPEATED_PROVIDER_FAILURE`

## Deduplication

- Configurable window via `NOTIFICATION_DEDUP_WINDOW_SEC` (default `300` seconds).
- Matching `dedup_key` within the window suppresses duplicate spam and returns `{ created: false, deduplicated: true }`.

## Optional Webhook Delivery

- Stored in `WebhookSubscription` with delivery history in `WebhookDelivery`.
- **SSRF Protection**: Rejects private, loopback, and link-local addresses (`localhost`, `127.0.0.1`, `10.*`, `192.168.*`, `172.16-31.*`, `169.254.169.254`, `.local`, `.internal`).
- **Signing**: Payloads are signed with HMAC-SHA256 in the `X-HealScrape-Signature: sha256=<hex>` header.
- **Bounded Retries**: Up to 3 attempts with exponential backoff and a 5s timeout per request.
- **Isolation**: Webhooks are dispatched out-of-band so delivery failures never fail scraping jobs.
