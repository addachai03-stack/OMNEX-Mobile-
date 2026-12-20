-- OMNEX GitHub Operator Phase 2
-- Pending changes are proposals until the owner explicitly approves them.
CREATE TABLE IF NOT EXISTS github_operator_requests (
  id TEXT PRIMARY KEY,
  operation TEXT NOT NULL CHECK (operation IN ('create_file', 'update_file')),
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  base_ref TEXT NOT NULL DEFAULT 'main',
  base_sha TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  commit_message TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('awaiting_approval', 'approved', 'rejected', 'running', 'completed', 'failed')),
  approval_reason TEXT NOT NULL DEFAULT '',
  result_url TEXT NOT NULL DEFAULT '',
  result_branch TEXT NOT NULL DEFAULT '',
  result_pr INTEGER,
  worker_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS github_operator_requests_status_created
  ON github_operator_requests(status, created_at);
CREATE INDEX IF NOT EXISTS github_operator_requests_created
  ON github_operator_requests(created_at DESC);
