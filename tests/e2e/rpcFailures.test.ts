import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createE2eRuntime, type E2eRuntime } from "./harness.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });

it.each([
  ["crash-before-ready", "OMP process"],
  ["unsupported", "protocol v2 unavailable"],
])("fails startup cleanly for %s", async (scenario, message) => {
  runtime = await createE2eRuntime(); runtime.scenario = scenario; await runtime.update("/newchat p Broken");
  const row = runtime.sessions.find("-1001:50"); expect(row).toMatchObject({ state: "failed", childPid: null });
  expect(row?.lastError).toContain(message); await runtime.waitFor(() => runtime!.children.size === 0);
});

it.each(["malformed", "oversized"])("isolates a %s frame failure to its topic session", async (scenario) => {
  runtime = await createE2eRuntime(); runtime.scenario = scenario; await runtime.update("/newchat p Frame");
  await runtime.update("trigger", { thread: 50 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "failed");
  expect(runtime.children.size).toBe(0);
  expect(runtime.api.calls.some((call) => call.method === "sendMessage" && call.payload.message_thread_id === 50)).toBe(true);
  runtime.scenario = "normal"; await runtime.update("/newchat p Healthy");
  expect(runtime.sessions.byTopic("-1001", 51)?.state).toBe("idle");
});

it("aborts and cleans up an acknowledged prompt that becomes inactive", async () => {
  runtime = await createE2eRuntime(); runtime.scenario = "timeout"; await runtime.update("/newchat p Timeout");
  await runtime.update("wait forever", { thread: 50 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "failed");
  const log = await readFile(join(runtime.root, "omp-1.log"), "utf8");
  expect(log).toContain('"event":"ack"'); expect(log).toContain('"event":"aborted"');
  expect(runtime.sessions.find("-1001:50")).not.toMatchObject({ state: "idle" });
  expect(runtime.api.calls.some((call) => call.method === "sendMessage" && call.payload.message_thread_id === 50)).toBe(true);
});

it("does not publish an answer when OMP crashes after acknowledgement", async () => {
  runtime = await createE2eRuntime(); runtime.scenario = "crash-after-ack"; await runtime.update("/newchat p Crash");
  await runtime.update("do not publish", { thread: 50 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "failed");
  expect(runtime.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer"))).toBe(false);
  expect(runtime.children.size).toBe(0);
});
