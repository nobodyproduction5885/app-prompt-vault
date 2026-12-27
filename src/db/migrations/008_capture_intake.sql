-- Durable intake for app-owned capture consumer integrations.
-- A broker delivery ID is unique so retries cannot create duplicate candidates.
CREATE TABLE IF NOT EXISTS capture_intake (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  capture_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'link')),
  content TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  source_json TEXT NOT NULL,
  note TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending-review'
    CHECK (status IN ('pending-review', 'compiler-appended', 'prompt-created', 'component-created', 'dismissed')),
  result_ref TEXT NOT NULL UNIQUE,
  compiler_entry_id TEXT,
  created_prompt_id TEXT,
  created_component_ref TEXT,
  imported_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS capture_intake_status
  ON capture_intake(status, imported_at DESC);
CREATE INDEX IF NOT EXISTS capture_intake_capture
  ON capture_intake(capture_id, imported_at DESC);
