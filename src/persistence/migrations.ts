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
  `ALTER TABLE topic_sessions ADD COLUMN process_started_at TEXT;
  ALTER TABLE topic_sessions ADD COLUMN process_backend TEXT CHECK(process_backend IN ('omp','codex'));
  ALTER TABLE topic_sessions ADD COLUMN process_session_identity TEXT;
  ALTER TABLE topic_sessions ADD COLUMN process_executable TEXT;
  ALTER TABLE topic_sessions ADD COLUMN daemon_instance_id TEXT;`,
  `UPDATE topic_sessions SET max_time = 86400000 WHERE max_time = 3600000;`,
  `ALTER TABLE topic_sessions RENAME TO topic_sessions_legacy;
  CREATE TABLE topic_sessions (
    id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL, project_id TEXT NOT NULL,
    session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
    model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL,
    child_pid INTEGER, last_activity INTEGER NOT NULL, last_error TEXT,
    backend TEXT CHECK(backend IS NULL OR backend = 'omp'), process_started_at TEXT,
    process_backend TEXT CHECK(process_backend IS NULL OR process_backend = 'omp'),
    process_session_identity TEXT, process_executable TEXT, daemon_instance_id TEXT,
    UNIQUE(chat_id, thread_id), FOREIGN KEY(project_id) REFERENCES projects(id)
  );
  INSERT INTO topic_sessions (
    id, chat_id, thread_id, project_id, session_id, session_file, title, state, model, thinking,
    approval_mode, max_time, child_pid, last_activity, last_error, backend, process_started_at,
    process_backend, process_session_identity, process_executable, daemon_instance_id
  )
  SELECT id, chat_id, thread_id, project_id, session_id, session_file, title,
    CASE WHEN backend = 'codex' OR session_file LIKE 'codex:%' THEN 'archived' ELSE state END,
    model, thinking, approval_mode, max_time,
    CASE WHEN backend = 'codex' OR session_file LIKE 'codex:%' THEN NULL ELSE child_pid END,
    last_activity, last_error,
    CASE WHEN backend = 'omp' THEN 'omp' ELSE NULL END,
    CASE WHEN backend = 'codex' OR session_file LIKE 'codex:%' THEN NULL ELSE process_started_at END,
    CASE WHEN process_backend = 'omp' AND backend IS NOT 'codex'
      AND (session_file IS NULL OR session_file NOT LIKE 'codex:%') THEN 'omp' ELSE NULL END,
    CASE WHEN backend = 'codex' OR session_file LIKE 'codex:%' THEN NULL ELSE process_session_identity END,
    CASE WHEN backend = 'codex' OR session_file LIKE 'codex:%' THEN NULL ELSE process_executable END,
    CASE WHEN backend = 'codex' OR session_file LIKE 'codex:%' THEN NULL ELSE daemon_instance_id END
  FROM topic_sessions_legacy;
  DROP TABLE topic_sessions_legacy;`,
  `ALTER TABLE topic_sessions RENAME TO topic_sessions_omp_legacy;
  CREATE TABLE topic_sessions (
    id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL, project_id TEXT NOT NULL,
    session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
    model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL,
    child_pid INTEGER, created_at INTEGER NOT NULL, last_activity INTEGER NOT NULL, last_error TEXT,
    process_started_at TEXT, process_session_identity TEXT, process_executable TEXT, daemon_instance_id TEXT,
    UNIQUE(chat_id, thread_id), FOREIGN KEY(project_id) REFERENCES projects(id)
  );
  INSERT INTO topic_sessions (
    id, chat_id, thread_id, project_id, session_id, session_file, title, state, model, thinking,
    approval_mode, max_time, child_pid, created_at, last_activity, last_error, process_started_at,
    process_session_identity, process_executable, daemon_instance_id
  )
  SELECT id, chat_id, thread_id, project_id, session_id, session_file, title, state, model, thinking,
    approval_mode, max_time, child_pid, last_activity, last_activity, last_error, process_started_at,
    process_session_identity, process_executable, daemon_instance_id
  FROM topic_sessions_omp_legacy;
  DROP TABLE topic_sessions_omp_legacy;`,
  `CREATE TABLE scheduled_tasks (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, schedule_json TEXT NOT NULL, timezone TEXT NOT NULL,
    title_template TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    next_run_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE scheduled_task_targets (
    task_id TEXT NOT NULL, project_id TEXT NOT NULL, prompt TEXT NOT NULL,
    PRIMARY KEY(task_id, project_id),
    FOREIGN KEY(task_id) REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(project_id) REFERENCES projects(id)
  );
  CREATE TABLE scheduled_task_runs (
    task_id TEXT NOT NULL, project_id TEXT NOT NULL, due_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('completed','failed')), topic_session_id TEXT,
    error TEXT, finished_at INTEGER NOT NULL,
    PRIMARY KEY(task_id, project_id, due_at),
    FOREIGN KEY(task_id) REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY(project_id) REFERENCES projects(id)
  );
  CREATE INDEX scheduled_tasks_due ON scheduled_tasks(enabled, next_run_at);`,
  `ALTER TABLE scheduled_tasks ADD COLUMN catch_up INTEGER NOT NULL DEFAULT 1 CHECK(catch_up IN (0,1));`,
  `ALTER TABLE topic_sessions ADD COLUMN provider TEXT;
  ALTER TABLE topic_sessions ADD COLUMN agent_role TEXT NOT NULL DEFAULT 'default'
    CHECK(agent_role IN ('default','smol','slow','plan','custom'));`,
  `CREATE TABLE topic_sessions_new (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER, project_id TEXT NOT NULL, channel_kind TEXT NOT NULL CHECK(channel_kind IN ('topic','general')), session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL, model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL, child_pid INTEGER, created_at INTEGER NOT NULL, last_activity INTEGER NOT NULL, last_error TEXT, process_started_at TEXT, process_session_identity TEXT, process_executable TEXT, daemon_instance_id TEXT, provider TEXT, agent_role TEXT NOT NULL DEFAULT 'default' CHECK(agent_role IN ('default','smol','slow','plan','custom')), CHECK((channel_kind = 'topic' AND thread_id IS NOT NULL) OR (channel_kind = 'general' AND thread_id IS NULL)), FOREIGN KEY(project_id) REFERENCES projects(id)); INSERT INTO topic_sessions_new (id, chat_id, thread_id, project_id, channel_kind, session_id, session_file, title, state, model, thinking, approval_mode, max_time, child_pid, created_at, last_activity, last_error, process_started_at, process_session_identity, process_executable, daemon_instance_id, provider, agent_role)
  SELECT id, chat_id, thread_id, project_id, 'topic', session_id, session_file, title, state, model, thinking, approval_mode, max_time, child_pid, created_at, last_activity, last_error, process_started_at, process_session_identity, process_executable, daemon_instance_id, provider, agent_role FROM topic_sessions; DROP TABLE topic_sessions; ALTER TABLE topic_sessions_new RENAME TO topic_sessions; CREATE UNIQUE INDEX topic_sessions_topic_identity ON topic_sessions(chat_id, thread_id) WHERE channel_kind = 'topic'; CREATE UNIQUE INDEX topic_sessions_general_identity ON topic_sessions(chat_id, project_id) WHERE channel_kind = 'general';
  CREATE TABLE general_chat_settings (chat_id TEXT PRIMARY KEY, active_project_id TEXT NOT NULL, updated_at INTEGER NOT NULL, FOREIGN KEY(active_project_id) REFERENCES projects(id)); CREATE TABLE task_batches (id TEXT PRIMARY KEY, source_chat_id TEXT NOT NULL, source_thread_id INTEGER, source_message_id INTEGER, created_at INTEGER NOT NULL);
  CREATE TABLE inbox_tasks (id TEXT PRIMARY KEY, source_chat_id TEXT NOT NULL, source_thread_id INTEGER, source_message_id INTEGER, batch_id TEXT, project_id TEXT, target_session_id TEXT, parent_task_id TEXT, title TEXT NOT NULL CHECK(length(trim(title)) > 0), body TEXT NOT NULL CHECK(length(trim(body)) > 0), route TEXT NOT NULL CHECK(route IN ('unassigned','general_context','current_topic','new_topic','fork')), status TEXT NOT NULL CHECK(status IN ('inbox','queued','running','completed','failed','cancelled')), position INTEGER NOT NULL CHECK(position >= 0), priority INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, last_error TEXT, FOREIGN KEY(batch_id) REFERENCES task_batches(id) ON DELETE CASCADE, FOREIGN KEY(project_id) REFERENCES projects(id), FOREIGN KEY(target_session_id) REFERENCES topic_sessions(id), FOREIGN KEY(parent_task_id) REFERENCES inbox_tasks(id)); CREATE INDEX inbox_tasks_order ON inbox_tasks(status, priority DESC, position ASC, created_at ASC, id ASC); CREATE INDEX inbox_tasks_batch ON inbox_tasks(batch_id); CREATE INDEX inbox_tasks_project ON inbox_tasks(project_id); CREATE INDEX inbox_tasks_source ON inbox_tasks(source_chat_id);
  CREATE TABLE session_forks (fork_id TEXT PRIMARY KEY, parent_session_id TEXT NOT NULL, source_omp_session_id TEXT NOT NULL, forked_session_id TEXT NOT NULL UNIQUE, snapshot_path TEXT NOT NULL, forked_at INTEGER NOT NULL, source_telegram_message_id INTEGER, FOREIGN KEY(forked_session_id) REFERENCES topic_sessions(id) ON DELETE CASCADE);`,
];

export function migrate(db: Database.Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version LIMIT 1").get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (!row) db.prepare("INSERT INTO schema_version VALUES (0)").run();
  const applyThrough = (target: number): void => db.transaction(() => {
    while (version < target) { db.exec(migrations[version] ?? ""); version += 1;
      db.prepare("UPDATE schema_version SET version = ?").run(version); }
  })();
  if (version < 11) applyThrough(11);
  if (version < migrations.length) { const foreignKeys = db.pragma("foreign_keys", { simple: true }) === 1;
    if (foreignKeys) db.pragma("foreign_keys = OFF");
    try { applyThrough(migrations.length); } finally { if (foreignKeys) db.pragma("foreign_keys = ON"); } }
}
