import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createE2eRuntime, type E2eRuntime } from "./harness.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });
const log = async () => readFile(join(runtime!.root, "omp-1.log"), "utf8").catch(() => "");

it("passes contained documents and images to OMP in the expected prompt frame", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Media");
  await runtime.attachment("photo", "valid", 50);
  await runtime.waitForAsync(async () => (await log()).includes('"images":[{"type":"image"'));
  const photo = await log(); expect(photo).toContain('"mimeType":"image/png"');
  await runtime.attachment("document", "valid-doc", 50);
  await runtime.waitForAsync(async () => (await log()).split("\n").filter((line) => line.includes('"event":"request","type":"prompt"')).length === 2);
  expect(await log()).toContain("Canonical attachment paths");
}, 15_000);

it("rejects an attachment path outside the project before an OMP prompt", async () => {
  runtime = await createE2eRuntime(); await runtime.update("/newchat p Traversal");
  const before = (await log()).split('"type":"prompt"').length;
  await runtime.attachment("photo", "traversal", 50);
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendMessage" && String(call.payload.text).includes("outside configured roots")));
  expect((await log()).split('"type":"prompt"').length).toBe(before);
  expect(runtime.sessions.find("-1001:50")?.state).toBe("idle");
});

it("routes host-tool media only to the bound topic and rejects traversal or oversized files", async () => {
  runtime = await createE2eRuntime(); const output = join(runtime.project, "output.txt"); await writeFile(output, "safe");
  runtime.scenario = "host-tool"; runtime.hostToolArgs = JSON.stringify({ operation: "send_media", path: output });
  await runtime.update("/newchat p Host"); await runtime.update("send", { thread: 50 });
  await runtime.waitFor(() => runtime!.api.calls.some((call) => call.method === "sendDocument"));
  const sent = runtime.api.calls.find((call) => call.method === "sendDocument"); expect(sent?.payload.message_thread_id).toBe(50);
  runtime.hostToolArgs = JSON.stringify({ operation: "send_media", path: join(runtime.root, "outside.png") });
  await runtime.update("/newchat p Outside"); await runtime.update("reject", { thread: 51 });
  await runtime.waitFor(() => runtime!.sessions.find("-1001:51")?.state === "idle");
  expect(runtime.api.calls.filter((call) => call.method === "sendDocument")).toHaveLength(1);
  const large = join(runtime.project, "large.bin"); await writeFile(large, Buffer.alloc(1024 * 1024 + 1));
  runtime.hostToolArgs = JSON.stringify({ operation: "send_media", path: large });
  await runtime.update("/newchat p Large"); await runtime.update("too large", { thread: 52 });
  await runtime.waitForAsync(async () => readFile(join(runtime!.root, "omp-3.log"), "utf8").then((value) => value.includes("size limit"), () => false));
});

it("returns Telegram send failures as secret-free host-tool errors", async () => {
  runtime = await createE2eRuntime(); const output = join(runtime.project, "output.txt"); await writeFile(output, "safe");
  runtime.api.fail.add("sendDocument"); runtime.scenario = "host-tool";
  runtime.hostToolArgs = JSON.stringify({ operation: "send_media", path: output });
  await runtime.update("/newchat p Failure"); await runtime.update("send", { thread: 50 });
  await runtime.waitForAsync(async () => (await log()).includes("Telegram attachment send failed"));
  const content = await log(); expect(content).toContain("Telegram attachment send failed"); expect(content).not.toContain("test-token");
});
