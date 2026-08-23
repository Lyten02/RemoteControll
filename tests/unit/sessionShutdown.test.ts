import { EventEmitter } from "node:events";
import { SessionController } from "../../src/application/sessionController.js";

const row = { id: "session", chatId: "chat", threadId: 1, projectId: "project", sessionId: null,
  sessionFile: null, title: "Topic", state: "new", model: null, thinking: "medium",
  maxTime: 1_000, childPid: null, processStartedAt: null,
  processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
  lastActivity: 1, lastError: null } as const;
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
