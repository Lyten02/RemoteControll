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
it("starts the replacement before stopping and archiving the old topic", async () => {
  const calls: string[] = []; let created: unknown;
  const sessions = { byTopic: () => row, create: (value: unknown) => { calls.push("create-record"); created = value; },
    updateState: (id: string, state: string) => calls.push(`state:${id}:${state}`) };
  const controller = {
    stop: (id: string) => { calls.push(`stop:${id}`); return Promise.resolve(); },
    start: (value: { id: string }) => {
      calls.push(`start:${value.id}`); return Promise.resolve({ sessionId: "fresh-session", sessionFile: "fresh.jsonl" });
    }
  };
  const topics = { create: () => { calls.push("create-topic"); return Promise.resolve(99); },
    controls: (id: number) => { calls.push(`controls:${id}`); return Promise.resolve(); },
    close: jest.fn(() => Promise.resolve()),
    delete: (id: number) => { calls.push(`delete:${id}`); return Promise.resolve(); } };
  const commands = new LifecycleCommands({} as never, { find: () => ({ canonicalPath: "C:/Project" }) } as never,
    sessions as never, controller as never, topics);
  await expect(commands.clear(-1n, 45)).resolves.toEqual({ threadId: 99, sessionId: "fresh-session" });
  expect(created).toMatchObject({ id: "-1:99", threadId: 99, sessionId: null, state: "new" });
  expect(calls).toEqual(["create-topic", "create-record", "controls:99", "start:-1:99", "stop:-1:45",
    "delete:45", "state:-1:45:archived"]);
});

it("leaves the old session running when replacement topic creation fails", async () => {
  const stop = jest.fn(() => Promise.resolve()); const start = jest.fn();
  const createRecord = jest.fn(); const updateState = jest.fn(); const deleteTopic = jest.fn();
  const commands = new LifecycleCommands({} as never, { find: () => ({ canonicalPath: "C:/Project" }) } as never,
    { byTopic: () => row, create: createRecord, updateState } as never, { stop, start } as never,
    { create: () => Promise.reject(new Error("topic failed")), controls: jest.fn(), close: jest.fn(), delete: deleteTopic });
  await expect(commands.clear(-1n, 45)).rejects.toThrow("topic failed");
  expect(stop).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled();
  expect(createRecord).not.toHaveBeenCalled(); expect(deleteTopic).not.toHaveBeenCalled();
  expect(updateState).not.toHaveBeenCalled();
});

it("removes a failed replacement without stopping the old session", async () => {
  const calls: string[] = [];
  const sessions = { byTopic: () => row, create: () => calls.push("create-record"),
    updateState: (id: string, state: string) => calls.push(`state:${id}:${state}`) };
  const controller = {
    start: () => { calls.push("start"); return Promise.reject(new Error("start failed")); },
    stop: (id: string) => { calls.push(`stop:${id}`); return Promise.resolve(); }
  };
  const topics = { create: () => { calls.push("create-topic"); return Promise.resolve(99); },
    controls: (id: number) => { calls.push(`controls:${id}`); return Promise.resolve(); },
    close: jest.fn(() => Promise.resolve()),
    delete: (id: number) => { calls.push(`delete:${id}`); return Promise.resolve(); } };
  const commands = new LifecycleCommands({} as never, { find: () => ({ canonicalPath: "C:/Project" }) } as never,
    sessions as never, controller as never, topics);
  await expect(commands.clear(-1n, 45)).rejects.toThrow("start failed");
  expect(calls).toEqual(["create-topic", "create-record", "controls:99", "start", "stop:-1:99", "delete:99",
    "state:-1:99:archived"]);
});

it("rejects a concurrent clear reservation for the same topic", async () => {
  let release!: (threadId: number) => void;
  const topic = new Promise<number>((resolve) => { release = resolve; });
  const commands = new LifecycleCommands({} as never, { find: () => ({ canonicalPath: "C:/Project" }) } as never,
    { byTopic: () => row, create: jest.fn(), updateState: jest.fn() } as never,
    { start: () => Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }),
      stop: () => Promise.resolve() } as never,
    { create: () => topic, controls: () => Promise.resolve(), close: jest.fn(() => Promise.resolve()),
      delete: () => Promise.resolve() });
  const first = commands.clear(-1n, 45);
  await expect(commands.clear(-1n, 45)).rejects.toThrow("уже выполняется");
  release(99);
  await expect(first).resolves.toEqual({ threadId: 99, sessionId: "fresh" });
});

it("stops the process, closes the topic and archives its retained session", async () => {
  const calls: string[] = [];
  const sessions = { byTopic: () => row,
    updateState: (id: string, state: string) => calls.push(`state:${id}:${state}`) };
  const topics = { create: jest.fn(), controls: jest.fn(), delete: jest.fn(),
    close: (id: number) => { calls.push(`close:${id}`); return Promise.resolve(); } };
  const commands = new LifecycleCommands({} as never, {} as never, sessions as never,
    { stop: (id: string) => { calls.push(`stop:${id}`); return Promise.resolve(); } } as never, topics);
  await commands.archive(-1n, 45);
  expect(calls).toEqual(["stop:-1:45", "close:45", "state:-1:45:archived"]);
  expect(topics.delete).not.toHaveBeenCalled();
});

it("does not archive the session when closing its topic fails", async () => {
  const updateState = jest.fn();
  const commands = new LifecycleCommands({} as never, {} as never,
    { byTopic: () => row, updateState } as never, { stop: () => Promise.resolve() } as never,
    { create: jest.fn(), controls: jest.fn(), close: () => Promise.reject(new Error("close failed")), delete: jest.fn() });
  await expect(commands.archive(-1n, 45)).rejects.toThrow("close failed");
  expect(updateState).not.toHaveBeenCalled();
});

it("does not delete or archive the old topic until clear finishes its stop", async () => {
  let releaseStop!: () => void; let reportStop!: () => void;
  const stopped = new Promise<void>((resolve) => { releaseStop = resolve; });
  const stopCalled = new Promise<void>((resolve) => { reportStop = resolve; });
  const deleteTopic = jest.fn(() => Promise.resolve()); const updateState = jest.fn();
  const commands = new LifecycleCommands({} as never,
    { find: () => ({ canonicalPath: "C:/Project" }) } as never,
    { byTopic: () => row, create: jest.fn(), updateState } as never,
    { start: () => Promise.resolve({ sessionId: "fresh", sessionFile: "fresh.jsonl" }),
      stop: () => { reportStop(); return stopped; } } as never,
    { create: () => Promise.resolve(99), controls: () => Promise.resolve(), close: jest.fn(), delete: deleteTopic });
  const clearing = commands.clear(-1n, 45); await stopCalled;
  expect(deleteTopic).not.toHaveBeenCalled(); expect(updateState).not.toHaveBeenCalled();
  releaseStop(); await expect(clearing).resolves.toEqual({ threadId: 99, sessionId: "fresh" });
  expect(deleteTopic).toHaveBeenCalledWith(45); expect(updateState).toHaveBeenCalledWith("-1:45", "archived", null);
});
