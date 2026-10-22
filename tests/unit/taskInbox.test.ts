import Database from "better-sqlite3";
import { GeneralChatRepository } from "../../src/persistence/generalChats.js";
import { migrate } from "../../src/persistence/migrations.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { SessionRepository, type TopicSessionRecord } from "../../src/persistence/sessions.js";
import { TaskInboxRepository, TASK_INTERRUPTION_ERROR, type InboxTaskRecord } from "../../src/persistence/taskInbox.js";

function project(db: Database.Database, id = "p", name = "Project", updatedAt = 1): void {
  new ProjectRepository(db).create({ id, displayName: name, canonicalPath: `/${id}`,
    origin: "existing", createdAt: 1, updatedAt, archivedAt: null });
}
const noProcess = { processStartedAt: null, processSessionIdentity: null,
  processExecutable: null, daemonInstanceId: null };
function session(id: string, threadId: number | null, channelKind: "topic" | "general" = "topic"): TopicSessionRecord {
  return { ...noProcess, id, chatId: "-1", threadId, channelKind, projectId: "p", sessionId: null,
    sessionFile: null, title: id, state: "idle", model: null, thinking: "medium", maxTime: 1_000,
    childPid: null, lastActivity: 1, lastError: null };
}
function inboxTask(id: string, overrides: Partial<InboxTaskRecord> = {}): InboxTaskRecord {
  return { id, sourceChatId: "-1", sourceThreadId: null, sourceMessageId: 10, batchId: null,
    projectId: null, targetSessionId: null, parentTaskId: null, title: `Task ${id}`, body: `Body ${id}`,
    route: "unassigned", status: "inbox", position: 0, priority: 0, createdAt: 1, updatedAt: 1,
    startedAt: null, finishedAt: null, lastError: null, ...overrides };
}

it("upgrades migration 11 data without breaking referencing or scheduled rows", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON");
  db.exec(`CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (11);
    CREATE TABLE projects (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, canonical_path TEXT NOT NULL UNIQUE,
      origin TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, archived_at INTEGER);
    INSERT INTO projects VALUES ('p','Project','/p','existing',1,2,NULL);
    CREATE TABLE topic_sessions (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, thread_id INTEGER NOT NULL,
      project_id TEXT NOT NULL, session_id TEXT, session_file TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
      model TEXT, thinking TEXT NOT NULL, approval_mode TEXT NOT NULL, max_time INTEGER NOT NULL,
      child_pid INTEGER, created_at INTEGER NOT NULL, last_activity INTEGER NOT NULL, last_error TEXT,
      process_started_at TEXT, process_session_identity TEXT, process_executable TEXT, daemon_instance_id TEXT,
      provider TEXT, agent_role TEXT NOT NULL DEFAULT 'default');
    INSERT INTO topic_sessions VALUES ('s','-1',7,'p','omp','saved.jsonl','Saved','idle','model','high','yolo',
      1000,NULL,1,2,NULL,NULL,NULL,NULL,NULL,'openai','slow');
    CREATE TABLE telegram_messages (id INTEGER PRIMARY KEY,
      topic_session_id TEXT NOT NULL REFERENCES topic_sessions(id), telegram_message_id INTEGER NOT NULL, body TEXT);
    INSERT INTO telegram_messages VALUES (1,'s',99,'kept');
    CREATE TABLE scheduled_tasks (id TEXT PRIMARY KEY, name TEXT NOT NULL, schedule_json TEXT NOT NULL,
      timezone TEXT NOT NULL, title_template TEXT NOT NULL, enabled INTEGER NOT NULL, next_run_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, catch_up INTEGER NOT NULL);
    CREATE TABLE scheduled_task_targets (task_id TEXT NOT NULL, project_id TEXT NOT NULL, prompt TEXT NOT NULL,
      PRIMARY KEY(task_id, project_id));
    CREATE TABLE scheduled_task_runs (task_id TEXT NOT NULL, project_id TEXT NOT NULL, due_at INTEGER NOT NULL,
      status TEXT NOT NULL, topic_session_id TEXT, error TEXT, finished_at INTEGER NOT NULL,
      PRIMARY KEY(task_id, project_id, due_at));
    INSERT INTO scheduled_tasks VALUES ('st','Schedule','{}','UTC','Title',1,5,1,2,1);
    INSERT INTO scheduled_task_targets VALUES ('st','p','Prompt');
    INSERT INTO scheduled_task_runs VALUES ('st','p',5,'completed','s',NULL,6);`);
  migrate(db);
  expect(db.prepare("SELECT version FROM schema_version").pluck().get()).toBe(12);
  expect(new ProjectRepository(db).find("p")?.displayName).toBe("Project");
  expect(new SessionRepository(db).find("s")).toMatchObject({ threadId: 7, channelKind: "topic",
    provider: "openai", agentRole: "slow", sessionFile: "saved.jsonl" });
  expect(db.prepare("SELECT body FROM telegram_messages WHERE id=1").pluck().get()).toBe("kept");
  expect(db.prepare("SELECT name FROM scheduled_tasks WHERE id='st'").pluck().get()).toBe("Schedule");
  expect(db.prepare("SELECT prompt FROM scheduled_task_targets WHERE task_id='st'").pluck().get()).toBe("Prompt");
  expect(db.prepare("SELECT status FROM scheduled_task_runs WHERE task_id='st'").pluck().get()).toBe("completed");
  expect(db.pragma("foreign_key_check")).toEqual([]);
});

it("keeps topic routing separate from one General session per chat and project", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); project(db);
  const sessions = new SessionRepository(db); sessions.create(session("topic", 7));
  sessions.create(session("general", null, "general"));
  expect(sessions.byTopic("-1", 7)?.id).toBe("topic");
  expect(sessions.byGeneral("-1", "p")?.id).toBe("general");
  expect(sessions.listChat("-1").map((row) => row.id)).toEqual(["topic"]);
  expect(sessions.listGeneralChat("-1").map((row) => row.id)).toEqual(["general"]);
  const fork = { forkId: "fork-1", parentSessionId: "topic", sourceOmpSessionId: "omp-source",
    forkedSessionId: "general", snapshotPath: "/snapshot.jsonl", forkedAt: 2,
    sourceTelegramMessageId: 99 };
  sessions.recordFork(fork); expect(sessions.findFork("fork-1")).toEqual(fork);
  sessions.deleteFork("fork-1"); expect(sessions.findFork("fork-1")).toBeUndefined();
  expect(() => sessions.create(session("duplicate", null, "general"))).toThrow();
  expect(() => sessions.create(session("invalid", null, "topic"))).toThrow();
});

it("keeps a selected but unused General context lazy across restart recovery", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); project(db);
  const sessions = new SessionRepository(db);
  sessions.create({ ...session("general-new", null, "general"), state: "new" });
  sessions.create({ ...session("topic-new", 8), state: "new" });
  expect(sessions.pendingStarts().map((row) => row.id)).toEqual(["topic-new"]);
  sessions.markStarting("general-new", null);
  expect(sessions.pendingStarts().map((row) => row.id).sort()).toEqual(["general-new", "topic-new"]);
  db.close();
});

it("confirms whether a fork session row was actually removed", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); project(db);
  const sessions = new SessionRepository(db); sessions.create({ ...session("fork-row", 9), state: "running" });
  expect(sessions.delete("fork-row")).toBe(false); expect(sessions.find("fork-row")).toBeDefined();
  sessions.updateState("fork-row", "failed", null); expect(sessions.delete("fork-row")).toBe(true);
  expect(sessions.find("fork-row")).toBeUndefined(); db.close();
});

it("stores General active projects and searches/counts projects with list ordering", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  project(db, "a", "Alpha", 2); project(db, "b", "Beta", 3); project(db, "c", "Alphabet", 4);
  const projects = new ProjectRepository(db);
  expect(projects.search("alpha", 1, 0).map((row) => row.id)).toEqual(["c"]);
  expect(projects.search("alpha", 2, 1).map((row) => row.id)).toEqual(["a"]);
  expect(projects.count()).toBe(3); expect(projects.count("alpha")).toBe(2);
  const general = new GeneralChatRepository(db);
  expect(general.getActiveProject("-1")).toBeUndefined(); general.setActiveProject("-1", "a", 10);
  expect(general.getActiveProject("-1")).toBe("a"); general.setActiveProject("-1", "b", 11);
  expect(general.getActiveProject("-1")).toBe("b"); general.clearActiveProject("-1", 12);
  expect(general.getActiveProject("-1")).toBeUndefined();
});

it("creates task batches atomically and filters in deterministic priority order", () => {
  const db = new Database(":memory:"); migrate(db); const inbox = new TaskInboxRepository(db);
  const batch = { id: "b", sourceChatId: "-1", sourceThreadId: null, sourceMessageId: 10, createdAt: 1 };
  expect(() => inbox.createBatch(batch, [inboxTask("same", { batchId: "b" }),
    inboxTask("same", { batchId: "b" })])).toThrow();
  expect(inbox.findBatch("b")).toBeUndefined(); expect(inbox.find("same")).toBeUndefined();
  inbox.createBatch(batch, [inboxTask("low", { batchId: "b", priority: 0, position: 0 }),
    inboxTask("later", { batchId: "b", priority: 2, position: 2 }),
    inboxTask("first", { batchId: "b", priority: 2, position: 1 })]);
  expect(inbox.findBatch("b")).toEqual(batch);
  expect(inbox.list({ statuses: ["inbox"], routes: ["unassigned"], batchId: "b",
    sourceChatId: "-1", limit: 10, offset: 0 }).map((row) => row.id)).toEqual(["first", "later", "low"]);
  expect(inbox.list({ statuses: [], limit: 10, offset: 0 })).toEqual([]);
});

it("enforces transitions, retry, cancellation, reorder, and interruption recovery", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); project(db);
  const inbox = new TaskInboxRepository(db); inbox.createTask(inboxTask("work"));
  expect(() => inbox.enqueue("work", 2)).toThrow("Cannot enqueue");
  inbox.assign("work", { projectId: "p", route: "new_topic", targetSessionId: null }, 2);
  inbox.reorder("work", 3, 5, 3); inbox.enqueue("work", 4);
  expect(() => inbox.complete("work", 5)).toThrow("Cannot completed"); inbox.start("work", 5);
  expect(() => inbox.start("work", 6)).toThrow("Cannot start"); inbox.fail("work", "boom", 6);
  expect(inbox.find("work")).toMatchObject({ status: "failed", lastError: "boom", finishedAt: 6 });
  inbox.retry("work", 7); inbox.start("work", 8); inbox.complete("work", 9);
  expect(inbox.find("work")).toMatchObject({ status: "completed", finishedAt: 9, lastError: null });
  expect(() => inbox.cancel("work", 10)).toThrow("Cannot cancel");
  inbox.createTask(inboxTask("queued", { projectId: "p", route: "new_topic" })); inbox.enqueue("queued", 2);
  inbox.createTask(inboxTask("running", { projectId: "p", route: "new_topic" }));
  inbox.enqueue("running", 2); inbox.start("running", 3);
  expect(inbox.recoverInterrupted(20)).toBe(1); expect(inbox.find("queued")?.status).toBe("queued");
  expect(inbox.find("running")).toMatchObject({ status: "failed", finishedAt: 20,
    lastError: TASK_INTERRUPTION_ERROR });
  inbox.cancel("queued", 21); expect(inbox.find("queued")?.status).toBe("cancelled");
});

it("atomically rejects a mixed-state batch larger than one page", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); project(db);
  const inbox = new TaskInboxRepository(db); const now = Date.now();
  const rows = Array.from({ length: 101 }, (_, index) => inboxTask(`large-${index}`, {
    batchId: "large", position: index, createdAt: now, updatedAt: now }));
  inbox.createBatch({ id: "large", sourceChatId: "-1", sourceThreadId: null,
    sourceMessageId: 1, createdAt: now }, rows);
  inbox.cancel("large-100", now);
  expect(() => inbox.assignBatchAndEnqueue("large",
    { projectId: "p", route: "new_topic", targetSessionId: "target" }, now)).toThrow();
  expect(inbox.find("large-0")).toMatchObject({ status: "inbox", projectId: null, targetSessionId: null });
  expect(inbox.find("large-100")?.status).toBe("cancelled"); db.close();
});
