# YMS direct Meta publishing candidate

Status: isolated, disabled by default, not deployed. No credentials, no public posts. Run `node --test yms-direct-meta/*.test.*`. Tests use fake recipients and provider calls only.

The public YMS dashboard keeps its schedule editing experience. A private, authenticated server owns the brand permission, stores its own queue, and reports accepted, platform-specific published, and acknowledgement-unknown states separately. Instagram and Threads are each called at most once for a claimed publication. Never retry the actual publish on timeouts merely because a list view is empty.

Remaining gates:
1. Brand Threads tester invitation must be accepted. Obtain narrowly scoped, authorized publishing token for each platform (and confirm the token host/type, exact brand ID, scope and expiry with read-only provider checks). Separate the new Instagram token from existing messaging/ads credentials.
2. Provision durable queue (D1 schema here) and a brand-controlled private media store with short-lived provider-fetch URLs. Confirm size/type handling before enablement. Do not put tokens or private assets into the public YMS repository. Current module validates approved media URLs; upload integration is not enabled or shipped.
3. Hook the dashboard to a health-checked endpoint behind an explicit flag. Do not remove Metricool's quota label while that route is selected. Do not fall back automatically on rejected or uncertain sends. Display real confirmed receipts and per-platform states.
4. Prove token account/scope, queue persistence, schedule-time execution, and media upload without any public-facing test posts. Only use the real user-approved business post when configuration is specifically ready, slot checked, and user is the one submitting it from their tab.
5. Configure cleanup for internal uploads and expiry, redact secrets/draft content from logs, and set up per-platform token refresh/authorization errors before general release.
