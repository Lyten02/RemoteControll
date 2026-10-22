import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createE2eRuntime, type E2eRuntime } from "./harness.js";
import { safeMirrorDirectory } from "../../src/persistence/sessionMirror.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });
const metadata = async (id: string): Promise<{ logicalSessionId: string; lifecycleState: string }> =>
  JSON.parse(await readFile(join(runtime!.mirrorRoot, safeMirrorDirectory(id), "metadata.json"), "utf8")) as {
    logicalSessionId: string; lifecycleState: string;
  };

it("materializes a future OMP session file after terminal completion without duplicates", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Future");
  await runtime.waitForAsync(async () => readFile(join(runtime!.mirrorRoot, "index.json"), "utf8").then(() => true, () => false));
  expect((await readFile(join(runtime.mirrorRoot, safeMirrorDirectory("-1001:50"), "messages.jsonl"), "utf8"))).toBe("");
  await runtime.update("materialize", { thread: 50 }); await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
  await runtime.controller.syncMirror("-1001:50"); await runtime.controller.syncMirror("-1001:50");
  const lines = (await readFile(join(runtime.mirrorRoot, safeMirrorDirectory("-1001:50"), "messages.jsonl"), "utf8")).trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(new Set(lines.map((line) => (JSON.parse(line) as { id: string }).id)).size).toBe(2);
});

it("assigns distinct safe directories to multiple and traversal-like logical sessions", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p One"); await runtime.update("/newchat p Two");
  const now = Date.now(); runtime.sessions.create({ id: "../../escape", chatId: "-1001", threadId: 60,
    projectId: "p", sessionId: "omp-x", sessionFile: null, title: "Traversal", state: "archived",
    model: null, thinking: "medium", maxTime: 1, childPid: null, createdAt: now,
    processStartedAt: null, processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
    lastActivity: now, lastError: null });
  await runtime.controller.syncMirror("../../escape");
  const index = JSON.parse(await readFile(join(runtime.mirrorRoot, "index.json"), "utf8")) as {
    sessions: { directory: string }[];
  };
  const directories = index.sessions.map((entry) => entry.directory);
  expect(new Set(directories).size).toBe(3); expect(directories.every((value: string) => !/[\\/]/.test(value))).toBe(true);
  expect(await metadata("../../escape")).toMatchObject({ logicalSessionId: "../../escape" });
});

it("keeps a successful Telegram turn successful when mirror storage is unwritable", async () => {
  runtime = await createE2eRuntime(); await writeFile(runtime.mirrorRoot, "blocked");
  await runtime.update("/newchat p Fault"); await runtime.update("still answer", { thread: 50 });
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer")));
  expect(runtime.sessions.find("-1001:50")?.state).toBe("idle");
});

it("backfills idle, resumable, and archived OMP rows on startup", async () => {
  runtime = await createE2eRuntime(); const root = runtime.root; const now = Date.now();
  for (const [index, state] of ["idle", "resumable", "archived"].entries()) {
    const file = join(runtime.project, `backfill-${index}.jsonl`);
    await writeFile(file, `${JSON.stringify({ type: "session", id: `omp-${index}` })}\n${JSON.stringify({ type: "message", id: `m-${index}`, message: { role: "assistant", content: state } })}\n`);
    runtime.sessions.create({ id: `backfill-${index}`, chatId: "-1001", threadId: 70 + index,
      projectId: "p", sessionId: `omp-${index}`, sessionFile: file, title: state, state: state as "idle" | "resumable" | "archived",
      model: null, thinking: "medium", maxTime: 1, childPid: null, createdAt: now,
      processStartedAt: null, processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
      lastActivity: now, lastError: null });
  }
  await runtime.close(); runtime = undefined; runtime = await createE2eRuntime(root);
  const index = JSON.parse(await readFile(join(runtime.mirrorRoot, "index.json"), "utf8")) as {
    sessions: { logicalSessionId: string }[];
  };
  expect(index.sessions.map((entry) => entry.logicalSessionId).filter((id) => id.startsWith("backfill-"))).toHaveLength(3);
});

it("archives only after the last terminal turn has reached the mirror", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Archive"); await runtime.update("last turn", { thread: 50 });
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer"))); await runtime.update("/archive", { thread: 50 });
  expect(await metadata("-1001:50")).toMatchObject({ lifecycleState: "archived" });
  const messages = await readFile(join(runtime.mirrorRoot, safeMirrorDirectory("-1001:50"), "messages.jsonl"), "utf8");
  expect(messages).toContain("E2E answer");
});
