-- Each private World message has exactly one recipient.
CREATE TABLE IF NOT EXISTS world_reads (
  message TEXT PRIMARY KEY REFERENCES world_messages(id) ON DELETE CASCADE
);
