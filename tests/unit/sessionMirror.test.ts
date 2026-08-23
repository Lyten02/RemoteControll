import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionMirror, safeMirrorDirectory } from "../../src/persistence/sessionMirror.js";
import type { MirrorSource } from "../../src/persistence/sessionMirrorTypes.js";
import { SessionMirrorService } from "../../src/application/sessionMirrorService.js";

const source = (root: string, id = "-100:42"): MirrorSource => ({ logicalSessionId: id, chatId: "-100",
  threadId: 42, projectId: "project", canonicalCwd: root, title: "Topic", ompSessionId: "omp-1",
  ompSessionFile: join(root, "omp.jsonl"), lifecycleState: "idle", createdAt: 1, lastActivity: 2 });

it("atomically mirrors normalized messages and significant events without duplicates", async () => {
  const root = await mkdtemp(join(tmpdir(), "mirror-")); const mirrorRoot = join(root, ".sessions");
  await writeFile(join(root, "omp.jsonl"), [
    { type: "session", id: "omp-1" },
    { type: "message", id: "m1", timestamp: "now", message: { role: "user", content: "hello", attachments: [{ name: "a.txt", size: 4, path: "secret" }] } },
    { type: "message", id: "m1", message: { role: "user", content: "hello" } },
    { type: "compaction", id: "e1", timestamp: "later", summary: "safe" },
  ].map((value) => JSON.stringify(value)).join("\n"));
  const mirror = new SessionMirror(mirrorRoot); await mirror.sync(source(root)); await mirror.sync(source(root));
  const directory = safeMirrorDirectory("-100:42");
  const messages = (await readFile(join(mirrorRoot, directory, "messages.jsonl"), "utf8")).trim().split("\n");
  const events = (await readFile(join(mirrorRoot, directory, "events.jsonl"), "utf8")).trim().split("\n");
  expect(messages).toHaveLength(1); expect(events).toHaveLength(1);
  expect(JSON.parse(messages[0]!)).toEqual(expect.objectContaining({ id: "m1", role: "user", text: "hello" }));
  expect(messages[0]).not.toContain("secret");
  expect(JSON.parse(await readFile(join(mirrorRoot, "index.json"), "utf8"))).toMatchObject({
    formatVersion: 1, sessions: [{ logicalSessionId: "-100:42", directory }],
  });
});

it("keeps traversal-like logical IDs in distinct directories under the mirror root", async () => {
  const root = await mkdtemp(join(tmpdir(), "mirror-safe-")); const mirrorRoot = join(root, ".sessions");
  const missing = source(root, "../../outside"); missing.ompSessionFile = join(root, "future.jsonl");
  const other = source(root, "..\\..\\outside"); other.ompSessionFile = null;
  const mirror = new SessionMirror(mirrorRoot); await mirror.sync(missing); await mirror.sync(other);
  const index = JSON.parse(await readFile(join(mirrorRoot, "index.json"), "utf8")) as { sessions: { directory: string }[] };
  expect(new Set(index.sessions.map((entry) => entry.directory)).size).toBe(2);
  for (const entry of index.sessions) expect(entry.directory).not.toMatch(/[\\/]/);
  const metadata = JSON.parse(await readFile(join(mirrorRoot, safeMirrorDirectory("../../outside"), "metadata.json"), "utf8")) as Record<string, unknown>;
  expect(metadata).toMatchObject({ logicalSessionId: "../../outside", ompSessionId: "omp-1", formatVersion: 1 });
});

it("swallows mirror write failures and backfills active and archived records", async () => {
  const failures: unknown[] = []; const synced: string[] = [];
  const records = ["active", "archived"].map((id) => ({ id, chatId: "-1", threadId: id === "active" ? 1 : 2,
    projectId: "p", sessionId: "omp", sessionFile: "future.jsonl", title: id,
    state: id === "active" ? "idle" as const : "archived" as const, model: null, thinking: "medium",
    maxTime: 1, childPid: null, processStartedAt: null, processSessionIdentity: null,
    processExecutable: null, daemonInstanceId: null, lastActivity: 1, lastError: null }));
  const mirror = { sync: (value: MirrorSource) => { synced.push(value.logicalSessionId); return value.logicalSessionId === "active"
    ? Promise.reject(new Error("disk path secret")) : Promise.resolve(); }, close: () => Promise.resolve() };
  const sessions = { mirrorCandidates: () => records, find: (id: string) => records.find((row) => row.id === id) };
  const service = new SessionMirrorService(mirror as never, sessions as never,
    { find: () => ({ canonicalPath: "C:/project" }) } as never, (failure) => failures.push(failure));
  await expect(service.backfill()).resolves.toBeUndefined();
  expect(synced).toEqual(["active", "archived"]); expect(failures).toEqual([{ operation: "backfill", logicalSessionId: "active" }]);
});
