import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { InputFile } from "grammy";
import { CollabService } from "../../src/application/collabService.js";
import { open, pack, seal, unpack } from "../../src/collab/protocol.js";
import { ShareCommand } from "../../src/telegram/shareCommand.js";

class FakeWebSocket {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING; binaryType = ""; sent: Uint8Array[] = [];
  onopen?: () => void; onerror?: () => void; onclose?: (event: { code: number; reason: string }) => void;
  onmessage?: (event: { data: unknown }) => void;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); });
  }
  send(value: Uint8Array): void { this.sent.push(value); }
  close(code = 1000): void { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code, reason: "" }); }
  receive(value: Uint8Array): void { this.onmessage?.({ data: value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) }); }
}

async function tick(): Promise<void> { await new Promise((resolve) => setTimeout(resolve, 10)); }
async function waitForSent(socket: FakeWebSocket, count: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (socket.sent.length >= count) return;
    await tick();
  }
  throw new Error(`Timed out waiting for ${count} collab frames`);
}

it("shares the active OMP session with compatible encrypted collab frames", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-")); const sessionFile = join(directory, "session.jsonl");
  await writeFile(sessionFile, [JSON.stringify({ type: "session", version: 3, id: "session", timestamp: "now", cwd: "C:/Project" }),
    JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: "now", message: { role: "user", content: "hello", timestamp: 1 } }), ""].join("\n"));
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Topic", ompSessionId: "session" }),
    state: jest.fn().mockResolvedValue({ sessionName: "Topic", thinkingLevel: "medium", queuedMessageCount: 0 }),
    acceptCollab: jest.fn().mockResolvedValue("sent"), abortCollab: jest.fn().mockResolvedValue(undefined),
  });
  const service = new CollabService(controller as never);
  try {
    const links = await service.share("topic"); const socket = FakeWebSocket.instances[0]!;
    expect(socket.url).toMatch(/^wss:\/\/my\.omp\.sh\/r\/.+\?role=host$/);
    expect(links.webLink).toBe(`https://my.omp.sh/#${links.terminalLink}`);
    const [roomId, secretText] = links.terminalLink.split("."); expect(roomId).toHaveLength(22);
    const secret = Buffer.from(secretText!, "base64url"); expect(secret).toHaveLength(48);
    const key = await webcrypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
    const hello = { t: "hello", proto: 3, name: "Browser guest", writeToken: secret.subarray(32).toString("base64url") };
    socket.receive(pack(7, await seal(key, hello))); await waitForSent(socket, 2);
    const decoded = await Promise.all(socket.sent.map(async (wire) => open(key, unpack(wire)!.payload) as Promise<Record<string, unknown>>));
    expect(decoded.some((frame) => frame.t === "welcome" && frame.entryCount === 1)).toBe(true);
    expect(decoded.some((frame) => frame.t === "snapshot-chunk")).toBe(true);
    socket.receive(pack(7, await seal(key, { t: "prompt", text: "continue" }))); await tick();
    expect(controller.acceptCollab).toHaveBeenCalledWith("topic", "continue", "Browser guest");
    controller.emit("agentEvent", { sessionId: "topic", event: { type: "message_start", message: { role: "assistant", content: [] } } });
    await tick(); expect(socket.sent.length).toBeGreaterThan(decoded.length);
    await service.stop("topic");
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("shares a freshly created OMP session before its lazy JSONL file exists", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-empty-collab-")); const sessionFile = join(directory, "future.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Fresh", ompSessionId: "omp-fresh" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-fresh", sessionName: "Fresh", queuedMessageCount: 0 }),
    acceptCollab: jest.fn(), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const links = await service.share("topic"); expect(links.webLink).toMatch(/^https:/);
    const secret = Buffer.from(links.terminalLink.split(".")[1]!, "base64url");
    const key = await webcrypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
    FakeWebSocket.instances[0]!.receive(pack(4, await seal(key,
      { t: "hello", proto: 3, name: "Guest", writeToken: secret.subarray(32).toString("base64url") })));
    await waitForSent(FakeWebSocket.instances[0]!, 1);
    const frames = await Promise.all(FakeWebSocket.instances[0]!.sent.map(async (wire) =>
      open(key, unpack(wire)!.payload) as Promise<Record<string, unknown>>));
    const welcome = frames.find((frame) => frame.t === "welcome");
    expect((welcome?.header as { id?: string } | undefined)?.id).toBe("omp-fresh");
    expect(welcome?.entryCount).toBe(0);
    await writeFile(sessionFile, [JSON.stringify({ type: "session", version: 3, id: "omp-fresh", timestamp: "now", cwd: "C:/Project" }),
      JSON.stringify({ type: "message", id: "first", parentId: null, timestamp: "now", message: { role: "user", content: "hello", timestamp: 1 } })].join("\n"));
    await new Promise((resolve) => setTimeout(resolve, 550));
    const afterMaterialize = await Promise.all(FakeWebSocket.instances[0]!.sent.map(async (wire) =>
      open(key, unpack(wire)!.payload) as Promise<Record<string, unknown>>));
    expect(afterMaterialize.some((frame) => frame.t === "entry")).toBe(true);
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("waits for a newly created topic session to finish starting before sharing", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  let resolveInfo!: (value: { cwd: string; sessionFile: string; title: string; ompSessionId: string }) => void;
  const info = new Promise<{ cwd: string; sessionFile: string; title: string; ompSessionId: string }>(
    (resolve) => { resolveInfo = resolve; });
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue(info),
    state: jest.fn().mockResolvedValue({ sessionId: "starting", sessionName: "Fresh", queuedMessageCount: 0 }),
    acceptCollab: jest.fn(), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const sharing = service.share("topic");
    resolveInfo({ cwd: "C:/Project", sessionFile: "C:/missing/future.jsonl", title: "Fresh", ompSessionId: "starting" });
    expect((await sharing).webLink).toMatch(/^https:/);
  } finally {
    await service.close(); Object.assign(globalThis, { WebSocket: original });
  }
});

it("sends a QR image and both live-chat links in the current topic", async () => {
  const collab = { share: jest.fn().mockResolvedValue({ terminalLink: "room.secret", webLink: "https://my.omp.sh/#room.secret" }),
    stop: jest.fn().mockResolvedValue(true) };
  const captions: string[] = []; const command = new ShareCommand(collab as never);
  const replyWithPhoto = jest.fn((_photo: unknown, options: { caption: string }) => { captions.push(options.caption); return Promise.resolve({}); });
  const context = { chat: { id: -100 }, message: { message_thread_id: 9 }, replyWithPhoto,
    reply: jest.fn().mockResolvedValue({}) };
  await command.execute(context as never, "");
  expect(collab.share).toHaveBeenCalledWith("-100:9");
  expect(replyWithPhoto).toHaveBeenCalledWith(expect.any(InputFile), expect.any(Object));
  expect(captions[0]).toContain("https://my.omp.sh/#room.secret");
  expect(captions[0]).toContain('omp join "room.secret"');
  await command.execute(context as never, "stop"); expect(collab.stop).toHaveBeenCalledWith("-100:9");
}, 15_000);
