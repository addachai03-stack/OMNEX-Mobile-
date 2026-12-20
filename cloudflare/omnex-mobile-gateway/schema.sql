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


CREATE TABLE IF NOT EXISTS browser_action_proposals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL CHECK (action IN ('click','fill','press','scroll')),
  url TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  target_role TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL CHECK (decision IN ('pending','approved','rejected')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS browser_action_proposals_created
  ON browser_action_proposals(decision, created_at DESC);
