import { EventEmitter } from "node:events";
import { SessionController } from "../../src/application/sessionController.js";
import { runDaemon, type DaemonRuntime } from "../../src/application/daemonLifecycle.js";
import type { TopicSessionRecord } from "../../src/persistence/sessions.js";

const row: TopicSessionRecord = { id: "session", chatId: "chat", threadId: 1, projectId: "project", sessionId: null,
  sessionFile: null, title: "Topic", state: "new", model: null, thinking: "medium",
  maxTime: 1_000, childPid: null, processStartedAt: null,
  processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
  lastActivity: 1, lastError: null };
const options = { cwd: process.cwd(), thinking: "medium", maxTimeMs: 1_000 };

function repository(states: unknown[][]) {
  return { updateState: (...args: unknown[]) => { states.push(args); }, markStarted: jest.fn(),
    updateIdentity: jest.fn(), find: () => row };
}
it("rejects new messages, cancels startup, and memoizes shutdown", async () => {
  let release!: (value: { sessionId: string; sessionFile: string }) => void;
  const startup = new Promise<{ sessionId: string; sessionFile: string }>((resolve) => { release = resolve; });
  const states: unknown[][] = []; const close = jest.fn(() => Promise.resolve());
  class Port extends EventEmitter { readonly backend = "omp" as const; start() { return startup; } close = close; }
  const repo = repository(states);
  const controller = new SessionController(repo as never, () => new Port() as never, 4, 10,
    undefined, "daemon", undefined, 20);
  const starting = controller.start(row, options);
  const first = controller.shutdown(); const second = controller.shutdown();
  expect(first).toBe(second);
  await expect(controller.accept("session", [] as never, options)).rejects.toThrow("shutting down");
  await first;
  expect(close).toHaveBeenCalled();
  expect(states.at(-1)).toEqual(["session", "failed", null, "Daemon shutdown during startup"]);
  release({ sessionId: "late", sessionFile: "late.jsonl" });
  await expect(starting).rejects.toThrow("startup cancelled");
  expect(repo.markStarted).not.toHaveBeenCalled();
});

it("forces every port after the graceful deadline and persists only afterwards", async () => {
  const events: string[] = []; const states: unknown[][] = [];
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl" }); }
    close() { events.push("close"); return new Promise<void>(() => undefined); }
    forceClose() { events.push("force"); return Promise.resolve(); }
  }
  const repo = repository(states);
  repo.updateState = (...args: unknown[]) => { events.push(`state:${String(args[1])}`); states.push(args); };
  const controller = new SessionController(repo as never, () => new Port() as never, 4, 10,
    undefined, "daemon", undefined, 10);
  await controller.start(row, options);
  await controller.shutdown();
  expect(events).toEqual(["state:starting", "close", "force", "state:resumable"]);
  expect(states.at(-1)).toEqual(["session", "resumable", null, "Daemon shutdown"]);
  expect(controller.isActive("session")).toBe(false);
});

it("drops queued turns and aborts an in-flight prompt", async () => {
  let release!: () => void; const prompt = new Promise<void>((resolve) => { release = resolve; });
  const abort = jest.fn(() => Promise.resolve()); const close = jest.fn(() => Promise.resolve());
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl" }); }
    prompt() { return prompt; } abort = abort; close = close;
  }
  const states: unknown[][] = []; const controller = new SessionController(
    repository(states) as never, () => new Port() as never, 4, 10, undefined, "daemon", undefined, 20);
  await controller.start(row, options);
  const first = controller.accept("session", [] as never);
  await Promise.resolve();
  await expect(controller.accept("session", [] as never)).resolves.toBe("queued");
  await controller.shutdown();
  expect(abort).toHaveBeenCalledTimes(1); expect(close).toHaveBeenCalled();
  release(); await first;
  expect(states.at(-1)?.[1]).toBe("resumable");
});

it("completes lifecycle transition and persists state when abort rejects during stop", async () => {
  let release!: () => void; const prompt = new Promise<void>((resolve) => { release = resolve; });
  const abort = jest.fn(() => Promise.reject(new Error("abort timed out")));
  const close = jest.fn(() => Promise.resolve());
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl" }); }
    prompt() { return prompt; } abort = abort; close = close;
  }
  const states: unknown[][] = []; const closedEvents: unknown[] = [];
  const controller = new SessionController(
    repository(states) as never, () => new Port() as never, 4, 10, undefined, "daemon", undefined, 20);
  controller.on("sessionClosed", (event) => closedEvents.push(event));
  await controller.start(row, options);
  const first = controller.accept("session", [] as never);
  await Promise.resolve();
  await expect(controller.stop("session")).rejects.toThrow("abort timed out");
  expect(abort).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  expect(controller.isActive("session")).toBe(false);
  expect(closedEvents).toHaveLength(1);
  expect(states.at(-1)).toEqual(["session", "resumable", null]);
  release(); await first.catch(() => undefined);
});

it("preserves process identity and rejects when forced shutdown fails", async () => {
  const states: unknown[][] = [];
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl", childPid: 4242 }); }
    close() { return new Promise<void>(() => undefined); }
    forceClose() { return Promise.reject(new Error("force close failed")); }
  }
  const repo = repository(states);
  repo.find = () => ({ ...row, childPid: 4242 });
  const controller = new SessionController(repo as never, () => new Port() as never, 4, 10,
    undefined, "daemon", undefined, 10);
  await controller.start(row, options);
  await expect(controller.shutdown()).rejects.toThrow("Session controller shutdown failed");
  expect(states.at(-1)).toEqual([
    "session", "failed", 4242,
    "Session session: agent termination was not confirmed after forced shutdown",
  ]);
  expect(controller.isActive("session")).toBe(true);
});

it("cleans up successful sessions while retaining failed session identity during partial shutdown failure", async () => {
  const states: unknown[][] = []; const closedSessions: string[] = [];
  class SuccessPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "s1", sessionFile: "s1.jsonl", childPid: 1001 }); }
    close() { return Promise.resolve(); }
  }
  class FailPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "s2", sessionFile: "s2.jsonl", childPid: 2002 }); }
    close() { return new Promise<void>(() => undefined); }
    forceClose() { return Promise.reject(new Error("force kill rejected")); }
  }
  const row1 = { ...row, id: "s1" }; const row2 = { ...row, id: "s2" };
  let createdCount = 0;
  const repo = {
    updateState: (...args: unknown[]) => { states.push(args); },
    markStarted: jest.fn(), updateIdentity: jest.fn(),
    find: (id: string) => (id === "s1" ? { ...row1, childPid: 1001 } : { ...row2, childPid: 2002 }),
  };
  const controller = new SessionController(repo as never, () => {
    createdCount += 1;
    return (createdCount === 1 ? new SuccessPort() : new FailPort()) as never;
  }, 4, 10, undefined, "daemon", undefined, 10);
  controller.on("sessionClosed", (event: { sessionId: string }) => closedSessions.push(event.sessionId));
  await controller.start(row1, options);
  await controller.start(row2, options);
  await expect(controller.shutdown()).rejects.toThrow("Session controller shutdown failed");
  expect(closedSessions).toEqual(["s1"]);
  expect(controller.isActive("s1")).toBe(false);
  expect(controller.isActive("s2")).toBe(true);
  expect(states).toContainEqual(["s1", "resumable", null, "Daemon shutdown"]);
  expect(states).toContainEqual([
    "s2", "failed", 2002,
    "Session s2: agent termination was not confirmed after forced shutdown",
  ]);
});

it("sets process.exitCode to 1 when agent shutdown fails during runDaemon", async () => {
  const originalExitCode = process.exitCode;
  process.exitCode = undefined;
  try {
    const db = { close: jest.fn() };
    const sessions = { shutdown: jest.fn(() => Promise.reject(new Error("unconfirmed shutdown"))) };
    const collab = { close: jest.fn(() => Promise.resolve()) };
    const scheduler = { stop: jest.fn(() => Promise.resolve()) };
    const runner = { stop: jest.fn(() => Promise.resolve()), task: () => Promise.resolve() };
    const runtime: DaemonRuntime = {
      db, sessions, collab, scheduler, runner,
      setReload: jest.fn(), startBackground: jest.fn(),
    };
    const logger = { info: jest.fn(), error: jest.fn() };
    await runDaemon(runtime, logger);
    expect(process.exitCode).toBe(1);
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalled();
  } finally {
    process.exitCode = originalExitCode;
  }
});
