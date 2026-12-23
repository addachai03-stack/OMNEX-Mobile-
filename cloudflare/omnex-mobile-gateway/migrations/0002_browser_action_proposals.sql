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
