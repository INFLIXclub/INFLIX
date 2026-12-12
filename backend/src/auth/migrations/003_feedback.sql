CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (
    category IN ('bug', 'feature', 'other')
  ),
  message TEXT NOT NULL,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (
    status IN ('new', 'reviewed', 'resolved')
  ),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_created_at
ON feedback(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_feedback_status
ON feedback(status);