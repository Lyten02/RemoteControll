import { EventEmitter } from "node:events";
import Database from "better-sqlite3";
import { migrate } from "../../src/persistence/migrations.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { ScheduledTaskRepository } from "../../src/persistence/scheduledTasks.js";
import { nextScheduledAt } from "../../src/application/scheduleTime.js";
import { ScheduledTaskScheduler } from "../../src/application/scheduledTaskScheduler.js";
import { ScheduledTaskService } from "../../src/application/scheduledTaskService.js";

const epoch = (value: string) => Date.parse(value);
it("calculates one-time and recurring schedules in the selected timezone", () => {
  expect(nextScheduledAt({ kind: "once", date: "2026-08-23", localTime: "09:30" }, "Europe/Moscow",
    epoch("2026-08-22T00:00:00Z"))).toBe(epoch("2026-08-23T06:30:00Z"));
  expect(nextScheduledAt({ kind: "daily", localTime: "09:30" }, "Europe/Moscow",
    epoch("2026-08-23T07:00:00Z"))).toBe(epoch("2026-08-24T06:30:00Z"));
  expect(nextScheduledAt({ kind: "weekly", weekdays: [1, 3], localTime: "10:00" }, "Europe/Moscow",
    epoch("2026-08-24T08:00:00Z"))).toBe(epoch("2026-08-26T07:00:00Z"));
  expect(nextScheduledAt({ kind: "monthly", day: 31, localTime: "08:00" }, "Europe/Moscow",
    epoch("2026-09-01T00:00:00Z"))).toBe(epoch("2026-10-31T05:00:00Z"));
});

it("skips a nonexistent DST time instead of shifting the requested wall time", () => {
  expect(nextScheduledAt({ kind: "daily", localTime: "02:30" }, "America/New_York",
    epoch("2026-03-08T05:00:00Z"))).toBe(epoch("2026-03-09T06:30:00Z"));
});

it("claims one missed occurrence and schedules the next occurrence after current time", () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  new ProjectRepository(db).create({ id: "p", displayName: "P", canonicalPath: "/p", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const tasks = new ScheduledTaskRepository(db); const now = epoch("2026-08-22T10:00:00Z");
  tasks.create({ id: "t", name: "T", schedule: { kind: "daily", localTime: "09:00" }, timezone: "UTC",
    titleTemplate: "{task}", enabled: true, catchUp: true, nextRunAt: epoch("2026-08-19T09:00:00Z"), createdAt: 1, updatedAt: 1 },
  [{ taskId: "t", projectId: "p", prompt: "go" }]);
  const claim = tasks.claimDue(now, (task, dueAt, at) => ({ dueAt, nextRunAt: nextScheduledAt(task.schedule, task.timezone, at) }));
  expect(claim?.dueAt).toBe(epoch("2026-08-19T09:00:00Z"));
  expect(tasks.find("t")?.nextRunAt).toBe(epoch("2026-08-23T09:00:00Z"));
});

it("runs claimed targets once and waits for active execution during shutdown", async () => {
  jest.useFakeTimers(); const claim = { task: { id: "t", name: "T", schedule: { kind: "once" as const,
    date: "2026-08-22", localTime: "12:00" }, timezone: "UTC", titleTemplate: "{task}", enabled: false,
    catchUp: true, nextRunAt: null, createdAt: 1, updatedAt: 1 }, targets: [], dueAt: 100 };
  let claimed = false; let release!: () => void; const execution = new Promise<void>((resolve) => { release = resolve; });
  const repository = { normalizeDueAtStartup: () => 0, nextDueAt: () => 100,
    claimDue: () => claimed ? undefined : (claimed = true, claim) };
  const service = { onChanged: () => undefined, execute: jest.fn(() => execution) };
  const scheduler = new ScheduledTaskScheduler(repository as never, service as never, () => undefined, () => 100);
  scheduler.start(); await jest.advanceTimersByTimeAsync(0); expect(service.execute).toHaveBeenCalledTimes(1);
  const stopping = scheduler.stop(); let stopped = false; void stopping.then(() => { stopped = true; });
  await Promise.resolve(); expect(stopped).toBe(false); release(); await stopping; expect(stopped).toBe(true); jest.useRealTimers();
});

it("creates independent chats with project-specific prompts and records partial failures", async () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); const projects = new ProjectRepository(db);
  for (const id of ["a", "b"]) projects.create({ id, displayName: id, canonicalPath: `/${id}`, origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const repository = new ScheduledTaskRepository(db); const sent: Array<[string, string]> = [];
  const commands = { createChat: jest.fn((projectId: string) => projectId === "b"
    ? Promise.reject(new Error("Telegram unavailable"))
    : Promise.resolve({ project: projects.find(projectId), row: { id: `session-${projectId}` } })) };
  const sessions = { acceptScheduled: jest.fn((id: string, prompt: string) => {
    sent.push([id, prompt]); return Promise.resolve("sent");
  }) };
  const service = new ScheduledTaskService(repository, projects, commands as never, sessions as never);
  const task = service.save({ name: "Reports", schedule: { kind: "daily", localTime: "09:00" }, timezone: "UTC",
    titleTemplate: "{task} — {date} {time}", catchUp: true,
    targets: [{ projectId: "a", prompt: "Prompt A" }, { projectId: "b", prompt: "Prompt B" }] });
  await expect(service.runNow(task.id)).rejects.toThrow("Telegram unavailable");
  expect(commands.createChat).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(1); expect(sent[0]?.[1]).toContain("Prompt A");
  const statuses = db.prepare("SELECT project_id AS projectId,status FROM scheduled_task_runs ORDER BY project_id").all();
  expect(statuses).toEqual([{ projectId: "a", status: "completed" }, { projectId: "b", status: "failed" }]);
});

it("catches up today's flexible daily run after restart", async () => {
  jest.useFakeTimers(); const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  new ProjectRepository(db).create({ id: "p", displayName: "P", canonicalPath: "/p", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const repository = new ScheduledTaskRepository(db); const now = epoch("2026-08-22T10:00:00Z");
  repository.create({ id: "flex", name: "Flexible", schedule: { kind: "daily", localTime: "07:00" },
    timezone: "UTC", titleTemplate: "{task}", enabled: true, catchUp: true,
    nextRunAt: epoch("2026-08-21T07:00:00Z"), createdAt: 1, updatedAt: 1 },
  [{ taskId: "flex", projectId: "p", prompt: "go" }]);
  repository.create({ id: "strict", name: "Strict", schedule: { kind: "daily", localTime: "07:00" },
    timezone: "UTC", titleTemplate: "{task}", enabled: true, catchUp: false,
    nextRunAt: epoch("2026-08-21T07:00:00Z"), createdAt: 1, updatedAt: 1 },
  [{ taskId: "strict", projectId: "p", prompt: "strict" }]);
  const execute = jest.fn(() => Promise.resolve()); const service = { onChanged: () => undefined, execute };
  const scheduler = new ScheduledTaskScheduler(repository, service as never, () => undefined, () => now);
  scheduler.start(); await jest.advanceTimersByTimeAsync(0);
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ dueAt: epoch("2026-08-22T07:00:00Z") }));
  expect(execute).toHaveBeenCalledTimes(1);
  expect(repository.find("flex")?.nextRunAt).toBe(epoch("2026-08-23T07:00:00Z"));
  expect(repository.find("strict")?.nextRunAt).toBe(epoch("2026-08-23T07:00:00Z"));
  await scheduler.stop(); jest.useRealTimers();
});

it("waits until today's flexible start time instead of catching up yesterday early", async () => {
  jest.useFakeTimers(); const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  new ProjectRepository(db).create({ id: "p", displayName: "P", canonicalPath: "/p", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const repository = new ScheduledTaskRepository(db); const before = epoch("2026-08-22T06:00:00Z");
  const base = { schedule: { kind: "daily" as const, localTime: "07:00" }, timezone: "UTC",
    titleTemplate: "{task}", enabled: true, nextRunAt: epoch("2026-08-21T07:00:00Z"), createdAt: 1, updatedAt: 1 };
  repository.create({ ...base, id: "strict", name: "Strict", catchUp: false }, [{ taskId: "strict", projectId: "p", prompt: "strict" }]);
  repository.create({ ...base, id: "flex", name: "Flexible", catchUp: true }, [{ taskId: "flex", projectId: "p", prompt: "flex" }]);
  const execute = jest.fn(() => Promise.resolve()); const scheduler = new ScheduledTaskScheduler(repository,
    { onChanged: () => undefined, execute } as never, () => undefined, () => before);
  scheduler.start(); await jest.advanceTimersByTimeAsync(0);
  expect(execute).not.toHaveBeenCalled();
  expect(repository.find("strict")?.nextRunAt).toBe(epoch("2026-08-22T07:00:00Z"));
  expect(repository.find("flex")?.nextRunAt).toBe(epoch("2026-08-22T07:00:00Z"));
  await scheduler.stop(); jest.useRealTimers();
});

it("shows scheduled progress, forwards agent stages, and removes the indicator after completion", async () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "P", canonicalPath: "/p", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const repository = new ScheduledTaskRepository(db);
  const commands = { createChat: async (_projectId: string, _title: string, onPrepared: (row: { id: string; threadId: number }) => Promise<void>) => {
    const row = { id: "session", threadId: 77 }; await onPrepared(row); return { project: projects.find("p"), row };
  } };
  const sessions = new EventEmitter() as EventEmitter & { acceptScheduled: jest.Mock };
  sessions.acceptScheduled = jest.fn((sessionId: string) => {
    sessions.emit("agentEvent", { sessionId, event: { type: "tool_execution_start", toolName: "grep" } });
    return Promise.resolve("sent");
  });
  const progress = { turn: jest.fn(), start: jest.fn(() => Promise.resolve()), progress: jest.fn(),
    finish: jest.fn(() => Promise.resolve()) };
  const service = new ScheduledTaskService(repository, projects, commands as never, sessions as never, () => progress);
  const task = service.save({ name: "Progress", schedule: { kind: "daily", localTime: "09:00" }, timezone: "UTC",
    titleTemplate: "{task}", catchUp: true, targets: [{ projectId: "p", prompt: "go" }] });
  await service.runNow(task.id);
  expect(progress.turn).toHaveBeenCalledWith(expect.any(String)); expect(progress.start).toHaveBeenCalled();
  expect(progress.progress).toHaveBeenCalledWith({ type: "tool_execution_start", toolName: "grep" });
  expect(sessions.acceptScheduled).toHaveBeenCalledWith("session", expect.stringContaining("go"), expect.any(String));
  expect(progress.finish).toHaveBeenCalledWith("Задача по времени выполнена.", expect.anything());
  expect(sessions.listenerCount("agentEvent")).toBe(0);
});

it("retains a scheduled startup error in the topic indicator and run history", async () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db); const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "P", canonicalPath: "/p", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const repository = new ScheduledTaskRepository(db);
  const commands = { createChat: async (_projectId: string, _title: string,
    onPrepared: (row: { id: string; threadId: number }) => Promise<void>) => {
    const row = { id: "session", threadId: 77 }; await onPrepared(row); throw new Error("startup cwd is missing");
  } };
  const sessions = new EventEmitter();
  const progress = { turn: jest.fn(), start: jest.fn(() => Promise.resolve()), progress: jest.fn(),
    finish: jest.fn(() => Promise.resolve()) };
  const service = new ScheduledTaskService(repository, projects, commands as never, sessions as never, () => progress);
  const task = service.save({ name: "Failure", schedule: { kind: "daily", localTime: "09:00" }, timezone: "UTC",
    titleTemplate: "{task}", catchUp: true, targets: [{ projectId: "p", prompt: "go" }] });
  await expect(service.runNow(task.id)).rejects.toThrow("startup cwd is missing");
  expect(progress.finish).toHaveBeenCalledWith(expect.stringContaining("startup cwd is missing"), expect.anything());
  expect(db.prepare("SELECT status,error FROM scheduled_task_runs").get())
    .toEqual({ status: "failed", error: "startup cwd is missing" });
});

it("deletes finished topics from previous runs of the same task and project", async () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "P", canonicalPath: "/p", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const repository = new ScheduledTaskRepository(db);
  const commands = { createChat: jest.fn(() => Promise.resolve({
    project: projects.find("p"), row: { id: "new-session", threadId: 2 },
  })) };
  const sessions = { acceptScheduled: jest.fn(() => Promise.resolve()) };
  const deleted: string[] = [];
  const service = new ScheduledTaskService(repository, projects, commands as never, sessions as never,
    undefined, (sessionId) => { deleted.push(sessionId); return Promise.resolve(true); });
  const task = service.save({ name: "Cleanup", schedule: { kind: "daily", localTime: "09:00" },
    timezone: "UTC", titleTemplate: "{task}", catchUp: true,
    targets: [{ projectId: "p", prompt: "go" }] });
  repository.recordResult(task.id, "p", 1, "completed", "old-completed", null);
  repository.recordResult(task.id, "p", 2, "failed", "old-failed", "failure");
  await service.runNow(task.id);
  expect(deleted.sort()).toEqual(["old-completed", "old-failed"]);
  expect(commands.createChat).toHaveBeenCalledWith("p", expect.any(String), expect.any(Function), "scheduled");
});
