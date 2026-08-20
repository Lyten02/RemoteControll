import { LifecycleCommands } from "../../src/telegram/lifecycleCommands.js";

const row = (threadId: number) => ({ id: `-1:${threadId}`, chatId: "-1", threadId, projectId: "p", sessionId: "s",
  sessionFile: "s.jsonl", title: "Topic", state: "idle", model: null, thinking: "medium",
  maxTime: 1000, childPid: 1, lastActivity: 1, lastError: null });
it("stops and deletes only the current topic", async () => {
  const stopped: string[] = []; const deleted: number[] = []; const states: string[] = [];
  const lifecycle = new LifecycleCommands({} as never, {} as never,
    { byTopic: () => row(45), updateState: (_id: string, state: string) => states.push(state) } as never,
    { stop: (id: string) => { stopped.push(id); return Promise.resolve(); } } as never,
    { create: () => Promise.resolve(99), delete: (id: number) => { deleted.push(id); return Promise.resolve(); } });
  await lifecycle.stop(-1n, 45);
  expect(stopped).toEqual(["-1:45"]); expect(deleted).toEqual([45]); expect(states).toEqual(["archived"]);
});
it("stops and deletes every registered topic while continuing after a failure", async () => {
  const stopped: string[] = []; const deleted: number[] = [];
  const lifecycle = new LifecycleCommands({} as never, {} as never,
    { listChat: () => [row(1), row(2), row(3)], updateState: () => undefined } as never,
    { stop: (id: string) => { stopped.push(id); return Promise.resolve(); } } as never,
    { create: () => Promise.resolve(99), delete: (id: number) => { deleted.push(id); return id === 2 ? Promise.reject(new Error("denied")) : Promise.resolve(); } });
  await expect(lifecycle.stopAll(-1n)).resolves.toEqual({ deleted: 2, failed: 1 });
  expect(stopped).toEqual(["-1:1", "-1:2", "-1:3"]); expect(deleted).toEqual([1, 2, 3]);
});
