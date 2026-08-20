import { EventEmitter } from "node:events";
import { SessionController } from "../../src/application/sessionController.js";
import { ompArguments } from "../../src/omp/supervisor.js";

const row = { id: "session", chatId: "-1", threadId: 2, projectId: "p", sessionId: null, sessionFile: null,
  title: "Test", state: "new", backend: null, model: null, thinking: "medium", maxTime: 3_600_000,
  childPid: null, lastActivity: 1, lastError: null } as const;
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
    { sessionId: "live", sessionFile: "live.jsonl", childPid: 321 }, "omp"]]);
  expect(controller.isActive("session")).toBe(true);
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
