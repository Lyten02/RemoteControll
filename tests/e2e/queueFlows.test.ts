import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createE2eRuntime, type E2eRuntime } from "./harness.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });
const log = async () => readFile(join(runtime!.root, "omp-1.log"), "utf8").catch(() => "");
const requests = async (type: string) => (await log()).split("\n").filter((line) => line.includes(`"type":"${type}"`));

it("queues concurrent turns and dispatches them in order only after each terminal event", async () => {
  runtime = await createE2eRuntime(); runtime.scenario = "gate"; await runtime.update("/newchat p Queue");
  await runtime.update("first", { thread: 50 });
  await runtime.waitForAsync(async () => (await log()).includes('"event":"ack"'));
  await runtime.update("second", { thread: 50 });
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "editMessageText" && call.payload.text === "Сообщение добавлено в очередь."));
  expect(await requests("prompt")).toHaveLength(1);
  await runtime.release();
  await runtime.waitForAsync(async () => (await requests("prompt")).length === 2);
  const content = await log(); expect(content.indexOf("first")).toBeLessThan(content.indexOf("second"));
  await runtime.release();
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
});

it("scopes Stop capabilities to the active turn and rejects stale callbacks", async () => {
  runtime = await createE2eRuntime(); runtime.scenario = "gate"; await runtime.update("/newchat p Stop");
  await runtime.update("first", { thread: 50 }); await runtime.waitForAsync(async () => (await log()).includes('"event":"ack"'));
  await runtime.callback("queue:stop:stale", 50);
  expect((await log()).includes('"event":"aborted"')).toBe(false);
  await runtime.callback("queue:stop:2", 50);
  await runtime.waitForAsync(async () => (await log()).includes('"event":"aborted"'));
  expect(runtime.api.calls.filter((call) => call.method === "answerCallbackQuery").at(-1)?.payload.text)
    .toBe("Текущая задача остановлена.");
  await runtime.release(); await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
});

it("deletes only the selected queued turn and its Telegram messages", async () => {
  runtime = await createE2eRuntime(); runtime.scenario = "gate"; await runtime.update("/newchat p Delete");
  await runtime.update("first", { thread: 50 }); await runtime.waitForAsync(async () => (await log()).includes('"event":"ack"'));
  await runtime.update("second", { thread: 50 });
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "editMessageText" && call.payload.text === "Сообщение добавлено в очередь."));
  await runtime.callback("queue:delete:3", 50);
  expect(runtime.api.calls.filter((call) => call.method === "deleteMessage").map((call) => call.payload.message_id)).toContain(3);
  await runtime.release(); await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
  expect(await requests("prompt")).toHaveLength(1);
});
