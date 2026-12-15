# Staged edit-only rollout; not deployed

1. Reconcile the reviewed branch with the exact current deployable publishing Worker and its binding names. Rebuild from reviewed modules; do not use the checked-in old bundle for rollout. Shared draft storage is a different Worker and is unchanged.
2. After verification that no pending real jobs are at risk, deploy the insert-compatible Worker with both switches off; allow the prior revision's cron/requests to drain. Only when the new revision is fully serving, apply the one-time migration that adds edit_revision. There is no deletion/cancellation migration.
3. Set YMS_QUEUE_EDIT_SCHEMA_READY=true (YMS_QUEUE_EDIT_ENABLED still off). Verify the exact version/revision fence with synthetic staging receipts only. Then enable the edit switch only after the operator approves rollout.
4. Roll back by turning YMS_QUEUE_EDIT_ENABLED off while retaining the migration-ready switch and current Worker version, so the scheduler continues guarding pre-materialization leases. Existing receipt IDs/idempotency hashes stay intact. Never revert to a Worker that doesn't recognize the materializing phase without a separate drain check.

Editing can change per-platform captions and Taiwan schedule time only. Existing signed media stays unchanged; the proposed time must leave at least an hour of signature validity. No cancellation route or media replacement. Every edit requires an atomic revision match, allowed actor, and all platforms queued before the scheduler obtains its transactional lease.
