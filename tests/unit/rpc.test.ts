import { PassThrough } from "node:stream";
import { JsonLineReader } from "../../src/omp/framing.js";
import { RpcClient } from "../../src/omp/rpcClient.js";
import { ompArguments, OmpSupervisor } from "../../src/omp/supervisor.js";

function rpcChunkLines(frame: object, chunkSize: number): string {
  const bytes = Buffer.from(JSON.stringify(frame));
  const chunks = Array.from({ length: Math.ceil(bytes.length / chunkSize) }, (_, index) =>
    bytes.subarray(index * chunkSize, (index + 1) * chunkSize));
  return chunks.map((chunk, index) => JSON.stringify({
    type: "rpc_chunk", chunkId: "rpc-1", index, count: chunks.length,
    byteLength: bytes.length, data: chunk.toString("base64"),
  })).join("\n") + "\n";
}

it("correlates out-of-order responses", async () => {
  const input = new PassThrough();
  const client = new RpcClient(input);
  const first = client.command("first");
  const second = client.command("second");
  client.accept({ type: "response", id: "2", success: true, data: "b" });
  client.accept({ type: "response", id: "1", success: true, data: "a" });
  await expect(first).resolves.toBe("a");
  await expect(second).resolves.toBe("b");
  const written = input.read() as Buffer | null;
  expect(JSON.parse(written?.toString("utf8").split("\n")[0] ?? "{}")).toEqual({ id: "1", type: "first" });
});

it("ignores a response that arrives after its command timeout", async () => {
  jest.useFakeTimers();
  try {
    const client = new RpcClient(new PassThrough(), 10);
    const late: unknown[] = [];
    client.on("lateResponse", (frame) => late.push(frame));
    const command = client.command("slow");
    const rejection = expect(command).rejects.toThrow("timed out");
    await jest.advanceTimersByTimeAsync(10);
    await rejection;
    const frame = { type: "response", id: "1", success: true, data: "late" } as const;
    expect(() => client.accept(frame)).not.toThrow();
    expect(late).toEqual([frame]);
  } finally {
    jest.useRealTimers();
  }
});

it("validates ready frames and rejects malformed frames", async () => {
  const stream = new PassThrough();
  const reader = new JsonLineReader(stream);
  const frames: unknown[] = [];
  reader.on("frame", (frame) => frames.push(frame));
  stream.write('{"type":"ready","protocolVersion":1,"supportedProtocolVersions":[1,2],"maxFrameBytes":10,"maxReassembledFrameBytes":20}\n');
  await new Promise((resolve) => setImmediate(resolve));
  expect(frames).toHaveLength(1);
  const failed = new Promise<Error>((resolve) => reader.once("error", resolve));
  stream.write("not-json\n");
  await expect(failed).resolves.toThrow("Malformed RPC frame");
});

it("limits each physical frame instead of the aggregate input chunk", async () => {
  const stream = new PassThrough();
  const reader = new JsonLineReader(stream, 96);
  const frames: unknown[] = [];
  reader.on("frame", (frame) => frames.push(frame));
  const line = JSON.stringify({ type: "event", value: "x".repeat(40) });
  expect(Buffer.byteLength(`${line}\n${line}\n`)).toBeGreaterThan(96);

  stream.write(`${line}\n${line}\n`);
  await new Promise((resolve) => setImmediate(resolve));

  expect(frames).toHaveLength(2);
});

it("rejects an oversized incomplete physical frame after complete frames", async () => {
  const stream = new PassThrough();
  const reader = new JsonLineReader(stream, 64);
  const frames: unknown[] = [];
  reader.on("frame", (frame) => frames.push(frame));
  const failed = new Promise<Error>((resolve) => reader.once("error", resolve));

  stream.write(`${JSON.stringify({ type: "event" })}\n${"x".repeat(65)}`);

  await expect(failed).resolves.toThrow("RPC frame exceeds limit");
  expect(frames).toHaveLength(1);
});

it("reassembles RPC v2 chunks into one logical frame", async () => {
  const stream = new PassThrough();
  const reader = new JsonLineReader(stream);
  const frames: unknown[] = [];
  reader.on("frame", (frame) => frames.push(frame));
  const logicalFrame = { type: "response", id: "large", success: true, data: "x".repeat(1_048_576) };

  stream.write(rpcChunkLines(logicalFrame, 256 * 1_024));
  await new Promise((resolve) => setImmediate(resolve));

  expect(frames).toEqual([logicalFrame]);
});

it("builds exact argv without a shell", () => {
  expect(ompArguments({ cwd: "C:/path with space", thinking: "high", maxTimeMs: 3_600_000,
    provider: "openai", model: "gpt-5.6", agentRole: "slow",
    resumeFile: "C:/session path/a.jsonl" })).toEqual([
    "--mode", "rpc", "--thinking", "high", "--approval-mode", "yolo", "--max-time", "3600s",
    "--provider", "openai", "--model", "gpt-5.6", "--slow", "--resume", "C:/session path/a.jsonl",
  ]);
});

it("rejects process creation errors without an uncaught child-process error", async () => {
  const supervisor = new OmpSupervisor();
  const missingCwd = `${process.cwd()}-missing-${Date.now()}`;
  await expect(supervisor.spawn(process.execPath, {
    cwd: missingCwd, thinking: "medium", maxTimeMs: 1_000,
  })).rejects.toMatchObject({ code: "ENOENT" });
  await new Promise((resolve) => setImmediate(resolve));
});
