import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createE2eRuntime, type E2eRuntime } from "./harness.js";
import { safeMirrorDirectory } from "../../src/persistence/sessionMirror.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });

it("rejects unauthorized and foreign-chat commands before project, topic, or session mutation", async () => {
  runtime = await createE2eRuntime();
  await runtime.update("/newchat p Forbidden", { user: 2 });
  await runtime.update("/newchat p Foreign", { chat: -2002 });
  expect(runtime.api.calls.filter((call) => call.method === "createForumTopic")).toHaveLength(0);
  expect(runtime.sessions.listProject("p")).toHaveLength(0);
});

it("uses a persistent General project without synthetic Telegram threads", async () => {
  runtime = await createE2eRuntime();
  await runtime.update("hello from General");
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).includes("Проекты")));
  expect(runtime.sessions.listGeneralChat("-1001")).toHaveLength(0);

  await runtime.callback("general:project:p");
  const general = runtime.sessions.byGeneral("-1001", "p");
  expect(general).toMatchObject({ id: "-1001:general:p", threadId: null, channelKind: "general" });

  await runtime.update("general prompt");
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer") && call.payload.message_thread_id === undefined));
  const answersBeforeAttachment = runtime.api.calls.filter((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer")).length;
  await runtime.attachment("photo", "safe");
  await runtime.waitFor(() => runtime!.api.calls.filter((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer") && call.payload.message_thread_id === undefined).length
    > answersBeforeAttachment);
  const topicCallsBeforeReset = runtime.api.calls.filter((call) =>
    call.method === "createForumTopic" || call.method === "deleteForumTopic").length;
  const previousSessionId = runtime.sessions.byGeneral("-1001", "p")?.sessionId;
  await runtime.update("Новый контекст");
  await runtime.waitFor(() => runtime!.sessions.byGeneral("-1001", "p")?.sessionId !== previousSessionId);
  expect(runtime.api.calls.filter((call) =>
    call.method === "createForumTopic" || call.method === "deleteForumTopic")).toHaveLength(topicCallsBeforeReset);
  expect(runtime.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).includes("История Общего чата сохранена") &&
    call.payload.message_thread_id === undefined)).toBe(true);
}, 15_000);

it("creates a topic and completes the real OMP RPC turn before forwarding and mirroring", async () => {
  runtime = await createE2eRuntime();
  await runtime.update("/newchat p Main");
  const row = runtime.sessions.byTopic("-1001", 50); expect(row).toBeDefined();
  expect(runtime.api.calls.some((call) => call.method === "createForumTopic")).toBe(true);
  const keyboard = runtime.api.calls.find((call) => call.method === "sendMessage" &&
    String(call.payload.text).includes("Тема готова"));
  expect(keyboard?.payload.message_thread_id).toBe(50);
  expect(JSON.stringify(keyboard?.payload.reply_markup)).toContain("Новый контекст");
  expect(JSON.stringify(keyboard?.payload.reply_markup)).not.toContain("callback_data");
  await runtime.update("hello", { thread: 50 });
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer")));
  const completed = runtime.sessions.find("-1001:50");
  expect(completed).toMatchObject({ state: "idle", sessionId: "omp-1" });
  await runtime.waitForAsync(async () => Promise.all([
    readFile(join(runtime!.mirrorRoot, safeMirrorDirectory("-1001:50"), "messages.jsonl"), "utf8"),
    readFile(join(runtime!.mirrorRoot, "index.json"), "utf8"),
  ]).then(([messages]) => messages.trim().length > 0, () => false));
  const answer = runtime.api.calls.find((call) => call.method === "sendMessage" &&
    String(call.payload.text).startsWith("E2E answer"));
  expect(answer?.payload.message_thread_id).toBe(50);
  expect(String(answer?.payload.text)).toContain("Статистика");
  expect(String(answer?.payload.text)).toMatch(/Контекст: осталось 198.500 из 200.000 токенов \(99%\)/);
  expect(String(answer?.payload.text)).toContain("Задача: 450 токенов");
  const directory = join(runtime.mirrorRoot, safeMirrorDirectory("-1001:50"));
  const metadata = JSON.parse(await readFile(join(directory, "metadata.json"), "utf8")) as {
    chatId: string; threadId: number; ompSessionId: string; lifecycleState: string;
  };
  const messages = (await readFile(join(directory, "messages.jsonl"), "utf8")).trim().split("\n")
    .map((line) => JSON.parse(line) as { role: string });
  expect(metadata).toMatchObject({ chatId: "-1001", threadId: 50, ompSessionId: "omp-1", lifecycleState: "idle" });
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  const log = await readFile(join(runtime.root, "omp-1.log"), "utf8");
  expect(log.indexOf('"event":"ack"')).toBeLessThan(log.indexOf('"event":"terminal"'));
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "deleteMessage"));
  expect(runtime.api.calls.filter((call) => call.method === "deleteMessage")).toHaveLength(1);
}, 15_000);

it("changes the active topic model and thinking through the Telegram settings panel", async () => {
  runtime = await createE2eRuntime();
  await runtime.update("/newchat p Configurable");
  await runtime.callback("settings:open", 50);
  await runtime.callback("settings:providers", 50);
  await runtime.callback("settings:model:1:0", 50);
  await runtime.callback("settings:thinking:xhigh", 50);

  expect(runtime.sessions.find("-1001:50")).toMatchObject({
    provider: "openai", model: "gpt-5.6", thinking: "xhigh", agentRole: "custom",
  });
  const log = await readFile(join(runtime.root, "omp-1.log"), "utf8");
  expect(log).toContain('"type":"get_available_models"');
  expect(log).toContain('"type":"set_model"');
  expect(log).toContain('"type":"set_thinking_level"');
  const edits = runtime.api.calls.filter((call) => call.method === "editMessageText");
  expect(edits.some((call) => String(call.payload.text).includes("gpt-5.6"))).toBe(true);
  expect(edits.some((call) => String(call.payload.text).includes("xhigh"))).toBe(true);
});

it("keeps messages isolated by chat and topic across independent OMP child processes", async () => {
  runtime = await createE2eRuntime();
  await runtime.update("/newchat p One"); await runtime.update("/newchat p Two");
  await runtime.update("only-one", { thread: 50 }); await runtime.update("only-two", { thread: 51 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle" &&
    runtime!.sessions.find("-1001:51")?.state === "idle" &&
    runtime!.api.calls.filter((call) => call.method === "sendMessage" &&
      String(call.payload.text).startsWith("E2E answer")).length === 2);
  const first = await readFile(join(runtime.root, "omp-1.log"), "utf8");
  const second = await readFile(join(runtime.root, "omp-2.log"), "utf8");
  expect(first).toContain("only-one"); expect(first).not.toContain("only-two");
  expect(second).toContain("only-two"); expect(second).not.toContain("only-one");
  const before = first.length + second.length;
  await runtime.update("foreign", { chat: -2002, thread: 50 });
  expect((await readFile(join(runtime.root, "omp-1.log"), "utf8")).length +
    (await readFile(join(runtime.root, "omp-2.log"), "utf8")).length).toBe(before);
});
