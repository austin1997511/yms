-- Staged migration for a private, dedicated YMS D1 binding.
CREATE TABLE IF NOT EXISTS scheduler_drafts (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
  payload TEXT NOT NULL CHECK(json_valid(payload)), updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduler_draft_media (
  draft_id TEXT NOT NULL, id TEXT NOT NULL, mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 12582912),
  fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(draft_id,id)
);
CREATE TABLE IF NOT EXISTS scheduler_draft_chunks (
  draft_id TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, bytes BLOB NOT NULL,
  PRIMARY KEY(draft_id,id,seq), FOREIGN KEY(draft_id,id) REFERENCES scheduler_draft_media(draft_id,id) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS scheduler_media_budget BEFORE INSERT ON scheduler_draft_media
WHEN NOT EXISTS (SELECT 1 FROM scheduler_draft_media WHERE draft_id=NEW.draft_id AND id=NEW.id)
 AND (SELECT COUNT(*)>=10 OR COALESCE(SUM(bytes),0)+NEW.bytes>12582912 FROM scheduler_draft_media WHERE draft_id=NEW.draft_id)
BEGIN SELECT RAISE(ABORT,'draft_media_budget'); END;
CREATE TRIGGER IF NOT EXISTS scheduler_draft_check_media_insert BEFORE INSERT ON scheduler_drafts
WHEN EXISTS(SELECT 1 FROM json_each(NEW.payload,'$.mediaIds') j WHERE NOT EXISTS(
  SELECT 1 FROM scheduler_draft_media m WHERE m.draft_id=NEW.id AND m.id=j.value))
BEGIN SELECT RAISE(ABORT,'draft_media_unavailable'); END;
CREATE TRIGGER IF NOT EXISTS scheduler_draft_check_media_update BEFORE UPDATE OF payload ON scheduler_drafts
WHEN EXISTS(SELECT 1 FROM json_each(NEW.payload,'$.mediaIds') j WHERE NOT EXISTS(
  SELECT 1 FROM scheduler_draft_media m WHERE m.draft_id=NEW.id AND m.id=j.value))
BEGIN SELECT RAISE(ABORT,'draft_media_unavailable'); END;

CREATE TABLE IF NOT EXISTS scheduler_draft_operations (
  draft_id TEXT NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL, payload TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(draft_id,operation)
);
CREATE TRIGGER IF NOT EXISTS scheduler_draft_log_insert AFTER INSERT ON scheduler_drafts
BEGIN INSERT INTO scheduler_draft_operations VALUES(NEW.id,NEW.operation,NEW.fingerprint,NEW.revision,NEW.payload,NEW.updated_by,NEW.updated_at); END;
CREATE TRIGGER IF NOT EXISTS scheduler_draft_log_update AFTER UPDATE ON scheduler_drafts
BEGIN INSERT INTO scheduler_draft_operations VALUES(NEW.id,NEW.operation,NEW.fingerprint,NEW.revision,NEW.payload,NEW.updated_by,NEW.updated_at); END;
