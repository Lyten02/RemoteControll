import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createE2eRuntime, type E2eRuntime } from "./harness.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });

it("resumes the persisted OMP identity after graceful daemon restart", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Resume"); await runtime.update("before", { thread: 50 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
  const root = runtime.root; const saved = runtime.sessions.find("-1001:50")!.sessionFile; await runtime.close(); runtime = undefined;
  runtime = await createE2eRuntime(root); await runtime.update("after", { thread: 50 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
  expect(runtime.sessions.find("-1001:50")?.sessionFile).toBe(saved);
  const log = await readFile(join(root, "omp-1.log"), "utf8"); expect(log).toContain("after");
});

it("starts a fresh OMP session for a new row but never reactivates archived rows", async () => {
  runtime = await createE2eRuntime(); const now = Date.now();
  const base = { chatId: "-1001", projectId: "p", sessionId: null, sessionFile: null, model: null,
    thinking: "medium", maxTime: 10_000, childPid: null, processStartedAt: null,
    processSessionIdentity: null, processExecutable: null, daemonInstanceId: null, createdAt: now, lastActivity: now, lastError: null };
  runtime.sessions.create({ ...base, id: "-1001:60", threadId: 60, title: "New", state: "new" });
  runtime.sessions.create({ ...base, id: "-1001:61", threadId: 61, title: "Archived", state: "archived" });
  await runtime.update("fresh", { thread: 60 }); await runtime.waitFor(() => runtime!.sessions.find("-1001:60")?.state === "idle");
  await runtime.update("forbidden", { thread: 61 });
  expect(runtime.sessions.find("-1001:60")?.sessionId).toBe("omp-1");
  expect(runtime.sessions.find("-1001:61")?.state).toBe("archived"); expect(runtime.children.size).toBe(1);
});

it("does not terminate a PID whose full ownership fingerprint does not match", async () => {
  runtime = await createE2eRuntime(); const root = runtime.root; const now = Date.now();
  runtime.sessions.create({ id: "fingerprint", chatId: "-1001", threadId: 62, projectId: "p",
    sessionId: "omp-owned", sessionFile: join(runtime.project, "owned.jsonl"), title: "Owned",
    state: "running", model: null, thinking: "medium", maxTime: 1, childPid: process.pid,
    createdAt: now, processStartedAt: "definitely-not-the-real-start-token",
    processSessionIdentity: "omp-owned", processExecutable: process.execPath,
    daemonInstanceId: "old", lastActivity: now, lastError: null });
  await runtime.close(); runtime = undefined; runtime = await createE2eRuntime(root);
  expect(runtime.sessions.find("fingerprint")).toMatchObject({ state: "resumable", childPid: null });
  expect(() => process.kill(process.pid, 0)).not.toThrow();
});

it("stops or archives only the current managed topic with terminal mirror state", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Stop"); await runtime.update("done", { thread: 50 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
  await runtime.update("/archive", { thread: 50 });
  expect(runtime.api.calls.some((call) => call.method === "closeForumTopic" && call.payload.message_thread_id === 50)).toBe(true);
  expect(runtime.api.calls.some((call) => call.method === "deleteForumTopic" && call.payload.message_thread_id === 50)).toBe(false);
  expect(runtime.sessions.find("-1001:50")?.state).toBe("archived");
  const index = JSON.parse(await readFile(join(runtime.mirrorRoot, "index.json"), "utf8")) as { sessions: unknown[] };
  expect(index.sessions).toHaveLength(1);
});
it("stops OMP and deletes only the current bot-managed topic", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p One"); await runtime.update("/newchat p Two");
  await runtime.update("/stop", { thread: 50 });
  expect(runtime.api.calls.filter((call) => call.method === "deleteForumTopic").map((call) => call.payload.message_thread_id)).toEqual([50]);
  expect(runtime.sessions.find("-1001:50")?.state).toBe("archived");
  expect(runtime.sessions.byTopic("-1001", 51)).toBeDefined();
});

it("accepts stop_all only in the owner general chat and deletes only managed topics", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p One"); await runtime.update("/newchat p Two");
  await runtime.update("/stop_all", { thread: 50 });
  expect(runtime.api.calls.filter((call) => call.method === "deleteForumTopic")).toHaveLength(0);
  await runtime.update("/stop_all");
  expect(runtime.api.calls.filter((call) => call.method === "deleteForumTopic").map((call) => call.payload.message_thread_id).sort()).toEqual([50, 51]);
  expect(runtime.sessions.find("-1001:50")?.state).toBe("archived"); expect(runtime.sessions.find("-1001:51")?.state).toBe("archived");
});

it("performs replacement-first clear and compensates failed replacement startup", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Clear");
  const before = runtime.api.calls.length; await runtime.update("/clear", { thread: 50 });
  const operations = runtime.api.calls.slice(before).map((call) => call.method);
  expect(operations.indexOf("createForumTopic")).toBeLessThan(operations.indexOf("deleteForumTopic"));
  expect(runtime.sessions.find("-1001:50")?.state).toBe("archived"); expect(runtime.sessions.byTopic("-1001", 51)).toBeDefined();
  await runtime.update("/newchat p Preserve"); runtime.scenario = "crash-before-ready";
  await runtime.update("/clear", { thread: 52 });
  expect(runtime.sessions.byTopic("-1001", 52)).toBeDefined();
  expect(runtime.sessions.find("-1001:53")?.state).toBe("archived");
  await expect(runtime.controller.stop("-1001:52")).resolves.toBeUndefined();
  await expect(runtime.controller.stop("-1001:52")).resolves.toBeUndefined();
});
