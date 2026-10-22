import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionForkService, type SessionForkDependencies } from "../../src/application/sessionFork.js";
import { createForkTopic, createSessionForkRuntime } from "../../src/application/sessionForkRuntime.js";
import { stableCopy, validateFork } from "../../src/application/sessionForkSnapshot.js";



async function fixture(resumePath?: "source") {
  const root = await mkdtemp(join(tmpdir(), "remoat-fork-")); const destination = join(root, "forks");
  await mkdir(destination); const source = join(root, "source.jsonl");
  const sourceText = `${JSON.stringify({ type: "session", id: "omp-source" })}\n${JSON.stringify({ type: "message", id: "m1" })}\n`;
  await writeFile(source, sourceText); const calls: string[] = []; let snapshot = "";
  const dependencies: SessionForkDependencies = {
    snapshotRoot: destination,
    getSource: () => ({ logicalSessionId: "source", ompSessionId: "omp-source", sessionFile: source,
      projectId: "project", chatId: "chat", state: "idle" }),
    reserveSource: () => Promise.resolve({ release: () => { calls.push("release"); } }),
    isAllowedSourcePath: () => true,
    createTopic: (context) => { snapshot = context.snapshotPath; calls.push("topic"); return Promise.resolve({ threadId: 7 }); },
    deleteTopic: () => { calls.push("delete-topic"); return Promise.resolve(); },
    createSession: () => { calls.push("session"); return Promise.resolve({ logicalSessionId: "fork-session" }); },
    stopSession: () => { calls.push("stop-session"); return Promise.resolve(); },
    deleteSession: () => { calls.push("delete-session"); return Promise.resolve(); },
    resumeSession: (_id, copied) => { calls.push("resume"); return Promise.resolve({ sessionFile: resumePath === "source" ? source : copied }); },
    saveProvenance: () => { calls.push("provenance"); }, deleteProvenance: () => { calls.push("delete-provenance"); },
  };
  return { root, destination, source, sourceText, calls, dependencies, snapshot };
}

it("forks an inactive session through an atomic independent snapshot", async () => {
  const test = await fixture(); const result = await new SessionForkService(test.dependencies).fork({ forkId: "fork-1",
    sourceLogicalSessionId: "source", sourceOmpSessionId: "omp-source", sourceSessionFile: test.source,
    destinationDirectory: test.destination, title: "Fork" });
  expect(result.logicalSessionId).toBe("fork-session");
  expect(await readFile(result.snapshotPath, "utf8")).toBe(test.sourceText);
  expect(await readFile(test.source, "utf8")).toBe(test.sourceText);
  expect(test.calls).toEqual(["topic", "session", "resume", "provenance", "release"]);
});

it("rolls back destination resources when resume does not use the snapshot", async () => {
  const test = await fixture("source");
  await expect(new SessionForkService(test.dependencies).fork({ forkId: "fork-2", sourceLogicalSessionId: "source",
    sourceOmpSessionId: "omp-source", sourceSessionFile: test.source, destinationDirectory: test.destination,
    title: "Fork" })).rejects.toThrow("different session file");
  expect(await readFile(test.source, "utf8")).toBe(test.sourceText);
  expect(test.calls).toEqual(["topic", "session", "resume", "stop-session", "delete-topic", "delete-session", "release"]);
});
it("retains recoverable fork resources when stopping the created session fails", async () => {
  const test = await fixture("source");
  test.dependencies.stopSession = () => { test.calls.push("stop-session"); return Promise.reject(new Error("stop failed")); };
  await expect(new SessionForkService(test.dependencies).fork({ forkId: "fork-stop", sourceLogicalSessionId: "source",
    sourceOmpSessionId: "omp-source", sourceSessionFile: test.source, destinationDirectory: test.destination,
    title: "Fork" })).rejects.toThrow("different session file");
  expect(test.calls).toEqual(["topic", "session", "resume", "stop-session", "release"]);
  expect((await readdir(test.destination)).some((name) => name.endsWith(".jsonl"))).toBe(true);
});
it("retains the session row and snapshot when Telegram topic rollback fails", async () => {
  const test = await fixture("source");
  test.dependencies.deleteTopic = () => { test.calls.push("delete-topic"); return Promise.reject(new Error("Telegram delete failed")); };
  await expect(new SessionForkService(test.dependencies).fork({ forkId: "fork-topic", sourceLogicalSessionId: "source",
    sourceOmpSessionId: "omp-source", sourceSessionFile: test.source, destinationDirectory: test.destination,
    title: "Fork" })).rejects.toThrow("fork rollback failed: Telegram delete failed");
  expect(test.calls).toEqual(["topic", "session", "resume", "stop-session", "delete-topic", "release"]);
  expect((await readdir(test.destination)).some((name) => name.endsWith(".jsonl"))).toBe(true);
});
it("removes the temporary snapshot when its atomic rename fails", async () => {
  const test = await fixture(); const input = { forkId: "fork-rename", sourceLogicalSessionId: "source",
    sourceOmpSessionId: "omp-source", sourceSessionFile: test.source, destinationDirectory: test.destination,
    title: "Fork" };
  const validated = await validateFork(test.dependencies, input);
  await expect(stableCopy(validated, () => Promise.reject(new Error("rename failed")))).rejects.toThrow("rename failed");
  expect((await readdir(test.destination)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});
it("deletes a newly created topic when control installation fails", async () => {
  const calls: string[] = [];
  const topics = {
    create: () => { calls.push("create"); return Promise.resolve(71); },
    controls: () => { calls.push("controls"); return Promise.reject(new Error("controls failed")); },
    delete: (threadId: number) => { calls.push(`delete:${threadId}`); return Promise.resolve(); },
  };
  await expect(createForkTopic(topics as never, "Fork")).rejects.toThrow("controls failed");
  expect(calls).toEqual(["create", "controls", "delete:71"]);
});

it("preserves parent launch specifications when creating and resuming a fork", async () => {
  const root = await mkdtemp(join(tmpdir(), "remoat-runtime-fork-"));
  const createdRows: unknown[] = [];
  const resumedOptions: unknown[] = [];
  const parentSession = {
    id: "parent-id", chatId: "chat-1", threadId: 10, channelKind: "topic",
    projectId: "proj-1", sessionId: "omp-parent", sessionFile: join(root, "parent.jsonl"),
    title: "Parent", state: "idle", provider: "openrouter", model: "anthropic/claude-3-opus",
    thinking: "high", agentRole: "plan", maxTime: 90_000,
  };
  const sessionRows = {
    find: (id: string) => (id === "parent-id" || id === "chat-1:88" ? { ...parentSession, id } : undefined),
    create: (row: unknown) => createdRows.push(row),
    delete: () => true,
    recordFork: () => undefined,
    deleteFork: () => undefined,
  };
  const projects = {
    find: () => ({ id: "proj-1", canonicalPath: root, archivedAt: null }),
  };
  const sessions = {
    activeTurnId: () => undefined,
    reserveForFork: () => ({ release: () => undefined }),
    isActive: () => false,
    resumeExisting: (_row: unknown, opts: unknown) => {
      resumedOptions.push(opts);
      return Promise.resolve({ sessionFile: join(root, "parent.jsonl") });
    },
  };
  const topics = {
    create: () => Promise.resolve(88),
    controls: () => Promise.resolve(),
    delete: () => Promise.resolve(),
  };

  const { service } = await createSessionForkRuntime(
    { dataDir: root, workspaceRoots: [root], ompProfile: "my-profile", defaultModel: "gpt-4o", defaultThinking: "low", defaultMaxTime: 30_000 } as never,
    sessionRows as never, projects as never, sessions as never, topics as never,
  );

  const dependencies = (service as unknown as { dependencies: SessionForkDependencies }).dependencies;
  await dependencies.createSession({
    forkId: "fork-99", parentSessionId: "parent-id", sourceOmpSessionId: "omp-parent",
    chatId: "chat-1", projectId: "proj-1", title: "Fork Child", snapshotPath: join(root, "snap.jsonl"),
    forkedAt: Date.now(), sourceTelegramMessageId: null, threadId: 88,
  });

  expect(createdRows).toHaveLength(1);
  expect(createdRows[0]).toMatchObject({
    provider: "openrouter",
    model: "anthropic/claude-3-opus",
    thinking: "high",
    agentRole: "plan",
    maxTime: 90_000,
  });

  await dependencies.resumeSession("chat-1:88", join(root, "snap.jsonl"));
  expect(resumedOptions).toHaveLength(1);
  expect(resumedOptions[0]).toMatchObject({
    provider: "openrouter",
    model: "anthropic/claude-3-opus",
    thinking: "high",
    agentRole: "plan",
    maxTimeMs: 90_000,
    profile: "my-profile",
  });
});
