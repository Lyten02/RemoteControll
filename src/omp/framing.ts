import { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { RpcFrameDecoder } from "./rpcFrameDecoder.js";

export class JsonLineReader extends EventEmitter {
  private buffer = "";
  private readonly decoder: RpcFrameDecoder;
  constructor(stream: Readable, private maxBytes = 1_048_576,
    maxReassembledBytes = 67_108_864) {
    super();
    this.decoder = new RpcFrameDecoder(maxBytes, maxReassembledBytes);
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => this.accept(chunk));
    stream.on("end", () => this.emit("end"));
    stream.on("error", (error) => this.emit("error", error));
  }
  configureLimits(maxFrameBytes: number, maxReassembledFrameBytes: number): void {
    if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes <= 0 ||
      !Number.isSafeInteger(maxReassembledFrameBytes) || maxReassembledFrameBytes < maxFrameBytes) {
      throw new Error("Invalid RPC transport limits");
    }
    this.maxBytes = maxFrameBytes;
    this.decoder.configureLimits(maxFrameBytes, maxReassembledFrameBytes);
  }
  private accept(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const physicalLine = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (Buffer.byteLength(physicalLine) > this.maxBytes) return this.fail(new Error("RPC frame exceeds limit"));
      const line = physicalLine.trim();
      if (line) {
        try {
          const frame = this.decoder.push(JSON.parse(line));
          if (frame) this.emit("frame", frame);
        }
        catch (error) { return this.fail(new Error("Malformed RPC frame", { cause: error })); }
      }
      newline = this.buffer.indexOf("\n");
    }
    if (Buffer.byteLength(this.buffer) > this.maxBytes) this.fail(new Error("RPC frame exceeds limit"));
  }
  private fail(error: Error): void {
    this.buffer = "";
    this.decoder.reset();
    this.emit("error", error);
  }
}
