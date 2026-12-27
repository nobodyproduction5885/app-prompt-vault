-- Durable state for the Prompt Vault-owned Data Infusion target adapter.
-- Studio identity remains distinct from Prompt Vault's native UUID/slug identity.
CREATE TABLE IF NOT EXISTS data_infusion_identity_map (
  profile_id TEXT NOT NULL,
  profile_version TEXT NOT NULL,
  studio_identity_key TEXT NOT NULL,
  namespace TEXT NOT NULL,
  slug TEXT NOT NULL,
  prompt_id TEXT NOT NULL REFERENCES prompts(id) ON DELETE CASCADE,
  semantic_version_explicit INTEGER NOT NULL DEFAULT 0 CHECK (semantic_version_explicit IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, profile_version, studio_identity_key),
  UNIQUE (profile_id, profile_version, prompt_id),
  UNIQUE (profile_id, profile_version, slug)
);

CREATE TABLE IF NOT EXISTS data_infusion_receipts (
  receipt_id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  preview_digest TEXT NOT NULL UNIQUE,
  request_fingerprint TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  receipt_digest TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  CHECK (length(request_fingerprint) = 64),
  CHECK (length(preview_digest) = 64),
  CHECK (length(receipt_digest) = 64)
);

CREATE INDEX IF NOT EXISTS idx_data_infusion_identity_prompt
  ON data_infusion_identity_map(prompt_id);

CREATE INDEX IF NOT EXISTS idx_data_infusion_identity_slug
  ON data_infusion_identity_map(profile_id, profile_version, slug);

CREATE INDEX IF NOT EXISTS idx_data_infusion_receipts_applied
  ON data_infusion_receipts(applied_at DESC);
