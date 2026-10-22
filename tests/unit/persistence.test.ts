import Database from "better-sqlite3";
import { migrate } from "../../src/persistence/migrations.js";
import { CapabilityRepository } from "../../src/persistence/capabilities.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { SessionRepository } from "../../src/persistence/sessions.js";
import { ScheduledTaskRepository } from "../../src/persistence/scheduledTasks.js";

const noProcess = { processStartedAt: null, processSessionIdentity: null,
  processExecutable: null, daemonInstanceId: null };

it("migrates deterministically and stores projects", () => {
  const db = new Database(":memory:");
  migrate(db);
  migrate(db);
  const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "Project", canonicalPath: "/project", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  expect(projects.find("p")?.displayName).toBe("Project");
  expect(projects.findByCanonicalPath("/project")?.id).toBe("p");
  expect((db.prepare("SELECT version FROM schema_version").get() as { version: number }).version).toBe(12);
});

it("archives legacy non-OMP sessions when migrating to the OMP-only schema", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL);
    INSERT INTO schema_version VALUES (6);
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    INSERT INTO projects VALUES ('p');
    CREATE TABLE topic_sessions (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL, project_id TEXT NOT NULL,
      session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
      model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL,
      child_pid INTEGER, last_activity INTEGER NOT NULL, last_error TEXT,
      backend TEXT, process_started_at TEXT, process_backend TEXT, process_session_identity TEXT,
      process_executable TEXT, daemon_instance_id TEXT
    );
    INSERT INTO topic_sessions VALUES (
      'legacy', '-1', 1, 'p', 'thread', 'codex:thread', 'Legacy', 'running',
      NULL, 'medium', 'yolo', 1000, 42, 1, NULL, 'codex', 'token', 'codex',
      'thread', 'codex.exe', 'old-daemon'
    );`);
  migrate(db);
  const legacy = db.prepare("SELECT * FROM topic_sessions WHERE id = 'legacy'").get() as Record<string, unknown>;
  expect(legacy).toMatchObject({ state: "archived", child_pid: null,
    process_started_at: null, process_session_identity: null,
    process_executable: null, daemon_instance_id: null });
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'topic_sessions'").pluck().get() as string;
  expect(schema).not.toContain("backend"); expect(schema).not.toContain("codex");
  expect(new SessionRepository(db).mirrorCandidates()).toEqual([]);
});

it("migrates the former one-hour session default to 24 hours", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (5);
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    INSERT INTO projects VALUES ('p');
    CREATE TABLE topic_sessions (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL, project_id TEXT NOT NULL,
      session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
      model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL,
      child_pid INTEGER, last_activity INTEGER NOT NULL, last_error TEXT, backend TEXT,
      process_started_at TEXT, process_backend TEXT, process_session_identity TEXT,
      process_executable TEXT, daemon_instance_id TEXT);
    INSERT INTO topic_sessions VALUES ('legacy','-1',1,'p','saved','saved.jsonl','Legacy','idle',
      NULL,'medium','yolo',3600000,NULL,1,NULL,'omp',NULL,NULL,NULL,NULL,NULL);`);
  migrate(db);
  const sessions = new SessionRepository(db);
  expect(sessions.find("legacy")?.maxTime).toBe(24 * 60 * 60_000);
});

it("atomically records a started OMP session identity and process", () => {
  const db = new Database(":memory:"); migrate(db);
  const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "Project", canonicalPath: "/project", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const sessions = new SessionRepository(db);
  sessions.create({ ...noProcess, id: "s", chatId: "-1", threadId: 2, projectId: "p", sessionId: null,
    sessionFile: null, title: "Topic", state: "starting", model: null,
    thinking: "medium", maxTime: 1000, childPid: null, lastActivity: 1, lastError: "old" });
  sessions.claimProcess("s", { pid: 123, startedAt: "token",
    sessionIdentity: "s", executable: "C:/omp.exe", daemonInstanceId: "daemon-1" });
  sessions.markStarted("s", { sessionId: "omp-1", sessionFile: "session.jsonl", childPid: 123 });
  expect(sessions.find("s")).toMatchObject({ sessionId: "omp-1", sessionFile: "session.jsonl",
    childPid: 123, state: "idle", lastError: null, processStartedAt: "token",
    processSessionIdentity: "omp-1", processExecutable: "C:/omp.exe", daemonInstanceId: "daemon-1" });
  sessions.updateModel("s", "openai", "gpt-5.6");
  sessions.updateThinking("s", "high");
  expect(sessions.find("s")).toMatchObject({ provider: "openai", model: "gpt-5.6",
    thinking: "high", agentRole: "custom" });
  sessions.updateAgentRole("s", "slow");
  expect(sessions.find("s")).toMatchObject({ provider: null, model: null, agentRole: "slow" });
  sessions.create({ ...noProcess, id: "pending", chatId: "-1", threadId: 3, projectId: "p", sessionId: null,
    sessionFile: null, title: "Pending OMP", state: "starting", model: null,
    thinking: "medium", maxTime: 1000, childPid: null, lastActivity: 1, lastError: null });
  sessions.markStarting("pending", null);
  expect(sessions.find("pending")).toMatchObject({ sessionId: null, sessionFile: null,
    state: "starting", childPid: null });
  sessions.markStarted("pending", { sessionId: "omp-2", sessionFile: "pending.jsonl" });
  expect(sessions.running().map((row) => row.id)).toEqual(["s"]);
  expect(sessions.active().map((row) => row.id)).toEqual(["s"]);
  sessions.updateIdentity("s", "omp-2", "session-2.jsonl");
  expect(sessions.find("s")?.processSessionIdentity).toBe("omp-2");
  sessions.clearProcess("s", 123);
  expect(sessions.running()).toEqual([]);
  sessions.updateState("s", "resumable", null, "Daemon shutdown");
  expect(sessions.interrupted().map((row) => row.id)).toEqual(["s"]);
  sessions.clearInterruption("s");
  expect(sessions.interrupted()).toEqual([]);
});

it("keeps archived sessions terminal and hides them from topic routing", () => {
  const db = new Database(":memory:"); migrate(db);
  const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "Project", canonicalPath: "/project", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const sessions = new SessionRepository(db);
  sessions.create({ ...noProcess, id: "a", chatId: "-1", threadId: 4, projectId: "p", sessionId: "saved",
    sessionFile: "saved.jsonl", title: "Archived", state: "archived", model: null,
    thinking: "medium", maxTime: 1000, childPid: null, lastActivity: 1, lastError: null });
  expect(sessions.byTopic("-1", 4)).toBeUndefined();
  expect(sessions.find("a")?.state).toBe("archived");
  sessions.updateState("a", "running", 123);
  expect(sessions.find("a")).toMatchObject({ state: "archived", childPid: null });
  expect(() => sessions.markStarted("a", { sessionId: "late", sessionFile: "late.jsonl", childPid: 123 }))
    .toThrow();
  expect(sessions.find("a")).toMatchObject({ sessionId: "saved", sessionFile: "saved.jsonl",
    state: "archived", childPid: null });
});

it("consumes scoped capabilities only once", () => {
  const db = new Database(":memory:");
  migrate(db);
  const capabilities = new CapabilityRepository(db, "admin_requests");
  const scope = { ownerId: 1n, chatId: -2n, threadId: 3, sessionId: "s" };
  const id = capabilities.create(scope, { action: "ban", user: 4 }, Date.now() + 1_000);
  expect(capabilities.consume(id, scope)).toEqual({ action: "ban", user: 4 });
  expect(() => capabilities.consume(id, scope)).toThrow("invalid or expired");
});

it("stores and atomically claims scheduled tasks", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  new ProjectRepository(db).create({ id: "p", displayName: "Project", canonicalPath: "/project",
    origin: "existing", createdAt: 1, updatedAt: 1, archivedAt: null });
  const tasks = new ScheduledTaskRepository(db);
  const task = { id: "t", name: "Report", schedule: { kind: "daily" as const, localTime: "09:00" },
    timezone: "Europe/Moscow", titleTemplate: "{task}", enabled: true, catchUp: true,
    nextRunAt: 100, createdAt: 1, updatedAt: 1 };
  tasks.create(task, [{ taskId: "t", projectId: "p", prompt: "Prepare report" }]);
  expect(tasks.find("t")).toEqual(task);
  expect(tasks.targets("t")).toEqual([{ taskId: "t", projectId: "p", prompt: "Prepare report" }]);
  expect(tasks.claimDue(100, (_task, dueAt) => ({ dueAt, nextRunAt: 200 }))).toMatchObject({ dueAt: 100, task: { id: "t", nextRunAt: 200 } });
  expect(tasks.claimDue(100, (_task, dueAt) => ({ dueAt, nextRunAt: 300 }))).toBeUndefined();
  tasks.recordResult("t", "p", 100, "completed", "-1:2", null);
  tasks.remove("t");
  expect(tasks.find("t")).toBeUndefined();
  expect((db.prepare("SELECT COUNT(*) AS count FROM scheduled_task_runs").get() as { count: number }).count).toBe(0);
});
