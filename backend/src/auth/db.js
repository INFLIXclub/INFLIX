import { createClient } from '@libsql/client';
import { readFile, readdir } from 'node:fs/promises';

let client;
let schemaPromise;

export function getAuthDb() {
  if (client) return client;

  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;

  if (!url || !authToken) {
    throw new Error('Authentication database environment variables are missing.');
  }

  client = createClient({ url, authToken });
  return client;
}

export function ensureAuthSchema() {
  if (schemaPromise) return schemaPromise;

  schemaPromise = (async () => {
    const db = getAuthDb();

    await db.execute(`
      CREATE TABLE IF NOT EXISTS auth_schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )
    `);

    const directory = new URL('./migrations/', import.meta.url);
    const files = (await readdir(directory))
      .filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
      .sort();

    for (const file of files) {
      const version = file.replace(/\.sql$/, '');

      const existing = await db.execute({
        sql: 'SELECT version FROM auth_schema_migrations WHERE version = ?',
        args: [version],
      });

      if (existing.rows.length > 0) continue;

      const migration = await readFile(new URL(file, directory), 'utf8');

      const statements = migration
        .split(';')
        .map((statement) => statement.trim())
        .filter(Boolean);

      await db.batch(
        [
          ...statements.map((sql) => ({ sql, args: [] })),
          {
            sql: `
              INSERT OR IGNORE INTO auth_schema_migrations (version, applied_at)
              VALUES (?, ?)
            `,
            args: [version, Math.floor(Date.now() / 1000)],
          },
        ],
        'write',
      );
    }
  })().catch((error) => {
    schemaPromise = undefined;
    throw error;
  });

  return schemaPromise;
}

export function closeAuthDb() {
  const current = client;
  client = undefined;
  schemaPromise = undefined;
  current?.close();
}
