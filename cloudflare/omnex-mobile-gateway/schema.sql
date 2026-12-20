CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode = 'dry-run'),
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  worker_id TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tasks_created ON tasks(created_at DESC);


CREATE TABLE IF NOT EXISTS agent_job_results (
  job_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);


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
