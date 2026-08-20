import { PassThrough } from "node:stream";
import { RpcClient } from "../../src/omp/rpcClient.js";
import { configSchema } from "../../src/config/schema.js";
import { waitForPromptCompletion } from "../../src/omp/promptWaiter.js";

it("ignores non-terminal agent_end and waits for terminal completion", async () => {
  const client = new RpcClient(new PassThrough()); const waiter = waitForPromptCompletion(client, 1_000);
  let finished = false; void waiter.promise.then(() => { finished = true; });
  client.emit("event", { type: "agent_end", isTerminal: false, messages: [] });
  await new Promise((resolve) => setImmediate(resolve)); expect(finished).toBe(false);
  client.emit("event", { type: "agent_end", isTerminal: true, messages: [] }); await waiter.promise; expect(finished).toBe(true);
});
it("rejects after an interval without RPC events", async () => {
  const client = new RpcClient(new PassThrough()); const waiter = waitForPromptCompletion(client, 10);
  await expect(waiter.promise).rejects.toThrow("stopped producing events");
});
it("allows long-running tools more time than their normal command timeout", () => {
  const config = configSchema.parse({
    telegramBotToken: "token", ownerUserId: "1", telegramChatId: "-1001",
    workspaceRoots: ["C:/Projects"], dataDir: ".data",
  });
  expect(config.rpcInactivityTimeoutMs).toBe(15 * 60_000);
  expect(config.rpcInactivityTimeoutMs).toBeGreaterThan(120_000);
});
