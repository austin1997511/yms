-- Deploy this only after switching job inserts to explicit column names.
ALTER TABLE post_jobs ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE post_jobs ADD COLUMN cancelled_ms INTEGER;
-- One D1 write: the cancelled envelope and all platform states commit together.
CREATE TRIGGER yms_cancel_unstarted AFTER UPDATE OF cancelled_ms ON post_jobs
WHEN OLD.cancelled_ms IS NULL AND NEW.cancelled_ms IS NOT NULL
BEGIN
  UPDATE post_platforms
  SET phase='rejected', revision=revision+1,
      value=json_set(value,'$.phase','rejected','$.reason','cancelled_by_operator','$.version',revision+1)
  WHERE job_id=NEW.id;
END;
