import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { InputFile } from "grammy";
import { CollabService } from "../../src/application/collabService.js";
import { CollabHost } from "../../src/collab/host.js";
import { open, pack, seal, unpack } from "../../src/collab/protocol.js";
import { ShareCommand } from "../../src/telegram/shareCommand.js";

class FakeWebSocket {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING; binaryType = ""; sent: Uint8Array[] = [];
  onopen?: () => void; onerror?: () => void; onclose?: (event: { code: number; reason: string }) => void;
  onmessage?: (event: { data: unknown }) => void;
  static autoOpen = true;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    if (FakeWebSocket.autoOpen) {
      queueMicrotask(() => { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); });
    }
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

it("coalesces concurrent share requests into a single host and stops safely", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-coalesce-"));
  const sessionFile = join(directory, "session.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Coalesce", ompSessionId: "omp-coalesce" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-coalesce", sessionName: "Coalesce", queuedMessageCount: 0 }),
    acceptCollab: jest.fn(), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const [links1, links2] = await Promise.all([service.share("topic"), service.share("topic")]);
    expect(links1).toEqual(links2);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(await service.stop("topic")).toBe(true);
    expect(await service.stop("topic")).toBe(false);
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("cancels starting share when stop is called concurrently", async () => {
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
    const sharePromise = service.share("topic");
    const stopped = await service.stop("topic");
    expect(stopped).toBe(true);
    resolveInfo({ cwd: "C:/Project", sessionFile: "C:/missing/future.jsonl", title: "Fresh", ompSessionId: "starting" });
    await expect(sharePromise).rejects.toThrow("Collab sharing cancelled");
  } finally {
    await service.close(); Object.assign(globalThis, { WebSocket: original });
  }
});

it("isolates corrupted peer frames without terminating host socket", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-corrupt-"));
  const sessionFile = join(directory, "session.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Corrupt", ompSessionId: "omp-corrupt" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-corrupt", sessionName: "Corrupt", queuedMessageCount: 0 }),
    acceptCollab: jest.fn().mockResolvedValue("sent"), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const links = await service.share("topic");
    const socket = FakeWebSocket.instances[0]!;
    const secret = Buffer.from(links.terminalLink.split(".")[1]!, "base64url");
    const key = await webcrypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);

    // Peer 7 sends hello
    socket.receive(pack(7, await seal(key, { t: "hello", proto: 3, name: "Guest", writeToken: secret.subarray(32).toString("base64url") })));
    await waitForSent(socket, 1);

    // Corrupted frame from peer 7: random invalid bytes
    socket.receive(pack(7, new Uint8Array([99, 88, 77, 66, 55, 44, 33, 22, 11, 0, 1, 2, 3, 4, 5])));
    await tick();

    // Host socket should still be OPEN
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);

    // Other peer (8) connects and prompts normally
    socket.receive(pack(8, await seal(key, { t: "hello", proto: 3, name: "Guest2", writeToken: secret.subarray(32).toString("base64url") })));
    await waitForSent(socket, 2);
    socket.receive(pack(8, await seal(key, { t: "prompt", text: "valid prompt" })));
    await tick();
    expect(controller.acceptCollab).toHaveBeenCalledWith("topic", "valid prompt", "Guest2");
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("rejects replayed encrypted frame and duplicate command ID", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-replay-"));
  const sessionFile = join(directory, "session.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Replay", ompSessionId: "omp-replay" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-replay", sessionName: "Replay", queuedMessageCount: 0 }),
    acceptCollab: jest.fn().mockResolvedValue("sent"), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const links = await service.share("topic");
    const socket = FakeWebSocket.instances[0]!;
    const secret = Buffer.from(links.terminalLink.split(".")[1]!, "base64url");
    const key = await webcrypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);

    socket.receive(pack(7, await seal(key, { t: "hello", proto: 3, name: "Guest", writeToken: secret.subarray(32).toString("base64url") })));
    await waitForSent(socket, 1);

    // Send prompt frame
    const encryptedFrame = pack(7, await seal(key, { t: "prompt", text: "run once" }));
    socket.receive(encryptedFrame);
    await tick();
    expect(controller.acceptCollab).toHaveBeenCalledTimes(1);
    expect(controller.acceptCollab).toHaveBeenCalledWith("topic", "run once", "Guest");

    // Replay the exact same frame (wire-level replay attack)
    socket.receive(encryptedFrame);
    await tick();
    // acceptCollab must NOT be called again
    expect(controller.acceptCollab).toHaveBeenCalledTimes(1);

    // Send new frame with explicit commandId
    const cmd1 = pack(7, await seal(key, { t: "prompt", text: "step 1", commandId: "cmd-100" }));
    socket.receive(cmd1);
    await tick();
    expect(controller.acceptCollab).toHaveBeenCalledTimes(2);
    expect(controller.acceptCollab).toHaveBeenCalledWith("topic", "step 1", "Guest");

    // Send different text with duplicate commandId (protocol-level replay attack)
    const cmd1Duplicate = pack(7, await seal(key, { t: "prompt", text: "step 1 duplicate", commandId: "cmd-100" }));
    socket.receive(cmd1Duplicate);
    await tick();
    expect(controller.acceptCollab).toHaveBeenCalledTimes(2);
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("rejects concurrent identical frames delivered simultaneously without tick for prompt and abort", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-race-"));
  const sessionFile = join(directory, "session.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Race", ompSessionId: "omp-race" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-race", sessionName: "Race", queuedMessageCount: 0 }),
    acceptCollab: jest.fn().mockResolvedValue("sent"), abortCollab: jest.fn().mockResolvedValue(undefined),
  });
  const service = new CollabService(controller as never);
  try {
    const links = await service.share("topic");
    const socket = FakeWebSocket.instances[0]!;
    const secret = Buffer.from(links.terminalLink.split(".")[1]!, "base64url");
    const key = await webcrypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);

    socket.receive(pack(7, await seal(key, { t: "hello", proto: 3, name: "Guest", writeToken: secret.subarray(32).toString("base64url") })));
    await waitForSent(socket, 1);

    // 1. Concurrent prompt frames with no tick between receive calls
    const promptFrame = pack(7, await seal(key, { t: "prompt", text: "concurrent prompt without commandId" }));
    socket.receive(promptFrame);
    socket.receive(promptFrame);
    await tick();
    expect(controller.acceptCollab).toHaveBeenCalledTimes(1);
    expect(controller.acceptCollab).toHaveBeenCalledWith("topic", "concurrent prompt without commandId", "Guest");

    // 2. Concurrent abort frames with no tick between receive calls
    const abortFrame = pack(7, await seal(key, { t: "abort" }));
    socket.receive(abortFrame);
    socket.receive(abortFrame);
    await tick();
    expect(controller.abortCollab).toHaveBeenCalledTimes(1);
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("rejects connect and avoids hanging when stopped during socket connection", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  FakeWebSocket.autoOpen = false;
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-hang-"));
  const sessionFile = join(directory, "session.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Hang", ompSessionId: "omp-hang" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-hang", sessionName: "Hang", queuedMessageCount: 0 }),
    acceptCollab: jest.fn(), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const sharePromise = service.share("topic");
    await tick();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const socket = FakeWebSocket.instances[0]!;
    expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);

    // Stop while connecting: socket should close, and sharePromise must reject instead of hanging
    const stopPromise = service.stop("topic");
    await expect(sharePromise).rejects.toThrow();
    await stopPromise;
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  } finally {
    FakeWebSocket.autoOpen = true;
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("prevents unauthenticated garbage frames from evicting legitimate IVs from replay cache", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-evict-"));
  const sessionFile = join(directory, "session.jsonl");
  const controller = Object.assign(new EventEmitter(), {
    activeInfo: jest.fn().mockReturnValue({ cwd: "C:/Project", sessionFile, title: "Evict", ompSessionId: "omp-evict" }),
    state: jest.fn().mockResolvedValue({ sessionId: "omp-evict", sessionName: "Evict", queuedMessageCount: 0 }),
    acceptCollab: jest.fn().mockResolvedValue("sent"), abortCollab: jest.fn(),
  });
  const service = new CollabService(controller as never);
  try {
    const links = await service.share("topic");
    const socket = FakeWebSocket.instances[0]!;
    const secret = Buffer.from(links.terminalLink.split(".")[1]!, "base64url");
    const key = await webcrypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);

    socket.receive(pack(7, await seal(key, { t: "hello", proto: 3, name: "Guest", writeToken: secret.subarray(32).toString("base64url") })));
    await waitForSent(socket, 1);

    // 1. Send legitimate prompt
    const promptFrame = pack(7, await seal(key, { t: "prompt", text: "safe prompt" }));
    socket.receive(promptFrame);
    await tick();
    expect(controller.acceptCollab).toHaveBeenCalledTimes(1);

    // 2. Blast 2100 unauthenticated garbage frames with random IVs to attempt cache eviction
    for (let i = 0; i < 2100; i++) {
      const garbage = new Uint8Array(32);
      garbage[0] = i & 0xff; garbage[1] = (i >> 8) & 0xff; garbage[2] = 0xee;
      socket.receive(pack(7, garbage));
    }
    await tick();

    // 3. Replay the legitimate prompt again
    socket.receive(promptFrame);
    await tick();

    // It must NOT have been evicted; prompt must NOT execute again
    expect(controller.acceptCollab).toHaveBeenCalledTimes(1);
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true }); Object.assign(globalThis, { WebSocket: original });
  }
});

it("aborts CollabHost.start when stop is called during startup and leaves no timer or socket", async () => {
  const original = globalThis.WebSocket; Object.assign(globalThis, { WebSocket: FakeWebSocket }); FakeWebSocket.instances = [];
  const directory = await mkdtemp(join(tmpdir(), "remoat-collab-stopstart-"));
  const sessionFile = join(directory, "session.jsonl");
  await writeFile(sessionFile, JSON.stringify({ type: "session", version: 3, id: "omp-stopstart", timestamp: "now", cwd: "C:/Project" }) + "\n");
  const controller = Object.assign(new EventEmitter(), {
    acceptCollab: jest.fn(), abortCollab: jest.fn(),
  });
  const onClosed = jest.fn();
  const host = new CollabHost("session", "omp-stopstart", sessionFile, "C:/Project", "Title", controller as never, onClosed);
  // Stop the host before start
  await host.stop();
  await expect(host.start()).rejects.toThrow("Collab host was stopped");
  expect(FakeWebSocket.instances).toHaveLength(0);
  // Calling stop again is safe and leaves no lingering resources
  await host.stop();
  await rm(directory, { recursive: true, force: true });
  Object.assign(globalThis, { WebSocket: original });
});
