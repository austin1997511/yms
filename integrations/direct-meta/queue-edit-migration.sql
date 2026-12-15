-- Deploy the insert-compatible Worker on all traffic first, before this schema migration.
ALTER TABLE post_jobs ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0;
