CREATE TABLE IF NOT EXISTS post_jobs (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  scheduled_ms INTEGER NOT NULL,
  created_ms INTEGER NOT NULL,
  payload TEXT NOT NULL,
  payload_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS post_platforms (
  job_id TEXT NOT NULL REFERENCES post_jobs(id),
  network TEXT NOT NULL CHECK(network IN ('instagram','threads')),
  revision INTEGER NOT NULL,
  phase TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY(job_id,network)
);
CREATE INDEX IF NOT EXISTS post_jobs_schedule ON post_jobs(scheduled_ms);

CREATE TABLE IF NOT EXISTS draft_assets (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_ms INTEGER NOT NULL,
  expires_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS draft_asset_chunks (
  asset_id TEXT NOT NULL REFERENCES draft_assets(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (asset_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS draft_assets_expiry ON draft_assets(expires_ms);
CREATE INDEX IF NOT EXISTS draft_assets_actor ON draft_assets(actor);

CREATE TABLE IF NOT EXISTS meta_oauth_states (
  nonce TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  expires_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS meta_oauth_states_expiry ON meta_oauth_states(expires_ms);
CREATE TABLE IF NOT EXISTS meta_credentials (
  network TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  expires_ms INTEGER NOT NULL,
  iv TEXT NOT NULL,
  cipher TEXT NOT NULL
);

-- Latest outcome per platform only. Never store state, code, tokens, user identifiers, or raw provider errors here.
CREATE TABLE IF NOT EXISTS meta_consent_audit (
  network TEXT PRIMARY KEY CHECK(network IN ('instagram','threads')),
  checked_ms INTEGER NOT NULL,
  stage TEXT NOT NULL,
  provider_code INTEGER NOT NULL DEFAULT 0,
  provider_subcode INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS meta_launch_preflight (
  name TEXT PRIMARY KEY,
  checked_ms INTEGER NOT NULL,
  instagram TEXT NOT NULL,
  threads TEXT NOT NULL
);
