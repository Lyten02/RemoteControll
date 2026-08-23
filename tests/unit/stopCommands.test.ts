import { LifecycleCommands } from "../../src/telegram/lifecycleCommands.js";

const row = (threadId: number) => ({ id: `-1:${threadId}`, chatId: "-1", threadId, projectId: "p", sessionId: "s",
  sessionFile: "s.jsonl", title: "Topic", state: "idle", model: null, thinking: "medium",
  maxTime: 1000, childPid: 1, lastActivity: 1, lastError: null });
it("stops and deletes only the current topic", async () => {
  const stopped: string[] = []; const deleted: number[] = []; const states: string[] = [];
  const lifecycle = new LifecycleCommands({} as never, {} as never,
    { byTopic: () => row(45), updateState: (_id: string, state: string) => states.push(state) } as never,
    { stop: (id: string) => { stopped.push(id); return Promise.resolve(); } } as never,
    { create: () => Promise.resolve(99), controls: () => Promise.resolve(), close: jest.fn(),
      delete: (id: number) => { deleted.push(id); return Promise.resolve(); } });
  await lifecycle.stop(-1n, 45);
  expect(stopped).toEqual(["-1:45"]); expect(deleted).toEqual([45]); expect(states).toEqual(["archived"]);
});
it("stops and deletes every registered topic while continuing after a failure", async () => {
  const stopped: string[] = []; const deleted: number[] = [];
  const lifecycle = new LifecycleCommands({} as never, {} as never,
    { listChat: () => [row(1), row(2), row(3)], updateState: () => undefined } as never,
    { stop: (id: string) => { stopped.push(id); return Promise.resolve(); } } as never,
    { create: () => Promise.resolve(99), controls: () => Promise.resolve(), close: jest.fn(),
      delete: (id: number) => { deleted.push(id); return id === 2 ? Promise.reject(new Error("denied")) : Promise.resolve(); } });
  await expect(lifecycle.stopAll(-1n)).resolves.toEqual({ deleted: 2, failed: 1 });
  expect(stopped).toEqual(["-1:1", "-1:2", "-1:3"]); expect(deleted).toEqual([1, 2, 3]);
});

it("does not delete or archive a topic until its pending stop completes", async () => {
  let release!: () => void; const stopped = new Promise<void>((resolve) => { release = resolve; });
  const deleted = jest.fn(() => Promise.resolve()); const updateState = jest.fn();
  const lifecycle = new LifecycleCommands({} as never, {} as never,
    { byTopic: () => row(45), updateState } as never, { stop: () => stopped } as never,
    { create: () => Promise.resolve(99), controls: () => Promise.resolve(), close: jest.fn(), delete: deleted });
  const stopping = lifecycle.stop(-1n, 45);
  await Promise.resolve(); expect(deleted).not.toHaveBeenCalled(); expect(updateState).not.toHaveBeenCalled();
  release(); await stopping;
  expect(deleted).toHaveBeenCalledWith(45); expect(updateState).toHaveBeenCalledWith("-1:45", "archived", null);
});

it("does not advance stop_all past a session whose startup is still stopping", async () => {
  let release!: () => void; const firstStop = new Promise<void>((resolve) => { release = resolve; });
  const stops: string[] = []; const deleted: number[] = [];
  const lifecycle = new LifecycleCommands({} as never, {} as never,
    { listChat: () => [row(1), row(2)], updateState: jest.fn() } as never,
    { stop: (id: string) => { stops.push(id); return id === "-1:1" ? firstStop : Promise.resolve(); } } as never,
    { create: () => Promise.resolve(99), controls: () => Promise.resolve(), close: jest.fn(),
      delete: (id: number) => { deleted.push(id); return Promise.resolve(); } });
  const stopping = lifecycle.stopAll(-1n);
  await Promise.resolve(); expect(stops).toEqual(["-1:1"]); expect(deleted).toEqual([]);
  release(); await expect(stopping).resolves.toEqual({ deleted: 2, failed: 0 });
  expect(stops).toEqual(["-1:1", "-1:2"]); expect(deleted).toEqual([1, 2]);
});
