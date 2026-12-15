-- Staged migration for a private, dedicated YMS D1 binding.
CREATE TABLE IF NOT EXISTS scheduler_drafts (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0),
  payload TEXT NOT NULL CHECK(json_valid(payload)), created_by TEXT NOT NULL, updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL, operation TEXT NOT NULL, fingerprint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduler_draft_media (
  draft_id TEXT NOT NULL, id TEXT NOT NULL, mime TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND 12582912),
  fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL, uploaded_by TEXT NOT NULL,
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

-- The dedicated database is a single team. These ceilings include orphan assets.
CREATE INDEX IF NOT EXISTS scheduler_draft_creator ON scheduler_drafts(created_by);
CREATE INDEX IF NOT EXISTS scheduler_media_uploader ON scheduler_draft_media(uploaded_by);
CREATE INDEX IF NOT EXISTS scheduler_media_age ON scheduler_draft_media(created_at);
CREATE INDEX IF NOT EXISTS scheduler_operations_age ON scheduler_draft_operations(updated_at);
CREATE TRIGGER IF NOT EXISTS scheduler_draft_quota BEFORE INSERT ON scheduler_drafts
WHEN NOT EXISTS(SELECT 1 FROM scheduler_drafts WHERE id=NEW.id)
 AND ((SELECT COUNT(*) FROM scheduler_drafts WHERE created_by=NEW.created_by)>=40
 OR (SELECT COUNT(*) FROM scheduler_drafts)>=100)
BEGIN SELECT RAISE(ABORT,'draft_team_quota'); END;
CREATE TRIGGER IF NOT EXISTS scheduler_media_quota BEFORE INSERT ON scheduler_draft_media
WHEN NOT EXISTS(SELECT 1 FROM scheduler_draft_media WHERE draft_id=NEW.draft_id AND id=NEW.id)
 AND ((SELECT COUNT(*)>=120 OR COALESCE(SUM(bytes),0)+NEW.bytes>67108864 FROM scheduler_draft_media WHERE uploaded_by=NEW.uploaded_by)
 OR (SELECT COUNT(*)>=300 OR COALESCE(SUM(bytes),0)+NEW.bytes>167772160 FROM scheduler_draft_media))
BEGIN SELECT RAISE(ABORT,'draft_team_quota'); END;
CREATE TRIGGER IF NOT EXISTS scheduler_media_never_delete_referenced BEFORE DELETE ON scheduler_draft_media
WHEN EXISTS(SELECT 1 FROM scheduler_drafts d,json_each(d.payload,'$.mediaIds') j WHERE d.id=OLD.draft_id AND j.value=OLD.id)
BEGIN SELECT RAISE(ABORT,'draft_media_in_use'); END;

CREATE INDEX IF NOT EXISTS scheduler_operations_editor_age ON scheduler_draft_operations(updated_by,updated_at);
CREATE TRIGGER IF NOT EXISTS scheduler_draft_operation_quota BEFORE INSERT ON scheduler_draft_operations
WHEN (SELECT COUNT(*) FROM scheduler_draft_operations WHERE updated_by=NEW.updated_by AND updated_at>=NEW.updated_at-3600000)>=120
 OR (SELECT COUNT(*) FROM scheduler_draft_operations WHERE updated_at>=NEW.updated_at-3600000)>=300
 OR (SELECT COUNT(*) FROM scheduler_draft_operations)>=5000
BEGIN SELECT RAISE(ABORT,'draft_team_quota'); END;
