import { PassThrough } from "node:stream";
import { JsonLineReader } from "../../src/omp/framing.js";
import { RpcClient } from "../../src/omp/rpcClient.js";
import { ompArguments } from "../../src/omp/supervisor.js";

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

it("builds exact argv without a shell", () => {
  expect(ompArguments({ cwd: "C:/path with space", thinking: "high", maxTimeMs: 3_600_000,
    model: "gpt-5.6", resumeFile: "C:/session path/a.jsonl" })).toEqual([
    "--mode", "rpc", "--thinking", "high", "--approval-mode", "yolo", "--max-time", "3600s",
    "--model", "gpt-5.6", "--resume", "C:/session path/a.jsonl",
  ]);
});
