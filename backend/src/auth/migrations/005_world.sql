CREATE TABLE IF NOT EXISTS world_profiles (
 user TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
 details TEXT NOT NULL DEFAULT '{}', photo TEXT, visible INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS world_posts (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, genre TEXT NOT NULL, language TEXT NOT NULL, invitation TEXT NOT NULL CHECK(length(invitation) BETWEEN 1 AND 500),
 preferred TEXT NOT NULL, poster TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, closed INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS world_feed ON world_posts(closed,expires_at);
CREATE INDEX IF NOT EXISTS world_author ON world_posts(owner,expires_at);
CREATE TABLE IF NOT EXISTS world_hidden (
 user TEXT REFERENCES auth_users(id) ON DELETE CASCADE, post TEXT REFERENCES world_posts(id) ON DELETE CASCADE, PRIMARY KEY(user,post)
);
CREATE TABLE IF NOT EXISTS world_requests (
 id TEXT PRIMARY KEY, post TEXT NOT NULL REFERENCES world_posts(id) ON DELETE CASCADE,
 sender TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 status TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS world_pending ON world_requests(post,sender) WHERE status='Pending';
CREATE INDEX IF NOT EXISTS world_sent ON world_requests(sender,created_at);
CREATE TABLE IF NOT EXISTS world_connections (
 id TEXT PRIMARY KEY REFERENCES world_requests(id) ON DELETE CASCADE,
 a TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE, b TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, CHECK(a<b)
);
CREATE UNIQUE INDEX IF NOT EXISTS world_pair ON world_connections(a,b) WHERE active=1;
CREATE TABLE IF NOT EXISTS world_messages (
 id TEXT PRIMARY KEY, connection TEXT NOT NULL REFERENCES world_connections(id) ON DELETE CASCADE,
 sender TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE, body TEXT NOT NULL, room TEXT,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS world_thread ON world_messages(connection,created_at);
CREATE INDEX IF NOT EXISTS world_expiry ON world_messages(expires_at);
