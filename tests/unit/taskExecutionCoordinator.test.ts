import { EventEmitter } from "node:events";
import Database from "better-sqlite3";
import { TaskExecutionCoordinator } from "../../src/application/taskExecutionCoordinator.js";
import { migrate } from "../../src/persistence/migrations.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { SessionRepository } from "../../src/persistence/sessions.js";
import { TaskInboxRepository, type InboxTaskRecord } from "../../src/persistence/taskInbox.js";

function setup(id: string) {
  const db = new Database(":memory:"); migrate(db); const now = Date.now();
  const projects = new ProjectRepository(db); projects.create({ id: "p", displayName: "P", canonicalPath: process.cwd(),
    origin: "existing", createdAt: now, updatedAt: now, archivedAt: null });
  const rows = new SessionRepository(db); rows.create({ id: "session", chatId: "-1", threadId: 2, channelKind: "topic",
    projectId: "p", sessionId: "omp", sessionFile: "session.jsonl", title: "Session", state: "idle", provider: null,
    model: null, thinking: "medium", agentRole: "default", maxTime: 1_000, childPid: null, createdAt: now,
    processStartedAt: null, processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
    lastActivity: now, lastError: null });
  const tasks = new TaskInboxRepository(db); const task: InboxTaskRecord = { id, sourceChatId: "-1", sourceThreadId: 2,
    sourceMessageId: 3, batchId: null, projectId: "p", targetSessionId: "session", parentTaskId: null, title: id,
    body: id, route: "current_topic", status: "inbox", position: 0, priority: 0, createdAt: now, updatedAt: now,
    startedAt: null, finishedAt: null, lastError: null };
  tasks.createTask(task); tasks.enqueue(id, now); tasks.start(id, now);
  return { db, projects, rows, tasks };
}

it("durably cancels an exact running task immediately after abort acknowledgement", async () => {
  const fixture = setup("cancel-me"); const sessions = new EventEmitter() as EventEmitter & Record<string, jest.Mock>;
  sessions.abortTurn = jest.fn(() => Promise.resolve(true)); sessions.removeQueued = jest.fn();
  const coordinator = new TaskExecutionCoordinator({ workspaceRoots: [process.cwd()] } as never,
    fixture.tasks, fixture.projects, fixture.rows, sessions as never);
  await coordinator.cancel("cancel-me");
  expect(sessions.abortTurn).toHaveBeenCalledWith("session", "cancel-me");
  expect(fixture.tasks.find("cancel-me")?.status).toBe("cancelled"); fixture.db.close();
});

it("fails rather than completes a terminal response carrying an error", () => {
  const fixture = setup("provider-error"); const sessions = new EventEmitter() as EventEmitter & Record<string, jest.Mock>;
  sessions.abortTurn = jest.fn(); sessions.removeQueued = jest.fn();
  new TaskExecutionCoordinator({ workspaceRoots: [process.cwd()] } as never,
    fixture.tasks, fixture.projects, fixture.rows, sessions as never);
  sessions.emit("response", { sessionId: "session", turnId: "provider-error", error: new Error("quota") });
  expect(fixture.tasks.find("provider-error")?.status).toBe("failed");
  expect(fixture.tasks.find("provider-error")?.lastError).toContain("quota");
  fixture.db.close();
});
it("dispatches every queued task beyond one repository page", async () => {
  const fixture = setup("seed"); fixture.tasks.cancel("seed", Date.now());
  const now = Date.now();
  for (let index = 0; index < 101; index += 1) {
    const id = `queued-${index}`; fixture.tasks.createTask({ id, sourceChatId: "-1", sourceThreadId: 2,
      sourceMessageId: index, batchId: null, projectId: "p", targetSessionId: "session", parentTaskId: null,
      title: id, body: id, route: "current_topic", status: "inbox", position: index, priority: 0,
      createdAt: now, updatedAt: now, startedAt: null, finishedAt: null, lastError: null });
    fixture.tasks.enqueue(id, now);
  }
  const sessions = new EventEmitter() as EventEmitter & Record<string, jest.Mock>;
  sessions.isActive = jest.fn(() => true); sessions.isBusy = jest.fn(() => false);
  sessions.acceptScheduled = jest.fn((sessionId: string, _prompt: string, turnId: string) => {
    queueMicrotask(() => { sessions.emit("turnStarted", { sessionId, turnId });
      sessions.emit("response", { sessionId, turnId }); });
    return Promise.resolve("sent");
  });
  const coordinator = new TaskExecutionCoordinator({ workspaceRoots: [process.cwd()] } as never,
    fixture.tasks, fixture.projects, fixture.rows, sessions as never);
  await coordinator.dispatch(); expect(sessions.acceptScheduled).toHaveBeenCalledTimes(101); fixture.db.close();
});
