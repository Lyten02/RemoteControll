import { LifecycleCommands } from "../../src/telegram/lifecycleCommands.js";

const row = { id: "-1:45", chatId: "-1", threadId: 45, projectId: "p", sessionId: null, sessionFile: null,
  title: "Project", state: "failed", model: null, thinking: "medium", maxTime: 3_600_000,
  childPid: null, lastActivity: 1, lastError: "startup failed" };
it("starts a fresh OMP context for an inactive failed topic", async () => {
  const starts: unknown[][] = [];
  const commands = new LifecycleCommands({} as never, { find: () => ({ id: "p", canonicalPath: "C:/Project" }) } as never,
    { byTopic: () => row } as never, { isActive: () => false, start: (...args: unknown[]) => {
      starts.push(args); return Promise.resolve({ sessionId: "new-session", sessionFile: "new.jsonl" }); } } as never, {} as never);
  await expect(commands.reset(-1n, 45)).resolves.toContain("OMP запущен");
  expect(starts).toHaveLength(1);
});
it("uses RPC new_session for an active topic", async () => {
  let reset = false;
  const commands = new LifecycleCommands({} as never, {} as never, { byTopic: () => row } as never,
    { isActive: () => true, reset: () => { reset = true; return Promise.resolve({ sessionId: "reset-session", sessionFile: "reset.jsonl" }); } } as never, {} as never);
  await expect(commands.reset(-1n, 45)).resolves.toContain("Новый контекст"); expect(reset).toBe(true);
});
it("replaces the topic and starts a clean agent context", async () => {
  const calls: string[] = []; let created: unknown;
  const sessions = { byTopic: () => row, create: (value: unknown) => { created = value; },
    updateState: (_id: string, state: string) => calls.push(`state:${state}`) };
  const controller = { stop: (id: string) => { calls.push(`stop:${id}`); return Promise.resolve(); },
    start: () => { calls.push("start"); return Promise.resolve({ sessionId: "fresh-session", sessionFile: "codex:fresh-session" }); } };
  const topics = { create: () => { calls.push("create-topic"); return Promise.resolve(99); },
    delete: (id: number) => { calls.push(`delete:${id}`); return Promise.resolve(); } };
  const commands = new LifecycleCommands({} as never, { find: () => ({ canonicalPath: "C:/Project" }) } as never,
    sessions as never, controller as never, topics);
  await expect(commands.clear(-1n, 45)).resolves.toEqual({ threadId: 99, sessionId: "fresh-session" });
  expect(created).toMatchObject({ id: "-1:99", threadId: 99, sessionId: null, state: "new" });
  expect(calls).toEqual(["stop:-1:45", "create-topic", "start", "delete:45", "state:archived"]);
});
