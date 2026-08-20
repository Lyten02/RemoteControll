import type Database from "better-sqlite3";

const migrations = [
  `CREATE TABLE projects (
    id TEXT PRIMARY KEY, display_name TEXT NOT NULL, canonical_path TEXT NOT NULL UNIQUE,
    origin TEXT NOT NULL CHECK(origin IN ('created','existing','cloned')),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER
  );
  CREATE TABLE topic_sessions (
    id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL, project_id TEXT NOT NULL,
    session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
    model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL,
    child_pid INTEGER, last_activity INTEGER NOT NULL, last_error TEXT,
    UNIQUE(chat_id, thread_id), FOREIGN KEY(project_id) REFERENCES projects(id)
  );
  CREATE TABLE telegram_messages (
    id INTEGER PRIMARY KEY, topic_session_id TEXT NOT NULL, telegram_message_id INTEGER NOT NULL,
    author TEXT NOT NULL, omp_turn_id TEXT, omp_message_id TEXT, body TEXT, reply_to_message_id INTEGER,
    created_at INTEGER NOT NULL, UNIQUE(topic_session_id, telegram_message_id)
  );
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY, topic_session_id TEXT NOT NULL, source_message_id INTEGER,
    direction TEXT NOT NULL, canonical_path TEXT, telegram_file_id TEXT, media_kind TEXT NOT NULL,
    mime TEXT, name TEXT, sha256 TEXT, size INTEGER NOT NULL, retained INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE pending_prompts (
    id TEXT PRIMARY KEY, topic_session_id TEXT NOT NULL, payload TEXT NOT NULL,
    status TEXT NOT NULL, created_at INTEGER NOT NULL
  );`,
  `CREATE TABLE approval_requests (
    capability_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL,
    session_id TEXT NOT NULL, payload TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL
  );
  CREATE TABLE admin_requests (
    capability_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL,
    session_id TEXT NOT NULL, payload TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL
  );
  CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, subject_id TEXT, details TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );`,
  `DROP TABLE approval_requests;`,
  `ALTER TABLE topic_sessions ADD COLUMN backend TEXT CHECK(backend IN ('omp','codex'));
  UPDATE topic_sessions SET backend = CASE
    WHEN session_file LIKE 'codex:%' THEN 'codex'
    WHEN session_file IS NOT NULL THEN 'omp'
    ELSE NULL
  END;`,
];

export function migrate(db: Database.Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version LIMIT 1").get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (!row) db.prepare("INSERT INTO schema_version VALUES (0)").run();
  const apply = db.transaction(() => {
    while (version < migrations.length) {
      db.exec(migrations[version] ?? "");
      version += 1;
      db.prepare("UPDATE schema_version SET version = ?").run(version);
    }
  });
  apply();
}
