import { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { RpcFrameDecoder } from "./rpcFrameDecoder.js";
import { RPC_HARD_MAX_FRAME_BYTES, RPC_HARD_MAX_REASSEMBLED_FRAME_BYTES } from "./rpcTypes.js";
export class JsonLineReader extends EventEmitter {
  private buffer = "";
  private readonly decoder: RpcFrameDecoder;
  private readonly configuredMaxBytes: number;
  private readonly configuredMaxReassembledBytes: number;
  constructor(stream: Readable, private maxBytes = 1_048_576,
    private maxReassembledBytes = 67_108_864,
    private readonly hardMaxFrameBytes = RPC_HARD_MAX_FRAME_BYTES,
    private readonly hardMaxReassembledBytes = RPC_HARD_MAX_REASSEMBLED_FRAME_BYTES) {
    super();
    this.configuredMaxBytes = maxBytes;
    this.configuredMaxReassembledBytes = maxReassembledBytes;
    this.decoder = new RpcFrameDecoder(maxBytes, maxReassembledBytes);
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => this.accept(chunk));
    stream.on("end", () => this.emit("end"));
    stream.on("error", (error) => this.emit("error", error));
  }
  configureLimits(peerMaxFrameBytes: number, peerMaxReassembledBytes: number): void {
    if (!Number.isSafeInteger(peerMaxFrameBytes) || peerMaxFrameBytes <= 0 ||
      !Number.isSafeInteger(peerMaxReassembledBytes) || peerMaxReassembledBytes < peerMaxFrameBytes) {
      throw new Error("Invalid RPC transport limits");
    }
    const effectiveFrameBytes = Math.min(this.hardMaxFrameBytes, this.configuredMaxBytes, peerMaxFrameBytes);
    const effectiveReassembledBytes = Math.min(this.hardMaxReassembledBytes, this.configuredMaxReassembledBytes, peerMaxReassembledBytes);
    if (effectiveReassembledBytes < effectiveFrameBytes) {
      throw new Error("Invalid RPC transport limits");
    }
    this.maxBytes = effectiveFrameBytes;
    this.maxReassembledBytes = effectiveReassembledBytes;
    this.decoder.configureLimits(effectiveFrameBytes, effectiveReassembledBytes);
  }
  getLimits(): { maxFrameBytes: number; maxReassembledFrameBytes: number } {
    return { maxFrameBytes: this.maxBytes, maxReassembledFrameBytes: this.maxReassembledBytes };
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
