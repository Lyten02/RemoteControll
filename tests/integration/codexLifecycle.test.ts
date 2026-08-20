import { resolve } from "node:path";
import { CodexAdapter, codexArguments } from "../../src/codex/adapter.js";

it("starts a Codex thread and returns structured attachments", async () => {
  const fixture = resolve("tests/fixtures/fake-codex.mjs");
  const adapter = new CodexAdapter(process.execPath, [fixture]);
  await adapter.start({ cwd: process.cwd(), thinking: "medium", maxTimeMs: 1000 });
  const result = await adapter.prompt(["hello"]);
  expect(result.threadId).toBe("codex-thread-1");
  expect(result.text).toBe("done"); expect(result.attachments[0]?.path).toBe("output.png");
  expect(await adapter.getState()).toMatchObject({ sessionId: "codex-thread-1", sessionFile: "codex:codex-thread-1" });
  await adapter.close();
});

it("runs new and resumed Codex turns in YOLO mode", () => {
  const base = { cwd: "C:/Project", schema: "schema.json", prompt: "hello" };
  expect(codexArguments(base)).toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(codexArguments({ ...base, threadId: "thread-1" })).toContain("--dangerously-bypass-approvals-and-sandbox");
  expect(codexArguments(base)).not.toContain("--sandbox");
});
