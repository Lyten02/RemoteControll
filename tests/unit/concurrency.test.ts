import { EventEmitter } from "node:events";
import { SessionController } from "../../src/application/sessionController.js";
import type { InboundEnvelope } from "../../src/telegram/inboundEnvelope.js";

const options = (cwd: string) => ({ cwd, thinking: "medium", maxTimeMs: 1_000 });
const envelope = (text: string, threadId = 1): InboundEnvelope => ({
  ownerId: 1n, chatId: -1001n, threadId, messageId: threadId, text,
  sender: { id: 1, first_name: "User" }, attachments: [],
});
const record = (id: string) => ({ id, chatId: "-1001", threadId: Number(id.replace(/\D/g, "")) || 1,
  projectId: "p", sessionId: null, sessionFile: null, title: id, state: "new" as const,
  model: null, thinking: "medium", maxTime: 1_000, childPid: null,
  processStartedAt: null, processSessionIdentity: null, processExecutable: null,
  daemonInstanceId: null, lastActivity: 1, lastError: null });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

it("starts one agent for simultaneous first messages in the same topic", async () => {
  let starts = 0; const prompts: string[] = [];
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    async start() { starts += 1; await tick(); return { sessionId: "s", sessionFile: "s.jsonl" }; }
    async prompt(content: string[]) { prompts.push(content[0]!); await tick(); return { text: "ok" }; }
    getState() { return Promise.resolve({ sessionId: "s", sessionFile: "s.jsonl" }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const repository = { find: () => record("topic1"), updateState: () => undefined,
    updateIdentity: () => undefined, markStarted: () => undefined };
  const controller = new SessionController(repository as never, () => new Port() as never, 100, 100);
  await Promise.all([
    controller.accept("topic1", [envelope("first")], options("topic1")),
    controller.accept("topic1", [envelope("second")], options("topic1")),
  ]);
  await tick();
  expect(starts).toBe(1);
  expect(prompts).toHaveLength(2);
});

it("keeps messages ordered inside one topic", async () => {
  const prompts: string[] = []; let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    start() { return Promise.resolve({ sessionId: "s", sessionFile: "s.jsonl" }); }
    async prompt(content: string[]) {
      prompts.push(content[0]!);
      if (prompts.length === 1) await firstGate;
      return { text: "ok" };
    }
    getState() { return Promise.resolve({ sessionId: "s", sessionFile: "s.jsonl" }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const repository = { find: () => record("topic1"), updateState: () => undefined,
    updateIdentity: () => undefined, markStarted: () => undefined };
  const controller = new SessionController(repository as never, () => new Port() as never, 100, 100);
  await controller.start(record("topic1"), options("topic1"));
  const first = controller.accept("topic1", [envelope("first")]);
  await tick();
  await expect(controller.accept("topic1", [envelope("second")], { ...options("topic1"), queueId: "second" }))
    .resolves.toBe("queued");
  await expect(controller.accept("topic1", [envelope("third")], { ...options("topic1"), queueId: "third" }))
    .resolves.toBe("queued");
  expect(controller.removeQueued("topic1", "second")).toBe(true);
  expect(controller.removeQueued("topic1", "missing")).toBe(false);
  expect(prompts).toHaveLength(1);
  releaseFirst(); await first; await tick();
  expect(prompts[0]).toContain("first");
  expect(prompts[1]).toContain("third");
});

it("processes one hundred independent topics concurrently", async () => {
  const records = new Map(Array.from({ length: 100 }, (_, index) => {
    const id = `topic${index + 1}`; return [id, record(id)] as const;
  }));
  let running = 0; let peak = 0; let entered = 0; let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  class Port extends EventEmitter {
    readonly backend = "omp" as const;
    private id = "";
    start(start: { cwd: string }) { this.id = start.cwd; return Promise.resolve({ sessionId: this.id, sessionFile: `${this.id}.jsonl` }); }
    async prompt() {
      running += 1; entered += 1; peak = Math.max(peak, running);
      if (entered === 100) release();
      await gate; running -= 1; return { text: "ok" };
    }
    getState() { return Promise.resolve({ sessionId: this.id, sessionFile: `${this.id}.jsonl` }); }
    getMessagesPage() { return Promise.resolve({ messages: [] }); }
  }
  const repository = { find: (id: string) => records.get(id), updateState: () => undefined,
    updateIdentity: () => undefined, markStarted: () => undefined };
  const controller = new SessionController(repository as never, () => new Port() as never, 100, 100);
  await Promise.all([...records.keys()].map((id, index) =>
    controller.accept(id, [envelope(id, index + 1)], options(id))));
  expect(peak).toBe(100);
});
