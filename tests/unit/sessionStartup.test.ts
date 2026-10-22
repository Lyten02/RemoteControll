import { EventEmitter } from "node:events";
import { SessionController } from "../../src/application/sessionController.js";
import { submitScheduled } from "../../src/application/sessionScheduled.js";
import { ompArguments } from "../../src/omp/supervisor.js";

const row = { id: "session", chatId: "-1", threadId: 2, projectId: "p", sessionId: null, sessionFile: null,
  title: "Test", state: "new", model: null, thinking: "medium", maxTime: 3_600_000,
  childPid: null, processStartedAt: null, processSessionIdentity: null,
  processExecutable: null, daemonInstanceId: null, lastActivity: 1, lastError: null } as const;
it("uses OMP-supported seconds for max time", () => {
  expect(ompArguments({ cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 }))
    .toContain("3600s");
});
it("persists failed state and closes the port when startup fails", async () => {
  const states: unknown[][] = []; let closed = false;
  class FailedPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.reject(new Error("bad startup")); }
    close() { closed = true; return Promise.resolve(); }
  }
  const repository = { updateState: (...args: unknown[]) => states.push(args), markStarted: () => undefined };
  const controller = new SessionController(repository as never, () => new FailedPort() as never, 4, 10);
  await expect(controller.start(row as never, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 }))
    .rejects.toThrow("bad startup");
  expect(closed).toBe(true); expect(states.at(-1)).toEqual(["session", "failed", null, "bad startup"]);
});
it("starts a fresh inactive topic before dispatching its first prompt", async () => {
  const states: unknown[][] = []; const prompts: unknown[][] = [];
  class FreshPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }); }
    prompt(values: unknown[]) { prompts.push(values); return Promise.resolve({ text: "done" }); }
    getState() { return Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const repository = {
    find: () => row,
    updateState: (...args: unknown[]) => states.push(args),
    updateIdentity: () => undefined,
    markStarted: () => undefined,
  };
  const controller = new SessionController(repository as never, () => new FreshPort() as never, 4, 10);
  await expect(controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000,
  })).resolves.toBe("sent");
  expect(prompts).toHaveLength(1);
  expect(states.map((values) => values[1])).toEqual(["starting", "running", "idle"]);
});
it("publishes exact per-turn usage deltas and final context", async () => {
  const snapshots = [
    { sessionId: "fresh", toolCalls: 4, premiumRequests: 2, cost: 0.1,
      tokens: { input: 100, output: 20, reasoning: 5, cacheRead: 30, cacheWrite: 0, total: 155 } },
    { sessionId: "fresh", toolCalls: 7, premiumRequests: 3, cost: 0.125,
      tokens: { input: 350, output: 90, reasoning: 25, cacheRead: 80, cacheWrite: 10, total: 555 } },
  ];
  class StatisticsPort extends EventEmitter {
    start() { return Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }); }
    prompt() { return Promise.resolve({ text: "done" }); }
    getSessionStats() { return Promise.resolve(snapshots.shift()!); }
    getState() {
      return Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl", tokensPerSecond: 42.5,
        contextUsage: { tokens: 50_000, contextWindow: 200_000, percent: 25 } });
    }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const repository = { find: () => row, updateState: jest.fn(), updateIdentity: jest.fn(),
    markStarted: jest.fn() };
  const controller = new SessionController(repository as never, () => new StatisticsPort() as never, 4, 10);
  const responses: Array<Record<string, unknown>> = [];
  controller.on("response", (event) => responses.push(event as Record<string, unknown>));
  await controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000,
  });
  expect(responses).toHaveLength(1);
  expect(responses[0]).toMatchObject({
    sessionId: "session", text: "done",
    statistics: {
      contextUsage: { tokens: 50_000, contextWindow: 200_000, percent: 25 },
      tokens: { input: 250, output: 70, reasoning: 20, cacheRead: 50, cacheWrite: 10, total: 400 },
      toolCalls: 3, premiumRequests: 1, tokensPerSecond: 42.5,
    },
  });
  expect((responses[0]?.statistics as { cost: number }).cost).toBeCloseTo(0.025);
  expect((responses[0]?.statistics as { elapsedMs: number }).elapsedMs).toBeGreaterThanOrEqual(0);
});


it("publishes terminal assistant errors found in OMP message history", async () => {
  class ErrorCompletionPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }); }
    prompt() { return Promise.resolve({}); }
    getState() { return Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }); }
    getMessagesPage() {
      return Promise.resolve({ messages: [{ role: "assistant", content: [], stopReason: "error",
        errorMessage: "Cloud Code Assist API error (429): quota exhausted", errorStatus: 429 }] });
    }
  }
  const repository = { find: () => row, updateState: () => undefined, updateIdentity: () => undefined,
    markStarted: () => undefined };
  const controller = new SessionController(repository as never, () => new ErrorCompletionPort() as never, 4, 10);
  const responses: unknown[] = []; controller.on("response", (event) => responses.push(event));
  await controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000,
  });
  expect(responses).toEqual([{ sessionId: "session", error: {
    message: "Cloud Code Assist API error (429): quota exhausted", status: 429,
  } }]);
});

it("resumes an inactive saved topic before dispatching its next message", async () => {
  const prompts: unknown[][] = []; const resumes: string[] = [];
  class SavedPort extends EventEmitter {
    readonly backend = "omp" as const;
    resume(options: { resumeFile: string }) {
      resumes.push(options.resumeFile);
      return Promise.resolve({ sessionId: "saved", sessionFile: "saved.jsonl" });
    }
    prompt(values: unknown[]) { prompts.push(values); return Promise.resolve({ text: "continued" }); }
    getState() { return Promise.resolve({ sessionId: "saved", sessionFile: "saved.jsonl" }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const saved = { ...row, sessionId: "saved", sessionFile: "saved.jsonl", state: "resumable" as const };
  const repository = { find: () => saved, updateState: () => undefined, updateIdentity: () => undefined,
    markStarted: () => undefined };
  const controller = new SessionController(repository as never, () => new SavedPort() as never, 4, 10);
  await expect(controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000,
    resumeFile: "saved.jsonl",
  })).resolves.toBe("sent");
  expect(resumes).toEqual(["saved.jsonl"]);
  expect(prompts).toHaveLength(1);
});

it("does not replace an inactive saved session without explicit backend cutover", async () => {
  const repository = { find: () => ({ ...row, sessionFile: "saved.jsonl" }) };
  const controller = new SessionController(repository as never, () => { throw new Error("must not start"); }, 4, 10);
  await expect(controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000,
  })).rejects.toThrow("нельзя возобновить выбранным агентом");
});
it("removes a failed port so the next message can resume the saved session", async () => {
  const states: unknown[][] = []; let closed = false; let created = 0;
  class FailedPromptPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "saved", sessionFile: "saved.jsonl" }); }
    prompt() { return Promise.reject(new Error("OMP agent stopped producing events")); }
    close() { closed = true; return Promise.resolve(); }
  }
  class ResumedPort extends EventEmitter {
    readonly backend = "omp" as const;
    resume() { return Promise.resolve({ sessionId: "saved", sessionFile: "saved.jsonl" }); }
    prompt() { return Promise.resolve({ text: "recovered" }); }
    getState() { return Promise.resolve({ sessionId: "saved", sessionFile: "saved.jsonl" }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const saved = { ...row, sessionId: "saved", sessionFile: "saved.jsonl", state: "failed" as const };
  const repository = { find: () => saved, updateIdentity: () => undefined, markStarted: () => undefined,
    updateState: (...args: unknown[]) => states.push(args) };
  const controller = new SessionController(repository as never, () => {
    created += 1; return (created === 1 ? new FailedPromptPort() : new ResumedPort()) as never;
  }, 4, 10);
  await controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 });
  await expect(controller.accept("session", [] as never)).rejects.toThrow("stopped producing events");
  expect(closed).toBe(true); expect(controller.isActive("session")).toBe(false);
  expect(states.at(-1)?.[1]).toBe("failed");
  await expect(controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000,
    resumeFile: "saved.jsonl",
  })).resolves.toBe("sent");
});

it("persists complete startup state before publishing the active port", async () => {
  const persisted: unknown[][] = [];
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl", childPid: 321 }); }
    close() { return Promise.resolve(); }
  }
  const repository = { updateState: () => undefined, markStarted: (...args: unknown[]) => {
    expect(controller.isActive("session")).toBe(false); persisted.push(args);
  } };
  const controller = new SessionController(repository as never, () => new Port() as never, 4, 10);
  await controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 });
  expect(persisted).toEqual([["session",
    { sessionId: "live", sessionFile: "live.jsonl", childPid: 321 }]]);
  expect(controller.isActive("session")).toBe(true);
});

it("persists an OS-verified process fingerprint before publishing startup", async () => {
  const calls: string[] = []; let handler!: (event: { type: "spawn"; pid: number }) => Promise<void>;
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    setProcessLifecycleHandler(value: typeof handler) { handler = value; }
    async start() {
      await handler({ type: "spawn", pid: 321 }); calls.push("spawn-recorded");
      return { sessionId: "live", sessionFile: "live.jsonl" };
    }
    close() { return Promise.resolve(); }
  }
  const repository = { updateState: () => undefined,
    claimProcess: (_id: string, owner: { daemonInstanceId: string; executable: string }) => {
      expect(owner).toMatchObject({ daemonInstanceId: "daemon-1", executable: process.execPath }); calls.push("claim");
    },
    markStarted: (_id: string, state: { childPid?: number }) => {
      expect(state.childPid).toBe(321); calls.push("started");
    } };
  const controller = new SessionController(repository as never, () => new Port() as never, 4, 10,
    undefined, "daemon-1", () => Promise.resolve({ pid: 321, startedAt: "token", executable: process.execPath }));
  await controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 });
  expect(calls).toEqual(["claim", "spawn-recorded", "started"]);
});

it("claims a process spawned after startup with the current agent identity", async () => {
  let handler!: (event: { type: "spawn"; pid: number }) => Promise<void>; let identity: string | undefined;
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    setProcessLifecycleHandler(value: typeof handler) { handler = value; }
    start() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl" }); }
    async prompt() { await handler({ type: "spawn", pid: 654 }); return { text: "done" }; }
    getState() { return Promise.resolve({ sessionId: "live", sessionFile: "live.jsonl" }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const repository = { find: () => row, updateState: () => undefined, updateIdentity: () => undefined,
    markStarted: () => undefined, claimProcess: (_id: string, owner: { sessionIdentity: string }) => {
      identity = owner.sessionIdentity;
    } };
  const controller = new SessionController(repository as never, () => new Port() as never, 4, 10,
    undefined, "daemon-1", (pid) => Promise.resolve({ pid, startedAt: "token", executable: process.execPath }));
  await controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 });
  await controller.accept("session", [] as never);
  expect(identity).toBe("live");
});

it("keeps a fresh OMP session starting without persisting a resumable identity", async () => {
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: null, sessionFile: null, lifecycle: "starting" as const }); }
  }
  const markStarted = jest.fn(); const markStarting = jest.fn();
  const repository = { updateState: jest.fn(), markStarted, markStarting };
  const controller = new SessionController(repository as never, () => new Port() as never, 4, 10);
  await expect(controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 }))
    .resolves.toEqual({ sessionId: null, sessionFile: null, lifecycle: "starting" });
  expect(markStarted).not.toHaveBeenCalled();
  expect(markStarting).toHaveBeenCalledWith("session", null);
});

it.each(["start", "resume"] as const)("closes an uncommitted port when %s persistence fails", async (method) => {
  let closed = false;
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "saved", sessionFile: "saved.jsonl", childPid: 456 }); }
    resume() { return this.start(); }
    close() { closed = true; return Promise.resolve(); }
  }
  const repository = { updateState: () => undefined, markStarted: () => { throw new Error("database unavailable"); } };
  const controller = new SessionController(repository as never, () => new Port() as never, 4, 10);
  const launch = method === "start"
    ? controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 })
    : controller.resumeExisting({ ...row, sessionId: "saved", sessionFile: "saved.jsonl" }, {
      cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000, resumeFile: "saved.jsonl",
    });
  await expect(launch).rejects.toThrow("database unavailable");
  expect(closed).toBe(true); expect(controller.isActive("session")).toBe(false);
});

it.each(["start", "resume"] as const)("cancels an in-flight %s before stop completes", async (method) => {
  let release!: (state: { sessionId: string; sessionFile: string; childPid: number }) => void;
  const startup = new Promise<{ sessionId: string; sessionFile: string; childPid: number }>((resolve) => { release = resolve; });
  const states: unknown[][] = []; const markStarted = jest.fn(); const close = jest.fn(() => Promise.resolve());
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return startup; }
    resume() { return startup; }
    close = close;
  }
  const repository = { updateState: (...args: unknown[]) => states.push(args), markStarted };
  const controller = new SessionController(repository as never, () => new Port() as never, 4, 10);
  const launch = method === "start"
    ? controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 })
    : controller.resumeExisting({ ...row, sessionId: "saved", sessionFile: "saved.jsonl" }, {
      cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000, resumeFile: "saved.jsonl",
    });
  const rejected = expect(launch).rejects.toThrow("startup cancelled");
  let stopCompleted = false; const stopping = controller.stop("session").then(() => { stopCompleted = true; });
  await Promise.resolve(); expect(stopCompleted).toBe(false);
  release({ sessionId: "saved", sessionFile: "saved.jsonl", childPid: 987 });
  await rejected; await stopping;
  expect(close).toHaveBeenCalledTimes(1); expect(markStarted).not.toHaveBeenCalled();
  expect(controller.isActive("session")).toBe(false);
  expect(states).toEqual([["session", "starting", null]]);
});

it("does not reactivate an archived session from an ordinary message", async () => {
  const archived = { ...row, state: "archived" as const, sessionId: "saved", sessionFile: "saved.jsonl" };
  const controller = new SessionController({ find: () => archived } as never,
    () => { throw new Error("must not create a port"); }, 4, 10);
  await expect(controller.accept("session", [] as never, {
    cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000, resumeFile: "saved.jsonl",
  })).rejects.toThrow("не запущена");
});

it("waits for an in-flight start and closes the resulting port", async () => {
  let release!: (value: { sessionId: string; sessionFile: string }) => void; let closed = false;
  class StartingPort extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return new Promise<{ sessionId: string; sessionFile: string }>((resolve) => { release = resolve; }); }
    close() { closed = true; return Promise.resolve(); }
  }
  const repository = { updateState: jest.fn(), markStarted: jest.fn() };
  const controller = new SessionController(repository as never, () => new StartingPort() as never, 4, 10);
  const starting = controller.start(row, { cwd: "C:/Project", thinking: "medium", maxTimeMs: 3_600_000 });
  const stopping = controller.stop("session");
  expect(closed).toBe(false);
  release({ sessionId: "started", sessionFile: "started.jsonl" });
  await expect(starting).rejects.toThrow("startup cancelled");
  await stopping;
  expect(closed).toBe(true);
  expect(controller.isActive("session")).toBe(false);
});

it("rejects a scheduled submission whose terminal response carries a provider error", async () => {
  const events = new EventEmitter();
  await expect(submitScheduled(events, "session", "turn", () => {
    events.emit("response", { sessionId: "session", turnId: "turn", error: new Error("quota") });
    return Promise.resolve("sent");
  })).rejects.toThrow("quota");
  expect(events.listenerCount("response")).toBe(0);
});

it("waits for the exact terminal event when a scheduled turn enters the runtime queue", async () => {
  const events = new EventEmitter(); let settled = false;
  const pending = submitScheduled(events, "session", "queued-turn", () => Promise.resolve("queued"))
    .then((result) => { settled = true; return result; });
  await new Promise((resolve) => setImmediate(resolve)); expect(settled).toBe(false);
  events.emit("response", { sessionId: "other", turnId: "queued-turn" });
  expect(settled).toBe(false);
  events.emit("response", { sessionId: "session", turnId: "queued-turn" });
  await expect(pending).resolves.toBe("queued");
  expect(events.listenerCount("response")).toBe(0);
  expect(events.listenerCount("responseError")).toBe(0);
  expect(events.listenerCount("sessionClosed")).toBe(0);
});
