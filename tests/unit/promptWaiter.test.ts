import { PassThrough } from "node:stream";
import { RpcClient } from "../../src/omp/rpcClient.js";
import { waitForPromptCompletion } from "../../src/omp/promptWaiter.js";

it("waits until agent_end", async () => {
  const client = new RpcClient(new PassThrough()); const waiter = waitForPromptCompletion(client, 1_000);
  let completed = false; void waiter.promise.then(() => { completed = true; });
  client.emit("event", { type: "agent_start" }); await new Promise((resolve) => setImmediate(resolve));
  expect(completed).toBe(false); client.emit("event", { type: "agent_end" }); await waiter.promise; expect(completed).toBe(true);
});
it("resets inactivity timeout whenever the agent reports progress", async () => {
  jest.useFakeTimers();
  try {
    const client = new RpcClient(new PassThrough());
    const waiter = waitForPromptCompletion(client, 1_000);
    await jest.advanceTimersByTimeAsync(900);
    client.emit("event", { type: "tool_execution_start" });
    await jest.advanceTimersByTimeAsync(900);
    client.emit("event", { type: "agent_end" });
    await expect(waiter.promise).resolves.toBeUndefined();
  } finally {
    jest.useRealTimers();
  }
});
it("can cancel without leaving an event listener", () => {
  const client = new RpcClient(new PassThrough()); const before = client.listenerCount("event");
  const waiter = waitForPromptCompletion(client, 1_000); expect(client.listenerCount("event")).toBe(before + 1);
  waiter.cancel(); expect(client.listenerCount("event")).toBe(before);
});
